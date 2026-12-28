// Popup panel state machine (stats / focus-compact / bg menu) & early-eviction toast controller.

function createPanelController({ getRefs, popover, getSnap, getBg, onEmit, onFlash, onManualCompact, onSkipKeepAlive }) {
  let openPanel = null;
  let statsPanelAlign = 'left';
  let activeToastKey = '';
  let activeToastUntil = 0;
  const dismissedNoticeKeys = loadDismissedNoticeKeys();

  function markNoticeDismissed(key) {
    if (!key) return;
    dismissedNoticeKeys.add(key);
    persistDismissedNoticeKeys(dismissedNoticeKeys);
  }

  function syncVisibility() {
    const bg = getBg();
    const { bgMenuEl, cmpMenuEl, statsPanelEl, statsBtn } = getRefs();
    if (bgMenuEl) bgMenuEl.hidden = openPanel !== 'bg' || !(bg?.items?.length);
    if (cmpMenuEl) cmpMenuEl.hidden = openPanel !== 'cmp';
    if (statsPanelEl) {
      statsPanelEl.setAttribute('data-align', statsPanelAlign);
      statsPanelEl.hidden = openPanel !== 'stats';
    }
    if (statsBtn) statsBtn.setAttribute('data-active', openPanel === 'stats' ? '1' : '0');
  }

  function closeAll() {
    openPanel = null;
    syncVisibility();
  }

  function renderBgMenuNow(bg) {
    const { bgMenuEl } = getRefs();
    if (!bgMenuEl) return;
    renderBgMenu(bgMenuEl, bg, {
      onJump: (item) => {
        closeAll();
        if (!jumpToConversation(item.conversationId)) onFlash(`请从左侧栏切换到 ${item.title}`);
      },
      onSkipKeepAlive: (item) => {
        const cid = String(item?.conversationId || '').trim();
        if (!cid) return;
        const skipEpochMs = Math.max(1, Math.floor(Number(item.lastPlannerAtMs) || Date.now()));
        onSkipKeepAlive(cid, skipEpochMs, `✓ 已停「${String(item.title || cid.slice(0, 8)).slice(0, 14)}」本轮保活`, 3600);
      },
    });
  }

  function renderStatsNow() {
    const { statsContentEl } = getRefs();
    if (!statsContentEl) return;
    renderStatsPanel(statsContentEl, getSnap(), {
      onClose: closeAll,
      onResetProfile: (p, defMin) => {
        onEmit('reset_ttl_profile', { profileId: p.id });
        onFlash(`✓ 已重置 ${p.label || p.id} 失效线为默认 ${defMin}m`, 4500);
        closeAll();
      },
    });
  }

  function toggle(name, { align = 'left' } = {}) {
    popover.hide();
    openPanel = openPanel === name ? null : name;
    const snap = getSnap();
    if (openPanel === 'stats') { statsPanelAlign = align; renderStatsNow(); }
    else if (openPanel === 'cmp') renderCmpMenu(getRefs().cmpMenuEl, snap, { onSelect: onManualCompact, onClose: closeAll });
    else if (openPanel === 'bg') renderBgMenuNow(getBg(snap));
    syncVisibility();
  }

  function syncBgAndToast(snap, nowMs) {
    const bg = getBg(snap, nowMs);
    const { bgBadgeEl, toastEl, toastTxtEl } = getRefs();
    if (bgBadgeEl) {
      if (!bg?.monitoredCount) {
        bgBadgeEl.hidden = true;
        if (openPanel === 'bg') closeAll();
      } else {
        bgBadgeEl.hidden = false;
        bgBadgeEl.setAttribute('data-alert', bg.needsCompactCount > 0 ? 'warn' : 'ok');
        bgBadgeEl.textContent = formatBgBadgeText(bg);
        if (openPanel === 'bg') renderBgMenuNow(bg);
      }
    }
    const notice = snap?.earlyEvictionNotice;
    if (toastEl && toastTxtEl) {
      if (notice?.eventKey && !dismissedNoticeKeys.has(notice.eventKey)) {
        if (activeToastKey !== notice.eventKey) { activeToastKey = notice.eventKey; activeToastUntil = nowMs + 18_000; }
        if (nowMs < activeToastUntil) { toastTxtEl.textContent = formatEarlyEvictionToast(notice); toastEl.hidden = false; return; }
        markNoticeDismissed(activeToastKey);
        activeToastKey = '';
        activeToastUntil = 0;
      }
      toastEl.hidden = true;
    }
  }

  function dismissToast() {
    if (activeToastKey) markNoticeDismissed(activeToastKey);
    activeToastKey = '';
    activeToastUntil = 0;
    const { toastEl } = getRefs();
    if (toastEl) toastEl.hidden = true;
  }

  function handleOutsideClick(target) {
    if (!openPanel) return;
    const { bgWrapEl, cmpWrapEl, statsPanelEl, ttlEl, statsBtn } = getRefs();
    if (openPanel === 'bg' && !bgWrapEl?.contains?.(target)) closeAll();
    else if (openPanel === 'cmp' && !cmpWrapEl?.contains?.(target)) closeAll();
    else if (openPanel === 'stats' && !statsPanelEl?.contains?.(target) && !ttlEl?.contains?.(target) && !statsBtn?.contains?.(target)) closeAll();
  }

  return {
    isAnyOpen: () => openPanel !== null,
    isStatsOpen: () => openPanel === 'stats',
    toggle,
    closeAll,
    renderStatsNow,
    syncBgAndToast,
    dismissToast,
    handleOutsideClick,
  };
}
