import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_CONFIG,
  getConfigPath,
  getPluginDataDir,
  resolveModelProfile,
} from './config.mjs';
import { appendJsonlCapped } from './state.mjs';

const CALIBRATION_FILE = 'ttl-calibration.json';
const MAX_PROCESSED_KEYS = 400;
const MAX_HISTORY_RECORDS = 80;

export function getCalibrationPath(dataDir = getPluginDataDir()) {
  return path.join(dataDir, CALIBRATION_FILE);
}

export function readCalibrationStore(dataDir = getPluginDataDir()) {
  const p = getCalibrationPath(dataDir);
  const empty = {
    version: 1,
    profiles: {},
    processedEventKeys: [],
    history: [],
    latestNoticeByConversation: {},
  };
  try {
    if (!fs.existsSync(p)) return empty;
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!raw || typeof raw !== 'object') return empty;
    return {
      version: 1,
      profiles: raw.profiles && typeof raw.profiles === 'object' ? raw.profiles : {},
      processedEventKeys: Array.isArray(raw.processedEventKeys) ? raw.processedEventKeys : [],
      history: Array.isArray(raw.history) ? raw.history : [],
      latestNoticeByConversation:
        raw.latestNoticeByConversation && typeof raw.latestNoticeByConversation === 'object'
          ? raw.latestNoticeByConversation
          : {},
    };
  } catch {
    return empty;
  }
}

export function writeCalibrationStore(dataDir, store) {
  fs.mkdirSync(dataDir, { recursive: true });
  const p = getCalibrationPath(dataDir);
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, p);
}

function getDefaultProfileById(profileId) {
  const found = DEFAULT_CONFIG.modelProfiles.find((p) => p.id === profileId);
  return found || DEFAULT_CONFIG.fallbackProfile;
}

