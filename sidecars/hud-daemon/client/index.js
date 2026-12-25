// HUD main controller: mounts bar, coordinates unified popup state, auto-runner, and real-user listeners.

let destroyed = false, hostEl = null, styleEl = null, latestSnap = null, latestVm = null;
let lastRenderedCid = '', lastSnapshotReceivedAt = 0, lastUserTypingAt = 0, lastGlobalActivityAt = Date.now();
let statusFlashText = '', statusFlashUntil = 0, openPanel = null, statsPanelAlign = 'left';
let activeToastKey = '', activeToastUntil = 0, navRenderTimer = 0, navFollowTimer = 0;
const pendingEvents = [];
const keepAliveOverrides = new Map();
const dismissedNoticeKeys = loadDismissedNoticeKeys();
const markNoticeDismissed = (key) => { if (!key) return; dismissedNoticeKeys.add(key); persistDismissedNoticeKeys(dismissedNoticeKeys); };

function emitTelemetry(event, extra = {}) {
  pendingEvents.push(buildTelemetryEvent(event, extra, { liveCid: getConversationId(), snap: getEffectiveSnap() }));
  if (pendingEvents.length > 50) pendingEvents.shift();
}

function isAutoEnabled(snap) {
  return readAutoPref(snap?.conversationId ?? getConversationId(), snap?.profile?.autoEnabledByDefault !== false);
}

const popover = createPopoverController({ isBlocked: () => destroyed || openPanel !== null });

let fillEl, notchEl, ctxTxtEl, ttlEl, calTagEl, hitEl, keepAliveBtn;
let bannerEl, bannerTxtEl, bgWrapEl, bgBadgeEl, bgMenuEl;
let statsBtn, statsPanelEl, cmpWrapEl, compactBtn, cmpMenuEl, toastEl, toastTxtEl, autoBtn;

const autoRunner = createAutoRunner({
  onBanner: (text) => { if (bannerEl && bannerTxtEl) { bannerEl.hidden = false; bannerTxtEl.textContent = text; } },
  onClearBanner: () => { if (bannerEl) bannerEl.hidden = true; if (bannerTxtEl) bannerTxtEl.textContent = ''; },
  onEmit: emitTelemetry,
  onFlash: flashStatus,
  onDetourBusy: () => {},
  getActivityTs: () => lastGlobalActivityAt,
  getTypingTs: () => lastUserTypingAt,
});

const getEffectiveSnap = () => (autoRunner.isDetourBusy() ? latestSnap : resolveEffectiveSnapshot(latestSnap, getConversationId()));
const getEffectiveBg = (snap, nowMs = Date.now()) => filterBgSummaryWithOverrides(snap?.bgSummary, keepAliveOverrides, nowMs);
const scheduleNavRender = (ms = 90) => {
  if (destroyed) return;
  if (!navRenderTimer) navRenderTimer = win.setTimeout(() => { navRenderTimer = 0; if (!destroyed) render(); }, ms);
  if (!navFollowTimer) navFollowTimer = win.setTimeout(() => { navFollowTimer = 0; if (!destroyed) render(); }, 260);
};

function syncPanelVisibility() {
  const bg = getEffectiveBg(getEffectiveSnap());
  if (bgMenuEl) bgMenuEl.hidden = openPanel !== 'bg' || !(bg?.items?.length);
  if (cmpMenuEl) cmpMenuEl.hidden = openPanel !== 'cmp';
  if (statsPanelEl) { statsPanelEl.setAttribute('data-align', statsPanelAlign); statsPanelEl.hidden = openPanel !== 'stats'; }
  if (statsBtn) statsBtn.setAttribute('data-active', openPanel === 'stats' ? '1' : '0');
}

