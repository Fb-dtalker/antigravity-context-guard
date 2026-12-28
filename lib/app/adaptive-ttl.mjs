// Adaptive TTL orchestration: idempotent early-eviction shrinking, prefix shield & warm relaxation.
import { appendJsonlCapped } from '../core/fs-store.mjs';
import { getDefaultProfileById } from '../domain/defaults.mjs';
import { getProfileBounds, evaluateEvictionDebounce, computeShrunkProfile, computeRelaxedProfile } from '../domain/ttl-math.mjs';
import { getPluginDataDir, getTelemetryPath, resolveModelProfile } from '../infra/config.mjs';
import { getLatestCustomizationMtimeMs } from '../infra/customization-mtime.mjs';
import { excludeNativeSample } from '../infra/native-ledger.mjs';
import {
  getCalibrationPath,
  readCalibrationStore,
  writeCalibrationStore,
  persistCalibratedProfileToConfig,
  resetProfileCalibration,
} from '../infra/calibration-store.mjs';

export { getCalibrationPath, readCalibrationStore, writeCalibrationStore, resetProfileCalibration, getProfileBounds, computeShrunkProfile };

const MAX_PROCESSED_KEYS = 400;
const MAX_HISTORY_RECORDS = 80;
const MAX_NOTICES_BY_CONV = 40;

function ensureProfileState(store, profileId, profile) {
  const existing = store.profiles[profileId];
  if (existing && typeof existing === 'object') return existing;
  return {
    calibratedExpirySec: profile.expirySec,
    calibratedActionAtSec: profile.actionAtSec,
    calibratedWarnAtSec: profile.warnAtSec,
    earlyEvictionCount: 0,
    consecutiveWarmNearCeiling: 0,
    longestWarmHitSec: 0,
    recentEarlyMissMs: [],
  };
}

function recordPrefixInvalidation(dataDir, store, payload) {
  writeCalibrationStore(dataDir, store);
  appendJsonlCapped(getTelemetryPath(dataDir), { event: 'prefix_invalidation_suspected', ...payload });
}

function recordEarlyEviction({ dataDir, store, conversationId, obs, stats, profile, profileId, profState, eventKey, adaptiveCfg, nowMs }) {
  const shrunk = computeShrunkProfile({
    profile,
    gapSec: obs.gapSec,
    safetyFactor: Number(adaptiveCfg.safetyFactor) || 0.92,
  });
  const ts = new Date(nowMs).toISOString();

  profState.calibratedExpirySec = shrunk.newExpirySec;
  profState.calibratedActionAtSec = shrunk.newActionAtSec;
  profState.calibratedWarnAtSec = shrunk.newWarnAtSec;
  profState.earlyEvictionCount = (Number(profState.earlyEvictionCount) || 0) + 1;
  profState.consecutiveWarmNearCeiling = 0;
  profState.lastEarlyEvictionAt = ts;
  profState.lastUpdatedAt = ts;
  store.profiles[profileId] = profState;

  const notice = {
    eventKey,
    ts,
    recordedAtMs: nowMs,
    conversationId,
    model: obs.model || stats.model || '',
    profileId,
    profileLabel: profile.label || profileId,
    gapSec: Math.round(obs.gapSec),
    oldExpirySec: shrunk.oldExpirySec,
    newExpirySec: shrunk.newExpirySec,
    oldActionAtSec: shrunk.oldActionAtSec,
    newActionAtSec: shrunk.newActionAtSec,
    oldWarnAtSec: shrunk.oldWarnAtSec,
    newWarnAtSec: shrunk.newWarnAtSec,
    totalContextTokens: obs.totalContext,
    cacheReadTokens: obs.cacheRead,
    cacheHitRate: Number(obs.cacheHitRate.toFixed(4)),
    adjusted: shrunk.changed,
  };

  store.history.push(notice);
  if (store.history.length > MAX_HISTORY_RECORDS) store.history = store.history.slice(-MAX_HISTORY_RECORDS);
  store.latestNoticeByConversation[conversationId] = notice;
  const convKeys = Object.keys(store.latestNoticeByConversation);
  if (convKeys.length > MAX_NOTICES_BY_CONV) {
    for (const oldKey of convKeys.slice(0, convKeys.length - MAX_NOTICES_BY_CONV)) {
      delete store.latestNoticeByConversation[oldKey];
    }
  }

  writeCalibrationStore(dataDir, store);
  if (shrunk.changed && adaptiveCfg.autoUpdateConfig !== false) {
    persistCalibratedProfileToConfig(dataDir, profileId, {
      expirySec: shrunk.newExpirySec,
      actionAtSec: shrunk.newActionAtSec,
      warnAtSec: shrunk.newWarnAtSec,
    });
  }
  appendJsonlCapped(getTelemetryPath(dataDir), { event: 'early_cache_eviction', ...notice });
  return { detected: true, kind: 'early_eviction', notice };
}

