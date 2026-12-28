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
const QUEUED_ROW_SEL = '[data-queued-msg-id]';
const QUEUED_LIST_SEL = '[data-testid="queued-messages-list"]';
const QUEUED_EXPAND_SEL = '[data-testid="queued-messages-expand-button"]';
const QUEUED_SEND_NOW_SEL = 'button[data-queued-action="send-now"]';
const QUEUED_DEC_SEL = '[data-testid="queued-decorators"]';
const TAKEOVER_SEL = '[data-testid="interaction-takeover-card"]';
const UUID_RE = /\/c\/([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})/i;
const FORKED_UUID_RE = /\/forked\/[\da-f-]+\/([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})/i;
const EXACT_UUID_RE = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const NON_CONV_ROUTE_RE = /^\/(?:$|feeds|settings|customizations|sidecars|onboarding|chatski-connect|view|battle)(?:\/|$)/i;
const DISMISSED_TOAST_KEY = 'agCtxGuard.dismissedNotices.v1';
const LAST_MODE_KEY = 'agCtxGuard.lastMode.v1';
const VALID_AUTO_MODES = new Set(['on', 'bg', 'off']);
const sessionModeMem = new Map();
let lastModeMem = null;

const safe = (fn) => { try { return fn(); } catch { return undefined; } };
const normalizeUuid = (v) => { const s = String(v || '').trim(); return EXACT_UUID_RE.test(s) ? s : ''; };
const modeStorageKey = (cid) => `agCtxGuard.mode.v3.${cid}`;
const legacyAutoKey = (cid) => `agCtxGuard.auto.v2.${cid}`;
const readSessionAutoMode = (cid) => {
  if (!cid) return null;
  const stored = safe(() => win.localStorage?.getItem(modeStorageKey(cid)));
  if (VALID_AUTO_MODES.has(stored)) return stored;
  return sessionModeMem.get(cid) || null;
};
const readLegacyAutoMode = (cid) => {
  if (!cid) return null;
  const legacy = safe(() => win.localStorage?.getItem(legacyAutoKey(cid)));
  return legacy === '1' ? 'on' : (legacy === '0' ? 'off' : null);
};
const writeSessionAutoMode = (cid, mode) => {
  if (!cid || !VALID_AUTO_MODES.has(mode)) return;
  sessionModeMem.set(cid, mode);
  safe(() => win.localStorage?.setItem(modeStorageKey(cid), mode));
  safe(() => win.localStorage?.setItem(legacyAutoKey(cid), mode === 'off' ? '0' : '1'));
};
const readLastAutoMode = () => {
  const stored = safe(() => win.localStorage?.getItem(LAST_MODE_KEY));
  return VALID_AUTO_MODES.has(stored) ? stored : lastModeMem;
};
const writeLastAutoMode = (mode) => {
  if (!VALID_AUTO_MODES.has(mode)) return;
  lastModeMem = mode;
  safe(() => win.localStorage?.setItem(LAST_MODE_KEY, mode));
};
const loadDismissedNoticeKeys = () => {
  try {
    const arr = JSON.parse(win.localStorage?.getItem(DISMISSED_TOAST_KEY) || '[]');
    return new Set(Array.isArray(arr) ? arr.slice(-80) : []);
  } catch { return new Set(); }
};
const persistDismissedNoticeKeys = (set) => {
  safe(() => win.localStorage?.setItem(DISMISSED_TOAST_KEY, JSON.stringify([...set].slice(-80))));
};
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