function setKeepAliveSkip(cid, skipEpochMs, flashText, flashMs = 3200) {
  keepAliveOverrides.set(cid, { conversationId: cid, skipEpochMs, expiresAt: Date.now() + 8000 });
  emitTelemetry('set_keepalive_skip', { conversationId: cid, skipEpochMs });
  if (skipEpochMs > 0 && cid === getConversationId()) autoRunner.clearGrace();
  flashStatus(flashText, flashMs);
}

function renderBgMenuFor(bg) {
  if (!bgMenuEl) return;
  renderBgMenu(bgMenuEl, bg, {
    onJump: (item) => { closeAllPanels(); if (!jumpToConversation(item.conversationId)) flashStatus(`请从左侧栏切换到 ${item.title}`); },
    onSkipKeepAlive: (item) => {
      const cid = String(item?.conversationId || '').trim();
      if (!cid) return;
      const skipEpochMs = Math.max(1, Math.floor(Number(item.lastPlannerAtMs) || Date.now()));
      setKeepAliveSkip(cid, skipEpochMs, `✓ 已停「${String(item.title || cid.slice(0, 8)).slice(0, 14)}」本轮保活`, 3600);
    },
  });
}

function toggleForegroundKeepAlive() {
  const snap = getEffectiveSnap();
  const cid = String(snap?.conversationId || '').trim();
  const lastMs = Math.floor(Number(snap?.lastPlannerAtMs) || 0);
  if (!cid || lastMs <= 0) return;
  const nextSkip = resolveEffectiveKeepAliveSkipped(snap, keepAliveOverrides.get(cid), Date.now()) ? 0 : lastMs;
  setKeepAliveSkip(cid, nextSkip, nextSkip > 0 ? '✓ 本轮不再续费' : '✓ 已恢复保活');
}

function renderActiveStatsPanel() {
  if (!statsPanelEl) return;
  renderStatsPanel(statsPanelEl, getEffectiveSnap(), {
    onClose: closeAllPanels,
    onResetProfile: (p, defMin) => {
      emitTelemetry('reset_ttl_profile', { profileId: p.id });
      flashStatus(`✓ 已重置 ${p.label || p.id} 失效线为默认 ${defMin}m`, 4500);
      closeAllPanels();
    },
  });
}

function setOpenPanel(name, { align = 'left' } = {}) {
  popover.hide();
  openPanel = openPanel === name ? null : name;
  const snap = getEffectiveSnap();
  if (openPanel === 'stats') { statsPanelAlign = align; renderActiveStatsPanel(); }
  else if (openPanel === 'cmp') renderCmpMenu(cmpMenuEl, snap, { onSelect: runManualCompact, onClose: closeAllPanels });
  else if (openPanel === 'bg') renderBgMenuFor(getEffectiveBg(snap));
  syncPanelVisibility();
}

function closeAllPanels() { openPanel = null; syncPanelVisibility(); }
function flashStatus(text, ms = 4200) { statusFlashText = text; statusFlashUntil = Date.now() + ms; render(); }

async function runManualCompact({ instruction = '', presetId = 'bare', focused = false } = {}) {
  if (autoRunner.isBusy()) return;
  closeAllPanels();
  if (!getConversationId()) { flashStatus('新会话暂无上下文可压缩', 3000); return; }
  autoRunner.setBusy(true);
  try {
    const res = await submitCompactCommand({ requireEmpty: true, instruction });
    if (res.ok) {
      emitTelemetry(focused ? 'focus_compact' : 'manual_compact', { presetId, focused });
      flashStatus(focused ? '✓ 已发送聚焦 /compact' : '✓ 已发送 /compact');
    } else flashStatus(formatCompactSkipReason(res.reason));
  } finally { autoRunner.setBusy(false); }
}

