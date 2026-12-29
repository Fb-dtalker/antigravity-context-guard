// Telemetry aggregation and compact HUD statistics builder (verified realized-savings口径).
import { readJsonlRecords } from '../core/fs-store.mjs';
import { computeRealizedSavings } from '../domain/savings-math.mjs';
import { getPluginDataDir, getTelemetryPath, loadConfig } from '../infra/config.mjs';
import { readCalibrationStore } from '../infra/calibration-store.mjs';
import { getProfileCalibrationSummary } from './adaptive-ttl.mjs';

const COMPACT_EVENT_KEYS = {
  auto_compact_fg: 'autoCompactFgCount',
  auto_compact_detour: 'autoCompactDetourCount',
  auto_compact_native: 'autoCompactNativeCount',
  manual_compact: 'manualCompactCount',
  focus_compact: 'focusCompactCount',
};

const KEEPALIVE_EVENT_KEYS = {
  fg_keepalive: 'fgKeepAliveCount',
  bg_keepalive: 'bgKeepAliveCount',
  bg_keepalive_detour: 'bgKeepAliveDetourCount',
  bg_rescue_keepalive: 'bgRescueCount',
};

const SIMPLE_EVENT_KEYS = {
  compact_cancelled: 'compactCancelledCount',
  detour_failed: 'detourFailedCount',
  detour_skipped: 'detourSkippedCount',
  early_cache_eviction: 'earlyEvictionCount',
  prefix_invalidation_suspected: 'prefixInvalidationCount',
};

function createAccumulator() {
  return {
    sessions: new Set(),
    turnsCount: 0,
    totalCacheReadTokens: 0,
    totalUncachedInputTokens: 0,
    totalWorkNetTokens: 0,
    totalColdRefillTokens: 0,
    observedByModel: new Map(),
    counts: {
      autoCompactFgCount: 0,
      autoCompactDetourCount: 0,
      autoCompactNativeCount: 0,
      manualCompactCount: 0,
      focusCompactCount: 0,
      compactCancelledCount: 0,
      fgKeepAliveCount: 0,
      bgKeepAliveCount: 0,
      bgKeepAliveDetourCount: 0,
      bgRescueCount: 0,
      detourFailedCount: 0,
      detourSkippedCount: 0,
      earlyEvictionCount: 0,
      prefixInvalidationCount: 0,
    },
  };
}

function accumulateTurnRecord(acc, rec) {
  if (rec.isPostCompactEstimate) return;
  acc.turnsCount += 1;
  const cacheRead = Math.max(0, Number(rec.turnCacheReadTokens) || 0);
  const workNet = Math.max(0, Number(rec.turnWorkNetTokens ?? rec.turnNetTokens) || 0);
  const coldRefill = Math.max(0, Number(rec.turnColdRefillTokens) || 0);
  const uncachedInput = rec.turnUncachedInput != null
    ? Math.max(0, Number(rec.turnUncachedInput) || 0)
    : (workNet + coldRefill);
  acc.totalCacheReadTokens += cacheRead;
  acc.totalUncachedInputTokens += uncachedInput;
  acc.totalWorkNetTokens += workNet;
  acc.totalColdRefillTokens += coldRefill;

  const model = String(rec.model || 'unknown');
  const m = acc.observedByModel.get(model) || {
    model, turns: 0, cacheReadTokens: 0, uncachedTokens: 0, workNetTokens: 0, coldRefillTokens: 0, maxContextTokens: 0,
  };
  m.turns += 1;
  m.cacheReadTokens += cacheRead;
  m.uncachedTokens += uncachedInput;
  m.workNetTokens += workNet;
  m.coldRefillTokens += coldRefill;
  m.maxContextTokens = Math.max(m.maxContextTokens, Number(rec.totalContextTokens) || 0);
  acc.observedByModel.set(model, m);
}

