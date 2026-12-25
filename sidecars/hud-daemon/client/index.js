// HUD main controller: mounts bar, coordinates unified popup state, auto-runner, and real-user listeners.

let destroyed = false;
let hostEl = null;
let styleEl = null;
let latestSnap = null;
let latestVm = null;
let lastRenderedCid = '';
let lastSnapshotReceivedAt = 0;
let lastUserTypingAt = 0;
let lastGlobalActivityAt = Date.now();
let statusFlashText = '';
let statusFlashUntil = 0;
let openPanel = null; // null | 'bg' | 'cmp' | 'stats'
let statsPanelAlign = 'left';
let activeToastKey = '';
let activeToastUntil = 0;
const pendingEvents = [];

const dismissedNoticeKeys = (() => {
  try {
    const arr = JSON.parse(win.localStorage?.getItem(DISMISSED_TOAST_KEY) || '[]');
    return new Set(Array.isArray(arr) ? arr.slice(-80) : []);
  } catch { return new Set(); }
})();

const markNoticeDismissed = (key) => {
  if (!key) return;
  dismissedNoticeKeys.add(key);
  safe(() => win.localStorage?.setItem(DISMISSED_TOAST_KEY, JSON.stringify([...dismissedNoticeKeys].slice(-80))));
};

function emitTelemetry(event, extra = {}) {
  pendingEvents.push({
    ts: new Date().toISOString(),
    event,
    conversationId: extra.conversationId ?? latestSnap?.conversationId ?? getConversationId() ?? '',
    title: extra.title ?? '',
    model: extra.model ?? latestSnap?.model ?? '',
    profileId: extra.profileId ?? '',
    totalContextTokens: Number(extra.totalContextTokens ?? latestSnap?.totalContextTokens ?? 0) || 0,
    contextPct: Number(extra.contextPct ?? (latestSnap?.contextCapTokens ? Math.round(((latestSnap.totalContextTokens || 0) / latestSnap.contextCapTokens) * 100) : 0)) || 0,
    tier: extra.tier ?? '',
    reason: extra.reason ?? '',
    presetId: extra.presetId ?? '',
    focused: Boolean(extra.focused),
    epochKey: extra.epochKey ?? '',
  });
  if (pendingEvents.length > 50) pendingEvents.shift();
}

const storageKey = (cid) => `agCtxGuard.auto.v2.${cid || 'global'}`;
function isAutoEnabled(snap) {
  const stored = safe(() => win.localStorage?.getItem(storageKey(snap?.conversationId || getConversationId())));
  if (stored === '1') return true;
  if (stored === '0') return false;
  return snap?.profile?.autoEnabledByDefault !== false;
}

const popover = createPopoverController({ isBlocked: () => destroyed || openPanel !== null });

let fillEl, notchEl, ctxTxtEl, ttlEl, calTagEl, hitEl;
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

function syncPanelVisibility() {
  if (bgMenuEl) bgMenuEl.hidden = openPanel !== 'bg' || !(latestSnap?.bgSummary?.items?.length);
  if (cmpMenuEl) cmpMenuEl.hidden = openPanel !== 'cmp';
  if (statsPanelEl) {
    statsPanelEl.setAttribute('data-align', statsPanelAlign);
    statsPanelEl.hidden = openPanel !== 'stats';
  }
  if (statsBtn) statsBtn.setAttribute('data-active', openPanel === 'stats' ? '1' : '0');
}