function buildHost() {
  toastTxtEl = h('span');
  toastEl = h('div', { class: 'cg-toast', hidden: true },
    toastTxtEl,
    h('button', {
      type: 'button', class: 'cg-toast-close', 'aria-label': '关闭提示',
      onClick: (e) => {
        e.preventDefault(); e.stopPropagation(); popover.hide();
        if (activeToastKey) markNoticeDismissed(activeToastKey);
        activeToastKey = ''; activeToastUntil = 0; toastEl.hidden = true;
      },
    }, '×'),
  );
  popover.bind(toastEl, () => buildToastTipSpec(getEffectiveSnap()));

  ctxTxtEl = h('span', { class: 'cg-ctx-txt' }, 'CTX --%');
  fillEl = h('div', { class: 'cg-fill', style: { width: '0%' } });
  notchEl = h('span', { class: 'cg-notch', style: { left: '40%' } });
  const meter = h('span', { class: 'cg-meter' }, ctxTxtEl, h('span', { class: 'cg-bar' }, fillEl, notchEl));

  ttlEl = h('span', {
    class: 'cg-ttl', 'data-state': 'ok',
    onClick: (e) => { e.preventDefault(); e.stopPropagation(); setOpenPanel('stats', { align: 'left' }); },
  }, '缓存待命');
  calTagEl = h('span', { class: 'cg-cal-tag', hidden: true, tabIndex: 0 });
  hitEl = h('span', { class: 'cg-hit' });
  keepAliveBtn = h('button', {
    type: 'button', class: 'cg-btn cg-ka-btn', hidden: true, 'aria-pressed': 'false',
    onClick: (e) => { e.preventDefault(); e.stopPropagation(); popover.hide(); toggleForegroundKeepAlive(); },
  });
  popover.bind(keepAliveBtn, () => buildKeepAliveBtnTipSpec(latestVm));

  // Narrowed hover scope: ONLY countdown badge & calibrated tag trigger hovercards (meter & hit stay quiet)
  popover.bind(ttlEl, () => {
    const cur = getEffectiveSnap();
    return buildMainStatusTipSpec(cur, latestVm || computeHudViewModel(cur, { version: HUD_VERSION }));
  });
  popover.bind(calTagEl, () => buildCalTagTipSpec(getEffectiveSnap()), { delayMs: 120 });

  bannerTxtEl = h('span');
  bannerEl = h('span', { class: 'cg-banner', hidden: true },
    bannerTxtEl,
    h('button', {
      type: 'button', class: 'cg-btn', 'data-cancel': '1',
      onClick: (e) => { e.preventDefault(); e.stopPropagation(); autoRunner.cancelActiveGrace('user-click'); flashStatus('已取消本次自动动作'); },
    }, '取消'),
  );

  bgBadgeEl = h('button', {
    type: 'button', class: 'cg-bg-badge', hidden: true,
    onClick: (e) => { e.preventDefault(); e.stopPropagation(); setOpenPanel('bg'); },
  });
  popover.bind(bgBadgeEl, () => buildBgBadgeTipSpec(getEffectiveBg(getEffectiveSnap())));
  bgMenuEl = h('div', { class: 'cg-bg-menu', hidden: true });
  bgWrapEl = h('span', { class: 'cg-bg-wrap' }, bgBadgeEl, bgMenuEl);

  statsBtn = h('button', {
    type: 'button', class: 'cg-btn cg-stats-btn', 'aria-label': '查看近 7 天缓存节省统计与校准管理',
    onClick: (e) => { e.preventDefault(); e.stopPropagation(); setOpenPanel('stats', { align: 'right' }); },
  }, '📊 战报');

  compactBtn = h('button', {
    type: 'button', class: 'cg-btn cg-cmp-btn',
    onClick: (e) => {
      e.preventDefault(); e.stopPropagation(); popover.hide();
      const instr = getEffectiveSnap()?.compactInstruction || '';
      runManualCompact({ instruction: instr, presetId: instr ? 'config-default' : 'bare', focused: Boolean(instr) });
    },
    onContextmenu: (e) => { e.preventDefault(); e.stopPropagation(); setOpenPanel('cmp'); },
  }, '/compact');
  popover.bind(compactBtn, buildCompactBtnTipSpec);

  const compactCaretBtn = h('button', {
    type: 'button', class: 'cg-btn cg-cmp-caret', 'aria-label': '展开聚焦压缩选项',
    onClick: (e) => { e.preventDefault(); e.stopPropagation(); setOpenPanel('cmp'); },
  }, '▾');
  popover.bind(compactCaretBtn, buildCompactCaretTipSpec);
  cmpMenuEl = h('div', { class: 'cg-cmp-menu', hidden: true });
  cmpWrapEl = h('span', { class: 'cg-cmp-wrap' }, compactBtn, compactCaretBtn, cmpMenuEl);

  autoBtn = h('button', {
    type: 'button', class: 'cg-btn',
    onClick: (e) => {
      e.preventDefault(); e.stopPropagation(); popover.hide();
      const cid = getConversationId();
      if (!cid) { flashStatus('发起首轮对话后可切换自动守护', 2800); return; }
      const next = !isAutoEnabled(getEffectiveSnap());
      writeAutoPref(cid, next);
      if (!next) autoRunner.clearGrace();
      render();
    },
  }, 'AUTO');
  popover.bind(autoBtn, () => { const cur = getEffectiveSnap(); return buildAutoBtnTipSpec(cur, isAutoEnabled(cur)); });

  statsPanelEl = h('div', { class: 'cg-stats-panel', hidden: true });

  return markNoTranslate(h('div', { [HOST_ATTR]: '1', 'data-state': 'ok' },
    toastEl,
    statsPanelEl,
    h('div', { class: 'cg-left' }, meter, h('span', { class: 'cg-sep' }, '|'), ttlEl, calTagEl, hitEl, keepAliveBtn),
    h('div', { class: 'cg-right' }, bannerEl, bgWrapEl, statsBtn, cmpWrapEl, autoBtn),
  ));
}

