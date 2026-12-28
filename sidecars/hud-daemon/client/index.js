// Thin HUD lifecycle controller: coordinates state, view, panels, auto-runner, and public API.

let destroyed = false, latestSnap = null, latestVm = null, lastRenderedCid = '';
let lastSnapshotReceivedAt = 0, lastUserTypingAt = 0, lastGlobalActivityAt = Date.now();
let statusFlashText = '', statusFlashUntil = 0, navRenderTimer = 0, navFollowTimer = 0;

const pendingEvents = [];
const keepAliveOverrides = new Map();
let lastAutoModeOverride = null;

function emitTelemetry(event, extra = {}) {
  pendingEvents.push(buildTelemetryEvent(event, extra, { liveCid: getConversationId(), snap: getEffectiveSnap() }));
  if (pendingEvents.length > 50) pendingEvents.shift();
}

function resolveCurrentAutoMode(snap = getEffectiveSnap(), liveCid = getConversationId(), nowMs = Date.now()) {
  const cid = String(liveCid || '').trim();
  const lastMode = resolveEffectiveLastAutoMode(snap, readLastAutoMode(), lastAutoModeOverride, nowMs);
  const snapReady = Boolean(cid && snap && !snap.isSyncing && snap.conversationId === cid);
  return resolveSessionAutoMode({
    cid, localMode: readSessionAutoMode(cid), snapMode: snapReady ? snap.sessionAutoMode : null,
    legacyMode: readLegacyAutoMode(cid), lastMode, snapReady,
  });
}

const getEffectiveSnap = () => resolveEffectiveSnapshot(latestSnap, getConversationId());
const getEffectiveBg = (snap = getEffectiveSnap(), nowMs = Date.now()) => filterBgSummaryWithOverrides(snap?.bgSummary, keepAliveOverrides, nowMs);

function flashStatus(text, ms = 4200) {
  statusFlashText = text; statusFlashUntil = Date.now() + ms; render();
}

function setKeepAliveSkip(cid, skipEpochMs, flashText, flashMs = 3200) {
  keepAliveOverrides.set(cid, { conversationId: cid, skipEpochMs, expiresAt: Date.now() + 8000 });
  emitTelemetry('set_keepalive_skip', { conversationId: cid, skipEpochMs });
  if (skipEpochMs > 0 && cid === getConversationId()) autoRunner.clearGrace();
  flashStatus(flashText, flashMs);
}

function scheduleNavRender(ms = 90) {
  if (destroyed) return;
  if (!navRenderTimer) navRenderTimer = win.setTimeout(() => { navRenderTimer = 0; if (!destroyed) render(); }, ms);
  if (!navFollowTimer) navFollowTimer = win.setTimeout(() => { navFollowTimer = 0; if (!destroyed) render(); }, 260);
}

async function runManualCompact({ instruction = '', presetId = 'bare', focused = false } = {}) {
  if (autoRunner.isBusy()) return;
  panels.closeAll();
  if (!getConversationId()) { flashStatus('新会话暂无上下文可压缩', 3000); return; }
  autoRunner.setBusy(true);
  try {
    const res = await submitCompactCommand({ requireEmpty: true, instruction });
    if (res.ok) {
      emitTelemetry(focused ? 'focus_compact' : 'manual_compact', { presetId, focused });
      const msg = res.promotedFromQueue
        ? (focused ? '✓ 已立即发送聚焦 /compact' : '✓ 已立即 /compact（跳过排队）')
        : (focused ? '✓ 已发送聚焦 /compact' : '✓ 已发送 /compact');
      flashStatus(msg);
    } else {
      flashStatus(formatCompactSkipReason(res.reason));
    }
  } finally {
    autoRunner.setBusy(false);
  }
}

const popover = createPopoverController({ isBlocked: () => destroyed || panels.isAnyOpen() });

const autoRunner = createAutoRunner({
  onBanner: (text) => view.showBanner(text),
  onClearBanner: () => view.clearBanner(),
  onEmit: emitTelemetry,
  onFlash: flashStatus,
  getTypingTs: () => lastUserTypingAt,
});

const panels = createPanelController({
  getRefs: () => view.refs,
  popover,
  getSnap: getEffectiveSnap,
  getBg: getEffectiveBg,
  onEmit: emitTelemetry,
  onFlash: flashStatus,
  onManualCompact: runManualCompact,
  onSkipKeepAlive: setKeepAliveSkip,
});