function recordWarmHit({ dataDir, store, obs, profile, profileId, profState, effectiveExpiry, adaptiveCfg, nowMs }) {
  profState.longestWarmHitSec = Math.max(Number(profState.longestWarmHitSec) || 0, Math.round(obs.gapSec));
  const res = computeRelaxedProfile({
    profileId,
    effectiveExpiry,
    effectiveActionAtSec: Number(profile?.actionAtSec || profile?.warnAtSec) || Math.round(effectiveExpiry * 0.80),
    defaultProfile: getDefaultProfileById(profileId),
    gapSec: obs.gapSec,
    consecutiveWarmHits: profState.consecutiveWarmNearCeiling,
    relaxAfter: adaptiveCfg.relaxAfterWarmHits,
    isKeepAlive: Boolean(obs.isKeepAlive),
  });
  profState.consecutiveWarmNearCeiling = res.nextConsecutiveWarm;
  if (res.relaxed && res.patch) {
    profState.calibratedExpirySec = res.patch.expirySec;
    profState.calibratedActionAtSec = res.patch.actionAtSec;
    profState.calibratedWarnAtSec = res.patch.warnAtSec;
    profState.lastUpdatedAt = new Date(nowMs).toISOString();
    if (adaptiveCfg.autoUpdateConfig !== false) {
      persistCalibratedProfileToConfig(dataDir, profileId, res.patch);
    }
  }
  store.profiles[profileId] = profState;
  writeCalibrationStore(dataDir, store);
  return { detected: false, kind: 'warm_hit', notice: null };
}