function ensureMounted() {
  if (destroyed) return false;
  const oldStyle = doc.getElementById(STYLE_ID);
  if (oldStyle) { if (oldStyle.textContent !== CSS) oldStyle.textContent = CSS; styleEl = oldStyle; }
  else { styleEl = h('style', { id: STYLE_ID }, CSS); (doc.head || doc.documentElement).appendChild(styleEl); }
  const box = findMainComposerBox();
  if (!box?.parentElement) { if (hostEl?.isConnected) hostEl.remove(); return false; }
  if (!hostEl) hostEl = buildHost();
  if (hostEl.parentElement !== box.parentElement || hostEl.nextSibling !== box) box.parentElement.insertBefore(hostEl, box);
  return true;
}

function renderBgBadge(bg) {
  if (!bgBadgeEl) return;
  if (!bg?.monitoredCount) { bgBadgeEl.hidden = true; if (openPanel === 'bg') closeAllPanels(); return; }
  bgBadgeEl.hidden = false;
  bgBadgeEl.setAttribute('data-alert', bg.needsCompactCount > 0 ? 'warn' : 'ok');
  bgBadgeEl.textContent = formatBgBadgeText(bg);
  if (openPanel === 'bg') renderBgMenuFor(bg);
}

function renderToast(notice, nowMs) {
  if (!toastEl || !toastTxtEl) return;
  if (notice?.eventKey && !dismissedNoticeKeys.has(notice.eventKey)) {
    if (activeToastKey !== notice.eventKey) { activeToastKey = notice.eventKey; activeToastUntil = nowMs + 18_000; }
    if (nowMs < activeToastUntil) { toastTxtEl.textContent = formatEarlyEvictionToast(notice); toastEl.hidden = false; return; }
    markNoticeDismissed(activeToastKey); activeToastKey = ''; activeToastUntil = 0;
  }
  toastEl.hidden = true;
}

