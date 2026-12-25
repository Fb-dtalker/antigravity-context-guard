/**
 * Unified 3-Tier Idle Cache & Auto-Compaction Policy Engine (v2.0.0)
 *
 * Single source of truth shared by:
 *   - Composer foreground HUD (`hud-client.js` receives policy fields from `main.mjs`)
 *   - Background / minimized multi-session keeper (`lib/bg-keeper.mjs`)
 *   - Hooks & unit tests (`lib/hooks-core.mjs`, `tests/context-guard.test.mjs`)
 *
 * Three tiers based on two core conditions ("没在立刻跟进" + "ctx ≥ 40% 下次冷起太贵"):
 *   1. Heavy   (ctx >= 70%): auto bare `/compact` after short idle (default 5m; 2m30s on short-TTL models)
 *   2. Moderate (40% <= ctx < 70%): auto bare `/compact` after moderate idle (default 10m; 3m30s on short-TTL)
 *   3. Light   (30k <= ctx < 40%): keep full verbatim context; silently keep-alive up to 2 times near TTL
 */

export function resolveTierCompactIdleSec(profile, config, tier) {
  const idleCfg = config?.idleAutoCompact || {};
  const expirySec = Math.max(180, Number(profile?.expirySec) || 1560);
  const actionAtSec = Math.max(120, Number(profile?.actionAtSec || profile?.warnAtSec) || Math.round(expirySec * 0.78));

  const rawHeavy = Number(profile?.compactIdleHeavySec ?? idleCfg.heavyIdleSec) || 300;
  const rawMod = Number(profile?.compactIdleModerateSec ?? idleCfg.moderateIdleSec) || 600;

  // Always fire well BEFORE the cache expiry cliff so compaction gets a warm 98%+ hit
  const safeCap = Math.max(90, Math.min(actionAtSec, Math.round(expirySec * 0.75)));
  if (tier === 'heavy') {
    return Math.min(rawHeavy, safeCap);
  }
  return Math.min(rawMod, safeCap);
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
  const compactTriggerSec =
    tier === 'light' ? null : resolveTierCompactIdleSec(profile, config, tier);

  const base = {
    tier,
    ratio,
    expirySec,
    actionAtSec,
    compactTriggerSec,
    moderateRatio,
    heavyRatio,
    maxKeepWarmPings,
  };

  if (idleSec === null || idleSec === undefined || !Number.isFinite(Number(idleSec))) {
    return { ...base, action: 'none', reason: 'no-idle-time' };
  }
  const idle = Math.max(0, Number(idleSec));

  // Never fire auto actions on already-expired sessions (prevents surprise cold refills)
  if (idle >= expirySec) {
    return { ...base, action: 'none', reason: 'already-expired' };
  }

  // Just compacted -> wait for real new conversation turns before evaluating again
  if (isPostCompactEstimate) {
    return { ...base, action: 'none', reason: 'just-compacted' };
  }

  // Tier 1 & 2: Heavy (>=70%) or Moderate (40~70%) -> Auto bare `/compact` once user isn't actively following up
  if (compactEnabled && tier !== 'light') {
    if (idle >= compactTriggerSec) {
      return {
        ...base,
        action: 'compact',
        reason: tier === 'heavy' ? 'heavy-ctx-user-idle' : 'moderate-ctx-user-idle',
        nextActionInSec: 0,
      };
    }
    return {
      ...base,
      action: 'none',
      reason: 'waiting-idle-compact',
      nextActionInSec: Math.max(0, Math.ceil(compactTriggerSec - idle)),
    };
  }

  // Tier 3: Light (<40%) -> Keep full detail, silently keep-alive up to 2 times near TTL
  if (total < minKeepWarmTokens) {
    return { ...base, action: 'none', reason: 'below-min-keepwarm-tokens' };
  }

  if (keepAliveSkipped) {
    return { ...base, action: 'none', reason: 'keepalive-skipped-by-user' };
  }

  if (idle >= actionAtSec) {
    if (consecutiveKeepAlivePings < maxKeepWarmPings) {
      return {
        ...base,
        action: 'keepalive',
        reason: 'light-ctx-keepwarm',
        pingNumber: consecutiveKeepAlivePings + 1,
        nextActionInSec: 0,
      };
    }
    return { ...base, action: 'none', reason: 'max-keepwarm-pings-reached' };
  }

  return {
    ...base,
    action: 'none',
    reason: 'within-warm-window',
    nextActionInSec: Math.max(0, Math.ceil(actionAtSec - idle)),
  };
}
