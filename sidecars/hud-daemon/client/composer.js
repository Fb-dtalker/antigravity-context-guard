// Antigravity DOM composer automation & 1-second background detour engine.

function getConversationId() {
  // 1. Authoritative composer-scope check: always match the composer box where the HUD is mounted.
  //    New-conversation containers carry `data-chat-drop-id="new-conversation..."` and have no UUID yet.
  const box = findMainComposerBox();
  if (box) {
    const dropId = String(box.closest?.('[data-chat-drop-id]')?.getAttribute?.('data-chat-drop-id') || '').trim();
    if (/^new-conversation/i.test(dropId)) return '';
    const viewEl = box.closest?.('[data-testid="conversation-view"][data-cascade-id]');
    if (viewEl) return normalizeUuid(viewEl.getAttribute?.('data-cascade-id'));
    const dropUuid = normalizeUuid(dropId);
    if (dropUuid) return dropUuid;
  }

  // 2. URL route check (/c/<uuid> or /forked/<src>/<newUuid>).
  const pathname = String(win.location?.pathname || '');
  const m = pathname.match(UUID_RE) || pathname.match(FORKED_UUID_RE);
  if (m?.[1]) return m[1];

  // 3. Explicit non-conversation SPA routes (Home / New Task "/", settings, etc.) must never grab sidebar rows.
  if (NON_CONV_ROUTE_RE.test(pathname)) return '';

  // 4. Embedded host fallback (e.g., workbench without /c/<uuid> URL): only trust a visible conversation-view
  //    or an explicitly selected sidebar row — never fall back to an unselected bare `[data-cascade-id]`.
  const activeView = [...qa('[data-testid="conversation-view"][data-cascade-id]')].find((el) => el.offsetParent !== null);
  const viewCid = normalizeUuid(activeView?.getAttribute?.('data-cascade-id'));
  if (viewCid) return viewCid;

  const row = qs('[data-testid="conversation-row-sidebar"][data-selected="true"]');
  return normalizeUuid(row?.getAttribute?.('data-cascade-id') || row?.dataset?.cascadeId);
}

function getVisibleConversationIds() {
  const ids = new Set();
  const focused = getConversationId();
  if (focused) ids.add(focused);
  for (const el of qa('[data-testid="conversation-view"][data-cascade-id]')) {
    if (el.offsetParent === null) continue;
    const cid = normalizeUuid(el.getAttribute('data-cascade-id'));
    if (cid) ids.add(cid);
  }
  return [...ids];
}

function getVisibleSidebarConversationIds() {
  const ids = new Set();
  for (const row of qa('[data-testid="conversation-row-sidebar"][data-cascade-id]')) {
    if (row.offsetParent === null) continue;
    const cid = String(row.getAttribute('data-cascade-id') || row.dataset?.cascadeId || '').trim();
    if (cid) ids.add(cid);
    if (ids.size >= 200) break;
  }
  return [...ids];
}

function jumpToConversation(cid) {
  if (!cid) return false;
  const row = [...qa(`[data-testid="conversation-row-sidebar"][data-cascade-id="${cid}"]`)].find((el) => el.offsetParent !== null)
    || qs(`[data-testid="conversation-row-sidebar"][data-cascade-id="${cid}"]`);
  if (row) {
    safe(() => (qs('a', row) || row).click?.());
    return true;
  }
  if (win.history?.pushState) {
    safe(() => {
      win.history.pushState({}, '', `/c/${cid}`);
      const Pop = win.PopStateEvent || G.PopStateEvent;
      if (Pop) win.dispatchEvent(new Pop('popstate'));
    });
    return true;
  }
  return false;
}

function findMainComposerBox() {
  const boxes = [...qa(BOX_SEL)].filter((el) => !inSide(el) && el.offsetParent !== null);
  return boxes.find((el) => !el.closest?.('[data-pane-unfocused]')) || boxes[0] || null;
}

function findMainEditor() {
  const box = findMainComposerBox();
  if (!box) return null;
  const ed = qs(CE_SEL, box);
  return ed && !inSide(ed) ? ed : null;
}

function isSessionStreaming() {
  const box = findMainComposerBox();
  if (!box) return false;
  return [...qa(STOP_SEL, box)].some((el) => !inSide(el) && el.offsetParent !== null);
}

function fireEvt(ed, ctor, type, init) {
  if (!ed?.dispatchEvent) return;
  const C = win[ctor] || G[ctor];
  let ev = C && safe(() => new C(type, init));
  if (!ev) {
    const E = win.Event || G.Event;
    ev = (E && safe(() => new E(type, init))) || { type };
    for (const k in init) if (!(k in ev)) safe(() => (ev[k] = init[k]));
  }
  safe(() => ed.dispatchEvent(ev));
}

function insertText(ed, text) {
  if (!ed || !text) return;
  safe(() => ed.focus?.());
  let emit = false;
  if (isField(ed)) {
    const v = String(ed.value || '') + text;
    const proto = win['HTML' + (/^I/i.test(ed.tagName) ? 'Input' : 'TextArea') + 'Element']?.prototype;
    const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) safe(() => setter.call(ed, v));
    else ed.value = v;
    emit = true;
  } else {
    safe(() => {
      const sel = win.getSelection?.() || doc.getSelection?.();
      if (sel?.removeAllRanges && doc.createRange) {
        const r = doc.createRange();
        r.selectNodeContents(ed);
        r.collapse(false);
        sel.removeAllRanges();
        sel.addRange(r);
      }
    });
    if (safe(() => doc.execCommand?.('insertText', false, text)) !== true) {
      ed.textContent = String(ed.textContent || '') + text;
      emit = true;
    }
  }
  if (emit) fireEvt(ed, 'InputEvent', 'input', { bubbles: true, inputType: 'insertText', data: text });
}

