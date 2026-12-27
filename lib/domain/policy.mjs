// Pure 3-tier idle cache & auto-compaction policy engine.

export function resolveTierCompactIdleSec(profile, config, tier) {
  const idleCfg = config?.idleAutoCompact || {};
  const expirySec = Math.max(180, Number(profile?.expirySec) || 1560);
  const actionAtSec = Math.max(120, Number(profile?.actionAtSec || profile?.warnAtSec) || Math.round(expirySec * 0.78));

  const rawHeavy = Number(profile?.compactIdleHeavySec ?? idleCfg.heavyIdleSec) || 300;
  const rawMod = Number(profile?.compactIdleModerateSec ?? idleCfg.moderateIdleSec) || 600;
  const safeCap = Math.max(90, Math.min(actionAtSec, Math.round(expirySec * 0.75)));
  return Math.min(tier === 'heavy' ? rawHeavy : rawMod, safeCap);
}

export function isKeepAliveSkippedForEpoch(skipEpochMs, lastPlannerAtMs) {
  const skip = Number(skipEpochMs) || 0;
  const last = Number(lastPlannerAtMs) || 0;
  return skip > 0 && last > 0 && last <= skip;
}

export function evaluateIdleAction({
  totalContextTokens = 0,
  contextCapTokens = 512_000,
  idleSec = null,
  profile = {},
  config = {},
  consecutiveKeepAlivePings = 0,
  isPostCompactEstimate = false,
  keepAliveSkipped = false,
}) {
  const cap = Number(contextCapTokens) || Number(profile?.contextCapTokens) || 512_000;
  const total = Math.max(0, Number(totalContextTokens) || 0);
  const ratio = cap > 0 ? total / cap : 0;

  const expirySec = Math.max(180, Number(profile?.expirySec) || 1560);
  const actionAtSec = Math.max(120, Number(profile?.actionAtSec || profile?.warnAtSec) || Math.round(expirySec * 0.78));

  const idleCfg = config?.idleAutoCompact || {};
  const hudCfg = config?.hud || {};
  const compactEnabled = idleCfg.enabled !== false;
  const moderateRatio = Number(idleCfg.moderateRatio ?? hudCfg.autoCompactContextRatio) || 0.40;
  const heavyRatio = Math.max(moderateRatio + 0.05, Number(idleCfg.heavyRatio) || 0.70);
  const minKeepWarmTokens = Number(hudCfg.minKeepWarmTokens) || 30_000;
  const maxKeepWarmPings = Number(hudCfg.maxKeepWarmPings) || 2;

  const tier = ratio >= heavyRatio ? 'heavy' : (ratio >= moderateRatio ? 'moderate' : 'light');
  const compactTriggerSec = tier === 'light' ? null : resolveTierCompactIdleSec(profile, config, tier);
  const base = { tier, ratio, expirySec, actionAtSec, compactTriggerSec, moderateRatio, heavyRatio, maxKeepWarmPings };

  if (idleSec === null || idleSec === undefined || !Number.isFinite(Number(idleSec))) {
    return { ...base, action: 'none', reason: 'no-idle-time' };
  }
  const idle = Math.max(0, Number(idleSec));
  if (idle >= expirySec) return { ...base, action: 'none', reason: 'already-expired' };
  if (isPostCompactEstimate) return { ...base, action: 'none', reason: 'just-compacted' };

  if (compactEnabled && tier !== 'light') {
    if (idle >= compactTriggerSec) {
      return { ...base, action: 'compact', reason: tier === 'heavy' ? 'heavy-ctx-user-idle' : 'moderate-ctx-user-idle', nextActionInSec: 0 };
    }
    return { ...base, action: 'none', reason: 'waiting-idle-compact', nextActionInSec: Math.max(0, Math.ceil(compactTriggerSec - idle)) };
  }

  if (total < minKeepWarmTokens) return { ...base, action: 'none', reason: 'below-min-keepwarm-tokens' };
  if (keepAliveSkipped) return { ...base, action: 'none', reason: 'keepalive-skipped-by-user' };

  if (idle >= actionAtSec) {
    if (consecutiveKeepAlivePings < maxKeepWarmPings) {
      return { ...base, action: 'keepalive', reason: 'light-ctx-keepwarm', pingNumber: consecutiveKeepAlivePings + 1, nextActionInSec: 0 };
    }
    return { ...base, action: 'none', reason: 'max-keepwarm-pings-reached' };
  }
  return { ...base, action: 'none', reason: 'within-warm-window', nextActionInSec: Math.max(0, Math.ceil(actionAtSec - idle)) };
}
