import fs from 'node:fs';
import path from 'node:path';
import { getPluginDataDir, loadConfig } from './config.mjs';
import { readCalibrationStore, getProfileCalibrationSummary } from './adaptive-ttl.mjs';

const ESTIMATED_POST_COMPACT_TOKENS = 28_000;

function readTelemetryRecords(dataDir) {
  const p = path.join(dataDir, 'telemetry.jsonl');
  if (!fs.existsSync(p)) return [];
  try {
    const raw = fs.readFileSync(p, 'utf8');
    const out = [];
    for (const line of raw.split(/\r?\n/)) {
      const s = line.trim();
      if (!s) continue;
      try {
        out.push(JSON.parse(s));
      } catch {}
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Aggregates Context Guard telemetry over a rolling window (default 7 days) +
 * calibrated per-model TTL observations for cache hit rate, auto-compact/keepalive
 * counts, and conservative cold-refill token savings.
 */
export function computeTelemetryStats({
  dataDir = getPluginDataDir(),
  days = 7,
  nowMs = Date.now(),
} = {}) {
  const records = readTelemetryRecords(dataDir);
  const cutoffMs = days > 0 ? nowMs - days * 86_400_000 : 0;
  const cfg = loadConfig(dataDir);
  const calStore = readCalibrationStore(dataDir);

  let turnsCount = 0;
  let totalCacheReadTokens = 0;
  let totalWorkNetTokens = 0;
  let totalColdRefillTokens = 0;

  let autoCompactFgCount = 0;
  let autoCompactDetourCount = 0;
  let manualCompactCount = 0;
  let focusCompactCount = 0;
  let compactCancelledCount = 0;
  let fgKeepAliveCount = 0;
  let bgKeepAliveCount = 0;
  let bgKeepAliveDetourCount = 0;
  let bgRescueCount = 0;
  let detourFailedCount = 0;
  let detourSkippedCount = 0;
  let earlyEvictionCount = 0;
  let prefixInvalidationCount = 0;

  let estimatedSavedRefillTokens = 0;
  let keepAliveProtectedTokens = 0;
  const observedByModel = new Map();

  for (const rec of records) {
    const tsMs = rec?.ts ? Date.parse(rec.ts) : NaN;
    if (cutoffMs > 0 && Number.isFinite(tsMs) && tsMs < cutoffMs) continue;

    const ev = String(rec?.event || '');
    if (!ev) {
      // Standard Stop-hook turn telemetry row
      turnsCount += 1;
      const cacheRead = Math.max(0, Number(rec.turnCacheReadTokens) || 0);
      const workNet = Math.max(0, Number(rec.turnWorkNetTokens ?? rec.turnNetTokens) || 0);
      const coldRefill = Math.max(0, Number(rec.turnColdRefillTokens) || 0);
      totalCacheReadTokens += cacheRead;
      totalWorkNetTokens += workNet;
      totalColdRefillTokens += coldRefill;

      const model = String(rec.model || 'unknown');
      const m = observedByModel.get(model) || {
        model,
        turns: 0,
        cacheReadTokens: 0,
        uncachedTokens: 0,
        maxContextTokens: 0,
      };
      m.turns += 1;
      m.cacheReadTokens += cacheRead;
      m.uncachedTokens += workNet + coldRefill;
      m.maxContextTokens = Math.max(m.maxContextTokens, Number(rec.totalContextTokens) || 0);
      observedByModel.set(model, m);
      continue;
    }

    const beforeTok = Math.max(0, Number(rec.totalContextTokens) || 0);
    if (ev === 'auto_compact_fg') {
      autoCompactFgCount += 1;
      if (beforeTok > ESTIMATED_POST_COMPACT_TOKENS) {
        estimatedSavedRefillTokens += beforeTok - ESTIMATED_POST_COMPACT_TOKENS;
      }
    } else if (ev === 'auto_compact_detour') {
      autoCompactDetourCount += 1;
      if (beforeTok > ESTIMATED_POST_COMPACT_TOKENS) {
        estimatedSavedRefillTokens += beforeTok - ESTIMATED_POST_COMPACT_TOKENS;
      }
    } else if (ev === 'manual_compact') {
      manualCompactCount += 1;
      if (beforeTok > ESTIMATED_POST_COMPACT_TOKENS) {
        estimatedSavedRefillTokens += beforeTok - ESTIMATED_POST_COMPACT_TOKENS;
      }
    } else if (ev === 'focus_compact') {
      focusCompactCount += 1;
      if (beforeTok > ESTIMATED_POST_COMPACT_TOKENS) {
        estimatedSavedRefillTokens += beforeTok - ESTIMATED_POST_COMPACT_TOKENS;
      }
    } else if (ev === 'compact_cancelled') {
      compactCancelledCount += 1;
    } else if (ev === 'fg_keepalive') {
      fgKeepAliveCount += 1;
      keepAliveProtectedTokens += beforeTok;
    } else if (ev === 'bg_keepalive') {
      bgKeepAliveCount += 1;
      keepAliveProtectedTokens += beforeTok;
    } else if (ev === 'bg_keepalive_detour') {
      bgKeepAliveDetourCount += 1;
      keepAliveProtectedTokens += beforeTok;
    } else if (ev === 'bg_rescue_keepalive') {
      bgRescueCount += 1;
      keepAliveProtectedTokens += beforeTok;
    } else if (ev === 'detour_failed') {
      detourFailedCount += 1;
    } else if (ev === 'detour_skipped') {
      detourSkippedCount += 1;
    } else if (ev === 'early_cache_eviction') {
      earlyEvictionCount += 1;
    } else if (ev === 'prefix_invalidation_suspected') {
      prefixInvalidationCount += 1;
    }
  }

  const totalInputDenominator = totalCacheReadTokens + totalWorkNetTokens + totalColdRefillTokens;
  const overallCacheHitRate = totalInputDenominator > 0
    ? Number((totalCacheReadTokens / totalInputDenominator).toFixed(4))
    : null;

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

  const modelBreakdown = [...observedByModel.values()]
    .sort((a, b) => b.turns - a.turns)
    .map((m) => {
      const denom = m.cacheReadTokens + m.uncachedTokens;
      return {
        ...m,
        cacheHitRate: denom > 0 ? Number((m.cacheReadTokens / denom).toFixed(4)) : null,
      };
    });

  return {
    windowDays: days,
    generatedAt: new Date(nowMs).toISOString(),
    turnsCount,
    totalCacheReadTokens,
    totalWorkNetTokens,
    totalColdRefillTokens,
    overallCacheHitRate,
    actions: {
      autoCompactTotal: autoCompactFgCount + autoCompactDetourCount,
      autoCompactFgCount,
      autoCompactDetourCount,
      manualCompactCount,
      focusCompactCount,
      compactCancelledCount,
      keepAliveTotal: fgKeepAliveCount + bgKeepAliveCount + bgKeepAliveDetourCount + bgRescueCount,
      fgKeepAliveCount,
      bgKeepAliveCount,
      bgKeepAliveDetourCount,
      bgRescueCount,
      detourFailedCount,
      detourSkippedCount,
      earlyEvictionCount,
      prefixInvalidationCount,
    },
    savings: {
      estimatedSavedRefillTokens,
      keepAliveProtectedTokens,
      // Conservative combined lower-bound protection value (1x cold refill avoided per compact + protected warm ctx)
      totalProtectedTokens: estimatedSavedRefillTokens + keepAliveProtectedTokens,
    },
    modelTtlProfiles,
    modelBreakdown,
  };
}

/**
 * Compact summary injected into HUD snapshots (kept tiny for fast CDP eval).
 */
export function buildHudStatsSummary({ dataDir = getPluginDataDir(), days = 7, nowMs = Date.now() } = {}) {
  const st = computeTelemetryStats({ dataDir, days, nowMs });
  return {
    windowDays: st.windowDays,
    turnsCount: st.turnsCount,
    totalCacheReadTokens: st.totalCacheReadTokens,
    totalColdRefillTokens: st.totalColdRefillTokens,
    overallCacheHitRate: st.overallCacheHitRate,
    autoCompactTotal: st.actions.autoCompactTotal,
    autoCompactFgCount: st.actions.autoCompactFgCount,
    autoCompactDetourCount: st.actions.autoCompactDetourCount,
    manualAndFocusCompactTotal: st.actions.manualCompactCount + st.actions.focusCompactCount,
    keepAliveTotal: st.actions.keepAliveTotal,
    bgKeepAliveDetourCount: st.actions.bgKeepAliveDetourCount,
    earlyEvictionCount: st.actions.earlyEvictionCount,
    prefixInvalidationCount: st.actions.prefixInvalidationCount,
    estimatedSavedRefillTokens: st.savings.estimatedSavedRefillTokens,
    keepAliveProtectedTokens: st.savings.keepAliveProtectedTokens,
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
