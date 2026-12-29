// Lifecycle hook handler (Stop) and pure idle policy delegate.
import { appendJsonlCapped } from '../core/fs-store.mjs';
import { evaluateIdleAction } from '../domain/policy.mjs';
import { analyzeTranscript } from '../domain/transcript.mjs';
import { loadConfig, getPluginDataDir, getTelemetryPath } from '../infra/config.mjs';
import { evaluateAndRecordAdaptiveTtl } from './adaptive-ttl.mjs';

export function decideIdlePolicyAction({
  totalContextTokens,
  contextCapTokens,
  idleSec,
  actionAtSec,
  expirySec,
  autoCompactContextRatio = 0.40,
  minKeepWarmTokens = 30_000,
  consecutiveKeepAlivePings = 0,
  maxKeepWarmPings = 2,
  compactIdleModerateSec,
  compactIdleHeavySec,
}) {
  return evaluateIdleAction({
    totalContextTokens,
    contextCapTokens,
    idleSec,
    consecutiveKeepAlivePings,
    profile: {
      contextCapTokens,
      actionAtSec,
      expirySec,
      compactIdleModerateSec: compactIdleModerateSec ?? actionAtSec,
      compactIdleHeavySec: compactIdleHeavySec ?? actionAtSec,
    },
    config: {
      idleAutoCompact: {
        enabled: true,
        moderateRatio: autoCompactContextRatio,
        heavyRatio: Math.max(0.70, autoCompactContextRatio + 0.05),
      },
      hud: { minKeepWarmTokens, maxKeepWarmPings },
    },
  });
}

export function handleStop(payload, { nowMs = Date.now(), dataDir = getPluginDataDir() } = {}) {
  const config = loadConfig(dataDir);
  if (config.enabled === false) return {};
  const stats = analyzeTranscript(payload?.transcriptPath || '', { nowMs });
  if (!stats.exists) return {};

  if (payload?.conversationId) {
    evaluateAndRecordAdaptiveTtl({ conversationId: String(payload.conversationId), stats, config, dataDir, nowMs });
  }
  appendJsonlCapped(getTelemetryPath(dataDir), {
    ts: new Date(nowMs).toISOString(),
    conversationId: payload?.conversationId || '',
    model: stats.model || payload?.modelName || '',
    terminationReason: payload?.terminationReason || '',
    totalContextTokens: stats.totalContextTokens,
    isPostCompactEstimate: stats.isPostCompactEstimate,
    checkpointUsage: stats.checkpointUsage,
    turnInvocations: stats.turnInvocations,
    turnNetTokens: stats.turnNetTokens,
    turnWorkNetTokens: stats.turnWorkNetTokens,
    turnColdRefillTokens: stats.turnColdRefillTokens,
    turnUncachedInput: stats.turnUncachedInput,
    turnCacheReadTokens: stats.isPostCompactEstimate ? null : stats.turnCacheReadTokens,
    consecutiveKeepAlivePings: stats.consecutiveKeepAlivePings,
    rollingCacheHitRate: stats.rollingCacheHitRate === null ? null : Number(stats.rollingCacheHitRate.toFixed(4)),
  });
  return {};
}