function persistCalibratedProfileToConfig(dataDir, profileId, patch) {
  const cfgPath = getConfigPath(dataDir);
  if (!fs.existsSync(cfgPath)) return false;
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    let updated = false;
    if (Array.isArray(raw.modelProfiles)) {
      for (const p of raw.modelProfiles) {
        if (p?.id === profileId) {
          p.warnAtSec = patch.warnAtSec;
          p.actionAtSec = patch.actionAtSec;
          p.expirySec = patch.expirySec;
          updated = true;
          break;
        }
      }
    }
    if (!updated && raw.fallbackProfile && profileId === (raw.fallbackProfile.id || 'default')) {
      raw.fallbackProfile.warnAtSec = patch.warnAtSec;
      raw.fallbackProfile.actionAtSec = patch.actionAtSec;
      raw.fallbackProfile.expirySec = patch.expirySec;
      updated = true;
    }
    if (!updated) return false;
    const tmp = `${cfgPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(raw, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, cfgPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Scans Antigravity global rules & plugin customization files (bounded shallow read)
 * and returns the latest mtimeMs. If rules/plugins were modified between two turns,
 * a resulting cache miss is caused by prefix hash invalidation rather than TTL expiry.
 */
export function getLatestCustomizationMtimeMs({
  geminiConfigDir = path.join(os.homedir(), '.gemini', 'config'),
} = {}) {
  let latest = 0;
  const touch = (p) => {
    try {
      const st = fs.statSync(p);
      if (st.mtimeMs > latest) latest = st.mtimeMs;
    } catch {}
  };
  if (!geminiConfigDir || !fs.existsSync(geminiConfigDir)) return 0;

  touch(path.join(geminiConfigDir, 'config.json'));
  touch(path.join(geminiConfigDir, 'AGENTS.md'));
  touch(path.join(geminiConfigDir, 'GEMINI.md'));

  const globalRulesDir = path.join(geminiConfigDir, 'rules');
  try {
    if (fs.existsSync(globalRulesDir)) {
      for (const ent of fs.readdirSync(globalRulesDir, { withFileTypes: true })) {
        if (ent.isFile() && /\.md$/i.test(ent.name)) {
          touch(path.join(globalRulesDir, ent.name));
        }
      }
    }
  } catch {}

  const pluginsDir = path.join(geminiConfigDir, 'plugins');
  try {
    if (fs.existsSync(pluginsDir)) {
      for (const pEnt of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!pEnt.isDirectory()) continue;
        const pRoot = path.join(pluginsDir, pEnt.name);
        touch(path.join(pRoot, 'plugin.json'));
        touch(path.join(pRoot, 'hooks.json'));
        const rDir = path.join(pRoot, 'rules');
        try {
          if (fs.existsSync(rDir)) {
            for (const f of fs.readdirSync(rDir, { withFileTypes: true })) {
              if (f.isFile() && /\.md$/i.test(f.name)) touch(path.join(rDir, f.name));
            }
          }
        } catch {}
        const sDir = path.join(pRoot, 'skills');
        try {
          if (fs.existsSync(sDir)) {
            for (const sEnt of fs.readdirSync(sDir, { withFileTypes: true })) {
              if (sEnt.isDirectory()) touch(path.join(sDir, sEnt.name, 'SKILL.md'));
            }
          }
        } catch {}
      }
    }
  } catch {}

  return latest;
}

/**
 * Resets empirical TTL calibration for a specific profileId (or 'all') back to
 * DEFAULT_CONFIG values in both `config.json` and `ttl-calibration.json`.
 */
export function resetProfileCalibration(
  profileId,
  { dataDir = getPluginDataDir(), nowMs = Date.now() } = {},
) {
  const id = String(profileId || '').trim();
  if (!id) return { ok: false, reason: 'missing-profile-id', resetIds: [] };

  const targetProfiles = id === 'all'
    ? [...DEFAULT_CONFIG.modelProfiles, DEFAULT_CONFIG.fallbackProfile]
    : [getDefaultProfileById(id)].filter((p) => p && (p.id === id || (id === 'default' && p.id === 'default')));

  if (targetProfiles.length === 0) {
    return { ok: false, reason: 'unknown-profile-id', resetIds: [] };
  }

  const store = readCalibrationStore(dataDir);
  const resetIds = [];
  for (const def of targetProfiles) {
    delete store.profiles[def.id];
    for (const [cid, notice] of Object.entries(store.latestNoticeByConversation || {})) {
      if (notice?.profileId === def.id) {
        delete store.latestNoticeByConversation[cid];
      }
    }
    persistCalibratedProfileToConfig(dataDir, def.id, {
      warnAtSec: def.warnAtSec,
      actionAtSec: def.actionAtSec,
      expirySec: def.expirySec,
    });
    resetIds.push(def.id);
  }
  writeCalibrationStore(dataDir, store);
  appendJsonlCapped(path.join(dataDir, 'telemetry.jsonl'), {
    event: 'ttl_calibration_reset',
    ts: new Date(nowMs).toISOString(),
    profileId: id,
    resetIds,
  });
  return { ok: true, resetIds };
}

export function getProfileBounds(profileId) {
  if (profileId === 'claude' || profileId === 'gemini-hydrogen') {
    return { minGapForEarlyEviction: 90, floorExpiry: 180, maxRelaxExpiry: profileId === 'claude' ? 300 : 360 };
  }
  if (profileId === 'gemini-neon') {
    // Any cold miss under 8m on Neon is almost certainly a prefix edit (rule/skill/MCP change)
    // rather than TTL expiration; floor at 15m, allow warm-hit relaxation up to 60m.
    return { minGapForEarlyEviction: 480, floorExpiry: 900, maxRelaxExpiry: 3600 };
  }
  if (profileId === 'gemini-carbon') {
    return { minGapForEarlyEviction: 360, floorExpiry: 600, maxRelaxExpiry: 1800 };
  }
  return { minGapForEarlyEviction: 300, floorExpiry: 600, maxRelaxExpiry: 1800 };
}

/**
 * Computes calibrated TTL thresholds after observing an early cache eviction
 * while the countdown timer had not yet reached zero.
 */
export function computeShrunkProfile({ profile, gapSec, safetyFactor = 0.92 }) {
  const { floorExpiry } = getProfileBounds(profile.id);
  const oldExpiry = Math.max(floorExpiry, Number(profile.expirySec) || 1800);
  const oldAction = Math.max(90, Number(profile.actionAtSec || profile.warnAtSec) || Math.round(oldExpiry * 0.75));
  const oldWarn = Math.max(60, Number(profile.warnAtSec) || Math.round(oldAction * 0.8));

  const targetExpiry = Math.round(gapSec * safetyFactor);
  const newExpirySec = Math.max(floorExpiry, Math.min(oldExpiry - 30, targetExpiry));
  const actionFloor = Math.max(120, Math.round(floorExpiry * 0.70));
  const newActionAtSec = Math.max(
    actionFloor,
    Math.min(oldAction, Math.round(newExpirySec * 0.80)),
  );
  const newWarnAtSec = Math.max(
    60,
    Math.min(oldWarn, Math.round(newActionAtSec * 0.80)),
  );

  return {
    oldExpirySec: oldExpiry,
    oldActionAtSec: oldAction,
    oldWarnAtSec: oldWarn,
    newExpirySec,
    newActionAtSec,
    newWarnAtSec,
    changed: newExpirySec < oldExpiry || newActionAtSec < oldAction,
  };
}

/**
 * Idempotently evaluates the latest idle-gap observation in a conversation transcript:
 * - If cache expired BEFORE `profile.expirySec` (same model, no compaction in between,
 *   meaningful context >= 30k), records the early eviction, dynamically updates the
 *   profile's countdown duration in `config.json` & `ttl-calibration.json`, and emits
 *   a non-blocking notice payload for both HUD bubble and PreInvocation user_markdown.
 * - If cache stayed warm near a previously shrunk ceiling for 3 consecutive gaps,
 *   gently relaxes the ceiling upward (+15%, capped at default) to prevent permanent
 *   over-shrinking from a one-off upstream flush.
 */
export function evaluateAndRecordAdaptiveTtl({
  conversationId,
  stats,
  config,
  dataDir = getPluginDataDir(),
  nowMs = Date.now(),
  customizationMtimeMs = null,
}) {
  const adaptiveCfg = config?.adaptiveTtl || {};
  if (adaptiveCfg.enabled === false) {
    return { detected: false, kind: 'disabled', notice: null };
  }
  const obs = stats?.latestGapObservation;
  if (!conversationId || !obs) {
    return { detected: false, kind: 'no-observation', notice: null };
  }

  const minGapSec = Math.max(30, Number(adaptiveCfg.minGapSec) || 60);
  const minContextTokens = Math.max(10000, Number(adaptiveCfg.minContextTokens) || 30000);
  const maxMissHitRate = Number.isFinite(Number(adaptiveCfg.earlyMissMaxHitRate))
    ? Number(adaptiveCfg.earlyMissMaxHitRate)
    : 0.15;

  if (
    obs.gapSec < minGapSec ||
    !obs.sameModel ||
    obs.hadCheckpointSince ||
    obs.totalContext < minContextTokens ||
    obs.prevTotalContext < minContextTokens
  ) {
    return { detected: false, kind: 'filtered-out', notice: null };
  }

  const eventKey = `${conversationId}:${obs.stepIndex}:${obs.createdAtMs}`;
  const store = readCalibrationStore(dataDir);
  if (store.processedEventKeys.includes(eventKey)) {
    return {
      detected: false,
      kind: 'already-processed',
      notice: store.latestNoticeByConversation[conversationId] || null,
    };
  }

  const profile = resolveModelProfile(obs.model || stats.model, config);
  const profileId = profile.id || 'default';
  const defaultProf = getDefaultProfileById(profileId);
  const profState = store.profiles[profileId] && typeof store.profiles[profileId] === 'object'
    ? store.profiles[profileId]
    : {
        calibratedExpirySec: profile.expirySec,
        calibratedActionAtSec: profile.actionAtSec,
        calibratedWarnAtSec: profile.warnAtSec,
        earlyEvictionCount: 0,
        consecutiveWarmNearCeiling: 0,
        longestWarmHitSec: 0,
      };

  // Mark processed immediately to guarantee single-execution idempotency
  store.processedEventKeys.push(eventKey);
  if (store.processedEventKeys.length > MAX_PROCESSED_KEYS) {
    store.processedEventKeys = store.processedEventKeys.slice(-MAX_PROCESSED_KEYS);
  }

  const effectiveExpiry = Number(profile.expirySec) || 1800;
  const { minGapForEarlyEviction } = getProfileBounds(profileId);
  // Require meaningful headroom before countdown zero (>= 5% or >= 30s) so
  // misses right at the normal expiry boundary (e.g. 59m52s of 60m) aren't flagged as early
  const earlyMarginSec = Math.max(30, Math.round(effectiveExpiry * 0.05));
  const isCacheMiss = obs.cacheHitRate <= maxMissHitRate && obs.inputUncached >= minContextTokens;

  // Rule/plugin customization fingerprint shield: if global rules/plugins changed between prev turn and this turn,
  // classify the miss as prefix hash invalidation instead of shrinking TTL!
  if (isCacheMiss && Number.isFinite(obs.prevCreatedAtMs) && Number.isFinite(obs.createdAtMs)) {
    const latestCustomMtime = Number.isFinite(Number(customizationMtimeMs)) && customizationMtimeMs !== null
      ? Number(customizationMtimeMs)
      : getLatestCustomizationMtimeMs();
    if (latestCustomMtime > obs.prevCreatedAtMs && latestCustomMtime <= obs.createdAtMs + 5000) {
      writeCalibrationStore(dataDir, store);
      appendJsonlCapped(path.join(dataDir, 'telemetry.jsonl'), {
        event: 'prefix_invalidation_suspected',
        cause: 'customization_modified',
        ts: new Date(nowMs).toISOString(),
        conversationId,
        model: obs.model || stats.model || '',
        profileId,
        gapSec: Math.round(obs.gapSec),
        customizationMtimeMs: Math.round(latestCustomMtime),
        totalContextTokens: obs.totalContextTokens || obs.totalContext,
        cacheReadTokens: obs.cacheRead,
      });
      return { detected: false, kind: 'customization_prefix_invalidation', notice: null };
    }
  }

  // Very short gap cold miss (e.g. 2m after editing AGENTS.md/rules/plugins) -> prefix invalidation, NOT TTL expiry!
  if (isCacheMiss && obs.gapSec < minGapForEarlyEviction) {
    writeCalibrationStore(dataDir, store);
    appendJsonlCapped(path.join(dataDir, 'telemetry.jsonl'), {
      event: 'prefix_invalidation_suspected',
      cause: 'short_gap',
      ts: new Date(nowMs).toISOString(),
      conversationId,
      model: obs.model || stats.model || '',
      profileId,
      gapSec: Math.round(obs.gapSec),
      minGapForEarlyEviction,
      totalContextTokens: obs.totalContextTokens || obs.totalContext,
      cacheReadTokens: obs.cacheRead,
    });
    return { detected: false, kind: 'prefix_invalidation_suspected', notice: null };
  }

  const isEarlyEviction =
    isCacheMiss &&
    obs.gapSec >= minGapForEarlyEviction &&
    obs.gapSec < effectiveExpiry - earlyMarginSec;

  if (isEarlyEviction) {
    const shrunk = computeShrunkProfile({
      profile,
      gapSec: obs.gapSec,
      safetyFactor: Number(adaptiveCfg.safetyFactor) || 0.92,
    });

    profState.calibratedExpirySec = shrunk.newExpirySec;
    profState.calibratedActionAtSec = shrunk.newActionAtSec;
    profState.calibratedWarnAtSec = shrunk.newWarnAtSec;
    profState.earlyEvictionCount = (Number(profState.earlyEvictionCount) || 0) + 1;
    profState.consecutiveWarmNearCeiling = 0;
    profState.lastEarlyEvictionAt = new Date(nowMs).toISOString();
    profState.lastUpdatedAt = new Date(nowMs).toISOString();
    store.profiles[profileId] = profState;

    const notice = {
      eventKey,
      ts: new Date(nowMs).toISOString(),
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
    if (store.history.length > MAX_HISTORY_RECORDS) {
      store.history = store.history.slice(-MAX_HISTORY_RECORDS);
    }
    store.latestNoticeByConversation[conversationId] = notice;
    // Cap notice map to recent 40 conversations
    const convKeys = Object.keys(store.latestNoticeByConversation);
    if (convKeys.length > 40) {
      for (const k of convKeys.slice(0, convKeys.length - 40)) {
        delete store.latestNoticeByConversation[k];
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

    appendJsonlCapped(path.join(dataDir, 'telemetry.jsonl'), {
      event: 'early_cache_eviction',
      ...notice,
    });

    return { detected: true, kind: 'early_eviction', notice };
  }

  // Healthy warm hit -> track longest warm hit & gently relax if previously over-shrunk
  if (obs.cacheHitRate >= 0.70) {
    profState.longestWarmHitSec = Math.max(Number(profState.longestWarmHitSec) || 0, Math.round(obs.gapSec));
    const { maxRelaxExpiry } = getProfileBounds(profileId);
    const relaxCapExpiry = Math.max(Number(defaultProf.expirySec) || 1800, maxRelaxExpiry);
    const defaultAction = Math.max(Number(defaultProf.actionAtSec) || 1200, Math.round(relaxCapExpiry * 0.78));
    const defaultWarn = Math.max(Number(defaultProf.warnAtSec) || 960, Math.round(defaultAction * 0.80));

    if (effectiveExpiry < relaxCapExpiry && obs.gapSec >= effectiveExpiry * 0.85) {
      profState.consecutiveWarmNearCeiling = (Number(profState.consecutiveWarmNearCeiling) || 0) + 1;
      const relaxAfter = Math.max(2, Number(adaptiveCfg.relaxAfterWarmHits) || 3);
      if (profState.consecutiveWarmNearCeiling >= relaxAfter) {
        const nextExpiry = Math.min(relaxCapExpiry, Math.round(effectiveExpiry * 1.15));
        const nextAction = Math.min(defaultAction, Math.round(nextExpiry * 0.80));
        const nextWarn = Math.min(defaultWarn, Math.round(nextAction * 0.80));
        profState.calibratedExpirySec = nextExpiry;
        profState.calibratedActionAtSec = nextAction;
        profState.calibratedWarnAtSec = nextWarn;
        profState.consecutiveWarmNearCeiling = 0;
        profState.lastUpdatedAt = new Date(nowMs).toISOString();
        if (adaptiveCfg.autoUpdateConfig !== false) {
          persistCalibratedProfileToConfig(dataDir, profileId, {
            expirySec: nextExpiry,
            actionAtSec: nextAction,
            warnAtSec: nextWarn,
          });
        }
      }
    }
    store.profiles[profileId] = profState;
    writeCalibrationStore(dataDir, store);
    return { detected: false, kind: 'warm_hit', notice: null };
  }

  writeCalibrationStore(dataDir, store);
  return { detected: false, kind: 'neutral', notice: null };
}

export function getRecentEarlyEvictionNotice(conversationId, { dataDir = getPluginDataDir(), maxAgeMs = 5 * 60 * 1000, nowMs = Date.now() } = {}) {
  if (!conversationId) return null;
  const store = readCalibrationStore(dataDir);
  const notice = store.latestNoticeByConversation?.[conversationId];
  if (!notice || !Number.isFinite(notice.recordedAtMs)) return null;
  if (nowMs - notice.recordedAtMs > maxAgeMs) return null;
  return notice;
}

/**
 * Summarizes whether a profile's current TTL countdown is empirical/calibrated or default,
 * for transparent display in the HUD badge tooltip and telemetry reports.
 */
export function getProfileCalibrationSummary(profileId, profile = null, { dataDir = getPluginDataDir() } = {}) {
  const id = profileId || profile?.id || 'default';
  const def = getDefaultProfileById(id);
  const store = readCalibrationStore(dataDir);
  const st = store.profiles?.[id] || null;

  const currentExpirySec = Number(profile?.expirySec ?? st?.calibratedExpirySec ?? def.expirySec) || 1800;
  const defaultExpirySec = Number(def.expirySec) || 1800;
  const earlyEvictionCount = Number(st?.earlyEvictionCount) || 0;
  const longestWarmHitSec = Number(st?.longestWarmHitSec) || 0;
  const consecutiveWarmNearCeiling = Number(st?.consecutiveWarmNearCeiling) || 0;
  const lastEarlyEvictionAt = st?.lastEarlyEvictionAt || null;
  const lastUpdatedAt = st?.lastUpdatedAt || null;

  const isCalibrated = Boolean(
    st && (earlyEvictionCount > 0 || Math.abs(currentExpirySec - defaultExpirySec) >= 30),
  );

  return {
    profileId: id,
    source: isCalibrated ? 'calibrated' : 'default',
    isCalibrated,
    defaultExpirySec,
    currentExpirySec,
    earlyEvictionCount,
    longestWarmHitSec,
    consecutiveWarmNearCeiling,
    lastEarlyEvictionAt,
    lastUpdatedAt,
  };
}