export function computeTelemetryStats({ dataDir = getPluginDataDir(), days = 7, nowMs = Date.now() } = {}) {
  const allRecords = readJsonlRecords(getTelemetryPath(dataDir));
  const cutoffMs = days > 0 ? nowMs - days * 86_400_000 : 0;
  const windowRecords = allRecords.filter((rec) => {
    const tsMs = rec?.ts ? Date.parse(rec.ts) : NaN;
    return !(cutoffMs > 0 && Number.isFinite(tsMs) && tsMs < cutoffMs);
  });

  const cfg = loadConfig(dataDir);
  const calStore = readCalibrationStore(dataDir);
  const acc = createAccumulator();

  for (const rec of windowRecords) {
    const cid = String(rec?.conversationId || '').trim();
    if (cid) acc.sessions.add(cid);
    const ev = String(rec?.event || '');
    if (!ev) accumulateTurnRecord(acc, rec);
    else if (ev in COMPACT_EVENT_KEYS) acc.counts[COMPACT_EVENT_KEYS[ev]] += 1;
    else if (ev in KEEPALIVE_EVENT_KEYS) acc.counts[KEEPALIVE_EVENT_KEYS[ev]] += 1;
    else if (ev in SIMPLE_EVENT_KEYS) acc.counts[SIMPLE_EVENT_KEYS[ev]] += 1;
  }

  const realized = computeRealizedSavings(windowRecords);
  const denom = acc.totalCacheReadTokens + acc.totalUncachedInputTokens;
  const overallCacheHitRate = denom > 0 ? Number((acc.totalCacheReadTokens / denom).toFixed(4)) : null;

  const modelTtlProfiles = (cfg.modelProfiles || []).map((p) => {
    const cal = getProfileCalibrationSummary(p.id, p, { dataDir });
    const historyForProfile = (calStore.history || []).filter((h) => h.profileId === p.id);
    return {
      id: p.id,
      label: p.label,
      expirySec: p.expirySec,
      actionAtSec: p.actionAtSec,
      compactIdleModerateSec: p.compactIdleModerateSec,
      compactIdleHeavySec: p.compactIdleHeavySec,
      source: cal.source,
      isCalibrated: cal.isCalibrated,
      defaultExpirySec: cal.defaultExpirySec,
      earlyEvictionCount: cal.earlyEvictionCount,
      longestWarmHitSec: cal.longestWarmHitSec,
      lastEarlyEvictionAt: cal.lastEarlyEvictionAt,
      recentEvictionGapsSec: historyForProfile.slice(-5).map((h) => h.gapSec),
    };
  });

  const modelBreakdown = [...acc.observedByModel.values()]
    .sort((a, b) => b.turns - a.turns)
    .map((m) => {
      const d = m.cacheReadTokens + m.uncachedTokens;
      return { ...m, cacheHitRate: d > 0 ? Number((m.cacheReadTokens / d).toFixed(4)) : null };
    });

  const c = acc.counts;
  return {
    windowDays: days,
    generatedAt: new Date(nowMs).toISOString(),
    sessionsCount: acc.sessions.size,
    turnsCount: acc.turnsCount,
    totalCacheReadTokens: acc.totalCacheReadTokens,
    totalUncachedInputTokens: acc.totalUncachedInputTokens,
    totalWorkNetTokens: acc.totalWorkNetTokens,
    totalColdRefillTokens: acc.totalColdRefillTokens,
    overallCacheHitRate,
    actions: {
      autoCompactTotal: c.autoCompactFgCount + c.autoCompactDetourCount + c.autoCompactNativeCount,
      ...c,
      keepAliveTotal: c.fgKeepAliveCount + c.bgKeepAliveCount + c.bgKeepAliveDetourCount + c.bgRescueCount,
    },
    savings: {
      ...realized,
      // Keep legacy alias aligned with verified realized numbers (no guessed 28k constants).
      estimatedSavedRefillTokens: realized.verifiedCompactReducedTokens,
      keepAliveProtectedTokens: realized.verifiedKeepAliveSavedTokens,
      totalProtectedTokens: realized.verifiedTotalSavedTokens,
    },
    modelTtlProfiles,
    modelBreakdown,
  };
}

export function buildHudStatsSummary({ dataDir = getPluginDataDir(), days = 7, nowMs = Date.now() } = {}) {
  const st = computeTelemetryStats({ dataDir, days, nowMs });
  return {
    windowDays: st.windowDays,
    sessionsCount: st.sessionsCount,
    turnsCount: st.turnsCount,
    totalCacheReadTokens: st.totalCacheReadTokens,
    totalUncachedInputTokens: st.totalUncachedInputTokens,
    totalWorkNetTokens: st.totalWorkNetTokens,
    totalColdRefillTokens: st.totalColdRefillTokens,
    overallCacheHitRate: st.overallCacheHitRate,
    modelBreakdown: st.modelBreakdown.slice(0, 4).map((m) => ({
      model: m.model,
      turns: m.turns,
      cacheReadTokens: m.cacheReadTokens,
      workNetTokens: m.workNetTokens,
      coldRefillTokens: m.coldRefillTokens,
    })),
    autoCompactTotal: st.actions.autoCompactTotal,
    autoCompactFgCount: st.actions.autoCompactFgCount,
    autoCompactDetourCount: st.actions.autoCompactDetourCount,
    autoCompactNativeCount: st.actions.autoCompactNativeCount,
    manualAndFocusCompactTotal: st.actions.manualCompactCount + st.actions.focusCompactCount,
    keepAliveTotal: st.actions.keepAliveTotal,
    bgKeepAliveDetourCount: st.actions.bgKeepAliveDetourCount,
    earlyEvictionCount: st.actions.earlyEvictionCount,
    prefixInvalidationCount: st.actions.prefixInvalidationCount,
    compactsVerifiedCount: st.savings.compactsVerifiedCount,
    compactsPendingFollowUpCount: st.savings.compactsPendingFollowUpCount,
    verifiedCompactReducedTokens: st.savings.verifiedCompactReducedTokens,
    keepAliveCyclesCount: st.savings.keepAliveCyclesCount,
    keepAliveRedeemedCount: st.savings.keepAliveRedeemedCount,
    keepAliveExpiredCount: st.savings.keepAliveExpiredCount,
    verifiedKeepAliveSavedTokens: st.savings.verifiedKeepAliveSavedTokens,
    keepAliveCostTokens: st.savings.keepAliveCostTokens,
    verifiedTotalSavedTokens: st.savings.verifiedTotalSavedTokens,
    estimatedSavedRefillTokens: st.savings.verifiedCompactReducedTokens,
    keepAliveProtectedTokens: st.savings.verifiedKeepAliveSavedTokens,
    modelTtlProfiles: st.modelTtlProfiles.map((p) => ({
      id: p.id,
      label: p.label,
      expirySec: p.expirySec,
      defaultExpirySec: p.defaultExpirySec,
      isCalibrated: p.isCalibrated,
      earlyEvictionCount: p.earlyEvictionCount,
      longestWarmHitSec: p.longestWarmHitSec,
    })),
  };
}
