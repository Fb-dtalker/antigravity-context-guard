// HUD bar DOM view builder, stylesheet lifecycle, and ViewModel-to-DOM projection.

function createHudView({ popover, getSnap, getVm, getBg, getAutoMode, getLang, actions }) {
  let hostEl = null;
  let styleEl = null;
  const refs = {};

  function buildHost() {
    refs.toastTxtEl = h('span');
    refs.toastEl = h('div', { class: 'cg-toast', hidden: true },
      refs.toastTxtEl,
      h('button', {
        type: 'button', class: 'cg-toast-close', 'aria-label': 'Close notice',
        onClick: (e) => { e.preventDefault(); e.stopPropagation(); popover.hide(); actions.onDismissToast(); },
      }, '×'),
    );
    popover.bind(refs.toastEl, () => buildToastTipSpec(getSnap(), getLang()));

    refs.ctxTxtEl = h('span', { class: 'cg-ctx-txt' }, 'CTX --%');
    refs.fillEl = h('div', { class: 'cg-fill', style: { width: '0%' } });
    refs.notchEl = h('span', { class: 'cg-notch', style: { left: '40%' } });
    const meter = h('span', { class: 'cg-meter' }, refs.ctxTxtEl, h('span', { class: 'cg-bar' }, refs.fillEl, refs.notchEl));

    refs.ttlEl = h('span', { class: 'cg-ttl', 'data-state': 'ok' }, '缓存待命');
    refs.calTagEl = h('span', { class: 'cg-cal-tag', hidden: true, tabIndex: 0 });
    refs.hitEl = h('span', { class: 'cg-hit' });
    refs.keepAliveBtn = h('button', {
      type: 'button', class: 'cg-btn cg-ka-btn', hidden: true, 'aria-pressed': 'false',
      onClick: (e) => { e.preventDefault(); e.stopPropagation(); popover.hide(); actions.onToggleKeepAlive(); },
    });

    popover.bind(refs.keepAliveBtn, () => buildKeepAliveBtnTipSpec(getVm(), getLang()));
    popover.bind(refs.ttlEl, () => {
      const cur = getSnap();
      const lang = getLang();
      return buildMainStatusTipSpec(cur, getVm() || computeHudViewModel(cur, { version: HUD_VERSION, lang }), lang);
    });
    popover.bind(refs.calTagEl, () => buildCalTagTipSpec(getSnap(), getLang()), { delayMs: 120 });

    refs.bannerTxtEl = h('span');
    refs.bannerCancelBtn = h('button', {
      type: 'button', class: 'cg-btn', 'data-cancel': '1',
      onClick: (e) => { e.preventDefault(); e.stopPropagation(); actions.onCancelGrace(); },
    }, '取消');
    refs.bannerEl = h('span', { class: 'cg-banner', hidden: true }, refs.bannerTxtEl, refs.bannerCancelBtn);

    refs.bgBadgeEl = h('button', {
      type: 'button', class: 'cg-bg-badge', hidden: true,
      onClick: (e) => { e.preventDefault(); e.stopPropagation(); actions.onTogglePanel('bg'); },
    });
    popover.bind(refs.bgBadgeEl, () => buildBgBadgeTipSpec(getBg(), getLang()));
    refs.bgMenuEl = h('div', { class: 'cg-bg-menu', hidden: true });
    refs.bgWrapEl = h('span', { class: 'cg-bg-wrap' }, refs.bgBadgeEl, refs.bgMenuEl);

    refs.statsBtn = h('button', {
      type: 'button', class: 'cg-btn cg-stats-btn', 'aria-label': '7-day usage and TTL calibration',
      onClick: (e) => { e.preventDefault(); e.stopPropagation(); actions.onTogglePanel('stats', { align: 'right' }); },
    }, '📊 战报');
    popover.bind(refs.statsBtn, () => buildStatsBtnTipSpec(getSnap(), getLang()));

    refs.compactBtn = h('button', {
      type: 'button', class: 'cg-btn cg-cmp-btn',
      onClick: (e) => { e.preventDefault(); e.stopPropagation(); popover.hide(); actions.onClickCompact(); },
      onContextmenu: (e) => { e.preventDefault(); e.stopPropagation(); actions.onTogglePanel('cmp'); },
    }, '/compact');
    popover.bind(refs.compactBtn, () => buildCompactBtnTipSpec(getLang()));

    const compactCaretBtn = h('button', {
      type: 'button', class: 'cg-btn cg-cmp-caret', 'aria-label': 'Focus compact options',
      onClick: (e) => { e.preventDefault(); e.stopPropagation(); actions.onTogglePanel('cmp'); },
    }, '▾');
    popover.bind(compactCaretBtn, () => buildCompactCaretTipSpec(getLang()));
    refs.cmpMenuEl = h('div', { class: 'cg-cmp-menu', hidden: true });
    refs.cmpWrapEl = h('span', { class: 'cg-cmp-wrap' }, refs.compactBtn, compactCaretBtn, refs.cmpMenuEl);

    refs.autoBtn = h('button', {
      type: 'button', class: 'cg-btn', 'data-auto-toggle': '1', 'aria-label': 'Cycle per-session AUTO mode (AUTO ON / AUTOB ON / AUTO OFF)',
      onClick: (e) => { e.preventDefault(); e.stopPropagation(); popover.hide(); actions.onToggleAuto(); },
    }, 'AUTO ON');
    popover.bind(refs.autoBtn, () => { const cur = getSnap(); return buildAutoBtnTipSpec(cur, getAutoMode(cur), Boolean(getConversationId()), getLang()); });

    refs.statsPanelEl = h('div', { class: 'cg-stats-panel', hidden: true });

    return markNoTranslate(h('div', { [HOST_ATTR]: '1', 'data-state': 'ok' },
      refs.toastEl,
      refs.statsPanelEl,
      h('div', { class: 'cg-left' }, meter, h('span', { class: 'cg-sep' }, '|'), refs.ttlEl, refs.calTagEl, refs.hitEl, refs.keepAliveBtn),
      h('div', { class: 'cg-right' }, refs.bannerEl, refs.bgWrapEl, refs.statsBtn, refs.cmpWrapEl, refs.autoBtn),
    ));
  }

  function ensureMounted() {
    const oldStyle = doc.getElementById(STYLE_ID);
    if (oldStyle) {
      if (oldStyle.textContent !== CSS) oldStyle.textContent = CSS;
      styleEl = oldStyle;
    } else {
      styleEl = h('style', { id: STYLE_ID }, CSS);
      (doc.head || doc.documentElement).appendChild(styleEl);
    }
    const box = findMainComposerBox();
    if (!box?.parentElement) {
      if (hostEl?.isConnected) hostEl.remove();
      return false;
    }
    if (!hostEl) hostEl = buildHost();
    if (hostEl.parentElement !== box.parentElement || hostEl.nextSibling !== box) {
      box.parentElement.insertBefore(hostEl, box);
    }
    return true;
  }

  function applyViewModel({ snap, vm, autoMode, flashText, lang = 'zh' }) {
    if (!hostEl) return;
    hostEl.setAttribute('data-theme', detectTheme());
    hostEl.setAttribute('data-state', vm.state);

    const st = snap?.statsSummary;
    const savedTok = Number(st?.verifiedTotalSavedTokens ?? st?.estimatedSavedRefillTokens) || 0;
    const hit = resolveSessionHitMetric(snap);
    refs.statsBtn.textContent = savedTok > 0
      ? L(lang, `📊 实省 ${formatK(savedTok)}`, `📊 Saved ${formatK(savedTok)}`)
      : (hit.pct != null ? L(lang, `📊 命中 ${hit.pct}%`, `📊 Hit ${hit.pct}%`) : L(lang, '📊 战报', '📊 Stats'));
    if (refs.bannerCancelBtn) refs.bannerCancelBtn.textContent = L(lang, '取消', 'Cancel');

    refs.ctxTxtEl.textContent = vm.ctxLabel;
    refs.fillEl.style.width = `${vm.fillPct}%`;
    if (vm.fillTier) refs.fillEl.setAttribute('data-tier', vm.fillTier);
    else refs.fillEl.removeAttribute('data-tier');
    refs.notchEl.style.left = `${vm.notchPct}%`;

    refs.ttlEl.setAttribute('data-state', vm.state);
    refs.ttlEl.textContent = vm.ttlText;
    refs.hitEl.textContent = flashText || vm.infoText;

    refs.keepAliveBtn.hidden = !vm.showKeepAliveToggle;
    if (!refs.keepAliveBtn.hidden) {
      refs.keepAliveBtn.textContent = vm.keepAliveLabel;
      refs.keepAliveBtn.setAttribute('data-skipped', vm.keepAliveSkipped ? '1' : '0');
      refs.keepAliveBtn.setAttribute('aria-pressed', vm.keepAliveSkipped ? 'true' : 'false');
    }

    refs.calTagEl.hidden = !(vm.hasData && snap?.profile?.calibration?.isCalibrated);
    if (!refs.calTagEl.hidden) refs.calTagEl.textContent = L(lang, '实测', 'Cal');

    if (vm.suggestCompact) refs.compactBtn.setAttribute('data-suggest', '1');
    else refs.compactBtn.removeAttribute('data-suggest');
    const mode = normalizeAutoMode(autoMode) || 'on';
    refs.autoBtn.setAttribute('data-on', mode === 'bg' ? 'bg' : (mode === 'on' ? '1' : '0'));
    refs.autoBtn.setAttribute('data-auto-mode', mode);
    refs.autoBtn.setAttribute('aria-pressed', mode === 'bg' ? 'true' : (mode === 'on' ? 'mixed' : 'false'));
    refs.autoBtn.textContent = mode === 'bg' ? 'AUTOB ON' : (mode === 'on' ? 'AUTO ON' : 'AUTO OFF');
  }

  return {
    refs,
    getHost: () => hostEl,
    ensureMounted,
    applyViewModel,
    showBanner: (text) => { if (refs.bannerEl && refs.bannerTxtEl) { refs.bannerEl.hidden = false; refs.bannerTxtEl.textContent = text; } },
    clearBanner: () => { if (refs.bannerEl) refs.bannerEl.hidden = true; if (refs.bannerTxtEl) refs.bannerTxtEl.textContent = ''; },
    destroy() {
      safe(() => hostEl?.remove());
      safe(() => styleEl?.remove());
      hostEl = null;
      styleEl = null;
    },
  };
}