function render() {
  if (destroyed) return;
  const liveCid = getConversationId();
  const detourBusy = autoRunner.isDetourBusy();
  if (!ensureMounted() || !hostEl) {
    popover.hide(); closeAllPanels();
    if (!detourBusy) { autoRunner.clearGrace(); lastRenderedCid = liveCid; }
    return;
  }
  hostEl.setAttribute('data-theme', detectTheme());
  const nowMs = Date.now();
  const streaming = isSessionStreaming();

  if (!detourBusy && liveCid !== lastRenderedCid) {
    autoRunner.clearGrace(); closeAllPanels(); popover.hide(); statusFlashText = ''; statusFlashUntil = 0;
    lastRenderedCid = liveCid;
  }

  const snap = detourBusy ? latestSnap : resolveEffectiveSnapshot(latestSnap, liveCid);
  const autoOn = isAutoEnabled(snap);
  const keepAliveSkipped = resolveEffectiveKeepAliveSkipped(snap, keepAliveOverrides.get(snap?.conversationId), nowMs);

  renderBgBadge(getEffectiveBg(snap, nowMs));
  renderToast(snap?.earlyEvictionNotice, nowMs);

  const savedTok = Number(snap?.statsSummary?.estimatedSavedRefillTokens) || 0;
  if (statsBtn) statsBtn.textContent = savedTok > 0 ? `📊 省 ${formatK(savedTok)}` : '📊 战报';

  const vm = computeHudViewModel(snap, { nowMs, lastSnapshotReceivedAt, streaming, autoOn, version: HUD_VERSION, keepAliveSkipped });
  latestVm = vm;

  hostEl.setAttribute('data-state', vm.state);
  ctxTxtEl.textContent = vm.ctxLabel;
  fillEl.style.width = `${vm.fillPct}%`;
  if (vm.fillTier) fillEl.setAttribute('data-tier', vm.fillTier); else fillEl.removeAttribute('data-tier');
  notchEl.style.left = `${vm.notchPct}%`;
  ttlEl.setAttribute('data-state', vm.state);
  ttlEl.textContent = vm.ttlText;
  hitEl.textContent = statusFlashUntil > nowMs ? statusFlashText : vm.infoText;
  keepAliveBtn.hidden = !vm.showKeepAliveToggle;
  if (!keepAliveBtn.hidden) {
    keepAliveBtn.textContent = vm.keepAliveLabel;
    keepAliveBtn.setAttribute('data-skipped', vm.keepAliveSkipped ? '1' : '0');
    keepAliveBtn.setAttribute('aria-pressed', vm.keepAliveSkipped ? 'true' : 'false');
  }

  calTagEl.hidden = !(vm.hasData && snap?.profile?.calibration?.isCalibrated);
  if (!calTagEl.hidden) calTagEl.textContent = '实测';

  if (vm.suggestCompact) compactBtn.setAttribute('data-suggest', '1'); else compactBtn.removeAttribute('data-suggest');
  autoBtn.setAttribute('data-on', vm.hasData && autoOn ? '1' : '0');
  autoBtn.textContent = vm.hasData ? (autoOn ? 'AUTO ON' : 'AUTO OFF') : 'AUTO';

  popover.refresh();
  autoRunner.tick({ snap, vm, nowMs, streaming, autoOn });
}

function onGlobalActivity(e) {
  if (e?.key === 'Escape') { popover.hide(); closeAllPanels(); }
  if (!isTrustedUserEvent(e)) return;
  lastGlobalActivityAt = Date.now();
  if (autoRunner.cancelDetourGraceIfActive()) render();
}

function onKeyActivity(e) {
  onGlobalActivity(e);
  if (!isTrustedUserEvent(e)) return;
  if (e?.ctrlKey || e?.metaKey || e?.altKey || (e?.key === 'Enter' && !e?.shiftKey)) scheduleNavRender();
  const t = e?.target;
  if (t && cmpWrapEl?.contains?.(t)) return;
  if (t && t.closest?.(BOX_SEL) && !inSide(t)) {
    lastUserTypingAt = Date.now();
    if (autoRunner.cancelActiveGrace('typing')) render();
  }
}

