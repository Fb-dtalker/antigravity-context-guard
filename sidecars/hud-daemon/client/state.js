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
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${Math.round(num / 1_000)}k`;
  return String(Math.round(num));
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

export function resolveEffectiveBgKeepAlive(snap, override = null, nowMs = Date.now()) {
  if (override && nowMs < (Number(override.expiresAt) || 0)) return Boolean(override.enabled);
  return snap?.backgroundKeepAliveEnabled === true;
}

export function reconcileBgKeepAliveOverride(override, snap, nowMs = Date.now()) {
  if (!override) return null;
  if (nowMs >= (Number(override.expiresAt) || 0) || snap?.backgroundKeepAliveEnabled === Boolean(override.enabled)) return null;
  return override;
}

export function resolveAutoMode({ hasData = true, autoOn = true, bgKeepAlive = false } = {}) {
  if (!hasData) return bgKeepAlive ? 'bg' : 'idle';
  if (!autoOn) return 'off';
  return bgKeepAlive ? 'bg' : 'on';
}

export function getNextAutoTransition({ hasCid = true, autoOn = true, bgKeepAlive = false } = {}) {
  if (!hasCid) {
    const nextBg = !bgKeepAlive;
    return { nextAutoOn: null, nextBgKeepAlive: nextBg, mode: nextBg ? 'bg' : 'idle', flash: nextBg ? '✓ 已开启非激活会话保活 (AUTOB)' : '✓ 已关闭非激活会话保活' };
  }
  if (autoOn && !bgKeepAlive) return { nextAutoOn: true, nextBgKeepAlive: true, mode: 'bg', flash: '✓ 已开启非激活会话保活 (AUTOB)' };
  if (autoOn && bgKeepAlive) return { nextAutoOn: false, nextBgKeepAlive: false, mode: 'off', flash: '已暂停自动守护' };
  return { nextAutoOn: true, nextBgKeepAlive: false, mode: 'on', flash: '✓ AUTO ON（仅前台保活）' };
}

export function resolveEffectiveSnapshot(snap, liveCid) {
  const curCid = String(liveCid || '').trim();
  if (!snap) return curCid ? { hasData: false, conversationId: curCid, isSyncing: true } : null;
  if (curCid === String(snap.conversationId || '').trim()) return snap;
  return {
    hasData: false,
    conversationId: curCid,
    isSyncing: Boolean(curCid),
    bgSummary: snap.bgSummary || null,
    statsSummary: snap.statsSummary || null,
    focusCompactPresets: Array.isArray(snap.focusCompactPresets) ? snap.focusCompactPresets : [],
    backgroundKeepAliveEnabled: snap.backgroundKeepAliveEnabled === true,
  };
}
