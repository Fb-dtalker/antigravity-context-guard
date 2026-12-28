// Pure background conversation evaluation, detour target selection, and HUD summary projection.
import { DEFAULT_CONFIG } from './defaults.mjs';
import { evaluateIdleAction, isKeepAliveSkippedForEpoch } from './policy.mjs';

export function resolveModelProfilePure(modelName, config = DEFAULT_CONFIG) {
  const raw = String(modelName || '').toLowerCase();
  const profiles = Array.isArray(config?.modelProfiles) ? config.modelProfiles : DEFAULT_CONFIG.modelProfiles;
  for (const profile of profiles) {
    if (!profile?.match) continue;
    try {
      if (new RegExp(profile.match, 'i').test(raw)) return profile;
    } catch {}
  }
  return config?.fallbackProfile || DEFAULT_CONFIG.fallbackProfile;
}

export function isAgentApiModelUnsupported(modelName, unsupportedModels = null) {
  const norm = String(modelName || '').trim().toLowerCase();
  if (!norm) return true;
  if (unsupportedModels instanceof Set && unsupportedModels.has(norm)) return true;
  return /^gemini-helium-/i.test(norm);
}

const IGNORED_POLICY_REASONS = new Set([
  'already-expired',
  'below-min-keepwarm-tokens',
  'just-compacted',
  'keepalive-skipped-by-user',
]);

export function evaluateBackgroundConversation({
  conversation,
  stats,
  config,
  nowMs = Date.now(),
  fgVisibleIds = new Set(),
  fgHiddenIds = new Set(),
  autoPrefs = {},
  keepAliveSkips = {},
  unsupportedAgentApiModels = null,
}) {
  const cid = conversation?.id;
  if (!cid || fgVisibleIds.has(cid)) return null;
  if (!stats?.exists || stats.lastPlannerStepIndex < 0) return null;
  if (conversation?.parentConversationId || conversation?.archived) return null;
  if (conversation?.runState === 'RUN_STATE_RUNNING' || conversation?.runState === 'RUN_STATE_CANCELLING') return null;
  if (autoPrefs?.[cid] === false) return null;

  const profile = resolveModelProfilePure(stats.model, config);
  if (profile.autoEnabledByDefault === false && autoPrefs?.[cid] !== true) return null;

  const cap = Number(profile.contextCapTokens) || Number(config.hud?.defaultContextCapTokens) || 512_000;
  const idleSec = stats.lastPlannerAtMs ? Math.max(0, (nowMs - stats.lastPlannerAtMs) / 1000) : stats.idleSec;
  if (idleSec === null || idleSec === undefined) return null;

  const keepAliveSkipped = isKeepAliveSkippedForEpoch(keepAliveSkips?.[cid], stats.lastPlannerAtMs);
  const policy = evaluateIdleAction({
    totalContextTokens: stats.totalContextTokens,
    contextCapTokens: cap,
    idleSec,
    profile,
    config,
    consecutiveKeepAlivePings: stats.consecutiveKeepAlivePings,
    isPostCompactEstimate: Boolean(stats.isPostCompactEstimate),
    keepAliveSkipped,
  });
  if (IGNORED_POLICY_REASONS.has(policy.reason)) return null;

  const isMinimizedFg = fgHiddenIds.has(cid);
  const bgCfg = config.backgroundKeeper || {};
  const detourEnabled = config.idleAutoCompact?.backgroundDetourEnabled !== false;

  let action = 'monitor';
  let detourCompactEligible = false;
  let detourKeepAliveEligible = false;
  let needsRescueKeepAlive = false;

  const allowAgentApiKa = bgCfg.useAgentApiKeepAlive === true;
  if (policy.action === 'keepalive' && bgCfg.keepAliveUnder40 !== false) {
    if (allowAgentApiKa && !isAgentApiModelUnsupported(stats.model, unsupportedAgentApiModels)) {
      action = 'keepalive';
    } else if (detourEnabled && !isMinimizedFg) {
      action = 'detour-keepalive';
      detourKeepAliveEligible = true;
    }
  } else if (policy.action === 'compact') {
    if (detourEnabled && !isMinimizedFg) {
      action = 'detour-compact';
      detourCompactEligible = true;
    } else {
      action = 'alert-compact';
    }
    if (bgCfg.rescueHeavyWithOnePing === true && idleSec >= policy.actionAtSec && stats.consecutiveKeepAlivePings < 1) {
      needsRescueKeepAlive = true;
    }
  }

  return {
    conversationId: cid,
    title: String(conversation.title || cid.slice(0, 8)),
    model: stats.model,
    profileLabel: profile.label,
    tier: policy.tier,
    totalContextTokens: stats.totalContextTokens,
    contextCapTokens: cap,
    contextPct: Math.round(policy.ratio * 100),
    idleSec: Math.round(idleSec),
    remainingSec: Math.round(Math.max(0, policy.expirySec - idleSec)),
    compactTriggerSec: policy.compactTriggerSec,
    consecutiveKeepAlivePings: stats.consecutiveKeepAlivePings,
    maxKeepWarmPings: policy.maxKeepWarmPings,
    lastPlannerAtMs: Number(stats.lastPlannerAtMs) || 0,
    epochKey: `${cid}:${stats.lastPlannerAtMs || 0}`,
    action,
    detourCompactEligible,
    detourKeepAliveEligible,
    needsRescueKeepAlive,
    isMinimizedFg,
    needsCompact: policy.action === 'compact',
    needsDetourKeepAlive: detourKeepAliveEligible,
  };
}

