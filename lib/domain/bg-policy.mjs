// Pure background policy. Visible or unsafe mounted views are excluded by the daemon.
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

const IGNORED_POLICY_REASONS = new Set([
  'already-expired',
  'below-min-keepwarm-tokens',
  'just-compacted',
  'keepalive-skipped-by-user',
]);

export function evaluateBackgroundConversation({
  conversation, stats, config, nowMs = Date.now(), fgVisibleIds = new Set(),
  autoPrefs = {}, bgKeepAlivePrefs = {}, keepAliveSkips = {},
}) {
  const cid = conversation?.id;
  if (!cid || fgVisibleIds.has(cid) || config.enabled === false || config.hud?.enabled === false) return null;
  if (config.backgroundKeeper?.enabled === false || autoPrefs?.[cid] === false) return null;
  if (!stats?.exists || !Number.isInteger(stats.lastPlannerStepIndex) || stats.lastPlannerStepIndex < 0) return null;
  if (!stats.model?.trim() || !stats.lastPlannerAtMs || stats.lastUserStepIndex > stats.lastPlannerStepIndex) return null;
  if (conversation.parentConversationId || conversation.archived) return null;
  if (['RUN_STATE_RUNNING', 'RUN_STATE_CANCELLING'].includes(conversation.runState)) return null;

  const profile = resolveModelProfilePure(stats.model, config);
  if (profile.autoEnabledByDefault === false && autoPrefs?.[cid] !== true) return null;

  const cap = Number(profile.contextCapTokens) || Number(config.hud?.defaultContextCapTokens) || 512_000;
  const idleSec = Math.max(0, (nowMs - stats.lastPlannerAtMs) / 1000);
  const keepAliveSkipped = isKeepAliveSkippedForEpoch(keepAliveSkips?.[cid], stats.lastPlannerAtMs);
  const policy = evaluateIdleAction({
    totalContextTokens: stats.totalContextTokens, contextCapTokens: cap, idleSec, profile, config,
    consecutiveKeepAlivePings: stats.consecutiveKeepAlivePings,
    isPostCompactEstimate: Boolean(stats.isPostCompactEstimate), keepAliveSkipped,
  });
  if (IGNORED_POLICY_REASONS.has(policy.reason)) return null;

  // The shared foreground policy can fall through to keepalive if compaction is disabled.
  // Enforce the 40% boundary before rounding and ignore legacy transport/rescue flags.
  let action = 'monitor';
  if (policy.action === 'compact' && policy.ratio >= 0.40) action = 'compact';
  const sessionBgKa = bgKeepAlivePrefs?.[cid];
  const bgKaAllowed = sessionBgKa === true || (sessionBgKa !== false && config.backgroundKeeper?.keepAliveUnder40 === true);
  if (policy.action === 'keepalive' && policy.ratio < 0.40 && bgKaAllowed) {
    action = 'keepalive';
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
    lastPlannerAtMs: stats.lastPlannerAtMs,
    lastPlannerStepIndex: stats.lastPlannerStepIndex,
    epochKey: `${cid}:${stats.lastPlannerStepIndex}:${stats.lastPlannerAtMs}`,
    action,
    needsCompact: action === 'compact',
    needsKeepAlive: action === 'keepalive',
  };
}

export function compareBackgroundPriority(a, b) {
  return Number(b.needsCompact) - Number(a.needsCompact) ||
    Number(b.needsKeepAlive) - Number(a.needsKeepAlive) ||
    b.contextPct - a.contextPct || a.remainingSec - b.remainingSec;
}

export function buildBgSummary(items = [], states = new Map()) {
  return {
    monitoredCount: items.length,
    needsCompactCount: items.filter((x) => x.needsCompact).length,
    keptAliveCount: items.filter((x) => x.consecutiveKeepAlivePings > 0 || x.needsKeepAlive).length,
    items: [...items].sort(compareBackgroundPriority).slice(0, 6).map((x) => {
      const state = states.get(x.epochKey);
      return {
        conversationId: x.conversationId,
        title: x.title.slice(0, 32),
        contextPct: x.contextPct,
        remainingSec: x.remainingSec,
        tier: x.tier,
        lastPlannerAtMs: x.lastPlannerAtMs,
        pings: x.consecutiveKeepAlivePings,
        maxPings: x.maxKeepWarmPings,
        needsCompact: x.needsCompact,
        needsKeepAlive: x.needsKeepAlive,
        nativeState: state?.status || (x.action === 'monitor' ? 'monitor' : 'ready'),
        nativeReason: state?.reason || '',
      };
    }),
  };
}
