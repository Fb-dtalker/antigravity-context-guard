// Antigravity DOM session identification, pane/sidebar discovery, navigation, and busy checks.

function findMainComposerBox() {
  const boxes = [...qa(BOX_SEL)].filter((el) => !inSide(el) && el.offsetParent !== null);
  return boxes.find((el) => !el.closest?.('[data-pane-unfocused]')) || boxes[0] || null;
}

function pageHasFocus() {
  return !doc.hidden && safe(() => doc.hasFocus()) === true;
}

function isForegroundComposer() {
  const box = findMainComposerBox();
  return pageHasFocus() && !!box && !box.closest?.('[data-pane-unfocused]');
}

function safeForBackground(cid, editor) {
  const box = findMainComposerBox();
  const view = box?.closest?.('[data-testid="conversation-view"][data-cascade-id]');
  if (typeof safe(() => doc.hasFocus()) !== 'boolean') return false;
  if (!cid || !view || normalizeUuid(view.getAttribute('data-cascade-id')) !== cid || !editor) return false;
  if (editorRawText(editor).length || isSessionStreaming() || hasBlockingTakeover() || getQueuedMsgRows(box).length) return false;
  const pending = qs([
    '[data-attachment-id]', '[data-testid*="attachment-chip"]', '[data-testid*="attachment-preview"]',
    '[data-testid*="attached-file"]', '[data-lexical-decorator]', '[aria-busy="true"]',
  ].join(', '), box);
  return !pending && ![...qa('input[type="file"]', box)].some((input) => input.files?.length);
}

function findMainEditor() {
  const box = findMainComposerBox();
  if (!box) return null;
  const ed = qs(CE_SEL, box);
  return ed && !inSide(ed) ? ed : null;
}

function getConversationId() {
  // 1. Authoritative composer-scope check (new-conversation containers never inherit sidebar rows).
  const box = findMainComposerBox();
  if (box) {
    const dropId = String(box.closest?.('[data-chat-drop-id]')?.getAttribute?.('data-chat-drop-id') || '').trim();
    if (/^new-conversation/i.test(dropId)) return '';
    const viewEl = box.closest?.('[data-testid="conversation-view"][data-cascade-id]');
    if (viewEl) return normalizeUuid(viewEl.getAttribute?.('data-cascade-id'));
    const dropUuid = normalizeUuid(dropId);
    if (dropUuid) return dropUuid;
  }

  // 2. SPA URL route (/c/<uuid> or /forked/<src>/<newUuid>).
  const pathname = String(win.location?.pathname || '');
  const m = pathname.match(UUID_RE) || pathname.match(FORKED_UUID_RE);
  if (m?.[1]) return m[1];
  if (NON_CONV_ROUTE_RE.test(pathname)) return '';

  // 3. Embedded host fallback: visible conversation-view or explicitly selected sidebar row.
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

function isSessionStreaming() {
  const box = findMainComposerBox();
  if (!box) return false;
  return [...qa(STOP_SEL, box)].some((el) => !inSide(el) && el.offsetParent !== null);
}

function hasBlockingTakeover() {
  const box = findMainComposerBox();
  const scope = box?.closest?.('[data-testid="conversation-view"]') || doc;
  return [...qa(TAKEOVER_SEL, scope)].some((el) => !inSide(el) && el.offsetParent !== null);
}
