(function (root) {
  'use strict';

  const HUD_VERSION = '2.2.0';
  const G = root || (typeof globalThis !== 'undefined' ? globalThis : window);
  if (!G || !G.document) return;
  const doc = G.document;
  const win = G.window || G;

  // Idempotent hot-replace on version upgrade or re-injection
  if (G.__agCtxGuardHud && typeof G.__agCtxGuardHud.destroy === 'function') {
    if (G.__agCtxGuardVersion === HUD_VERSION && doc.querySelector('[data-ag-ctx-guard="1"]')) {
      return;
    }
    try { G.__agCtxGuardHud.destroy(); } catch {}
  }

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

  const CSS = `
[data-ag-ctx-guard="1"] {
  --cg-bg: rgba(18, 22, 32, 0.86);
  --cg-menu-bg: rgba(15, 20, 30, 0.96);
  --cg-border: rgba(148, 163, 184, 0.22);
  --cg-fg: #e2e8f0;
  --cg-muted: #94a3b8;
  --cg-ok: #34d399;
  --cg-warn: #f59e0b;
  --cg-danger: #f87171;
  --cg-cold: #60a5fa;
  --cg-track: rgba(148, 163, 184, 0.18);
  --cg-chip: rgba(148, 163, 184, 0.12);
  --cg-chip-hover: rgba(148, 163, 184, 0.24);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 3px 9px;
  margin: 0 2px 5px 2px;
  border-radius: 9px;
  border: 1px solid var(--cg-border);
  background: var(--cg-bg);
  backdrop-filter: blur(10px);
  color: var(--cg-fg);
  font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-size: 11px;
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
  user-select: none;
  position: relative;
  z-index: 12;
  transition: border-color 0.2s ease, background 0.2s ease;
}
[data-ag-ctx-guard="1"][data-theme="light"] {
  --cg-bg: rgba(248, 250, 252, 0.92);
  --cg-menu-bg: rgba(255, 255, 255, 0.98);
  --cg-border: rgba(15, 23, 42, 0.14);
  --cg-fg: #0f172a;
  --cg-muted: #475569;
  --cg-ok: #059669;
  --cg-warn: #d97706;
  --cg-danger: #dc2626;
  --cg-cold: #2563eb;
  --cg-track: rgba(15, 23, 42, 0.10);
  --cg-chip: rgba(15, 23, 42, 0.06);
  --cg-chip-hover: rgba(15, 23, 42, 0.14);
}
[data-ag-ctx-guard="1"][data-state="warn"] { border-color: rgba(245, 158, 11, 0.45); }
[data-ag-ctx-guard="1"][data-state="danger"] { border-color: rgba(248, 113, 113, 0.65); }
[data-ag-ctx-guard="1"][data-state="cold"] { border-color: rgba(96, 165, 250, 0.45); }
.cg-left, .cg-right {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.cg-meter {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.cg-bar {
  position: relative;
  width: 52px;
  height: 5px;
  border-radius: 999px;
  background: var(--cg-track);
  overflow: visible;
}
.cg-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--cg-ok);
  transition: width 0.25s ease, background 0.2s ease;
}
.cg-fill[data-tier="warn"] { background: var(--cg-warn); }
.cg-fill[data-tier="danger"] { background: var(--cg-danger); }
.cg-notch {
  position: absolute;
  top: -2px;
  bottom: -2px;
  width: 1.5px;
  background: rgba(245, 158, 11, 0.92);
  border-radius: 1px;
  pointer-events: none;
}
.cg-ctx-txt { font-weight: 600; color: var(--cg-fg); }
.cg-sep { opacity: 0.35; }
.cg-ttl {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-weight: 600;
}
.cg-ttl[data-state="ok"] { color: var(--cg-ok); }
.cg-ttl[data-state="warn"] { color: var(--cg-warn); }
.cg-ttl[data-state="danger"] { color: var(--cg-danger); animation: cgPulse 1.1s ease-in-out infinite; }
.cg-ttl[data-state="cold"] { color: var(--cg-cold); }
.cg-ttl[data-state="streaming"] { color: var(--cg-muted); }
.cg-cal-tag {
  font-size: 9.5px;
  font-weight: 600;
  padding: 0 4px;
  border-radius: 4px;
  border: 1px solid rgba(245, 158, 11, 0.45);
  color: var(--cg-warn);
  background: rgba(245, 158, 11, 0.10);
  line-height: 1.45;
}
.cg-cal-tag[data-source="default"] {
  border-color: var(--cg-border);
  color: var(--cg-muted);
  background: transparent;
}
.cg-hit { color: var(--cg-muted); font-size: 10.5px; }
.cg-cmp-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.cg-cmp-btn {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
  border-right: none;
}
.cg-cmp-caret {
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
  padding: 1px 4px;
}
.cg-cmp-menu {
  position: absolute;
  right: 0;
  bottom: calc(100% + 6px);
  min-width: 256px;
  max-width: 320px;
  padding: 6px;
  border-radius: 10px;
  border: 1px solid var(--cg-border);
  background: var(--cg-menu-bg);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.38);
  backdrop-filter: blur(12px);
  z-index: 42;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cg-cmp-custom {
  display: flex;
  align-items: center;
  gap: 4px;
  padding-top: 4px;
  border-top: 1px solid var(--cg-border);
}
.cg-cmp-input {
  flex: 1 1 auto;
  min-width: 0;
  border: 1px solid var(--cg-border);
  background: var(--cg-chip);
  color: var(--cg-fg);
  border-radius: 6px;
  padding: 3px 6px;
  font-size: 10.5px;
  outline: none;
  user-select: text;
}
.cg-cmp-input:focus {
  border-color: rgba(52, 211, 153, 0.65);
}
.cg-btn {
  appearance: none;
  border: 1px solid var(--cg-border);
  background: var(--cg-chip);
  color: var(--cg-fg);
  border-radius: 6px;
  padding: 1px 6px;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
  line-height: 1.4;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.cg-btn:hover { background: var(--cg-chip-hover); }
.cg-btn[data-on="1"] {
  border-color: rgba(52, 211, 153, 0.55);
  color: var(--cg-ok);
}
.cg-btn[data-cancel="1"] {
  border-color: rgba(248, 113, 113, 0.65);
  color: var(--cg-danger);
}
.cg-btn[data-suggest="1"] {
  border-color: rgba(245, 158, 11, 0.72);
  color: var(--cg-warn);
  background: rgba(245, 158, 11, 0.14);
}
.cg-left {
  cursor: pointer;
}
.cg-stats-panel {
  position: absolute;
  left: 0;
  bottom: calc(100% + 6px);
  min-width: 316px;
  max-width: 386px;
  padding: 10px 12px;
  border-radius: 11px;
  border: 1px solid var(--cg-border);
  background: var(--cg-menu-bg);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.48);
  backdrop-filter: blur(14px);
  z-index: 44;
  display: flex;
  flex-direction: column;
  gap: 8px;
  color: var(--cg-fg);
}
.cg-stats-panel[hidden] {
  display: none !important;
}
.cg-sp-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 5px;
  border-bottom: 1px solid var(--cg-border);
}
.cg-sp-title {
  font-weight: 650;
  font-size: 11.5px;
}
.cg-sp-hitbar {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cg-sp-hitrow {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  font-size: 10.5px;
}
.cg-sp-track {
  width: 100%;
  height: 5px;
  border-radius: 999px;
  background: var(--cg-track);
  overflow: hidden;
}
.cg-sp-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--cg-ok);
}
.cg-sp-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}
.cg-sp-card {
  padding: 5px 7px;
  border-radius: 8px;
  border: 1px solid var(--cg-border);
  background: var(--cg-chip);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.cg-sp-ck {
  font-size: 9.5px;
  color: var(--cg-muted);
}
.cg-sp-cv {
  font-size: 11.5px;
  font-weight: 650;
  color: var(--cg-fg);
}
.cg-sp-cv[data-tone="ok"] { color: var(--cg-ok); }
.cg-sp-cv[data-tone="warn"] { color: var(--cg-warn); }
.cg-sp-turn {
  font-size: 10px;
  color: var(--cg-muted);
  padding: 4px 7px;
  border-radius: 7px;
  background: var(--cg-chip);
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.cg-sp-sec {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cg-sp-sec-title {
  font-size: 10px;
  color: var(--cg-muted);
  font-weight: 600;
}
.cg-sp-ttl-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 10.5px;
  padding: 2px 0;
}
.cg-sp-ttl-left {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.cg-sp-ttl-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
}
.cg-sp-reset-btn {
  appearance: none;
  border: 1px solid rgba(245, 158, 11, 0.52);
  background: rgba(245, 158, 11, 0.12);
  color: var(--cg-warn);
  border-radius: 5px;
  padding: 0 5px;
  font-size: 9.5px;
  font-weight: 600;
  cursor: pointer;
  line-height: 1.55;
}
.cg-sp-reset-btn:hover {
  background: rgba(245, 158, 11, 0.24);
}
.cg-bg-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.cg-bg-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: 1px solid var(--cg-border);
  background: var(--cg-chip);
  color: var(--cg-muted);
  border-radius: 6px;
  padding: 1px 6px;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
  line-height: 1.4;
}
.cg-bg-badge:hover { background: var(--cg-chip-hover); }
.cg-bg-badge[data-alert="warn"] {
  border-color: rgba(245, 158, 11, 0.65);
  color: var(--cg-warn);
}
.cg-bg-badge[data-alert="ok"] {
  border-color: rgba(52, 211, 153, 0.42);
  color: var(--cg-ok);
}
.cg-bg-menu {
  position: absolute;
  right: 0;
  bottom: calc(100% + 6px);
  min-width: 276px;
  max-width: 350px;
  padding: 5px;
  border-radius: 10px;
  border: 1px solid var(--cg-border);
  background: var(--cg-menu-bg);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.38);
  backdrop-filter: blur(12px);
  z-index: 40;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.cg-bg-menu-hdr {
  padding: 2px 6px 4px 6px;
  font-size: 10px;
  color: var(--cg-muted);
  border-bottom: 1px solid var(--cg-border);
}
.cg-bg-row {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--cg-fg);
  border-radius: 7px;
  padding: 5px 7px;
  text-align: left;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  width: 100%;
}
.cg-bg-row:hover { background: var(--cg-chip-hover); }
.cg-bg-row-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
  flex: 1 1 auto;
}
.cg-bg-row-meta {
  flex: 0 0 auto;
  font-size: 10px;
  color: var(--cg-muted);
  white-space: nowrap;
}
.cg-bg-row-meta[data-warn="1"] { color: var(--cg-warn); font-weight: 600; }
.cg-toast {
  position: absolute;
  left: 0;
  bottom: calc(100% + 6px);
  max-width: 100%;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 4px 9px;
  border-radius: 8px;
  border: 1px solid rgba(245, 158, 11, 0.62);
  background: var(--cg-menu-bg);
  color: var(--cg-warn);
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.34);
  font-size: 10.5px;
  font-weight: 600;
  z-index: 35;
  pointer-events: auto;
}
.cg-toast-close {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--cg-muted);
  cursor: pointer;
  padding: 0 2px;
  font-size: 12px;
  line-height: 1;
}
.cg-toast-close:hover { color: var(--cg-fg); }
.cg-banner {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--cg-warn);
  font-weight: 600;
}
.cg-banner[hidden], .cg-bg-badge[hidden], .cg-bg-menu[hidden], .cg-toast[hidden], .cg-cmp-menu[hidden], .cg-cal-tag[hidden] {
  display: none !important;
}
#${TIP_ID} {
  --cgt-bg: rgba(13, 18, 29, 0.94);
  --cgt-border: rgba(148, 163, 184, 0.24);
  --cgt-fg: #e2e8f0;
  --cgt-muted: #94a3b8;
  --cgt-ok: #34d399;
  --cgt-warn: #f59e0b;
  --cgt-danger: #f87171;
  --cgt-cold: #60a5fa;
  --cgt-divider: rgba(148, 163, 184, 0.14);
  --cgt-shadow: 0 14px 36px rgba(0, 0, 0, 0.56), 0 2px 8px rgba(0, 0, 0, 0.34), inset 0 1px 0 rgba(255, 255, 255, 0.06);
  position: fixed;
  inset: auto;
  margin: 0;
  padding: 9px 11px;
  min-width: 210px;
  max-width: 340px;
  border-radius: 10px;
  border: 1px solid var(--cgt-border);
  background: var(--cgt-bg);
  backdrop-filter: blur(16px) saturate(1.25);
  -webkit-backdrop-filter: blur(16px) saturate(1.25);
  box-shadow: var(--cgt-shadow);
  color: var(--cgt-fg);
  font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-size: 11px;
  line-height: 1.45;
  font-variant-numeric: tabular-nums;
  z-index: 2147483000;
  opacity: 0;
  transform: translateY(4px);
  transition: opacity 0.15s cubic-bezier(0.2, 0.8, 0.2, 1), transform 0.15s cubic-bezier(0.2, 0.8, 0.2, 1);
  overflow: visible;
}
#${TIP_ID}[data-theme="light"] {
  --cgt-bg: rgba(255, 255, 255, 0.96);
  --cgt-border: rgba(15, 23, 42, 0.14);
  --cgt-fg: #0f172a;
  --cgt-muted: #475569;
  --cgt-ok: #059669;
  --cgt-warn: #d97706;
  --cgt-danger: #dc2626;
  --cgt-cold: #2563eb;
  --cgt-divider: rgba(15, 23, 42, 0.09);
  --cgt-shadow: 0 12px 30px rgba(15, 23, 42, 0.16), 0 2px 6px rgba(15, 23, 42, 0.08);
}
#${TIP_ID}[data-open="1"] {
  opacity: 1;
  transform: translateY(0);
}
#${TIP_ID}[hidden] {
  display: none !important;
}
#${TIP_ID}::after {
  content: "";
  position: absolute;
  left: var(--cgt-arrow-x, 50%);
  width: 8px;
  height: 8px;
  background: var(--cgt-bg);
  border-right: 1px solid var(--cgt-border);
  border-bottom: 1px solid var(--cgt-border);
  transform: translateX(-50%) rotate(45deg);
  pointer-events: none;
}
#${TIP_ID}[data-place="top"]::after {
  bottom: -5px;
}
#${TIP_ID}[data-place="bottom"]::after {
  top: -5px;
  transform: translateX(-50%) rotate(225deg);
}
.cgt-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 5px;
}
.cgt-title {
  font-weight: 650;
  font-size: 11.5px;
  color: var(--cgt-fg);
  letter-spacing: 0.01em;
}
.cgt-pill {
  flex: 0 0 auto;
  font-size: 9.5px;
  font-weight: 650;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--cgt-border);
  color: var(--cgt-muted);
  background: rgba(148, 163, 184, 0.10);
}
.cgt-pill[data-tone="warn"] {
  border-color: rgba(245, 158, 11, 0.45);
  color: var(--cgt-warn);
  background: rgba(245, 158, 11, 0.12);
}
.cgt-pill[data-tone="ok"] {
  border-color: rgba(52, 211, 153, 0.45);
  color: var(--cgt-ok);
  background: rgba(52, 211, 153, 0.12);
}
.cgt-pill[data-tone="danger"] {
  border-color: rgba(248, 113, 113, 0.5);
  color: var(--cgt-danger);
  background: rgba(248, 113, 113, 0.12);
}
.cgt-rows {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.cgt-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  font-size: 10.5px;
}
.cgt-k {
  color: var(--cgt-muted);
  flex: 0 0 auto;
}
.cgt-v {
  color: var(--cgt-fg);
  font-weight: 600;
  text-align: right;
  word-break: break-word;
}
.cgt-v[data-tone="ok"] { color: var(--cgt-ok); }
.cgt-v[data-tone="warn"] { color: var(--cgt-warn); }
.cgt-v[data-tone="danger"] { color: var(--cgt-danger); }
.cgt-v[data-tone="cold"] { color: var(--cgt-cold); }
.cgt-foot {
  margin-top: 6px;
  padding-top: 5px;
  border-top: 1px solid var(--cgt-divider);
  color: var(--cgt-muted);
  font-size: 10px;
  line-height: 1.4;
}
@media (prefers-reduced-motion: reduce) {
  #${TIP_ID} { transition: none; transform: none; }
}
@keyframes cgPulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.52; }
}
`;

  const safe = (fn) => { try { return fn(); } catch { return undefined; } };
  const qs = (sel, rootEl = doc) => rootEl?.querySelector?.(sel) || null;
  const qa = (sel, rootEl = doc) => rootEl?.querySelectorAll?.(sel) || [];
  const inSide = (el) => !!el?.closest?.(SIDE_SEL);
  const isField = (el) => /^(INPUT|TEXTAREA)$/i.test(el?.tagName || '');
  const editorRawText = (ed) => String(isField(ed) ? (ed.value ?? '') : (ed.textContent ?? '')).replace(/\u200B/g, '');
  const editorText = (ed) => editorRawText(ed).trim();

  function formatMMSS(sec) {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n) => (n < 10 ? '0' + n : String(n));
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
  }

  function formatK(n) {
    const num = Number(n) || 0;
    if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
    if (num >= 1_000) return `${Math.round(num / 1_000)}k`;
    return String(Math.round(num));
  }

  function detectTheme() {
    const cls = `${doc.documentElement?.className || ''} ${doc.body?.className || ''}`;
    const attr = doc.documentElement?.getAttribute('data-ag-cs-theme') || '';
    if (attr === 'light' || /(?:^|\s)(?:light|theme-light|light-theme)(?:\s|$)/i.test(cls)) return 'light';
    return 'dark';
  }

  function getConversationId() {
    const m = String(win.location?.pathname || '').match(UUID_RE);
    if (m?.[1]) return m[1];
    const row = qs('[data-testid="conversation-row-sidebar"][data-selected="true"]');
    const cid = row?.getAttribute?.('data-cascade-id') || row?.dataset?.cascadeId || '';
    if (cid) return String(cid).trim();
    const casc = qs('[data-cascade-id]');
    return String(casc?.getAttribute?.('data-cascade-id') || '').trim();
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
    const row = qs(`[data-testid="conversation-row-sidebar"][data-cascade-id="${cid}"]`)
      || qs(`[data-cascade-id="${cid}"]`);
    if (row) {
      const link = qs('a', row) || row;
      safe(() => link.click?.());
      return true;
    }
    const targetPath = `/c/${cid}`;
    if (win.history?.pushState) {
      safe(() => {
        win.history.pushState({}, '', targetPath);
        const Pop = win.PopStateEvent || G.PopStateEvent;
        if (Pop) win.dispatchEvent(new Pop('popstate'));
      });
      return true;
    }
    return false;
  }

  function findMainComposerBox() {
    const boxes = [...qa(BOX_SEL)].filter((el) => !inSide(el) && el.offsetParent !== null);
    return boxes[0] || null;
  }

  function findMainEditor() {
    const box = findMainComposerBox();
    if (!box) return null;
    const ed = qs(CE_SEL, box);
    return ed && !inSide(ed) ? ed : null;
  }

  function isSessionStreaming() {
    return !!qs(STOP_SEL);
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

  const sleep = (ms) => new Promise((r) => win.setTimeout(r, ms));

  function clickSendOrEnter(ed) {
    const box = findMainComposerBox();
    let sendBtn = null;
    for (const sc of [box, doc]) {
      if (!sc) continue;
      for (const b of qa(SEND_SEL, sc)) {
        if (!inSide(b) && !b.disabled && b.getAttribute?.('aria-disabled') !== 'true') {
          sendBtn = b;
          break;
        }
      }
      if (sendBtn) break;
    }
    if (sendBtn?.click) {
      safe(() => sendBtn.click());
      return { ok: true, method: 'click-send-button' };
    }
    fireEvt(ed, 'KeyboardEvent', 'keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
    });
    return { ok: true, method: 'enter-key' };
  }

  /**
   * Submits `/compact` cleanly. By default `instruction` is empty ("bare /compact")
   * so Antigravity performs native Compact-and-Stop without generating an extra reply turn.
   */
  async function submitCompactCommand({ requireEmpty = true, instruction = '' } = {}) {
    const ed = findMainEditor();
    if (!ed) return { ok: false, reason: 'no-composer' };
    if (isSessionStreaming()) return { ok: false, reason: 'streaming' };
    if (requireEmpty && editorText(ed).length > 0) return { ok: false, reason: 'draft-not-empty' };

    const startCid = getConversationId();
    insertText(ed, '/compact');

    let pickEl = null;
    for (let i = 0; i < 12 && !pickEl; i++) {
      await sleep(45);
      if (startCid && getConversationId() !== startCid) return { ok: false, reason: 'session-changed' };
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
    if (startCid && getConversationId() !== startCid) return { ok: false, reason: 'session-changed' };

    const cleanInstr = String(instruction || '').trim();
    if (cleanInstr) {
      const curRaw = editorRawText(ed);
      const sep = curRaw.length > 0 && !/\s$/.test(curRaw) ? ' ' : '';
      insertText(ed, `${sep}${cleanInstr}`);
      await sleep(45);
      if (startCid && getConversationId() !== startCid) return { ok: false, reason: 'session-changed' };
    }

    return clickSendOrEnter(ed);
  }

  async function submitKeepWarmPrompt(promptText, { requireEmpty = true } = {}) {
    const ed = findMainEditor();
    if (!ed) return { ok: false, reason: 'no-composer' };
    if (isSessionStreaming()) return { ok: false, reason: 'streaming' };
    if (requireEmpty && editorText(ed).length > 0) return { ok: false, reason: 'draft-not-empty' };

    const startCid = getConversationId();
    insertText(ed, promptText);
    await sleep(60);
    if (startCid && getConversationId() !== startCid) return { ok: false, reason: 'session-changed' };
    return clickSendOrEnter(ed);
  }

  // Controller state
  let destroyed = false;
  let hostEl = null;
  let styleEl = null;
  let latestSnap = null;
  let lastRenderedCid = '';
  let lastSnapshotReceivedAt = 0;
  let lastUserTypingAt = 0;
  let lastGlobalActivityAt = Date.now();
  let graceDeadlineMs = 0;
  let graceEpochKey = '';
  let graceActionType = '';
  let graceTargetTitle = '';
  let statusFlashText = '';
  let statusFlashUntil = 0;
  let actionBusy = false;
  let detourInProgress = false;
  let bgMenuOpen = false;
  let cmpMenuOpen = false;
  let statsPanelOpen = false;
  let activeToastKey = '';
  let activeToastUntil = 0;
  const completedEpochs = new Set();
  const localRetryAfterMs = new Map();
  const pendingEvents = [];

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

  function loadDismissedNoticeSet() {
    try {
      const raw = win.localStorage?.getItem(DISMISSED_TOAST_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(arr) ? arr.slice(-80) : []);
    } catch {
      return new Set();
    }
  }
  const dismissedNoticeKeys = loadDismissedNoticeSet();

  function markNoticeDismissed(key) {
    if (!key) return;
    dismissedNoticeKeys.add(key);
    safe(() => {
      const arr = [...dismissedNoticeKeys].slice(-80);
      win.localStorage?.setItem(DISMISSED_TOAST_KEY, JSON.stringify(arr));
    });
  }

  // DOM refs
  let leftEl, fillEl, notchEl, ctxTxtEl, ttlEl, calTagEl, hitEl;
  let bannerEl, bannerTxtEl, cancelBtn;
  let bgWrapEl, bgBadgeEl, bgMenuEl;
  let cmpWrapEl, compactBtn, compactCaretBtn, cmpMenuEl, cmpCustomInput;
  let toastEl, toastTxtEl, toastCloseBtn;
  let statsPanelEl;
  let autoBtn;

  // Custom Glassmorphic Popover Tooltip controller (WCAG 1.4.13: dismissible, hoverable, persistent)
  let tipEl = null;
  let tipUsesPopover = false;
  let tipShowTimer = 0;
  let tipHideTimer = 0;
  let tipActiveTrigger = null;
  let tipActiveBuilder = null;

  function ensureTipEl() {
    if (tipEl && tipEl.isConnected) return tipEl;
    const old = doc.getElementById(TIP_ID);
    if (old) safe(() => old.remove());
    tipEl = markNoTranslate(doc.createElement('div'));
    tipEl.id = TIP_ID;
    tipEl.setAttribute('role', 'tooltip');
    tipEl.setAttribute('data-place', 'top');
    tipEl.hidden = true;

    // Progressive enhancement: native Popover API ("hint" preferred, fallback to "manual") for Top-Layer rendering
    tipUsesPopover = false;
    if (typeof tipEl.showPopover === 'function') {
      try {
        tipEl.setAttribute('popover', 'hint');
        if (tipEl.popover !== 'hint') tipEl.setAttribute('popover', 'manual');
        tipUsesPopover = true;
      } catch {
        try {
          tipEl.setAttribute('popover', 'manual');
          tipUsesPopover = true;
        } catch {
          tipEl.removeAttribute('popover');
        }
      }
    }

    // Hoverable tooltip: keep open when pointer moves onto the card itself
    tipEl.addEventListener('pointerenter', () => {
      if (tipHideTimer) { win.clearTimeout(tipHideTimer); tipHideTimer = 0; }
    });
    tipEl.addEventListener('pointerleave', () => {
      scheduleHideTip(110);
    });
    (doc.body || doc.documentElement).appendChild(tipEl);
    return tipEl;
  }

  function hideTipNow() {
    if (tipShowTimer) { win.clearTimeout(tipShowTimer); tipShowTimer = 0; }
    if (tipHideTimer) { win.clearTimeout(tipHideTimer); tipHideTimer = 0; }
    if (tipActiveTrigger) {
      safe(() => tipActiveTrigger.removeAttribute('aria-describedby'));
    }
    tipActiveTrigger = null;
    tipActiveBuilder = null;
    if (!tipEl) return;
    tipEl.setAttribute('data-open', '0');
    if (tipUsesPopover) {
      safe(() => { if (tipEl.matches?.(':popover-open')) tipEl.hidePopover(); });
    }
    tipEl.hidden = true;
  }

  function scheduleHideTip(delayMs = 120) {
    if (tipShowTimer) { win.clearTimeout(tipShowTimer); tipShowTimer = 0; }
    if (tipHideTimer) win.clearTimeout(tipHideTimer);
    tipHideTimer = win.setTimeout(() => {
      tipHideTimer = 0;
      hideTipNow();
    }, delayMs);
  }

  function renderTipContent(spec) {
    const el = ensureTipEl();
    el.setAttribute('data-theme', detectTheme());
    el.textContent = '';

    if (spec.title || spec.pill) {
      const hd = doc.createElement('div');
      hd.className = 'cgt-hd';
      const t = doc.createElement('span');
      t.className = 'cgt-title';
      t.textContent = spec.title || '';
      hd.appendChild(t);
      if (spec.pill) {
        const pill = doc.createElement('span');
        pill.className = 'cgt-pill';
        if (spec.pillTone) pill.setAttribute('data-tone', spec.pillTone);
        pill.textContent = spec.pill;
        hd.appendChild(pill);
      }
      el.appendChild(hd);
    }

    if (Array.isArray(spec.rows) && spec.rows.length > 0) {
      const list = doc.createElement('div');
      list.className = 'cgt-rows';
      for (const r of spec.rows) {
        const row = doc.createElement('div');
        row.className = 'cgt-row';
        const k = doc.createElement('span');
        k.className = 'cgt-k';
        k.textContent = r.k;
        const v = doc.createElement('span');
        v.className = 'cgt-v';
        if (r.tone) v.setAttribute('data-tone', r.tone);
        v.textContent = r.v;
        row.append(k, v);
        list.appendChild(row);
      }
      el.appendChild(list);
    }

    if (spec.foot) {
      const foot = doc.createElement('div');
      foot.className = 'cgt-foot';
      foot.textContent = spec.foot;
      el.appendChild(foot);
    }
  }

  function positionTip(triggerEl) {
    if (!tipEl || !triggerEl?.getBoundingClientRect) return;
    const tr = triggerEl.getBoundingClientRect();
    const trTip = tipEl.getBoundingClientRect();
    const vw = win.innerWidth || doc.documentElement?.clientWidth || 1280;
    const vh = win.innerHeight || doc.documentElement?.clientHeight || 800;
    const pad = 8;
    const gap = 8;

    const triggerCenterX = tr.left + tr.width / 2;
    let left = Math.round(triggerCenterX - trTip.width / 2);
    left = Math.max(pad, Math.min(vw - trTip.width - pad, left));

    let place = 'top';
    let top = Math.round(tr.top - trTip.height - gap);
    if (top < pad && tr.bottom + gap + trTip.height <= vh - pad) {
      place = 'bottom';
      top = Math.round(tr.bottom + gap);
    } else if (top < pad) {
      top = pad;
    }

    const arrowX = Math.max(14, Math.min(trTip.width - 14, Math.round(triggerCenterX - left)));
    tipEl.setAttribute('data-place', place);
    tipEl.style.left = `${left}px`;
    tipEl.style.top = `${top}px`;
    tipEl.style.setProperty('--cgt-arrow-x', `${arrowX}px`);
  }

  function showTipFor(triggerEl, builderFn) {
    if (destroyed || bgMenuOpen || cmpMenuOpen || statsPanelOpen) return;
    const spec = safe(() => builderFn());
    if (!spec) {
      hideTipNow();
      return;
    }
    const el = ensureTipEl();
    renderTipContent(spec);
    if (tipActiveTrigger && tipActiveTrigger !== triggerEl) {
      safe(() => tipActiveTrigger.removeAttribute('aria-describedby'));
    }
    tipActiveTrigger = triggerEl;
    tipActiveBuilder = builderFn;
    safe(() => triggerEl.setAttribute('aria-describedby', TIP_ID));

    el.hidden = false;
    if (tipUsesPopover) {
      safe(() => { if (!el.matches?.(':popover-open')) el.showPopover(); });
    }
    positionTip(triggerEl);
    win.requestAnimationFrame?.(() => {
      if (tipEl && !tipEl.hidden && tipActiveTrigger === triggerEl) {
        positionTip(triggerEl);
        tipEl.setAttribute('data-open', '1');
      }
    }) || el.setAttribute('data-open', '1');
  }

  function bindGlassTip(triggerEl, builderFn, { delayMs = 170 } = {}) {
    if (!triggerEl) return;
    triggerEl.addEventListener('pointerenter', () => {
      if (tipHideTimer) { win.clearTimeout(tipHideTimer); tipHideTimer = 0; }
      if (tipShowTimer) win.clearTimeout(tipShowTimer);
      // Instant handoff when moving directly between HUD controls while a tip is already visible
      const effDelay = tipEl && !tipEl.hidden ? 25 : delayMs;
      tipShowTimer = win.setTimeout(() => {
        tipShowTimer = 0;
        showTipFor(triggerEl, builderFn);
      }, effDelay);
    });
    triggerEl.addEventListener('pointerleave', () => {
      scheduleHideTip(120);
    });
    triggerEl.addEventListener('focus', () => {
      if (tipHideTimer) { win.clearTimeout(tipHideTimer); tipHideTimer = 0; }
      showTipFor(triggerEl, builderFn);
    });
    triggerEl.addEventListener('blur', () => {
      scheduleHideTip(60);
    });
    triggerEl.addEventListener('pointerdown', () => {
      hideTipNow();
    });
  }

  function buildMainStatusTipSpec() {
    const snap = latestSnap;
    if (!snap || !snap.hasData) {
      return {
        title: `Context Guard v${HUD_VERSION}`,
        pill: '待命',
        rows: [{ k: '状态', v: '等待会话产生首次模型调用' }],
      };
    }
    const profile = snap.profile || {};
    const cap = Number(snap.contextCapTokens) || 512_000;
    const total = Number(snap.totalContextTokens) || 0;
    const ratio = cap > 0 ? total / cap : 0;
    const modPct = Math.round((Number(snap.autoCompactContextRatio) || 0.40) * 100);
    const heavyPct = Math.round((Number(snap.heavyCompactContextRatio) || 0.70) * 100);
    const expirySec = Number(profile.expirySec) || 1560;
    const warnAtSec = Number(profile.warnAtSec) || Math.round(expirySec * 0.65);
    const actionAtSec = Number(profile.actionAtSec) || Math.round(expirySec * 0.78);
    const expiryMin = Math.round(expirySec / 60);
    const actionMin = Math.round(actionAtSec / 60);
    const modMin = Math.round((Number(profile.compactIdleModerateSec) || 600) / 60);
    const heavyMin = Math.round((Number(profile.compactIdleHeavySec) || 300) / 60);
    const compactModSec = Number(profile.compactIdleModerateSec) || 600;
    const compactHeavySec = Number(profile.compactIdleHeavySec) || 300;
    const minKeepWarm = Number(snap.minKeepWarmTokens) || 30_000;
    const curPings = Number(snap.consecutiveKeepAlivePings) || 0;
    const maxPings = Number(snap.maxKeepWarmPings) || 2;
    const autoOn = isAutoEnabled(snap);
    const idleCompactEnabled = snap.idleAutoCompactEnabled !== false;
    const cal = profile.calibration || null;
    const stSum = snap.statsSummary || null;

    const nowMs = Date.now();
    const streaming = isSessionStreaming();
    const driftSec = lastSnapshotReceivedAt > 0 ? Math.max(0, (nowMs - lastSnapshotReceivedAt) / 1000) : 0;
    const idleSec = snap.lastPlannerAtMs ? Math.max(0, (nowMs - snap.lastPlannerAtMs) / 1000) : (Number(snap.idleSec || 0) + driftSec);
    const remainingSec = Math.max(0, expirySec - idleSec);
    const isExpired = !streaming && idleSec >= expirySec;
    const tier = ratio >= (Number(snap.heavyCompactContextRatio) || 0.70)
      ? 'heavy'
      : (ratio >= (Number(snap.autoCompactContextRatio) || 0.40) ? 'moderate' : 'light');
    const compactTriggerSec = tier === 'heavy' ? compactHeavySec : compactModSec;

    let cacheStatusText = `失效倒计时中（剩余 ${formatMMSS(remainingSec)}）`;
    let cacheStatusTone = 'ok';
    if (streaming) {
      cacheStatusText = '生成中（本轮结束后重新倒计时）';
      cacheStatusTone = '';
    } else if (isExpired) {
      cacheStatusText = `已失效（空闲 ${formatMMSS(idleSec)}，超出 ${expiryMin}m）`;
      cacheStatusTone = 'cold';
    } else if (idleSec >= actionAtSec || remainingSec <= Math.max(45, expirySec * 0.15)) {
      cacheStatusText = `即将失效（剩余 ${formatMMSS(remainingSec)}）`;
      cacheStatusTone = 'danger';
    } else if (idleSec >= warnAtSec) {
      cacheStatusText = `即将失效（剩余 ${formatMMSS(remainingSec)}）`;
      cacheStatusTone = 'warn';
    }

    let nextActionText = '';
    let nextActionTone = '';
    if (!autoOn) {
      nextActionText = '已暂停自动守护（点击 AUTO 开启）';
      nextActionTone = 'warn';
    } else if (streaming) {
      nextActionText = '本轮结束后开始计时';
    } else if (isExpired) {
      nextActionText = '已停用自动触发（避免冷重灌）';
      nextActionTone = 'cold';
    } else if (snap.isPostCompactEstimate) {
      nextActionText = '已压缩就绪，等待新对话';
      nextActionTone = 'ok';
    } else if (idleCompactEnabled && tier !== 'light') {
      const leftCmp = Math.max(0, Math.ceil(compactTriggerSec - idleSec));
      nextActionText = leftCmp > 0
        ? `${formatMMSS(leftCmp)} 后自动裸 /compact`
        : '条件已满，即将自动 /compact';
      nextActionTone = leftCmp > 0 ? 'warn' : 'danger';
    } else if (total < minKeepWarm) {
      nextActionText = `上下文 < ${formatK(minKeepWarm)}，无需保活`;
    } else if (curPings >= maxPings) {
      nextActionText = `已达保活上限 ${curPings}/${maxPings}，不再自动触发`;
    } else {
      const leftPing = Math.max(0, Math.ceil(actionAtSec - idleSec));
      nextActionText = leftPing > 0
        ? `${formatMMSS(leftPing)} 后自动保活 (${curPings + 1}/${maxPings})`
        : `即将自动保活 (${curPings + 1}/${maxPings})`;
      nextActionTone = 'ok';
    }

    const rows = [
      {
        k: '缓存状态',
        v: cacheStatusText,
        tone: cacheStatusTone,
      },
      {
        k: '下一步自动',
        v: nextActionText,
        tone: nextActionTone,
      },
      {
        k: '当前上下文',
        v: `${snap.isPostCompactEstimate ? '约 ' : ''}${formatK(total)} / ${formatK(cap)} (${(ratio * 100).toFixed(1)}%)`,
        tone: ratio >= 0.70 ? 'danger' : (ratio >= 0.40 ? 'warn' : 'ok'),
      },
    ];

    const turnInv = Number(snap.turnInvocations) || 0;
    const turnNet = Number(snap.turnWorkNetTokens) || 0;
    const turnBudget = Number(snap.turnNetTokenBudget) || 400_000;
    const turnCr = Number(snap.turnCacheReadTokens) || 0;
    if (turnInv > 0 && turnNet > 0) {
      rows.push({
        k: '本轮净耗',
        v: `${formatK(turnNet)} / ${formatK(turnBudget)}（${turnInv} 步 · 缓存读 ${formatK(turnCr)}）`,
        tone: turnNet >= turnBudget * 0.75 ? 'warn' : '',
      });
    }

    rows.push(
      {
        k: '失效时间线',
        v: cal?.isCalibrated
          ? `${expiryMin}m（默认 ${Math.round((cal.defaultExpirySec || expiryMin * 60) / 60)}m · 提前失效 ${cal.earlyEvictionCount || 0} 次）`
          : `${expiryMin}m（默认档）`,
        tone: cal?.isCalibrated ? 'warn' : '',
      },
      {
        k: '自动压缩',
        v: `≥${heavyPct}% 闲 ${heavyMin}m ｜ ${modPct}~${heavyPct}% 闲 ${modMin}m`,
      },
    );

    if (stSum) {
      const hitTxt = stSum.overallCacheHitRate !== null && stSum.overallCacheHitRate !== undefined
        ? `命中 ${Math.round(stSum.overallCacheHitRate * 100)}%`
        : '';
      const savedTxt = stSum.estimatedSavedRefillTokens > 0 ? `省 ${formatK(stSum.estimatedSavedRefillTokens)}` : '';
      rows.push({
        k: `近 ${stSum.windowDays || 7} 天战绩`,
        v: [`压缩 ${stSum.autoCompactTotal + (stSum.manualAndFocusCompactTotal || 0)}`, `保活 ${stSum.keepAliveTotal || 0}`, hitTxt, savedTxt].filter(Boolean).join(' · '),
        tone: 'ok',
      });
    }
    let footText = `点击左侧条展开 7 天战报与校准管理 · v${HUD_VERSION}`;
    if (snap.isPostCompactEstimate) {
      footText = '刚完成 /compact，精确上下文体积将在下轮刷新。';
    } else if (isExpired && tier !== 'light') {
      footText = '⚠️ 重上下文缓存已失效！换话题建议新开对话，继续原任务建议先点 /compact。';
    } else if (isExpired) {
      footText = '缓存已失效，下次发消息将重新加载上下文；如切换话题建议新开对话。';
    }
    return {
      title: `${profile.label || snap.model || 'Context Guard'}`,
      pill: cal?.isCalibrated ? '实测校准' : '默认档',
      pillTone: cal?.isCalibrated ? 'warn' : 'ok',
      rows,
      foot: footText,
    };
  }

  function buildCalTagTipSpec() {
    const snap = latestSnap;
    const profile = snap?.profile || {};
    const cal = profile.calibration;
    if (!cal || !cal.isCalibrated) return null;
    const curMin = Math.round((Number(profile.expirySec) || 1500) / 60);
    const defMin = Math.round((Number(cal.defaultExpirySec) || 1560) / 60);
    const rows = [
      { k: '当前模型', v: profile.label || snap?.model || 'Unknown' },
      { k: '失效线变化', v: `${defMin}m → ${curMin}m`, tone: 'warn' },
      { k: '提前失效样本', v: `${cal.earlyEvictionCount || 0} 次`, tone: 'warn' },
    ];
    if (cal.longestWarmHitSec > 0) {
      rows.push({ k: '实测最长命中', v: formatMMSS(cal.longestWarmHitSec), tone: 'ok' });
    }
    return {
      title: '失效时间实测校准',
      pill: '自适应',
      pillTone: 'warn',
      rows,
      foot: '倒计时归零前发生缓存失效时自动缩短；连续 3 次在上限附近命中将自动缓步放宽。',
    };
  }

  function buildBgBadgeTipSpec() {
    const bg = latestSnap?.bgSummary;
    if (!bg || !bg.monitoredCount) return null;
    const rows = (bg.items || []).slice(0, 5).map((item) => {
      const tag = item.needsCompact
        ? (item.detourState === 'not-in-sidebar' ? '跨窗待压' : (item.detourState === 'cooldown' ? '冷却中' : '排队自动压缩'))
        : (item.needsDetourKeepAlive
          ? (item.detourState === 'not-in-sidebar' ? '跨窗待保活' : (item.detourState === 'cooldown' ? '冷却中' : '排队闪切保活'))
          : `保活 ${item.pings}/${item.maxPings}`);
      return {
        k: item.title.slice(0, 18),
        v: `${item.contextPct}% · 倒计时 ${formatMMSS(item.remainingSec)} · ${tag}`,
        tone: item.needsCompact ? 'warn' : 'ok',
      };
    });
    return {
      title: '多会话后台守护',
      pill: bg.needsCompactCount > 0 ? `${bg.needsCompactCount} 待压缩` : `${bg.monitoredCount} 守护中`,
      pillTone: bg.needsCompactCount > 0 ? 'warn' : 'ok',
      rows,
      foot: '全局空闲 ≥60s 自动后台 1 秒闪切压缩；点击可展开列表直达。',
    };
  }

  function buildToastTipSpec() {
    const notice = latestSnap?.earlyEvictionNotice;
    if (!notice) return null;
    return {
      title: '缓存提前失效自动校准',
      pill: '非阻断',
      pillTone: 'warn',
      rows: [
        { k: '触发模型', v: notice.model || notice.profileLabel || '' },
        { k: '失效间隔', v: `${formatMMSS(notice.gapSec)}（命中 ${Math.round((notice.cacheHitRate || 0) * 100)}%）`, tone: 'warn' },
        { k: '失效线调整', v: `${formatMMSS(notice.oldExpirySec)} → ${formatMMSS(notice.newExpirySec)}` },
        { k: '保活触发线', v: `${formatMMSS(notice.oldActionAtSec)} → ${formatMMSS(notice.newActionAtSec)}` },
      ],
      foot: '已记录样本并自动更新配置，不打断当前任务。',
    };
  }

  function storageKey(cid) {
    return `agCtxGuard.auto.v2.${cid || 'global'}`;
  }

  function isAutoEnabled(snap) {
    const cid = snap?.conversationId || getConversationId();
    const stored = safe(() => win.localStorage?.getItem(storageKey(cid)));
    if (stored === '1') return true;
    if (stored === '0') return false;
    return snap?.profile?.autoEnabledByDefault !== false;
  }

  function clearGraceBanner() {
    graceDeadlineMs = 0;
    graceEpochKey = '';
    graceActionType = '';
    graceTargetTitle = '';
    if (bannerEl) bannerEl.hidden = true;
    if (bannerTxtEl) bannerTxtEl.textContent = '';
  }

  function closeBgMenu() {
    bgMenuOpen = false;
    if (bgMenuEl) bgMenuEl.hidden = true;
  }

  function closeCmpMenu() {
    cmpMenuOpen = false;
    if (cmpMenuEl) cmpMenuEl.hidden = true;
  }

  function closeStatsPanel() {
    statsPanelOpen = false;
    if (statsPanelEl) statsPanelEl.hidden = true;
  }

  function renderStatsPanel(snap) {
    if (!statsPanelEl) return;
    if (!statsPanelOpen) {
      statsPanelEl.hidden = true;
      return;
    }
    const st = snap?.statsSummary || null;
    statsPanelEl.textContent = '';

    const hdr = doc.createElement('div');
    hdr.className = 'cg-sp-hdr';
    const title = doc.createElement('span');
    title.className = 'cg-sp-title';
    title.textContent = `📊 近 ${st?.windowDays || 7} 天缓存战报与校准管理`;
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cg-toast-close';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', '关闭战报面板');
    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeStatsPanel();
    });
    hdr.append(title, closeBtn);
    statsPanelEl.appendChild(hdr);

    // Overall cache hit-rate bar
    const hitRate = st?.overallCacheHitRate;
    const hitPct = hitRate !== null && hitRate !== undefined ? Math.round(hitRate * 1000) / 10 : null;
    const hitWrap = doc.createElement('div');
    hitWrap.className = 'cg-sp-hitbar';
    const hitRow = doc.createElement('div');
    hitRow.className = 'cg-sp-hitrow';
    const hLeft = doc.createElement('span');
    hLeft.textContent = `综合命中率 ${hitPct !== null ? `${hitPct.toFixed(1)}%` : '暂无'}（${st?.turnsCount || 0} 轮）`;
    const hRight = doc.createElement('span');
    hRight.style.color = 'var(--cg-muted)';
    hRight.textContent = `缓存读 ${formatK(st?.totalCacheReadTokens || 0)}`;
    hitRow.append(hLeft, hRight);
    const track = doc.createElement('div');
    track.className = 'cg-sp-track';
    const fill = doc.createElement('div');
    fill.className = 'cg-sp-fill';
    fill.style.width = `${hitPct !== null ? Math.max(0, Math.min(100, hitPct)) : 0}%`;
    track.appendChild(fill);
    hitWrap.append(hitRow, track);
    statsPanelEl.appendChild(hitWrap);

    // Key metrics grid
    const grid = doc.createElement('div');
    grid.className = 'cg-sp-grid';
    const cards = [
      { k: '估算省下冷重灌', v: formatK(st?.estimatedSavedRefillTokens || 0), tone: 'ok' },
      { k: '自动 / 手动压缩', v: `${st?.autoCompactTotal || 0} / ${st?.manualAndFocusCompactTotal || 0}`, tone: '' },
      { k: '保活护航次数', v: `${st?.keepAliveTotal || 0} 次`, tone: 'ok' },
    ];
    for (const c of cards) {
      const card = doc.createElement('div');
      card.className = 'cg-sp-card';
      const ck = doc.createElement('span');
      ck.className = 'cg-sp-ck';
      ck.textContent = c.k;
      const cv = doc.createElement('span');
      cv.className = 'cg-sp-cv';
      if (c.tone) cv.setAttribute('data-tone', c.tone);
      cv.textContent = c.v;
      card.append(ck, cv);
      grid.appendChild(card);
    }
    statsPanelEl.appendChild(grid);

    // Current turn spend breakdown
    if (snap?.hasData && (Number(snap.turnInvocations) || 0) > 0) {
      const turnEl = doc.createElement('div');
      turnEl.className = 'cg-sp-turn';
      const tL = doc.createElement('span');
      tL.textContent = `本轮净耗 ${formatK(snap.turnWorkNetTokens || 0)} / ${formatK(snap.turnNetTokenBudget || 400000)}`;
      const tR = doc.createElement('span');
      tR.textContent = `${snap.turnInvocations} 步 · 缓存读 ${formatK(snap.turnCacheReadTokens || 0)}`;
      turnEl.append(tL, tR);
      statsPanelEl.appendChild(turnEl);
    }

    // Per-model TTL calibration section with one-click reset
    const profiles = Array.isArray(st?.modelTtlProfiles) ? st.modelTtlProfiles : [];
    if (profiles.length > 0) {
      const sec = doc.createElement('div');
      sec.className = 'cg-sp-sec';
      const stitle = doc.createElement('div');
      stitle.className = 'cg-sp-sec-title';
      stitle.textContent = '各模型失效时间线（异常收紧可一键恢复默认）';
      sec.appendChild(stitle);

      for (const p of profiles) {
        const row = doc.createElement('div');
        row.className = 'cg-sp-ttl-row';
        const left = doc.createElement('span');
        left.className = 'cg-sp-ttl-left';
        const name = doc.createElement('span');
        name.textContent = p.label || p.id;
        left.appendChild(name);
        if (p.isCalibrated) {
          const badge = doc.createElement('span');
          badge.className = 'cg-cal-tag';
          badge.textContent = '实测';
          left.appendChild(badge);
        }

        const right = doc.createElement('span');
        right.className = 'cg-sp-ttl-right';
        const meta = doc.createElement('span');
        meta.style.color = p.isCalibrated ? 'var(--cg-warn)' : 'var(--cg-muted)';
        const expMin = Math.round((Number(p.expirySec) || 1560) / 60);
        const defMin = Math.round((Number(p.defaultExpirySec) || expMin * 60) / 60);
        meta.textContent = p.isCalibrated ? `${expMin}m（默认 ${defMin}m）` : `${expMin}m 默认`;
        right.appendChild(meta);

        if (p.isCalibrated) {
          const rBtn = doc.createElement('button');
          rBtn.type = 'button';
          rBtn.className = 'cg-sp-reset-btn';
          rBtn.textContent = '恢复默认';
          rBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            emitTelemetry('reset_ttl_profile', { profileId: p.id });
            flashStatus(`✓ 已重置 ${p.label || p.id} 失效线为默认 ${defMin}m`, 4500);
            closeStatsPanel();
          });
          right.appendChild(rBtn);
        }
        row.append(left, right);
        sec.appendChild(row);
      }
      statsPanelEl.appendChild(sec);
    }

    statsPanelEl.hidden = false;
  }

  async function runManualCompact({ instruction = '', presetId = 'bare', focused = false } = {}) {
    if (actionBusy) return;
    closeCmpMenu();
    actionBusy = true;
    try {
      const res = await submitCompactCommand({
        requireEmpty: true,
        instruction,
      });
      if (res.ok) {
        emitTelemetry(focused ? 'focus_compact' : 'manual_compact', { presetId, focused });
        flashStatus(focused ? '✓ 已发送聚焦 /compact' : '✓ 已发送 /compact');
      } else if (res.reason === 'draft-not-empty') {
        flashStatus('输入框有草稿，请先清空');
      } else if (res.reason === 'streaming') {
        flashStatus('正在生成中，请稍候');
      } else {
        flashStatus('未找到输入框');
      }
    } finally {
      actionBusy = false;
    }
  }

  function renderCmpMenu(snap) {
    if (!cmpMenuEl) return;
    if (!cmpMenuOpen) {
      cmpMenuEl.hidden = true;
      return;
    }
    const presets = Array.isArray(snap?.focusCompactPresets) && snap.focusCompactPresets.length > 0
      ? snap.focusCompactPresets
      : [
          { id: 'bare', label: '裸 /compact（压完即停）', instruction: '' },
          {
            id: 'task-focus',
            label: '聚焦：未完成任务与关键文件',
            instruction: '请压缩上下文并重点保留：当前目标、硬约束、已修改文件路径、已验证与未验证边界、下一步待办；丢弃冗长日志与废弃试错。压缩完成后先停住等我确认，不要自动继续执行。',
          },
          {
            id: 'arch-focus',
            label: '聚焦：架构决策与接口契约',
            instruction: '请压缩上下文并重点保留：最终架构决策、模块边界、关键接口契约与配置路径；压缩全部中间排查过程。压缩完成后先停住等我指示。',
          },
        ];

    cmpMenuEl.textContent = '';
    const hdr = doc.createElement('div');
    hdr.className = 'cg-bg-menu-hdr';
    hdr.textContent = '选择压缩模式（左键直接裸 /compact 压完即停）';
    cmpMenuEl.appendChild(hdr);

    for (const p of presets) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'cg-bg-row';
      const title = doc.createElement('span');
      title.className = 'cg-bg-row-title';
      title.textContent = p.instruction ? `🎯 ${p.label}` : `⚡ ${p.label}`;
      const meta = doc.createElement('span');
      meta.className = 'cg-bg-row-meta';
      meta.textContent = p.instruction ? '聚焦保留' : '压完即停';
      btn.append(title, meta);
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        runManualCompact({
          instruction: String(p.instruction || ''),
          presetId: p.id || 'preset',
          focused: Boolean(p.instruction),
        });
      });
      cmpMenuEl.appendChild(btn);
    }

    const customWrap = doc.createElement('div');
    customWrap.className = 'cg-cmp-custom';
    cmpCustomInput = doc.createElement('input');
    cmpCustomInput.type = 'text';
    cmpCustomInput.className = 'cg-cmp-input';
    cmpCustomInput.placeholder = '自定义聚焦要点，回车发送...';
    const goBtn = doc.createElement('button');
    goBtn.type = 'button';
    goBtn.className = 'cg-btn';
    goBtn.textContent = '压';
    const fireCustom = () => {
      const txt = String(cmpCustomInput?.value || '').trim();
      if (!txt) return;
      runManualCompact({
        instruction: `请压缩上下文并重点保留：${txt}。压缩完成后先停住等我确认，不要继续展开。`,
        presetId: 'custom',
        focused: true,
      });
    };
    cmpCustomInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        fireCustom();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeCmpMenu();
      }
    });
    goBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      fireCustom();
    });
    customWrap.append(cmpCustomInput, goBtn);
    cmpMenuEl.appendChild(customWrap);
    cmpMenuEl.hidden = false;
  }

  function toggleAuto(snap) {
    const cid = snap?.conversationId || getConversationId();
    const next = !isAutoEnabled(snap);
    safe(() => win.localStorage?.setItem(storageKey(cid), next ? '1' : '0'));
    if (!next) {
      clearGraceBanner();
    }
    render();
  }

  function flashStatus(text, ms = 4200) {
    statusFlashText = text;
    statusFlashUntil = Date.now() + ms;
    render();
  }

  /**
   * Performs a ~1.1s background detour to either auto-compact (`compact`) or
   * Orchestrator-fallback keep-alive (`keepalive`) a switched-away conversation,
   * preserving its native UI model selector, then immediately switches back.
   */
  async function executeDetourCompact(target) {
    if (!target?.conversationId || actionBusy) return { ok: false, reason: 'busy' };
    const origCid = getConversationId();
    if (!origCid || origCid === target.conversationId) return { ok: false, reason: 'same-session' };
    const kind = target.detourKind === 'keepalive' ? 'keepalive' : 'compact';

    const activityAtStart = lastGlobalActivityAt;
    actionBusy = true;
    detourInProgress = true;
    try {
      jumpToConversation(target.conversationId);
      let arrived = false;
      for (let i = 0; i < 20; i++) {
        await sleep(100);
        if (lastGlobalActivityAt > activityAtStart) {
          jumpToConversation(origCid);
          return { ok: false, reason: 'user-interrupted' };
        }
        if (getConversationId() === target.conversationId) {
          arrived = true;
          break;
        }
      }
      if (!arrived) {
        jumpToConversation(origCid);
        return { ok: false, reason: 'nav-timeout' };
      }

      let readyEditor = null;
      for (let i = 0; i < 12; i++) {
        await sleep(100);
        if (lastGlobalActivityAt > activityAtStart) {
          jumpToConversation(origCid);
          return { ok: false, reason: 'user-interrupted' };
        }
        const ed = findMainEditor();
        if (ed) {
          readyEditor = ed;
          break;
        }
      }
      if (!readyEditor) {
        jumpToConversation(origCid);
        return { ok: false, reason: 'no-composer' };
      }

      await sleep(150);
      if (lastGlobalActivityAt > activityAtStart) {
        jumpToConversation(origCid);
        return { ok: false, reason: 'user-interrupted' };
      }

      const res = kind === 'keepalive'
        ? await submitKeepWarmPrompt(
            latestSnap?.keepWarmPrompt || '[cache-keepalive] 仅回复 ok，不要调用任何工具。',
            { requireEmpty: true },
          )
        : await submitCompactCommand({ requireEmpty: true, instruction: '' });
      if (res.ok) {
        await sleep(450);
      }
      jumpToConversation(origCid);
      await sleep(200);
      return res;
    } finally {
      detourInProgress = false;
      actionBusy = false;
    }
  }

  function ensureStyle() {
    const old = doc.getElementById(STYLE_ID);
    if (old) {
      old.textContent = CSS;
      styleEl = old;
      return;
    }
    styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = CSS;
    (doc.head || doc.documentElement).appendChild(styleEl);
  }

  function markNoTranslate(el) {
    el.setAttribute('translate', 'no');
    el.setAttribute('data-no-translate', 'true');
    el.setAttribute('data-ag-localization-skip', 'true');
    el.setAttribute('data-ag-owned', '1');
    return el;
  }

  function buildHost() {
    const el = markNoTranslate(doc.createElement('div'));
    el.setAttribute(HOST_ATTR, '1');
    el.setAttribute('data-state', 'ok');

    toastEl = doc.createElement('div');
    toastEl.className = 'cg-toast';
    toastEl.hidden = true;
    toastTxtEl = doc.createElement('span');
    toastCloseBtn = doc.createElement('button');
    toastCloseBtn.type = 'button';
    toastCloseBtn.className = 'cg-toast-close';
    toastCloseBtn.textContent = '×';
    toastCloseBtn.setAttribute('aria-label', '关闭提示');
    toastCloseBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hideTipNow();
      if (activeToastKey) markNoticeDismissed(activeToastKey);
      activeToastKey = '';
      activeToastUntil = 0;
      toastEl.hidden = true;
    });
    toastEl.append(toastTxtEl, toastCloseBtn);
    bindGlassTip(toastEl, buildToastTipSpec);

    leftEl = doc.createElement('div');
    leftEl.className = 'cg-left';

    const meter = doc.createElement('span');
    meter.className = 'cg-meter';
    ctxTxtEl = doc.createElement('span');
    ctxTxtEl.className = 'cg-ctx-txt';
    ctxTxtEl.textContent = 'CTX --%';

    const bar = doc.createElement('span');
    bar.className = 'cg-bar';
    fillEl = doc.createElement('div');
    fillEl.className = 'cg-fill';
    fillEl.style.width = '0%';
    notchEl = doc.createElement('span');
    notchEl.className = 'cg-notch';
    notchEl.style.left = '40%';
    bar.append(fillEl, notchEl);
    meter.append(ctxTxtEl, bar);

    const sep1 = doc.createElement('span');
    sep1.className = 'cg-sep';
    sep1.textContent = '|';

    ttlEl = doc.createElement('span');
    ttlEl.className = 'cg-ttl';
    ttlEl.setAttribute('data-state', 'ok');
    ttlEl.textContent = '⚡ --:--';

    calTagEl = doc.createElement('span');
    calTagEl.className = 'cg-cal-tag';
    calTagEl.hidden = true;
    calTagEl.tabIndex = 0;

    hitEl = doc.createElement('span');
    hitEl.className = 'cg-hit';
    hitEl.textContent = '';

    leftEl.append(meter, sep1, ttlEl, calTagEl, hitEl);
    leftEl.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hideTipNow();
      closeBgMenu();
      closeCmpMenu();
      statsPanelOpen = !statsPanelOpen;
      renderStatsPanel(latestSnap);
    });
    bindGlassTip(meter, buildMainStatusTipSpec);
    bindGlassTip(ttlEl, buildMainStatusTipSpec);
    bindGlassTip(hitEl, buildMainStatusTipSpec);
    bindGlassTip(calTagEl, buildCalTagTipSpec, { delayMs: 120 });

    statsPanelEl = doc.createElement('div');
    statsPanelEl.className = 'cg-stats-panel';
    statsPanelEl.hidden = true;

    const right = doc.createElement('div');
    right.className = 'cg-right';

    bannerEl = doc.createElement('span');
    bannerEl.className = 'cg-banner';
    bannerEl.hidden = true;
    bannerTxtEl = doc.createElement('span');
    cancelBtn = doc.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'cg-btn';
    cancelBtn.setAttribute('data-cancel', '1');
    cancelBtn.textContent = '取消';
    cancelBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const canceledType = graceActionType;
      const canceledEpoch = graceEpochKey;
      if (graceEpochKey) completedEpochs.add(graceEpochKey);
      clearGraceBanner();
      emitTelemetry('compact_cancelled', { reason: canceledType || 'user-click', epochKey: canceledEpoch });
      flashStatus('已取消本次自动动作');
    });
    bannerEl.append(bannerTxtEl, cancelBtn);

    bgWrapEl = doc.createElement('span');
    bgWrapEl.className = 'cg-bg-wrap';
    bgBadgeEl = doc.createElement('button');
    bgBadgeEl.type = 'button';
    bgBadgeEl.className = 'cg-bg-badge';
    bgBadgeEl.hidden = true;
    bgBadgeEl.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hideTipNow();
      closeCmpMenu();
      bgMenuOpen = !bgMenuOpen;
      renderBgMenu(latestSnap?.bgSummary);
    });
    bindGlassTip(bgBadgeEl, buildBgBadgeTipSpec);
    bgMenuEl = doc.createElement('div');
    bgMenuEl.className = 'cg-bg-menu';
    bgMenuEl.hidden = true;
    bgWrapEl.append(bgBadgeEl, bgMenuEl);

    cmpWrapEl = doc.createElement('span');
    cmpWrapEl.className = 'cg-cmp-wrap';
    compactBtn = doc.createElement('button');
    compactBtn.type = 'button';
    compactBtn.className = 'cg-btn cg-cmp-btn';
    compactBtn.textContent = '/compact';
    compactBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hideTipNow();
      runManualCompact({
        instruction: latestSnap?.compactInstruction || '',
        presetId: latestSnap?.compactInstruction ? 'config-default' : 'bare',
        focused: Boolean(latestSnap?.compactInstruction),
      });
    });
    compactBtn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hideTipNow();
      closeBgMenu();
      cmpMenuOpen = !cmpMenuOpen;
      renderCmpMenu(latestSnap);
    });
    bindGlassTip(compactBtn, () => ({
      title: '快速上下文瘦身',
      pill: '压完即停',
      pillTone: 'ok',
      rows: [
        { k: '左键点击', v: '发送原生裸 /compact' },
        { k: '右键 / ▾', v: '展开聚焦压缩模板与自定义' },
      ],
    }));

    compactCaretBtn = doc.createElement('button');
    compactCaretBtn.type = 'button';
    compactCaretBtn.className = 'cg-btn cg-cmp-caret';
    compactCaretBtn.textContent = '▾';
    compactCaretBtn.setAttribute('aria-label', '展开聚焦压缩选项');
    compactCaretBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hideTipNow();
      closeBgMenu();
      cmpMenuOpen = !cmpMenuOpen;
      renderCmpMenu(latestSnap);
    });
    bindGlassTip(compactCaretBtn, () => ({
      title: '聚焦压缩菜单',
      rows: [{ k: '包含', v: '裸压缩 / 任务聚焦 / 架构聚焦 / 自定义' }],
    }));

    cmpMenuEl = doc.createElement('div');
    cmpMenuEl.className = 'cg-cmp-menu';
    cmpMenuEl.hidden = true;
    cmpWrapEl.append(compactBtn, compactCaretBtn, cmpMenuEl);

    autoBtn = doc.createElement('button');
    autoBtn.type = 'button';
    autoBtn.className = 'cg-btn';
    autoBtn.textContent = 'AUTO';
    autoBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hideTipNow();
      toggleAuto(latestSnap);
    });
    bindGlassTip(autoBtn, () => {
      const on = isAutoEnabled(latestSnap);
      const prof = latestSnap?.profile || {};
      const heavyMin = Math.round((Number(prof.compactIdleHeavySec) || 300) / 60);
      const modMin = Math.round((Number(prof.compactIdleModerateSec) || 600) / 60);
      const modPct = Math.round((Number(latestSnap?.autoCompactContextRatio) || 0.40) * 100);
      const heavyPct = Math.round((Number(latestSnap?.heavyCompactContextRatio) || 0.70) * 100);
      const maxP = Number(latestSnap?.maxKeepWarmPings) || 2;
      return {
        title: '无人值守三档自动守护',
        pill: on ? '已开启' : '已暂停',
        pillTone: on ? 'ok' : 'warn',
        rows: [
          { k: `≥${heavyPct}% 重上下文`, v: `空闲 ${heavyMin}m 自动裸 /compact`, tone: 'danger' },
          { k: `${modPct}~${heavyPct}% 中上下文`, v: `空闲 ${modMin}m 自动裸 /compact`, tone: 'warn' },
          { k: `<${modPct}% 轻上下文`, v: `临近失效自动保活最多 ${maxP} 次`, tone: 'ok' },
        ],
        foot: '点击切换当前会话的自动守护开关。',
      };
    });

    right.append(bannerEl, bgWrapEl, cmpWrapEl, autoBtn);
    el.append(toastEl, statsPanelEl, leftEl, right);
    return el;
  }

  function ensureMounted() {
    if (destroyed) return false;
    ensureStyle();
    const box = findMainComposerBox();
    if (!box || !box.parentElement) {
      if (hostEl && hostEl.isConnected) hostEl.remove();
      return false;
    }
    if (!hostEl) hostEl = buildHost();
    if (hostEl.parentElement !== box.parentElement || hostEl.nextSibling !== box) {
      box.parentElement.insertBefore(hostEl, box);
    }
    return true;
  }

  function renderBgMenu(bg) {
    if (!bgMenuEl) return;
    const items = bg?.items || [];
    if (!bgMenuOpen || items.length === 0) {
      bgMenuEl.hidden = true;
      return;
    }
    bgMenuEl.textContent = '';
    const hdr = doc.createElement('div');
    hdr.className = 'cg-bg-menu-hdr';
    hdr.textContent = '后台守护会话（空闲时将自动压缩，点击可直达）';
    bgMenuEl.appendChild(hdr);

    for (const item of items) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'cg-bg-row';
      const tSpan = doc.createElement('span');
      tSpan.className = 'cg-bg-row-title';
      tSpan.textContent = item.title || item.conversationId.slice(0, 8);
      const mSpan = doc.createElement('span');
      mSpan.className = 'cg-bg-row-meta';
      if (item.needsCompact) mSpan.setAttribute('data-warn', '1');
      let statusTxt = '';
      if (item.needsCompact) {
        if (item.detourState === 'not-in-sidebar') statusTxt = '跨窗·需切窗压';
        else if (item.detourState === 'cooldown') statusTxt = '绕道冷却中';
        else if (item.detourCompactEligible) statusTxt = '排队自动压';
        else statusTxt = '≥40%待压';
      } else if (item.needsDetourKeepAlive) {
        if (item.detourState === 'not-in-sidebar') statusTxt = '跨窗待保活';
        else if (item.detourState === 'cooldown') statusTxt = '绕道冷却中';
        else statusTxt = '排队闪切保活';
      } else {
        statusTxt = item.tier === 'heavy'
          ? '≥70%·5m压'
          : (item.tier === 'moderate' ? '≥40%·10m压' : `保活 ${item.pings}/${item.maxPings}`);
      }
      mSpan.textContent = `${item.contextPct}% · 倒计时 ${formatMMSS(item.remainingSec)} · ${statusTxt}`;
      btn.append(tSpan, mSpan);
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeBgMenu();
        const ok = jumpToConversation(item.conversationId);
        if (!ok) flashStatus(`请从左侧栏切换到 ${item.title}`);
      });
      bgMenuEl.appendChild(btn);
    }
    bgMenuEl.hidden = false;
  }

  function renderBgBadge(bg) {
    if (!bgBadgeEl) return;
    if (!bg || !bg.monitoredCount) {
      bgBadgeEl.hidden = true;
      bgBadgeEl.textContent = '';
      closeBgMenu();
      return;
    }
    bgBadgeEl.hidden = false;
    if (bg.needsCompactCount > 0) {
      bgBadgeEl.setAttribute('data-alert', 'warn');
      bgBadgeEl.textContent = `后台 ${bg.needsCompactCount} 待压缩`;
    } else if (bg.keptAliveCount > 0) {
      bgBadgeEl.setAttribute('data-alert', 'ok');
      bgBadgeEl.textContent = `后台 ${bg.monitoredCount} 保活中`;
    } else {
      bgBadgeEl.setAttribute('data-alert', 'ok');
      bgBadgeEl.textContent = `后台 ${bg.monitoredCount} 守护中`;
    }
    if (bgMenuOpen) renderBgMenu(bg);
  }

  function renderEarlyEvictionToast(notice, nowMs) {
    if (!toastEl || !toastTxtEl) return;
    if (notice && notice.eventKey && !dismissedNoticeKeys.has(notice.eventKey)) {
      if (activeToastKey !== notice.eventKey) {
        activeToastKey = notice.eventKey;
        activeToastUntil = nowMs + 18_000;
      }
      if (nowMs < activeToastUntil) {
        const adj = notice.adjusted
          ? `已调短 ${notice.profileLabel} 倒计时 → ${formatMMSS(notice.newExpirySec)}（触发 ${formatMMSS(notice.newActionAtSec)}）`
          : `已记录样本（当前倒计时 ${formatMMSS(notice.newExpirySec)}）`;
        toastTxtEl.textContent = `⏱️ 缓存提前失效 (${formatMMSS(notice.gapSec)} < ${formatMMSS(notice.oldExpirySec)}) · ${adj}`;
        toastEl.hidden = false;
        return;
      }
      markNoticeDismissed(activeToastKey);
      activeToastKey = '';
      activeToastUntil = 0;
    }
    toastEl.hidden = true;
  }

  function render() {
    if (destroyed || !ensureMounted() || !hostEl) return;

    hostEl.setAttribute('data-theme', detectTheme());
    const snap = latestSnap;
    const nowMs = Date.now();
    const streaming = isSessionStreaming();

    const curCid = snap?.conversationId || getConversationId();
    if (!detourInProgress && curCid && lastRenderedCid && curCid !== lastRenderedCid) {
      clearGraceBanner();
      closeBgMenu();
      closeCmpMenu();
      closeStatsPanel();
      statusFlashText = '';
      statusFlashUntil = 0;
    }
    if (!detourInProgress && curCid) lastRenderedCid = curCid;

    renderBgBadge(snap?.bgSummary);
    renderEarlyEvictionToast(snap?.earlyEvictionNotice, nowMs);

    if (!snap || !snap.hasData) {
      hostEl.setAttribute('data-state', 'ok');
      ctxTxtEl.textContent = 'CTX 0%';
      fillEl.style.width = '0%';
      fillEl.removeAttribute('data-tier');
      ttlEl.setAttribute('data-state', 'ok');
      ttlEl.textContent = '缓存待命';
      if (calTagEl) calTagEl.hidden = true;
      hitEl.textContent = '';
      clearGraceBanner();
      autoBtn.setAttribute('data-on', '0');
      autoBtn.textContent = 'AUTO';
      return;
    }

    const cap = Number(snap.contextCapTokens) || 512_000;
    const total = Number(snap.totalContextTokens) || 0;
    const ratio = cap > 0 ? total / cap : 0;
    const pct = Math.min(999, Math.round(ratio * 100));
    const modRatio = Number(snap.autoCompactContextRatio) || 0.40;
    const heavyRatio = Number(snap.heavyCompactContextRatio) || 0.70;
    const minKeepWarm = Number(snap.minKeepWarmTokens) || 30_000;
    const maxPings = Number(snap.maxKeepWarmPings) || 2;
    const curPings = Number(snap.consecutiveKeepAlivePings) || 0;
    const notchPct = Math.max(5, Math.min(95, Math.round(modRatio * 100)));

    ctxTxtEl.textContent = snap.isPostCompactEstimate ? `CTX ~${pct}%` : `CTX ${pct}%`;
    fillEl.style.width = `${Math.min(100, Math.round(ratio * 100))}%`;
    notchEl.style.left = `${notchPct}%`;
    if (ratio >= heavyRatio) fillEl.setAttribute('data-tier', 'danger');
    else if (ratio >= modRatio) fillEl.setAttribute('data-tier', 'warn');
    else fillEl.removeAttribute('data-tier');

    const profile = snap.profile || {};
    const expirySec = Number(profile.expirySec) || 1560;
    const warnAtSec = Number(profile.warnAtSec) || Math.round(expirySec * 0.65);
    const actionAtSec = Number(profile.actionAtSec) || Math.round(expirySec * 0.78);
    const compactModSec = Number(profile.compactIdleModerateSec) || 600;
    const compactHeavySec = Number(profile.compactIdleHeavySec) || 300;
    const autoOn = isAutoEnabled(snap);
    const idleCompactEnabled = snap.idleAutoCompactEnabled !== false;

    const driftSec = lastSnapshotReceivedAt > 0 ? Math.max(0, (nowMs - lastSnapshotReceivedAt) / 1000) : 0;
    const idleSec = snap.lastPlannerAtMs ? Math.max(0, (nowMs - snap.lastPlannerAtMs) / 1000) : (Number(snap.idleSec || 0) + driftSec);
    const remainingSec = Math.max(0, expirySec - idleSec);
    const tier = ratio >= heavyRatio ? 'heavy' : (ratio >= modRatio ? 'moderate' : 'light');
    const compactTriggerSec = tier === 'heavy' ? compactHeavySec : compactModSec;

    let state = 'ok';
    const isExpired = !streaming && idleSec >= expirySec;
    if (streaming) {
      state = 'streaming';
      ttlEl.textContent = '● 生成中';
      if (!detourInProgress) clearGraceBanner();
    } else if (isExpired) {
      state = 'cold';
      ttlEl.textContent = `❄ 已失效 · 空闲 ${formatMMSS(idleSec)}`;
    } else if (idleSec >= actionAtSec || remainingSec <= Math.max(45, expirySec * 0.15)) {
      state = 'danger';
      ttlEl.textContent = `🔥 即将失效 ${formatMMSS(remainingSec)}`;
    } else if (idleSec >= warnAtSec) {
      state = 'warn';
      ttlEl.textContent = `⏳ 即将失效 ${formatMMSS(remainingSec)}`;
    } else {
      state = 'ok';
      ttlEl.textContent = `⚡ 失效倒计时 ${formatMMSS(remainingSec)}`;
    }

    hostEl.setAttribute('data-state', state);
    ttlEl.setAttribute('data-state', state);

    const hitPct = snap.rollingCacheHitRate !== null && snap.rollingCacheHitRate !== undefined
      ? `命中 ${Math.round(snap.rollingCacheHitRate * 100)}%`
      : '';
    let regimeTag = `保活 ${curPings}/${maxPings}`;
    if (snap.isPostCompactEstimate) {
      regimeTag = '已压缩';
    } else if (isExpired) {
      regimeTag = curPings > 0 ? `已保活 ${curPings}/${maxPings}` : '';
    } else if (tier === 'heavy') {
      const leftToCompact = Math.max(0, Math.ceil(compactHeavySec - idleSec));
      regimeTag = (!streaming && autoOn && idleCompactEnabled && leftToCompact > 0)
        ? `${formatMMSS(leftToCompact)} 后压缩`
        : `≥${Math.round(heavyRatio * 100)}%·${Math.round(compactHeavySec / 60)}m压`;
    } else if (tier === 'moderate') {
      const leftToCompact = Math.max(0, Math.ceil(compactModSec - idleSec));
      regimeTag = (!streaming && autoOn && idleCompactEnabled && leftToCompact > 0)
        ? `${formatMMSS(leftToCompact)} 后压缩`
        : `≥${notchPct}%·${Math.round(compactModSec / 60)}m压`;
    }
    const infoText = [hitPct, regimeTag].filter(Boolean).join(' · ');
    hitEl.textContent = statusFlashUntil > nowMs ? statusFlashText : infoText;

    const cal = profile.calibration || null;
    if (calTagEl) {
      if (cal && cal.isCalibrated) {
        calTagEl.hidden = false;
        calTagEl.setAttribute('data-source', 'calibrated');
        calTagEl.textContent = '实测';
      } else {
        calTagEl.hidden = true;
      }
    }

    if (compactBtn) {
      const suggestCompact = isExpired && tier !== 'light' && !snap.isPostCompactEstimate;
      if (suggestCompact) compactBtn.setAttribute('data-suggest', '1');
      else compactBtn.removeAttribute('data-suggest');
    }

    autoBtn.setAttribute('data-on', autoOn ? '1' : '0');
    autoBtn.textContent = autoOn ? 'AUTO ON' : 'AUTO OFF';

    // Live-refresh open custom tooltip if currently visible
    if (tipEl && !tipEl.hidden && tipActiveTrigger && tipActiveBuilder) {
      const liveSpec = safe(() => tipActiveBuilder());
      if (liveSpec) {
        renderTipContent(liveSpec);
        positionTip(tipActiveTrigger);
      }
    }

    if (detourInProgress) return;

    // -----------------------------------------------------------------------
    // Unified Auto-Execution Engine:
    //   Priority 1: Foreground 3-tier auto-compact (5m/10m) or keep-alive (<40%)
    //   Priority 2: Background heavy idle detour auto-compact (when globally idle >= 60s)
    // -----------------------------------------------------------------------
    const fgEpochKey = `fg:${snap.conversationId || ''}:${snap.lastPlannerAtMs || 0}`;
    const typingCooldownSec = Number(snap.userTypingCooldownSeconds) || 30;
    const graceSec = Number(snap.autoCompactGraceSeconds) || 10;
    const ed = findMainEditor();
    const editorEmpty = ed ? editorText(ed).length === 0 : false;
    const recentlyTyped = lastUserTypingAt > 0 && (nowMs - lastUserTypingAt) < typingCooldownSec * 1000;
    const globalIdleSec = Math.max(0, (nowMs - lastGlobalActivityAt) / 1000);

    let desiredType = '';
    let desiredKey = '';
    let desiredGraceSec = graceSec;
    let detourTarget = null;

    const fgBlockedUntil = localRetryAfterMs.get(fgEpochKey) || 0;
    if (!doc.hidden && autoOn && !streaming && !actionBusy && editorEmpty && !recentlyTyped && !snap.isPostCompactEstimate) {
      if (idleSec < expirySec && !completedEpochs.has(fgEpochKey) && nowMs >= fgBlockedUntil) {
        if (idleCompactEnabled && tier !== 'light' && idleSec >= compactTriggerSec) {
          desiredType = 'fg-compact';
          desiredKey = fgEpochKey;
        } else if (tier === 'light' && total >= minKeepWarm && idleSec >= actionAtSec && curPings < maxPings) {
          desiredType = 'fg-keepalive';
          desiredKey = fgEpochKey;
        }
      }
    }

    // Priority 2: Background heavy idle detour auto-compact (only when Antigravity globally idle >= 60s)
    const dt = snap.detourCompactTarget;
    const minGlobalIdle = Number(snap.globalIdleBeforeDetourSec) || 60;
    const detourKey = dt ? `detour:${dt.epochKey}` : '';
    const detourBlockedUntil = detourKey ? (localRetryAfterMs.get(detourKey) || 0) : 0;
    if (
      !desiredType &&
      dt &&
      snap.backgroundDetourEnabled !== false &&
      !doc.hidden &&
      !streaming &&
      !actionBusy &&
      editorEmpty &&
      globalIdleSec >= minGlobalIdle &&
      !completedEpochs.has(detourKey) &&
      nowMs >= detourBlockedUntil
    ) {
      desiredType = dt.detourKind === 'keepalive' ? 'bg-detour-keepalive' : 'bg-detour-compact';
      desiredKey = detourKey;
      desiredGraceSec = Number(snap.detourGraceSeconds) || 5;
      detourTarget = dt;
    }

    if (desiredType) {
      if (graceEpochKey !== desiredKey || graceActionType !== desiredType || graceDeadlineMs <= 0) {
        graceEpochKey = desiredKey;
        graceActionType = desiredType;
        graceTargetTitle = detourTarget?.title || '';
        graceDeadlineMs = nowMs + desiredGraceSec * 1000;
      }
      const leftGrace = Math.ceil((graceDeadlineMs - nowMs) / 1000);
      if (leftGrace > 0) {
        bannerEl.hidden = false;
        if (desiredType === 'fg-compact') {
          bannerTxtEl.textContent = `${leftGrace}s 后自动 /compact`;
        } else if (desiredType === 'fg-keepalive') {
          bannerTxtEl.textContent = `${leftGrace}s 后自动保活 (${curPings + 1}/${maxPings})`;
        } else if (desiredType === 'bg-detour-keepalive') {
          bannerTxtEl.textContent = `${leftGrace}s 后后台保活「${graceTargetTitle.slice(0, 14)}」(${detourTarget?.pingNumber || 1}/${detourTarget?.maxPings || 2})`;
        } else {
          bannerTxtEl.textContent = `${leftGrace}s 后后台压缩「${graceTargetTitle.slice(0, 14)}」(${detourTarget?.contextPct || 0}%)`;
        }
      } else {
        completedEpochs.add(desiredKey);
        const runType = desiredType;
        const runTarget = detourTarget;
        clearGraceBanner();

        if ((runType === 'bg-detour-compact' || runType === 'bg-detour-keepalive') && runTarget) {
          const isKa = runType === 'bg-detour-keepalive';
          executeDetourCompact(runTarget).then((res) => {
            if (res.ok) {
              localRetryAfterMs.delete(desiredKey);
              emitTelemetry(isKa ? 'bg_keepalive_detour' : 'auto_compact_detour', {
                conversationId: runTarget.conversationId,
                title: runTarget.title,
                model: runTarget.model || '',
                totalContextTokens: runTarget.totalContextTokens || 0,
                contextPct: runTarget.contextPct || 0,
                tier: runTarget.tier || '',
                epochKey: runTarget.epochKey || '',
              });
              flashStatus(
                isKa
                  ? `✓ 已后台保活「${runTarget.title.slice(0, 16)}」(${runTarget.pingNumber || 1}/${runTarget.maxPings || 2})`
                  : `✓ 已后台自动压「${runTarget.title.slice(0, 16)}」`,
                6000,
              );
            } else {
              // Allow bounded retry after cooldown instead of permanent blacklisting
              completedEpochs.delete(desiredKey);
              const retryMs = res.reason === 'user-interrupted' ? 60_000 : 300_000;
              localRetryAfterMs.set(desiredKey, Date.now() + retryMs);
              emitTelemetry('detour_failed', {
                conversationId: runTarget.conversationId,
                title: runTarget.title,
                model: runTarget.model || '',
                totalContextTokens: runTarget.totalContextTokens || 0,
                contextPct: runTarget.contextPct || 0,
                tier: runTarget.tier || '',
                reason: res.reason || 'unknown',
                epochKey: runTarget.epochKey || '',
              });
              flashStatus(`${isKa ? '后台保活' : '后台压缩'}已跳过 (${res.reason})`, 4000);
            }
          });
        } else {
          actionBusy = true;
          const runTier = tier;
          const runTotal = total;
          const runPct = pct;
          const job = runType === 'fg-compact'
            ? submitCompactCommand({ requireEmpty: true, instruction: snap.compactInstruction || '' })
            : submitKeepWarmPrompt(snap.keepWarmPrompt || '[cache-keepalive] 仅回复 ok，不要调用任何工具。', { requireEmpty: true });
          job
            .then((res) => {
              if (res.ok) {
                localRetryAfterMs.delete(desiredKey);
                emitTelemetry(runType === 'fg-compact' ? 'auto_compact_fg' : 'fg_keepalive', {
                  totalContextTokens: runTotal,
                  contextPct: runPct,
                  tier: runTier,
                  epochKey: desiredKey,
                });
                flashStatus(runType === 'fg-compact' ? '✓ 已自动趁热 /compact' : `✓ 已保活 (${curPings + 1}/${maxPings})`, 5000);
              } else {
                completedEpochs.delete(desiredKey);
                localRetryAfterMs.set(desiredKey, Date.now() + 60_000);
                flashStatus(`已跳过 (${res.reason})`, 4000);
              }
            })
            .finally(() => {
              actionBusy = false;
            });
        }
      }
    } else {
      clearGraceBanner();
    }
  }

  function isTrustedUserEvent(e) {
    return !e || e.isTrusted !== false;
  }

  function onGlobalActivity(e) {
    if (e?.key === 'Escape') {
      hideTipNow();
      if (bgMenuOpen) closeBgMenu();
      if (cmpMenuOpen) closeCmpMenu();
      if (statsPanelOpen) closeStatsPanel();
    }
    // Ignore synthetic script clicks/inputs (e.g. jumpToConversation link.click() during detour)
    if (!isTrustedUserEvent(e)) return;
    lastGlobalActivityAt = Date.now();
    if ((graceActionType === 'bg-detour-compact' || graceActionType === 'bg-detour-keepalive') && graceDeadlineMs > 0) {
      clearGraceBanner();
      render();
    }
  }

  function onKeyActivity(e) {
    onGlobalActivity(e);
    if (!isTrustedUserEvent(e)) return;
    const t = e?.target;
    if (t && cmpWrapEl?.contains?.(t)) return;
    if (t && t.closest?.(BOX_SEL) && !inSide(t)) {
      lastUserTypingAt = Date.now();
      if (graceDeadlineMs > 0) {
        const canceledType = graceActionType;
        const canceledEpoch = graceEpochKey;
        if (graceEpochKey) completedEpochs.add(graceEpochKey);
        clearGraceBanner();
        emitTelemetry('compact_cancelled', { reason: `typing:${canceledType}`, epochKey: canceledEpoch });
        render();
      }
    }
  }

  function onDocClick(e) {
    if (isTrustedUserEvent(e)) {
      lastGlobalActivityAt = Date.now();
    }
    if (!detourInProgress) {
      if (bgMenuOpen && bgWrapEl && !bgWrapEl.contains(e?.target)) {
        closeBgMenu();
      }
      if (cmpMenuOpen && cmpWrapEl && !cmpWrapEl.contains(e?.target)) {
        closeCmpMenu();
      }
      if (statsPanelOpen && statsPanelEl && !statsPanelEl.contains(e?.target) && !leftEl?.contains?.(e?.target)) {
        closeStatsPanel();
      }
    }
  }

  doc.addEventListener('keydown', onKeyActivity, true);
  doc.addEventListener('input', onKeyActivity, true);
  doc.addEventListener('pointerdown', onGlobalActivity, true);
  doc.addEventListener('wheel', onGlobalActivity, { capture: true, passive: true });
  doc.addEventListener('click', onDocClick, true);

  const tickTimer = win.setInterval(() => {
    if (!destroyed && !doc.hidden) render();
  }, 1000);

  const api = {
    version: HUD_VERSION,
    getConversationId,
    getPageState() {
      const cid = getConversationId();
      const ed = findMainEditor();
      return {
        conversationId: cid,
        hidden: Boolean(doc.hidden),
        streaming: isSessionStreaming(),
        editorEmpty: ed ? editorText(ed).length === 0 : false,
        globalIdleSec: Math.round(Math.max(0, (Date.now() - lastGlobalActivityAt) / 1000)),
        detourBusy: detourInProgress,
        sidebarConversationIds: getVisibleSidebarConversationIds(),
        autoEnabled: isAutoEnabled(latestSnap && latestSnap.conversationId === cid ? latestSnap : { conversationId: cid }),
      };
    },
    drainEvents() {
      if (pendingEvents.length === 0) return [];
      return pendingEvents.splice(0, pendingEvents.length);
    },
    update(snapshot) {
      latestSnap = snapshot || null;
      lastSnapshotReceivedAt = Date.now();
      render();
      if (statsPanelOpen) renderStatsPanel(latestSnap);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      win.clearInterval(tickTimer);
      hideTipNow();
      doc.removeEventListener('keydown', onKeyActivity, true);
      doc.removeEventListener('input', onKeyActivity, true);
      doc.removeEventListener('pointerdown', onGlobalActivity, true);
      doc.removeEventListener('wheel', onGlobalActivity, true);
      doc.removeEventListener('click', onDocClick, true);
      if (tipEl) safe(() => tipEl.remove());
      if (hostEl) safe(() => hostEl.remove());
      if (styleEl) safe(() => styleEl.remove());
      tipEl = null;
      hostEl = null;
      styleEl = null;
      if (G.__agCtxGuardHud === api) delete G.__agCtxGuardHud;
    },
  };

  G.__agCtxGuardVersion = HUD_VERSION;
  G.__agCtxGuardHud = api;
  ensureMounted();
  render();
})(typeof globalThis !== 'undefined' ? globalThis : window);
