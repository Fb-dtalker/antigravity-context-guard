// Pure client formatters, telemetry event builder, keepalive overrides, and snapshot isolation.
// Valid ES module for Node unit tests; `bundler.mjs` strips `export` during IIFE assembly.

export function formatMMSS(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n) => (n < 10 ? '0' + n : String(n));
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

export function formatK(n) {
  const num = Number(n) || 0;
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(2)}B`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${Math.round(num / 1_000)}k`;
  return String(Math.round(num));
}

export function resolveSessionHitMetric(snap) {
  const isPostCompact = Boolean(snap?.isPostCompactEstimate);
  const raw = !isPostCompact && snap?.rollingCacheHitRate != null ? Number(snap.rollingCacheHitRate) : null;
  const pct = raw != null && Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw * 100))) : null;
  const turns = Math.max(0, Math.floor(Number(snap?.rollingCacheHitTurns) || 0));
  const cacheReadTokens = Math.max(0, Number(snap?.rollingCacheReadTokens) || 0);
  const uncachedTokens = Math.max(0, Number(snap?.rollingCacheUncachedTokens) || 0);
  return { pct, turns, cacheReadTokens, uncachedTokens, isPostCompact };
}

export function buildTelemetryEvent(event, extra = {}, { liveCid = '', snap = null } = {}) {
  const cap = Number(snap?.contextCapTokens) || 0;
  const fallbackPct = cap > 0 ? Math.round(((snap?.totalContextTokens || 0) / cap) * 100) : 0;
  const row = {
    ts: new Date().toISOString(),
    event,
    conversationId: extra.conversationId ?? (liveCid || snap?.conversationId || ''),
    title: extra.title ?? '',
    model: extra.model ?? snap?.model ?? '',
    profileId: extra.profileId ?? '',
    totalContextTokens: Number(extra.totalContextTokens ?? snap?.totalContextTokens ?? 0) || 0,
    contextPct: Number(extra.contextPct ?? fallbackPct) || 0,
    tier: extra.tier ?? '',
    reason: extra.reason ?? '',
    presetId: extra.presetId ?? '',
    focused: Boolean(extra.focused),
    epochKey: extra.epochKey ?? '',
  };
  if (event === 'set_background_keepalive' && typeof extra.enabled === 'boolean') row.enabled = extra.enabled;
  if (event === 'set_session_auto_mode') {
    const mode = normalizeAutoMode(extra.mode);
    if (mode) row.mode = mode;
    if (typeof extra.updateDefault === 'boolean') row.updateDefault = extra.updateDefault;
  }
  if (event === 'set_hud_language' && typeof extra.language === 'string') row.language = extra.language;
  if (extra.skipEpochMs !== undefined) row.skipEpochMs = Math.max(0, Math.floor(Number(extra.skipEpochMs) || 0));
  return row;
}

export function resolveEffectiveKeepAliveSkipped(snap, override = null, nowMs = Date.now()) {
  const lastMs = Number(snap?.lastPlannerAtMs) || 0;
  if (!snap?.hasData || lastMs <= 0) return false;
  if (override && override.conversationId === snap.conversationId && nowMs < (Number(override.expiresAt) || 0)) {
    const ovMs = Number(override.skipEpochMs) || 0;
    return ovMs > 0 && lastMs <= ovMs;
  }
  const snapSkipMs = Number(snap?.keepAliveSkippedEpochMs) || 0;
  return snapSkipMs > 0 && lastMs <= snapSkipMs;
}

export function reconcileKeepAliveOverrides(overrides, snap, nowMs = Date.now()) {
  if (!overrides || overrides.size === 0) return;
  for (const [cid, ov] of overrides) {
    if (!ov || nowMs >= (Number(ov.expiresAt) || 0)) {
      overrides.delete(cid);
      continue;
    }
    if (snap?.hasData && snap.conversationId === cid) {
      const snapSkip = Number(snap.keepAliveSkippedEpochMs) || 0;
      const lastMs = Number(snap.lastPlannerAtMs) || 0;
      const ovSkip = Number(ov.skipEpochMs) || 0;
      if (snapSkip === ovSkip || (ovSkip > 0 && lastMs > ovSkip)) overrides.delete(cid);
    }
  }
}