export function evaluateAndRecordAdaptiveTtl({
  conversationId,
  stats,
  config,
  dataDir = getPluginDataDir(),
  nowMs = Date.now(),
  customizationMtimeMs = null,
}) {
  const adaptiveCfg = config?.adaptiveTtl || {};
  if (adaptiveCfg.enabled === false) return { detected: false, kind: 'disabled', notice: null };

  const obs = stats?.latestGapObservation;
  if (!conversationId || !obs) return { detected: false, kind: 'no-observation', notice: null };

  const minGapSec = Math.max(30, Number(adaptiveCfg.minGapSec) || 60);
  const minContextTokens = Math.max(10_000, Number(adaptiveCfg.minContextTokens) || 30_000);
  const maxMissHitRate = Number.isFinite(Number(adaptiveCfg.earlyMissMaxHitRate)) ? Number(adaptiveCfg.earlyMissMaxHitRate) : 0.15;

  if (obs.gapSec < minGapSec || !obs.sameModel || obs.hadCheckpointSince || obs.totalContext < minContextTokens || obs.prevTotalContext < minContextTokens) {
    return { detected: false, kind: 'filtered-out', notice: null };
  }

  // Stop hooks and HUD snapshots can see the new planner step before the sender
  // finishes verification. Leave pending samples unprocessed for a later scan.
  if (excludeNativeSample(dataDir, conversationId, obs.prevStepIndex)) {
    return { detected: false, kind: 'native-sample-excluded', notice: null };
  }
  const eventKey = `${conversationId}:${obs.stepIndex}:${obs.createdAtMs}`;
  const store = readCalibrationStore(dataDir);
  if (store.processedEventKeys.includes(eventKey)) {
    return { detected: false, kind: 'already-processed', notice: store.latestNoticeByConversation[conversationId] || null };
  }

  const profile = resolveModelProfile(obs.model || stats.model, config);
  const profileId = profile.id || 'default';
  const profState = ensureProfileState(store, profileId, profile);

  store.processedEventKeys.push(eventKey);
  if (store.processedEventKeys.length > MAX_PROCESSED_KEYS) {
    store.processedEventKeys = store.processedEventKeys.slice(-MAX_PROCESSED_KEYS);
  }

  const effectiveExpiry = Number(profile.expirySec) || 1800;
  const { minGapForEarlyEviction } = getProfileBounds(profileId);
  const earlyMarginSec = Math.max(30, Math.round(effectiveExpiry * 0.05));
  const isCacheMiss = obs.cacheHitRate <= maxMissHitRate && obs.inputUncached >= minContextTokens;
  const baseMissLog = {
    ts: new Date(nowMs).toISOString(),
    conversationId,
    model: obs.model || stats.model || '',
    profileId,
    gapSec: Math.round(obs.gapSec),
    totalContextTokens: obs.totalContextTokens || obs.totalContext,
    cacheReadTokens: obs.cacheRead,
  };

  if (isCacheMiss && Number.isFinite(obs.prevCreatedAtMs) && Number.isFinite(obs.createdAtMs)) {
    const customMtime = customizationMtimeMs !== null && Number.isFinite(Number(customizationMtimeMs))
      ? Number(customizationMtimeMs)
      : getLatestCustomizationMtimeMs();
    if (customMtime > obs.prevCreatedAtMs && customMtime <= obs.createdAtMs + 5000) {
      recordPrefixInvalidation(dataDir, store, { ...baseMissLog, cause: 'customization_modified', customizationMtimeMs: Math.round(customMtime) });
      return { detected: false, kind: 'customization_prefix_invalidation', notice: null };
    }
  }

  if (isCacheMiss && obs.gapSec < minGapForEarlyEviction) {
    recordPrefixInvalidation(dataDir, store, { ...baseMissLog, cause: 'short_gap', minGapForEarlyEviction });
    return { detected: false, kind: 'prefix_invalidation_suspected', notice: null };
  }

  if (isCacheMiss && obs.gapSec >= minGapForEarlyEviction && obs.gapSec < effectiveExpiry - earlyMarginSec) {
    const deb = evaluateEvictionDebounce({
      recentMissesMs: profState.recentEarlyMissMs,
      nowMs,
      minEvictionsToShrink: Number(adaptiveCfg.minEvictionsToShrink ?? 2),
    });
    profState.recentEarlyMissMs = deb.recentMissesMs;
    if (!deb.confirmed) {
      profState.consecutiveWarmNearCeiling = 0;
      store.profiles[profileId] = profState;
      writeCalibrationStore(dataDir, store);
      appendJsonlCapped(getTelemetryPath(dataDir), { event: 'early_eviction_pending', ...baseMissLog, pendingCount: deb.count, threshold: deb.threshold });
      return { detected: false, kind: 'early_eviction_pending', notice: null };
    }
    return recordEarlyEviction({ dataDir, store, conversationId, obs, stats, profile, profileId, profState, eventKey, adaptiveCfg, nowMs });
  }
  if (obs.cacheHitRate >= 0.70) {
    return recordWarmHit({ dataDir, store, obs, profile, profileId, profState, effectiveExpiry, adaptiveCfg, nowMs });
  }

  writeCalibrationStore(dataDir, store);
  return { detected: false, kind: 'neutral', notice: null };
}

export function getRecentEarlyEvictionNotice(conversationId, { dataDir = getPluginDataDir(), maxAgeMs = 5 * 60 * 1000, nowMs = Date.now() } = {}) {
  if (!conversationId) return null;
  const notice = readCalibrationStore(dataDir).latestNoticeByConversation?.[conversationId];
  if (!notice || !Number.isFinite(notice.recordedAtMs) || nowMs - notice.recordedAtMs > maxAgeMs) return null;
  return notice;
}

export function getProfileCalibrationSummary(profileId, profile = null, { dataDir = getPluginDataDir() } = {}) {
  const id = profileId || profile?.id || 'default';
  const def = getDefaultProfileById(id);
  const st = readCalibrationStore(dataDir).profiles?.[id] || null;
  const currentExpirySec = Number(profile?.expirySec ?? st?.calibratedExpirySec ?? def.expirySec) || 1800;
  const defaultExpirySec = Number(def.expirySec) || 1800;
  const earlyEvictionCount = Number(st?.earlyEvictionCount) || 0;
  const isCalibrated = Boolean(st && (earlyEvictionCount > 0 || Math.abs(currentExpirySec - defaultExpirySec) >= 30));

  return {
    profileId: id,
    source: isCalibrated ? 'calibrated' : 'default',
    isCalibrated,
    defaultExpirySec,
    currentExpirySec,
    earlyEvictionCount,
    longestWarmHitSec: Number(st?.longestWarmHitSec) || 0,
    consecutiveWarmNearCeiling: Number(st?.consecutiveWarmNearCeiling) || 0,
    lastEarlyEvictionAt: st?.lastEarlyEvictionAt || null,
    lastUpdatedAt: st?.lastUpdatedAt || null,
  };
}