function onDocClick(e) {
  const t = e?.target;
  if (isTrustedUserEvent(e)) {
    lastGlobalActivityAt = Date.now();
    if (!hostEl?.contains?.(t)) scheduleNavRender();
  }
  if (autoRunner.isDetourBusy() || !openPanel) return;
  if (openPanel === 'bg' && !bgWrapEl?.contains?.(t)) closeAllPanels();
  else if (openPanel === 'cmp' && !cmpWrapEl?.contains?.(t)) closeAllPanels();
  else if (openPanel === 'stats' && !statsPanelEl?.contains?.(t) && !ttlEl?.contains?.(t) && !statsBtn?.contains?.(t)) closeAllPanels();
}

const onPopState = () => { if (!destroyed) render(); };
const onWinFocus = () => { lastGlobalActivityAt = Date.now(); autoRunner.cancelDetourGraceIfActive(); if (!destroyed) render(); };
const onVisChange = () => { if (!destroyed && !doc.hidden) render(); };
const DOC_EVENTS = [['keydown', onKeyActivity, true], ['input', onKeyActivity, true], ['pointerdown', onGlobalActivity, true], ['wheel', onGlobalActivity, { capture: true, passive: true }], ['click', onDocClick, true], ['visibilitychange', onVisChange, false]];
for (const [ev, fn, opt] of DOC_EVENTS) doc.addEventListener(ev, fn, opt);
safe(() => { win.addEventListener?.('popstate', onPopState); win.addEventListener?.('focus', onWinFocus); });

const tickTimer = win.setInterval(() => { if (!destroyed && !doc.hidden) render(); }, 1000);

const api = {
  version: HUD_VERSION,
  getConversationId,
  getPageState() {
    const cid = getConversationId();
    const ed = findMainEditor();
    return {
      conversationId: cid, hidden: Boolean(doc.hidden), streaming: isSessionStreaming(),
      editorEmpty: ed ? editorText(ed).length === 0 : false,
      globalIdleSec: Math.round(Math.max(0, (Date.now() - lastGlobalActivityAt) / 1000)),
      detourBusy: autoRunner.isDetourBusy(),
      visibleConversationIds: getVisibleConversationIds(),
      sidebarConversationIds: getVisibleSidebarConversationIds(),
      autoEnabled: cid ? isAutoEnabled(latestSnap?.conversationId === cid ? latestSnap : { conversationId: cid }) : undefined,
    };
  },
  drainEvents: () => pendingEvents.splice(0, pendingEvents.length),
  update(snapshot) {
    const inc = snapshot || null;
    const live = getConversationId();
    reconcileKeepAliveOverrides(keepAliveOverrides, inc, Date.now());
    latestSnap = (!autoRunner.isDetourBusy() && inc && String(inc.conversationId || '').trim() !== live)
      ? resolveEffectiveSnapshot(inc, live) : inc;
    lastSnapshotReceivedAt = Date.now();
    render();
    if (openPanel === 'stats') renderActiveStatsPanel();
  },
  destroy() {
    if (destroyed) return;
    destroyed = true; win.clearInterval(tickTimer);
    if (navRenderTimer) { win.clearTimeout(navRenderTimer); navRenderTimer = 0; }
    if (navFollowTimer) { win.clearTimeout(navFollowTimer); navFollowTimer = 0; }
    popover.destroy();
    for (const [ev, fn, opt] of DOC_EVENTS) doc.removeEventListener(ev, fn, typeof opt === 'object' ? true : opt);
    safe(() => { win.removeEventListener?.('popstate', onPopState); win.removeEventListener?.('focus', onWinFocus); });
    safe(() => hostEl?.remove()); safe(() => styleEl?.remove());
    hostEl = null; styleEl = null;
    if (G.__agCtxGuardHud === api) delete G.__agCtxGuardHud;
  },
};

G.__agCtxGuardVersion = HUD_VERSION;
G.__agCtxGuardHud = api;
ensureMounted();
render();
