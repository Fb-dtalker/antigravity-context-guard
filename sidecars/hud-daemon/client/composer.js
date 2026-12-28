// Composer editor input automation, command submission, and 1-second background detour engine.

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

function clearEditorDraftIfMatches(ed, expectedPrefixes) {
  if (!ed) return false;
  const cur = editorText(ed);
  if (!cur) return false;
  const lowCur = cur.toLowerCase();
  const prefixes = Array.isArray(expectedPrefixes) ? expectedPrefixes : [expectedPrefixes];
  const matched = prefixes.some((p) => {
    const low = String(p || '').trim().toLowerCase();
    return low && (lowCur.startsWith(low) || low.startsWith(lowCur));
  });
  if (!matched) return false;
  safe(() => ed.focus?.());
  if (isField(ed)) {
    const proto = win['HTML' + (/^I/i.test(ed.tagName) ? 'Input' : 'TextArea') + 'Element']?.prototype;
    const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) safe(() => setter.call(ed, ''));
    else ed.value = '';
    fireEvt(ed, 'InputEvent', 'input', { bubbles: true, inputType: 'deleteContentBackward', data: null });
    return true;
  }
  let deleted = false;
  safe(() => {
    const sel = win.getSelection?.() || doc.getSelection?.();
    if (sel?.removeAllRanges && doc.createRange) {
      const r = doc.createRange();
      r.selectNodeContents(ed);
      sel.removeAllRanges();
      sel.addRange(r);
    }
    deleted = doc.execCommand?.('delete', false) === true;
  });
  if (!deleted || editorText(ed).length > 0) {
    ed.textContent = '';
    fireEvt(ed, 'InputEvent', 'input', { bubbles: true, inputType: 'deleteContentBackward', data: null });
  }
  return true;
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

function checkSubmitPreconditions({ requireEmpty, expectedCid }) {
  const ed = findMainEditor();
  if (!ed) return { error: { ok: false, reason: 'no-composer' } };
  if (isSessionStreaming()) return { error: { ok: false, reason: 'streaming' } };
  if (hasBlockingTakeover()) return { error: { ok: false, reason: 'interaction-pending' } };
  if (requireEmpty && editorText(ed).length > 0) return { error: { ok: false, reason: 'draft-not-empty' } };
  const startCid = getConversationId();
  if (!startCid) return { error: { ok: false, reason: 'no-conversation' } };
  if (expectedCid && startCid !== expectedCid) return { error: { ok: false, reason: 'session-changed' } };
  return { ed, startCid };
}

async function submitCompactCommand({ requireEmpty = true, instruction = '', expectedCid = '', shouldAbort = null } = {}) {
  const pre = checkSubmitPreconditions({ requireEmpty, expectedCid });
  if (pre.error) return pre.error;
  const { ed, startCid } = pre;

  insertText(ed, '/compact');
  const cleanupCompactDraft = () => { if (requireEmpty) clearEditorDraftIfMatches(ed, ['/compact', 'compact']); };
  let pickEl = null;
  for (let i = 0; i < 12 && !pickEl; i++) {
    await sleep(45);
    if (getConversationId() !== startCid) return { ok: false, reason: 'session-changed' };
    if (shouldAbort?.()) { cleanupCompactDraft(); return { ok: false, reason: 'user-interrupted' }; }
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
  if (shouldAbort?.()) { cleanupCompactDraft(); return { ok: false, reason: 'user-interrupted' }; }

  const cleanInstr = String(instruction || '').trim();
  if (cleanInstr) {
    const curRaw = editorRawText(ed);
    insertText(ed, `${curRaw.length > 0 && !/\s$/.test(curRaw) ? ' ' : ''}${cleanInstr}`);
    await sleep(45);
    if (getConversationId() !== startCid) return { ok: false, reason: 'session-changed' };
    if (shouldAbort?.()) { cleanupCompactDraft(); return { ok: false, reason: 'user-interrupted' }; }
  }

  const preQueuedIds = getQueuedMsgIds(findMainComposerBox());
  const sendRes = clickSendOrEnter(ed);
  const promo = await promoteNewlyQueuedCommand({ preQueuedIds, kind: 'compact', startCid, shouldAbort });
  return finalizeQueuedSubmit(sendRes, promo);
}

async function submitKeepWarmPrompt(promptText, { requireEmpty = true, expectedCid = '', shouldAbort = null } = {}) {
  const pre = checkSubmitPreconditions({ requireEmpty, expectedCid });
  if (pre.error) return pre.error;
  const { ed, startCid } = pre;

  insertText(ed, promptText);
  await sleep(60);
  if (getConversationId() !== startCid) return { ok: false, reason: 'session-changed' };
  if (shouldAbort?.()) {
    if (requireEmpty) clearEditorDraftIfMatches(ed, [promptText.slice(0, 24), '[cache-keepalive]']);
    return { ok: false, reason: 'user-interrupted' };
  }

  const preQueuedIds = getQueuedMsgIds(findMainComposerBox());
  const sendRes = clickSendOrEnter(ed);
  const promo = await promoteNewlyQueuedCommand({ preQueuedIds, kind: 'keepalive', expectedText: promptText, startCid, shouldAbort });
  return finalizeQueuedSubmit(sendRes, promo);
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
      ? await submitKeepWarmPrompt(keepWarmPrompt, { requireEmpty: true, expectedCid: target.conversationId, shouldAbort: isInterrupted })
      : await submitCompactCommand({ requireEmpty: true, instruction: '', expectedCid: target.conversationId, shouldAbort: isInterrupted });
    if (res.ok) await sleep(res.promotedFromQueue ? 250 : 200);
    jumpToConversation(origCid);
    await sleep(200);
    return res;
  } finally {
    onStateChange(false);
  }
}
