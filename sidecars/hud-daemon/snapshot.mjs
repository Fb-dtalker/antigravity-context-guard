// Builds the JSON snapshot pushed to a browser HUD instance via CDP.
import { isUuid } from '../../lib/core/format.mjs';
import { resolveTierCompactIdleSec, isKeepAliveSkippedForEpoch } from '../../lib/domain/policy.mjs';
import { analyzeTranscript } from '../../lib/domain/transcript.mjs';
import { loadConfig, resolveModelProfile, getPluginDataDir } from '../../lib/infra/config.mjs';
import { nativeReservation } from '../../lib/infra/native-ledger.mjs';
import { getTranscriptPath, loadAutoPrefs, loadBgKeepAlivePrefs, loadLastAutoMode, loadKeepAliveSkips } from '../../lib/infra/brain-store.mjs';
import {
  evaluateAndRecordAdaptiveTtl,
  getRecentEarlyEvictionNotice,
  getProfileCalibrationSummary,
} from '../../lib/app/adaptive-ttl.mjs';
import { logLine } from './runtime.mjs';

export function buildConversationSnapshot(
  conversationId,
  config,
  { nowMs = Date.now(), bgSummary = null, statsSummary = null, keepAliveSkips = null, dataDir = getPluginDataDir() } = {},
) {
  const autoPrefs = loadAutoPrefs(dataDir);
  const bgKeepAlivePrefs = loadBgKeepAlivePrefs(dataDir);
  const lastAutoMode = loadLastAutoMode(dataDir);
  let sessionAutoMode = null;
  if (isUuid(conversationId)) {
    const hasAuto = conversationId in autoPrefs;
    const hasBg = conversationId in bgKeepAlivePrefs;
    if (hasAuto || hasBg) {
      sessionAutoMode = autoPrefs[conversationId] === false ? 'off' : (bgKeepAlivePrefs[conversationId] === true ? 'bg' : 'on');
    }
  }
  const shared = {
    hudLanguage: String(config?.hud?.language || 'auto'),
    lastAutoMode,
    sessionAutoMode,
    backgroundKeepAliveEnabled: sessionAutoMode === 'bg' || (sessionAutoMode === null && config?.backgroundKeeper?.keepAliveUnder40 === true),
    bgSummary,
    statsSummary,
    focusCompactPresets: Array.isArray(config?.hud?.focusCompactPresets) ? config.hud.focusCompactPresets : [],
  };

  if (!isUuid(conversationId)) {
    return { hasData: false, conversationId: conversationId || '', ...shared };
  }
  const stats = analyzeTranscript(getTranscriptPath(conversationId), { nowMs, maxBytes: 512 * 1024 });
  if (!stats.exists || stats.lastPlannerStepIndex < 0) {
    return { hasData: false, conversationId, ...shared };
  }

  let effectiveConfig = config;
  const adaptive = evaluateAndRecordAdaptiveTtl({ conversationId, stats, config, dataDir, nowMs });
  if (adaptive.detected) {
    logLine(
      `Early cache eviction detected on ${conversationId.slice(0, 8)} (${adaptive.notice.profileLabel}): ` +
      `gap=${adaptive.notice.gapSec}s < expiry=${adaptive.notice.oldExpirySec}s -> newExpiry=${adaptive.notice.newExpirySec}s, newAction=${adaptive.notice.newActionAtSec}s`,
      dataDir,
    );
    effectiveConfig = loadConfig(dataDir);
  }

  const earlyEvictionNotice = adaptive.notice || getRecentEarlyEvictionNotice(conversationId, { dataDir, nowMs });
  const profile = resolveModelProfile(stats.model, effectiveConfig);
  const calibration = getProfileCalibrationSummary(profile.id, profile, { dataDir });
  const cap = Number(profile.contextCapTokens) || Number(effectiveConfig.hud?.defaultContextCapTokens) || 512_000;
  const actionAtSec = Number(profile.actionAtSec || profile.warnAtSec) || 1200;
  const effIdleCfg = effectiveConfig.idleAutoCompact || {};
  const skips = keepAliveSkips || loadKeepAliveSkips(dataDir);
  const rawSkipMs = Number(skips?.[conversationId]) || 0;
  const keepAliveSkippedEpochMs = isKeepAliveSkippedForEpoch(rawSkipMs, stats.lastPlannerAtMs) ? rawSkipMs : 0;

  return {
    hasData: true,
    nativeActionPending: nativeReservation({ dataDir, conversationId, lastPlannerStepIndex: stats.lastPlannerStepIndex }).exists(),
    conversationId,
    model: stats.model,
    profile: {
      id: profile.id,
      label: profile.label,
      warnAtSec: profile.warnAtSec,
      actionAtSec,
      expirySec: profile.expirySec,
      compactIdleModerateSec: resolveTierCompactIdleSec(profile, effectiveConfig, 'moderate'),
      compactIdleHeavySec: resolveTierCompactIdleSec(profile, effectiveConfig, 'heavy'),
      autoEnabledByDefault: profile.autoEnabledByDefault !== false,
      calibration,
    },
    totalContextTokens: stats.totalContextTokens,
    contextCapTokens: cap,
    turnInvocations: stats.turnInvocations || 0,
    turnWorkNetTokens: stats.turnWorkNetTokens || 0,
    turnCacheReadTokens: stats.turnCacheReadTokens || 0,
    turnColdRefillTokens: stats.turnColdRefillTokens || 0,
    isPostCompactEstimate: Boolean(stats.isPostCompactEstimate),
    checkpointUsage: stats.checkpointUsage,
    lastCompactedAtMs: stats.lastCompactedAtMs,
    lastPlannerAtMs: stats.lastPlannerAtMs,
    idleSec: stats.idleSec,
    rollingCacheHitRate: stats.rollingCacheHitRate,
    rollingCacheHitTurns: stats.rollingCacheHitTurns || 0,
    rollingCacheReadTokens: stats.rollingCacheReadTokens || 0,
    rollingCacheUncachedTokens: stats.rollingCacheUncachedTokens || 0,
    consecutiveKeepAlivePings: stats.consecutiveKeepAlivePings,
    keepAliveSkippedEpochMs,
    idleAutoCompactEnabled: effIdleCfg.enabled !== false,
    autoCompactContextRatio: Number(effIdleCfg.moderateRatio ?? effectiveConfig.hud?.autoCompactContextRatio) || 0.40,
    heavyCompactContextRatio: Number(effIdleCfg.heavyRatio) || 0.70,
    minKeepWarmTokens: Number(effectiveConfig.hud?.minKeepWarmTokens) || 30_000,
    maxKeepWarmPings: Number(effectiveConfig.hud?.maxKeepWarmPings) || 2,
    keepWarmPrompt: String(effectiveConfig.hud?.keepWarmPrompt || '[cache-keepalive] 仅回复 ok，不要调用任何工具。'),
    compactInstruction: String(effectiveConfig.hud?.compactInstruction || ''),
    autoCompactGraceSeconds: Number(effectiveConfig.hud?.autoCompactGraceSeconds) || 10,
    userTypingCooldownSeconds: Number(effectiveConfig.hud?.userTypingCooldownSeconds) || 30,
    earlyEvictionNotice,
    ...shared,
  };
}
