// Glassmorphic Top-Layer Popover controller (WCAG 1.4.13: dismissible, hoverable, persistent).

function createPopoverController({ isBlocked }) {
  let tipEl = null;
  let usesPopover = false;
  let showTimer = 0;
  let hideTimer = 0;
  let activeTrigger = null;
  let activeBuilder = null;

  function ensureEl() {
    if (tipEl && tipEl.isConnected) return tipEl;
    safe(() => doc.getElementById(TIP_ID)?.remove());
    tipEl = markNoTranslate(h('div', { id: TIP_ID, role: 'tooltip', 'data-place': 'top', hidden: true }));
    usesPopover = false;
    if (typeof tipEl.showPopover === 'function') {
      try {
        tipEl.setAttribute('popover', 'hint');
        if (tipEl.popover !== 'hint') tipEl.setAttribute('popover', 'manual');
        usesPopover = true;
      } catch {
        try { tipEl.setAttribute('popover', 'manual'); usesPopover = true; } catch { tipEl.removeAttribute('popover'); }
      }
    }
    tipEl.addEventListener('pointerenter', () => { if (hideTimer) { win.clearTimeout(hideTimer); hideTimer = 0; } });
    tipEl.addEventListener('pointerleave', () => scheduleHide(110));
    (doc.body || doc.documentElement).appendChild(tipEl);
    return tipEl;
  }

  function renderSpec(spec) {
    const el = ensureEl();
    el.setAttribute('data-theme', detectTheme());
    mountChildren(
      el,
      (spec.title || spec.pill) && h('div', { class: 'cgt-hd' },
        h('span', { class: 'cgt-title' }, spec.title || ''),
        spec.pill && h('span', { class: 'cgt-pill', 'data-tone': spec.pillTone }, spec.pill),
      ),
      Array.isArray(spec.rows) && spec.rows.length > 0 && h('div', { class: 'cgt-rows' },
        spec.rows.map((r) => h('div', { class: 'cgt-row' },
          h('span', { class: 'cgt-k' }, r.k),
          h('span', { class: 'cgt-v', 'data-tone': r.tone }, r.v),
        )),
      ),
      spec.foot && h('div', { class: 'cgt-foot' }, spec.foot),
    );
  }

  function position(triggerEl) {
    if (!tipEl || !triggerEl?.getBoundingClientRect) return;
    const tr = triggerEl.getBoundingClientRect();
    const trTip = tipEl.getBoundingClientRect();
    const vw = win.innerWidth || doc.documentElement?.clientWidth || 1280;
    const vh = win.innerHeight || doc.documentElement?.clientHeight || 800;
    const cx = tr.left + tr.width / 2;
    const left = Math.max(8, Math.min(vw - trTip.width - 8, Math.round(cx - trTip.width / 2)));
    let place = 'top';
    let top = Math.round(tr.top - trTip.height - 8);
    if (top < 8 && tr.bottom + 8 + trTip.height <= vh - 8) { place = 'bottom'; top = Math.round(tr.bottom + 8); }
    else if (top < 8) top = 8;
    tipEl.setAttribute('data-place', place);
    tipEl.style.left = `${left}px`;
    tipEl.style.top = `${top}px`;
    tipEl.style.setProperty('--cgt-arrow-x', `${Math.max(14, Math.min(trTip.width - 14, Math.round(cx - left)))}px`);
  }

  function hide() {
    if (showTimer) { win.clearTimeout(showTimer); showTimer = 0; }
    if (hideTimer) { win.clearTimeout(hideTimer); hideTimer = 0; }
    if (activeTrigger) safe(() => activeTrigger.removeAttribute('aria-describedby'));
    activeTrigger = null;
    activeBuilder = null;
    if (!tipEl) return;
    tipEl.setAttribute('data-open', '0');
    if (usesPopover) safe(() => { if (tipEl.matches?.(':popover-open')) tipEl.hidePopover(); });
    tipEl.hidden = true;
  }

  function scheduleHide(delayMs = 120) {
    if (showTimer) { win.clearTimeout(showTimer); showTimer = 0; }
    if (hideTimer) win.clearTimeout(hideTimer);
    hideTimer = win.setTimeout(() => { hideTimer = 0; hide(); }, delayMs);
  }

  function show(triggerEl, builderFn) {
    if (isBlocked()) return;
    const spec = safe(builderFn);
    if (!spec) { hide(); return; }
    const el = ensureEl();
    renderSpec(spec);
    if (activeTrigger && activeTrigger !== triggerEl) safe(() => activeTrigger.removeAttribute('aria-describedby'));
    activeTrigger = triggerEl;
    activeBuilder = builderFn;
    safe(() => triggerEl.setAttribute('aria-describedby', TIP_ID));
    el.hidden = false;
    if (usesPopover) safe(() => { if (!el.matches?.(':popover-open')) el.showPopover(); });
    position(triggerEl);
    win.requestAnimationFrame?.(() => {
      if (tipEl && !tipEl.hidden && activeTrigger === triggerEl) { position(triggerEl); tipEl.setAttribute('data-open', '1'); }
    }) || el.setAttribute('data-open', '1');
  }

  function bind(triggerEl, builderFn, { delayMs = 170 } = {}) {
    if (!triggerEl) return;
    triggerEl.addEventListener('pointerenter', () => {
      if (hideTimer) { win.clearTimeout(hideTimer); hideTimer = 0; }
      if (showTimer) win.clearTimeout(showTimer);
      showTimer = win.setTimeout(() => { showTimer = 0; show(triggerEl, builderFn); }, tipEl && !tipEl.hidden ? 25 : delayMs);
    });
    triggerEl.addEventListener('pointerleave', () => scheduleHide(120));
    triggerEl.addEventListener('focus', () => { if (hideTimer) { win.clearTimeout(hideTimer); hideTimer = 0; } show(triggerEl, builderFn); });
    triggerEl.addEventListener('blur', () => scheduleHide(60));
    triggerEl.addEventListener('pointerdown', hide);
  }

  function refresh() {
    if (!tipEl || tipEl.hidden || !activeTrigger || !activeBuilder) return;
    const spec = safe(activeBuilder);
    if (spec) { renderSpec(spec); position(activeTrigger); }
  }

  function destroy() {
    hide();
    safe(() => tipEl?.remove());
    tipEl = null;
  }

  return { bind, show, hide, refresh, destroy };
}