function clickSendOrEnter(ed) {
  const box = findMainComposerBox();
  for (const sc of [box, doc]) {
    if (!sc) continue;
    const sendBtn = [...qa(SEND_SEL, sc)].find(
      (b) => !inSide(b) && !b.disabled && b.getAttribute?.('aria-disabled') !== 'true',
    );
    if (sendBtn?.click) {
      safe(() => sendBtn.click());
      return { ok: true, method: 'click-send-button' };
    }
  }
  fireEvt(ed, 'KeyboardEvent', 'keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true });
  return { ok: true, method: 'enter-key' };
}

async function submitCompactCommand({ requireEmpty = true, instruction = '', expectedCid = '' } = {}) {
  const ed = findMainEditor();
  if (!ed) return { ok: false, reason: 'no-composer' };
  if (isSessionStreaming()) return { ok: false, reason: 'streaming' };
  if (requireEmpty && editorText(ed).length > 0) return { ok: false, reason: 'draft-not-empty' };

  const startCid = getConversationId();
  if (!startCid) return { ok: false, reason: 'no-conversation' };
  if (expectedCid && startCid !== expectedCid) return { ok: false, reason: 'session-changed' };
  insertText(ed, '/compact');

  let pickEl = null;
  for (let i = 0; i < 12 && !pickEl; i++) {
    await sleep(45);
    if (getConversationId() !== startCid) return { ok: false, reason: 'session-changed' };
    for (const opt of qa(SLASH_SEL)) {
      if (opt.getAttribute?.('aria-disabled') === 'true') continue;
      const lblEl = qs('[data-testid="menu-option-label"]', opt);
      const lbl = String(lblEl?.textContent || opt.textContent || '').trim().toLowerCase();
      if (lbl === 'compact' || lbl === '/compact' || /(?:^|\s)\/?compact(?:\s|$)/i.test(lbl)) {
        pickEl = lblEl || opt;
        break;
      }
    }
  }
  if (pickEl?.click) safe(() => pickEl.click());
  await sleep(75);
  if (getConversationId() !== startCid) return { ok: false, reason: 'session-changed' };

  const cleanInstr = String(instruction || '').trim();
  if (cleanInstr) {
    const curRaw = editorRawText(ed);
    insertText(ed, `${curRaw.length > 0 && !/\s$/.test(curRaw) ? ' ' : ''}${cleanInstr}`);
    await sleep(45);
    if (getConversationId() !== startCid) return { ok: false, reason: 'session-changed' };
  }
  return clickSendOrEnter(ed);
}

async function submitKeepWarmPrompt(promptText, { requireEmpty = true, expectedCid = '' } = {}) {
  const ed = findMainEditor();
  if (!ed) return { ok: false, reason: 'no-composer' };
  if (isSessionStreaming()) return { ok: false, reason: 'streaming' };
  if (requireEmpty && editorText(ed).length > 0) return { ok: false, reason: 'draft-not-empty' };

  const startCid = getConversationId();
  if (!startCid) return { ok: false, reason: 'no-conversation' };
  if (expectedCid && startCid !== expectedCid) return { ok: false, reason: 'session-changed' };
  insertText(ed, promptText);
  await sleep(60);
  if (getConversationId() !== startCid) return { ok: false, reason: 'session-changed' };
  return clickSendOrEnter(ed);
}

async function executeDetourCompact(target, { getActivityTs, keepWarmPrompt, onStateChange }) {
  if (!target?.conversationId) return { ok: false, reason: 'invalid-target' };
  const origCid = getConversationId();
  if (!origCid || origCid === target.conversationId) return { ok: false, reason: 'same-session' };

  const activityAtStart = getActivityTs();
  const isInterrupted = () => getActivityTs() > activityAtStart;
  onStateChange(true);
  try {
    jumpToConversation(target.conversationId);
    let arrived = false;
    for (let i = 0; i < 20; i++) {
      await sleep(100);
      if (isInterrupted()) { jumpToConversation(origCid); return { ok: false, reason: 'user-interrupted' }; }
      if (getConversationId() === target.conversationId) { arrived = true; break; }
    }
    if (!arrived) { jumpToConversation(origCid); return { ok: false, reason: 'nav-timeout' }; }

    let ready = false;
    for (let i = 0; i < 12; i++) {
      await sleep(100);
      if (isInterrupted()) { jumpToConversation(origCid); return { ok: false, reason: 'user-interrupted' }; }
      if (findMainEditor()) { ready = true; break; }
    }
    if (!ready) { jumpToConversation(origCid); return { ok: false, reason: 'no-composer' }; }

    await sleep(150);
    if (isInterrupted()) { jumpToConversation(origCid); return { ok: false, reason: 'user-interrupted' }; }

    const res = target.detourKind === 'keepalive'
      ? await submitKeepWarmPrompt(keepWarmPrompt, { requireEmpty: true, expectedCid: target.conversationId })
      : await submitCompactCommand({ requireEmpty: true, instruction: '', expectedCid: target.conversationId });
    if (res.ok) await sleep(450);
    jumpToConversation(origCid);
    await sleep(200);
    return res;
  } finally {
    onStateChange(false);
  }
}