export function filterBgSummaryWithOverrides(bg, overrides, nowMs = Date.now()) {
  if (!bg?.items?.length || !overrides || overrides.size === 0) return bg;
  const kept = bg.items.filter((it) => {
    const ov = overrides.get(it.conversationId);
    if (!ov || nowMs >= (Number(ov.expiresAt) || 0)) return true;
    const skipMs = Number(ov.skipEpochMs) || 0;
    const lastMs = Number(it.lastPlannerAtMs) || 0;
    return !(it.tier === 'light' && !it.needsCompact && skipMs > 0 && (!lastMs || lastMs <= skipMs));
  });
  if (kept.length === bg.items.length) return bg;
  return {
    ...bg,
    monitoredCount: Math.max(0, (Number(bg.monitoredCount) || 0) - (bg.items.length - kept.length)),
    needsCompactCount: kept.filter((x) => x.needsCompact).length,
    keptAliveCount: kept.filter((x) => (x.pings || 0) > 0 || x.needsKeepAlive).length,
    items: kept,
  };
}

const AUTO_MODES = new Set(['on', 'bg', 'off']);

export function normalizeAutoMode(v) {
  return AUTO_MODES.has(v) ? v : null;
}

export function resolveEffectiveLastAutoMode(snap, localLastMode = null, override = null, nowMs = Date.now()) {
  if (override && nowMs < (Number(override.expiresAt) || 0) && AUTO_MODES.has(override.mode)) return override.mode;
  return normalizeAutoMode(snap?.lastAutoMode) || normalizeAutoMode(localLastMode) || 'on';
}

export function reconcileLastAutoModeOverride(override, snap, nowMs = Date.now()) {
  if (!override) return null;
  if (nowMs >= (Number(override.expiresAt) || 0) || normalizeAutoMode(snap?.lastAutoMode) === override.mode) return null;
  return override;
}

export function resolveSessionAutoMode({ cid = '', localMode = null, snapMode = null, legacyMode = null, lastMode = 'on', snapReady = false } = {}) {
  const fallback = normalizeAutoMode(lastMode) || 'on';
  if (!cid) return { mode: fallback, shouldPin: false, shouldAdopt: false };
  const loc = normalizeAutoMode(localMode);
  if (loc) return { mode: loc, shouldPin: false, shouldAdopt: false };
  const remote = normalizeAutoMode(snapMode);
  if (snapReady && remote) return { mode: remote, shouldPin: false, shouldAdopt: true };
  const leg = normalizeAutoMode(legacyMode);
  if (leg) return { mode: leg, shouldPin: Boolean(snapReady), shouldAdopt: false };
  return { mode: fallback, shouldPin: Boolean(snapReady), shouldAdopt: false };
}

export function getNextAutoMode(curMode = 'on', hasCid = true, lang = 'zh') {
  const cur = normalizeAutoMode(curMode) || 'on';
  if (lang === 'en') {
    const scope = hasCid ? 'Chat' : 'Default';
    if (cur === 'on') return { mode: 'bg', flash: `✓ ${scope}: +BG keep-alive` };
    if (cur === 'bg') return { mode: 'off', flash: `${scope}: paused` };
    return { mode: 'on', flash: `✓ ${scope}: FG keep-alive` };
  }
  const scope = hasCid ? '本会话' : '新会话默认';
  if (cur === 'on') return { mode: 'bg', flash: `✓ ${scope}含后台保活` };
  if (cur === 'bg') return { mode: 'off', flash: `${scope}已暂停` };
  return { mode: 'on', flash: `✓ ${scope}仅前台保活` };
}

export function resolveEffectiveSnapshot(snap, liveCid) {
  const curCid = String(liveCid || '').trim();
  if (!snap) return curCid ? { hasData: false, conversationId: curCid, isSyncing: true } : null;
  if (curCid === String(snap.conversationId || '').trim()) return snap;
  return {
    hasData: false,
    conversationId: curCid,
    isSyncing: Boolean(curCid),
    hudLanguage: snap.hudLanguage || 'auto',
    bgSummary: snap.bgSummary || null,
    statsSummary: snap.statsSummary || null,
    focusCompactPresets: Array.isArray(snap.focusCompactPresets) ? snap.focusCompactPresets : [],
    lastAutoMode: normalizeAutoMode(snap.lastAutoMode) || undefined,
    sessionAutoMode: null,
    backgroundKeepAliveEnabled: false,
  };
}