const view = createHudView({
  popover,
  getSnap: getEffectiveSnap,
  getVm: () => latestVm,
  getBg: () => getEffectiveBg(),
  getAutoMode: (snap) => resolveCurrentAutoMode(snap).mode,
  actions: {
    onDismissToast: () => panels.dismissToast(),
    onTogglePanel: (name, opts) => panels.toggle(name, opts),
    onToggleKeepAlive: () => {
      const snap = getEffectiveSnap();
      const cid = String(snap?.conversationId || '').trim();
      const lastMs = Math.floor(Number(snap?.lastPlannerAtMs) || 0);
      if (!cid || lastMs <= 0) return;
      const nextSkip = resolveEffectiveKeepAliveSkipped(snap, keepAliveOverrides.get(cid), Date.now()) ? 0 : lastMs;
      setKeepAliveSkip(cid, nextSkip, nextSkip > 0 ? '✓ 本轮不再续费' : '✓ 已恢复保活');
    },
    onCancelGrace: () => { autoRunner.cancelActiveGrace('user-click'); flashStatus('已取消本次自动动作'); },
    onClickCompact: () => {
      const instr = getEffectiveSnap()?.compactInstruction || '';
      runManualCompact({ instruction: instr, presetId: instr ? 'config-default' : 'bare', focused: Boolean(instr) });
    },
    onToggleAuto: () => {
      const cid = getConversationId();
      const snap = getEffectiveSnap();
      const curMode = resolveCurrentAutoMode(snap, cid).mode;
      const next = getNextAutoMode(curMode, Boolean(cid));
      writeLastAutoMode(next.mode);
      lastAutoModeOverride = { mode: next.mode, expiresAt: Date.now() + 8000 };
      if (cid) {
        writeSessionAutoMode(cid, next.mode);
        if (next.mode === 'off') autoRunner.clearGrace();
      }
      emitTelemetry('set_session_auto_mode', { conversationId: cid, mode: next.mode, updateDefault: true });
      flashStatus(next.flash, 2800);
    },
  },
});

function render() {
  if (destroyed) return;
  const liveCid = getConversationId();
  if (!view.ensureMounted()) { popover.hide(); panels.closeAll(); autoRunner.clearGrace(); lastRenderedCid = liveCid; return; }
  const nowMs = Date.now();
  const streaming = isSessionStreaming();
  if (liveCid !== lastRenderedCid) {
    autoRunner.clearGrace(); panels.closeAll(); popover.hide();
    statusFlashText = ''; statusFlashUntil = 0; lastRenderedCid = liveCid;
  }

  const snap = resolveEffectiveSnapshot(latestSnap, liveCid);
  const autoRes = resolveCurrentAutoMode(snap, liveCid, nowMs);
  if (liveCid && (autoRes.shouldPin || autoRes.shouldAdopt)) writeSessionAutoMode(liveCid, autoRes.mode);
  if (!lastAutoModeOverride && normalizeAutoMode(snap?.lastAutoMode)) writeLastAutoMode(snap.lastAutoMode);
  const autoMode = autoRes.mode;
  const autoOn = autoMode !== 'off';
  const keepAliveSkipped = resolveEffectiveKeepAliveSkipped(snap, keepAliveOverrides.get(snap?.conversationId), nowMs);
  panels.syncBgAndToast(snap, nowMs);

  const vm = computeHudViewModel(snap, { nowMs, lastSnapshotReceivedAt, streaming, autoOn, version: HUD_VERSION, keepAliveSkipped });
  latestVm = vm;
  view.applyViewModel({ snap, vm, autoMode, flashText: statusFlashUntil > nowMs ? statusFlashText : '' });
  popover.refresh();
  autoRunner.tick({ snap, vm, nowMs, streaming, autoOn });
}

function onGlobalActivity(e) {
  if (e?.key === 'Escape') { popover.hide(); panels.closeAll(); }
  if (!isTrustedUserEvent(e)) return;
  lastGlobalActivityAt = Date.now();
}