export function selectDetourCompactTarget(
  evaluatedItems,
  { visibleSidebarIds = null, cooldownUntilByConv = null, nowMs = Date.now(), allowKeepAliveDetour = true } = {},
) {
  const hasSidebarFilter = visibleSidebarIds instanceof Set && visibleSidebarIds.size > 0;
  const candidates = (evaluatedItems || [])
    .filter((x) => {
      if (x.isMinimizedFg) return false;
      if (!(x.detourCompactEligible || (allowKeepAliveDetour && x.detourKeepAliveEligible))) return false;
      if (cooldownUntilByConv instanceof Map) {
        const until = cooldownUntilByConv.get(x.conversationId) || cooldownUntilByConv.get(x.epochKey) || 0;
        if (until > nowMs) return false;
      }
      return !hasSidebarFilter || visibleSidebarIds.has(x.conversationId);
    })
    .sort((a, b) =>
      Number(Boolean(b.detourCompactEligible)) - Number(Boolean(a.detourCompactEligible)) ||
      b.contextPct - a.contextPct ||
      a.remainingSec - b.remainingSec,
    );

  if (candidates.length === 0) return null;
  const top = candidates[0];
  const detourKind = top.detourCompactEligible ? 'compact' : 'keepalive';
  return {
    detourKind,
    conversationId: top.conversationId,
    title: top.title.slice(0, 32),
    model: top.model || '',
    totalContextTokens: top.totalContextTokens || 0,
    contextPct: top.contextPct,
    tier: top.tier,
    epochKey: top.epochKey,
    remainingSec: top.remainingSec,
    pingNumber: detourKind === 'keepalive' ? (top.consecutiveKeepAlivePings || 0) + 1 : 0,
    maxPings: top.maxKeepWarmPings || 2,
  };
}

export function buildBgSummary(
  evaluatedItems,
  { allVisibleSidebarIds = null, cooldownUntilByConv = null, nowMs = Date.now() } = {},
) {
  const hasSidebarSet = allVisibleSidebarIds instanceof Set && allVisibleSidebarIds.size > 0;
  const items = (evaluatedItems || []).filter((x) => !x.isMinimizedFg);
  const needsCompactItems = items.filter((x) => x.needsCompact);
  const keptAliveItems = items.filter((x) => x.consecutiveKeepAlivePings > 0 || x.detourKeepAliveEligible);

  const projected = [...items]
    .sort((a, b) =>
      Number(b.needsCompact) - Number(a.needsCompact) ||
      Number(Boolean(b.detourKeepAliveEligible)) - Number(Boolean(a.detourKeepAliveEligible)) ||
      b.contextPct - a.contextPct ||
      a.remainingSec - b.remainingSec,
    )
    .slice(0, 6)
    .map((x) => {
      const inSidebar = !hasSidebarSet || allVisibleSidebarIds.has(x.conversationId);
      const cdUntil = cooldownUntilByConv instanceof Map
        ? Math.max(cooldownUntilByConv.get(x.conversationId) || 0, cooldownUntilByConv.get(x.epochKey) || 0)
        : 0;
      const inCooldown = cdUntil > nowMs;
      const detourEligible = Boolean(x.detourCompactEligible || x.detourKeepAliveEligible);
      const detourState = !detourEligible ? 'disabled' : (inCooldown ? 'cooldown' : (inSidebar ? 'ready' : 'not-in-sidebar'));
      return {
        conversationId: x.conversationId,
        title: x.title.slice(0, 32),
        contextPct: x.contextPct,
        remainingSec: x.remainingSec,
        tier: x.tier,
        lastPlannerAtMs: Number(x.lastPlannerAtMs) || 0,
        pings: x.consecutiveKeepAlivePings,
        maxPings: x.maxKeepWarmPings,
        needsCompact: x.needsCompact,
        needsDetourKeepAlive: Boolean(x.detourKeepAliveEligible),
        detourCompactEligible: Boolean(x.detourCompactEligible) && inSidebar && !inCooldown,
        detourKeepAliveEligible: Boolean(x.detourKeepAliveEligible) && inSidebar && !inCooldown,
        detourState,
      };
    });

  return {
    monitoredCount: items.length,
    needsCompactCount: needsCompactItems.length,
    keptAliveCount: keptAliveItems.length,
    items: projected,
  };
}