function renderActiveStatsPanel() {
  if (!statsPanelEl) return;
  renderStatsPanel(statsPanelEl, latestSnap, {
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
  if (openPanel === 'stats') { statsPanelAlign = align; renderActiveStatsPanel(); }
  else if (openPanel === 'cmp') renderCmpMenu(cmpMenuEl, latestSnap, { onSelect: runManualCompact, onClose: closeAllPanels });
  else if (openPanel === 'bg') {
    renderBgMenu(bgMenuEl, latestSnap?.bgSummary, {
      onJump: (item) => { closeAllPanels(); if (!jumpToConversation(item.conversationId)) flashStatus(`请从左侧栏切换到 ${item.title}`); },
    });
  }
  syncPanelVisibility();
}

function closeAllPanels() { openPanel = null; syncPanelVisibility(); }

function flashStatus(text, ms = 4200) {
  statusFlashText = text;
  statusFlashUntil = Date.now() + ms;
  render();
}

async function runManualCompact({ instruction = '', presetId = 'bare', focused = false } = {}) {
  if (autoRunner.isBusy()) return;
  closeAllPanels();
  autoRunner.setBusy(true);
  try {
    const res = await submitCompactCommand({ requireEmpty: true, instruction });
    if (res.ok) {
      emitTelemetry(focused ? 'focus_compact' : 'manual_compact', { presetId, focused });
      flashStatus(focused ? '✓ 已发送聚焦 /compact' : '✓ 已发送 /compact');
    } else if (res.reason === 'draft-not-empty') flashStatus('输入框有草稿，请先清空');
    else if (res.reason === 'streaming') flashStatus('正在生成中，请稍候');
    else flashStatus('未找到输入框');
  } finally {
    autoRunner.setBusy(false);
  }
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
  popover.bind(toastEl, () => buildToastTipSpec(latestSnap));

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

  // Narrowed hover scope: ONLY countdown badge & calibrated tag trigger hovercards (meter & hit stay quiet)
  popover.bind(ttlEl, () => buildMainStatusTipSpec(latestSnap, latestVm || computeHudViewModel(latestSnap, { version: HUD_VERSION })));
  popover.bind(calTagEl, () => buildCalTagTipSpec(latestSnap), { delayMs: 120 });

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
  popover.bind(bgBadgeEl, () => buildBgBadgeTipSpec(latestSnap));
  bgMenuEl = h('div', { class: 'cg-bg-menu', hidden: true });
  bgWrapEl = h('span', { class: 'cg-bg-wrap' }, bgBadgeEl, bgMenuEl);

  // Explicit 7-day savings pill button (always visible, click-only, zero accidental hover spam)
  statsBtn = h('button', {
    type: 'button', class: 'cg-btn cg-stats-btn', 'aria-label': '查看近 7 天缓存节省统计与校准管理',
    onClick: (e) => { e.preventDefault(); e.stopPropagation(); setOpenPanel('stats', { align: 'right' }); },
  }, '📊 战报');

  compactBtn = h('button', {
    type: 'button', class: 'cg-btn cg-cmp-btn',
    onClick: (e) => {
      e.preventDefault(); e.stopPropagation(); popover.hide();
      runManualCompact({ instruction: latestSnap?.compactInstruction || '', presetId: latestSnap?.compactInstruction ? 'config-default' : 'bare', focused: Boolean(latestSnap?.compactInstruction) });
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
      const cid = latestSnap?.conversationId || getConversationId();
      const next = !isAutoEnabled(latestSnap);
      safe(() => win.localStorage?.setItem(storageKey(cid), next ? '1' : '0'));
      if (!next) autoRunner.clearGrace();
      render();
    },
  }, 'AUTO');
  popover.bind(autoBtn, () => buildAutoBtnTipSpec(latestSnap, isAutoEnabled(latestSnap)));

  statsPanelEl = h('div', { class: 'cg-stats-panel', hidden: true });

  return markNoTranslate(h('div', { [HOST_ATTR]: '1', 'data-state': 'ok' },
    toastEl,
    statsPanelEl,
    h('div', { class: 'cg-left' }, meter, h('span', { class: 'cg-sep' }, '|'), ttlEl, calTagEl, hitEl),
    h('div', { class: 'cg-right' }, bannerEl, bgWrapEl, statsBtn, cmpWrapEl, autoBtn),
  ));
}

function ensureMounted() {
  if (destroyed) return false;
  const oldStyle = doc.getElementById(STYLE_ID);
  if (oldStyle) { oldStyle.textContent = CSS; styleEl = oldStyle; }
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
  bgBadgeEl.textContent = bg.needsCompactCount > 0
    ? `后台 ${bg.needsCompactCount} 待压缩`
    : (bg.keptAliveCount > 0 ? `后台 ${bg.monitoredCount} 保活中` : `后台 ${bg.monitoredCount} 守护中`);
  if (openPanel === 'bg') {
    renderBgMenu(bgMenuEl, bg, {
      onJump: (item) => { closeAllPanels(); if (!jumpToConversation(item.conversationId)) flashStatus(`请从左侧栏切换到 ${item.title}`); },
    });
  }
}

function renderToast(notice, nowMs) {
  if (!toastEl || !toastTxtEl) return;
  if (notice?.eventKey && !dismissedNoticeKeys.has(notice.eventKey)) {
    if (activeToastKey !== notice.eventKey) { activeToastKey = notice.eventKey; activeToastUntil = nowMs + 18_000; }
    if (nowMs < activeToastUntil) {
      const adj = notice.adjusted
        ? `已调短 ${notice.profileLabel} 倒计时 → ${formatMMSS(notice.newExpirySec)}（触发 ${formatMMSS(notice.newActionAtSec)}）`
        : `已记录样本（当前倒计时 ${formatMMSS(notice.newExpirySec)}）`;
      toastTxtEl.textContent = `⏱️ 缓存提前失效 (${formatMMSS(notice.gapSec)} < ${formatMMSS(notice.oldExpirySec)}) · ${adj}`;
      toastEl.hidden = false;
      return;
    }
    markNoticeDismissed(activeToastKey);
    activeToastKey = ''; activeToastUntil = 0;
  }
  toastEl.hidden = true;
}

function render() {
  if (destroyed || !ensureMounted() || !hostEl) return;
  hostEl.setAttribute('data-theme', detectTheme());
  const snap = latestSnap;
  const nowMs = Date.now();
  const streaming = isSessionStreaming();
  const autoOn = isAutoEnabled(snap);

  const curCid = snap?.conversationId || getConversationId();
  if (!autoRunner.isDetourBusy() && curCid && lastRenderedCid && curCid !== lastRenderedCid) {
    autoRunner.clearGrace(); closeAllPanels(); statusFlashText = ''; statusFlashUntil = 0;
  }
  if (!autoRunner.isDetourBusy() && curCid) lastRenderedCid = curCid;

  renderBgBadge(snap?.bgSummary);
  renderToast(snap?.earlyEvictionNotice, nowMs);

  const savedTok = Number(snap?.statsSummary?.estimatedSavedRefillTokens) || 0;
  if (statsBtn) statsBtn.textContent = savedTok > 0 ? `📊 省 ${formatK(savedTok)}` : '📊 战报';

  const vm = computeHudViewModel(snap, { nowMs, lastSnapshotReceivedAt, streaming, autoOn, version: HUD_VERSION });
  latestVm = vm;

  hostEl.setAttribute('data-state', vm.state);
  ctxTxtEl.textContent = vm.ctxLabel;
  fillEl.style.width = `${vm.fillPct}%`;
  if (vm.fillTier) fillEl.setAttribute('data-tier', vm.fillTier); else fillEl.removeAttribute('data-tier');
  notchEl.style.left = `${vm.notchPct}%`;
  ttlEl.setAttribute('data-state', vm.state);
  ttlEl.textContent = vm.ttlText;
  hitEl.textContent = statusFlashUntil > nowMs ? statusFlashText : vm.infoText;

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
  const t = e?.target;
  if (t && cmpWrapEl?.contains?.(t)) return;
  if (t && t.closest?.(BOX_SEL) && !inSide(t)) {
    lastUserTypingAt = Date.now();
    if (autoRunner.cancelActiveGrace('typing')) render();
  }
}

function onDocClick(e) {
  if (isTrustedUserEvent(e)) lastGlobalActivityAt = Date.now();
  if (autoRunner.isDetourBusy() || !openPanel) return;
  const t = e?.target;
  if (openPanel === 'bg' && !bgWrapEl?.contains?.(t)) closeAllPanels();
  else if (openPanel === 'cmp' && !cmpWrapEl?.contains?.(t)) closeAllPanels();
  else if (openPanel === 'stats' && !statsPanelEl?.contains?.(t) && !ttlEl?.contains?.(t) && !statsBtn?.contains?.(t)) closeAllPanels();
}

doc.addEventListener('keydown', onKeyActivity, true);
doc.addEventListener('input', onKeyActivity, true);
doc.addEventListener('pointerdown', onGlobalActivity, true);
doc.addEventListener('wheel', onGlobalActivity, { capture: true, passive: true });
doc.addEventListener('click', onDocClick, true);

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
      sidebarConversationIds: getVisibleSidebarConversationIds(),
      autoEnabled: isAutoEnabled(latestSnap?.conversationId === cid ? latestSnap : { conversationId: cid }),
    };
  },
  drainEvents: () => pendingEvents.splice(0, pendingEvents.length),
  update(snapshot) { latestSnap = snapshot || null; lastSnapshotReceivedAt = Date.now(); render(); if (openPanel === 'stats') renderActiveStatsPanel(); },
  destroy() {
    if (destroyed) return;
    destroyed = true; win.clearInterval(tickTimer); popover.destroy();
    for (const [ev, fn] of [['keydown', onKeyActivity], ['input', onKeyActivity], ['pointerdown', onGlobalActivity], ['wheel', onGlobalActivity], ['click', onDocClick]]) {
      doc.removeEventListener(ev, fn, true);
    }
    safe(() => hostEl?.remove()); safe(() => styleEl?.remove());
    hostEl = null; styleEl = null;
    if (G.__agCtxGuardHud === api) delete G.__agCtxGuardHud;
  },
};

G.__agCtxGuardVersion = HUD_VERSION;
G.__agCtxGuardHud = api;
ensureMounted();
render();
