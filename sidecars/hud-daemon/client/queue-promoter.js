// QueuedMessagesCard inspection & Send-Now promotion when Antigravity queues due to background tasks.

function getQueuedMsgRows(box = findMainComposerBox()) {
  return box ? [...qa(QUEUED_ROW_SEL, box)].filter((el) => !inSide(el)) : [];
}

function getQueuedMsgIds(box = findMainComposerBox()) {
  const ids = new Set();
  for (const row of getQueuedMsgRows(box)) {
    const id = String(row.getAttribute?.('data-queued-msg-id') || '').trim();
    if (id) ids.add(id);
  }
  return ids;
}

function getQueuedRowText(row) {
  if (!row) return '';
  const clip = qs('[data-queued-text-clip]', row);
  if (clip) return String(clip.textContent || '');
  if (!row.children?.length) return String(row.textContent || '');
  let out = '';
  for (const ch of row.children) {
    if (ch?.matches?.(QUEUED_DEC_SEL) || ch?.getAttribute?.('data-no-drag') !== null) continue;
    out += String(ch?.textContent || '') + ' ';
  }
  return out;
}

function matchesQueuedCommandRow(row, kind, expectedText = '') {
  const raw = getQueuedRowText(row).replace(/\s+/g, ' ').trim();
  if (!raw) return false;
  const txt = raw.replace(/^\d+\s*/, '');
  if (kind === 'compact') return /^\/?compact(?:\s|$)/i.test(txt);
  if (kind === 'keepalive') {
    const low = txt.toLowerCase();
    const prefix = String(expectedText || '').replace(/\s+/g, ' ').trim().slice(0, 24).toLowerCase();
    return low.includes('[cache-keepalive]') || (prefix.length >= 6 && low.startsWith(prefix));
  }
  return false;
}

function hasQueuedCommand(kind, expectedText = '') {
  return getQueuedMsgRows().some((row) => matchesQueuedCommandRow(row, kind, expectedText));
}

function findNewQueuedCommandRow(box, preQueuedIds, kind, expectedText = '') {
  const rows = getQueuedMsgRows(box);
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    const id = String(row.getAttribute?.('data-queued-msg-id') || '').trim();
    if (id && preQueuedIds?.has?.(id)) continue;
    if (matchesQueuedCommandRow(row, kind, expectedText)) return row;
  }
  return null;
}

async function promoteNewlyQueuedCommand({
  preQueuedIds,
  kind,
  expectedText = '',
  startCid = '',
  shouldAbort = null,
  detectMs = 700,
  promoteMs = 2400,
} = {}) {
  const detectDeadline = Date.now() + detectMs;
  let detected = false;
  while (Date.now() < detectDeadline) {
    await sleep(50);
    if (startCid && getConversationId() !== startCid) return { status: 'session-changed' };
    if (shouldAbort?.()) return { status: 'aborted' };
    if (findNewQueuedCommandRow(findMainComposerBox(), preQueuedIds, kind, expectedText)) {
      detected = true;
      break;
    }
    if (isSessionStreaming()) return { status: 'not-queued' };
  }
  if (!detected) return { status: 'not-queued' };

  const promoteDeadline = Date.now() + promoteMs;
  let clickedCount = 0;
  let lastClickAt = 0;
  while (Date.now() < promoteDeadline) {
    if (startCid && getConversationId() !== startCid) return { status: 'session-changed' };
    if (shouldAbort?.()) return { status: 'aborted' };
    const box = findMainComposerBox();
    const row = findNewQueuedCommandRow(box, preQueuedIds, kind, expectedText);
    if (!row) return { status: clickedCount > 0 ? 'promoted' : 'not-queued' };

    if (isSessionStreaming()) {
      if (clickedCount === 0) return { status: 'queued-streaming' };
    } else if (clickedCount === 0 || (clickedCount < 2 && Date.now() - lastClickAt >= 600)) {
      const expandBtn = qs(QUEUED_EXPAND_SEL, box);
      if (expandBtn?.getAttribute?.('aria-expanded') === 'false' && expandBtn.click) {
        safe(() => expandBtn.click());
      }
      const listEl = row.closest?.(QUEUED_LIST_SEL) || qs(QUEUED_LIST_SEL, box);
      const listBusy = listEl?.getAttribute?.('aria-busy') === 'true';
      const sendNowBtn = qs(QUEUED_SEND_NOW_SEL, row);
      if (!listBusy && sendNowBtn && !sendNowBtn.disabled && sendNowBtn.getAttribute?.('aria-disabled') !== 'true' && sendNowBtn.click) {
        safe(() => sendNowBtn.click());
        clickedCount += 1;
        lastClickAt = Date.now();
      }
    }
    await sleep(60);
  }
  const finalRow = findNewQueuedCommandRow(findMainComposerBox(), preQueuedIds, kind, expectedText);
  if (!finalRow) return { status: clickedCount > 0 ? 'promoted' : 'not-queued' };
  return { status: 'queued-not-sent' };
}

function finalizeQueuedSubmit(sendRes, promo) {
  if (promo.status === 'not-queued') return sendRes;
  if (promo.status === 'promoted') return { ok: true, method: `${sendRes.method}+send-now`, promotedFromQueue: true };
  if (promo.status === 'aborted') return { ok: false, reason: 'user-interrupted' };
  return { ok: false, reason: promo.status || 'queued-not-sent' };
}