function onKeyActivity(e) {
  onGlobalActivity(e);
  if (!isTrustedUserEvent(e)) return;
  if (e?.ctrlKey || e?.metaKey || e?.altKey || (e?.key === 'Enter' && !e?.shiftKey)) scheduleNavRender();
  const t = e?.target;
  if (t && view.refs.cmpWrapEl?.contains?.(t)) return;
  if (t && t.closest?.(BOX_SEL) && !inSide(t)) {
    lastUserTypingAt = Date.now();
    if (autoRunner.cancelActiveGrace('typing')) render();
  }
}

function onDocClick(e) {
  const t = e?.target;
  if (isTrustedUserEvent(e)) {
    lastGlobalActivityAt = Date.now();
    if (!view.getHost()?.contains?.(t)) scheduleNavRender();
  }
  panels.handleOutsideClick(t);
}

const onPopState = () => { if (!destroyed) render(); };
const onWinFocus = () => { lastGlobalActivityAt = Date.now(); if (!destroyed) render(); };
const onVisChange = () => { if (!destroyed) render(); };
const onBlur = () => autoRunner.clearGrace();
const DOC_EVENTS = [
  ['keydown', onKeyActivity, true],
  ['input', onKeyActivity, true],
  ['pointerdown', onGlobalActivity, true],
  ['wheel', onGlobalActivity, { capture: true, passive: true }],
  ['click', onDocClick, true],
  ['visibilitychange', onVisChange, false],
];
for (const [ev, fn, opt] of DOC_EVENTS) doc.addEventListener(ev, fn, opt);
safe(() => { win.addEventListener?.('popstate', onPopState); win.addEventListener?.('focus', onWinFocus); win.addEventListener?.('blur', onBlur); });

const tickTimer = win.setInterval(() => { if (!destroyed && !doc.hidden) render(); }, 1000);

const api = {
  version: HUD_VERSION,
  getConversationId,
  getPageState() {
    const cid = getConversationId();
    const ed = findMainEditor();
    const pinnedMode = cid ? readSessionAutoMode(cid) : null;
    return {
      conversationId: cid, hidden: Boolean(doc.hidden), streaming: isSessionStreaming(),
      editorEmpty: ed ? editorText(ed).length === 0 : false,
      globalIdleSec: Math.round(Math.max(0, (Date.now() - lastGlobalActivityAt) / 1000)),
      focused: pageHasFocus(),
      safeForBackground: !autoRunner.isBusy() && safeForBackground(cid, ed),
      visibleConversationIds: getVisibleConversationIds(),
      sidebarConversationIds: getVisibleSidebarConversationIds(),
      autoEnabled: pinnedMode ? pinnedMode !== 'off' : undefined,
      bgKeepAliveEnabled: pinnedMode ? pinnedMode === 'bg' : undefined,
    };
  },
  drainEvents: () => pendingEvents.splice(0, pendingEvents.length),
  update(snapshot) {
    const inc = snapshot || null;
    const live = getConversationId();
    const nowMs = Date.now();
    reconcileKeepAliveOverrides(keepAliveOverrides, inc, nowMs);
    lastAutoModeOverride = reconcileLastAutoModeOverride(lastAutoModeOverride, inc, nowMs);
    latestSnap = (inc && String(inc.conversationId || '').trim() !== live) ? resolveEffectiveSnapshot(inc, live) : inc;
    lastSnapshotReceivedAt = nowMs;
    render();
    if (panels.isStatsOpen()) panels.renderStatsNow();
  },
  destroy() {
    if (destroyed) return;
    destroyed = true;
    win.clearInterval(tickTimer);
    if (navRenderTimer) { win.clearTimeout(navRenderTimer); navRenderTimer = 0; }
    if (navFollowTimer) { win.clearTimeout(navFollowTimer); navFollowTimer = 0; }
    popover.destroy();
    for (const [ev, fn, opt] of DOC_EVENTS) doc.removeEventListener(ev, fn, typeof opt === 'object' ? true : opt);
    safe(() => { win.removeEventListener?.('popstate', onPopState); win.removeEventListener?.('focus', onWinFocus); win.removeEventListener?.('blur', onBlur); });
    view.destroy();
    if (G.__agCtxGuardHud === api) delete G.__agCtxGuardHud;
  },
};

G.__agCtxGuardVersion = HUD_VERSION;
G.__agCtxGuardHud = api;
view.ensureMounted();
render();
