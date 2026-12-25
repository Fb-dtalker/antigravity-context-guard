// Declarative zero-dependency DOM micro-primitives & environment helpers.
const STYLE_ID = 'ag-ctx-guard-style';
const TIP_ID = 'ag-ctx-guard-tip';
const HOST_ATTR = 'data-ag-ctx-guard';
const BOX_SEL = '[data-testid="agent-input-box"], .surface-composer-card';
const CE_SEL = '[data-lexical-editor="true"], [contenteditable="true"], textarea';
const STOP_SEL = '[data-testid="stop-button"], [data-testid="cancel-button"], [data-testid="input-cancel-button"]';
const SLASH_SEL = '[id^="typeahead-item-"][role="option"], [role="listbox"] [role="option"], [data-testid="slash-command-menu"] [role="option"]';
const SEND_SEL = '[data-testid="input-send-button"], [data-testid="send-button"], [data-testid="agent-input-box"] button[type="submit"]';
const SIDE_SEL = '[data-side-panel-focus-scope="true"], [data-testid="side-question-panel"]';
const UUID_RE = /\/c\/([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})/i;
const DISMISSED_TOAST_KEY = 'agCtxGuard.dismissedNotices.v1';

const safe = (fn) => { try { return fn(); } catch { return undefined; } };
const qs = (sel, rootEl = doc) => rootEl?.querySelector?.(sel) || null;
const qa = (sel, rootEl = doc) => rootEl?.querySelectorAll?.(sel) || [];
const inSide = (el) => !!el?.closest?.(SIDE_SEL);
const isField = (el) => /^(INPUT|TEXTAREA)$/i.test(el?.tagName || '');
const editorRawText = (ed) => String(isField(ed) ? (ed.value ?? '') : (ed.textContent ?? '')).replace(/\u200B/g, '');
const editorText = (ed) => editorRawText(ed).trim();
const sleep = (ms) => new Promise((r) => win.setTimeout(r, ms));
const isTrustedUserEvent = (e) => !e || e.isTrusted !== false;

function detectTheme() {
  const cls = `${doc.documentElement?.className || ''} ${doc.body?.className || ''}`;
  const attr = doc.documentElement?.getAttribute('data-ag-cs-theme') || '';
  return (attr === 'light' || /(?:^|\s)(?:light|theme-light|light-theme)(?:\s|$)/i.test(cls)) ? 'light' : 'dark';
}

function markNoTranslate(el) {
  el.setAttribute('translate', 'no');
  el.setAttribute('data-no-translate', 'true');
  el.setAttribute('data-ag-localization-skip', 'true');
  el.setAttribute('data-ag-owned', '1');
  return el;
}

function appendChildren(parent, items) {
  for (const child of items) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) appendChildren(parent, child);
    else if (typeof child === 'string' || typeof child === 'number') parent.appendChild(doc.createTextNode(String(child)));
    else parent.appendChild(child);
  }
}

/**
 * Tiny declarative hyperscript helper (zero XSS: text nodes only, never innerHTML).
 */
function h(tag, props, ...children) {
  const el = doc.createElement(tag);
  if (props && typeof props === 'object') {
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class' || k === 'className') el.className = String(v);
      else if (k === 'hidden') el.hidden = Boolean(v);
      else if (k === 'tabIndex' || k === 'type' || k === 'placeholder' || k === 'value' || k === 'id') el[k] = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  appendChildren(el, children);
  return el;
}

function mountChildren(el, ...children) {
  el.textContent = '';
  appendChildren(el, children);
  return el;
}
