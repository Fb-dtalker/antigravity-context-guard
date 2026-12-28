// Shared lightweight mock DOM & HUD IIFE test harness (single source of truth for HUD tests).
import vm from 'node:vm';
import { assembleHudClientSource } from '../../sidecars/hud-daemon/bundler.mjs';

export class MockEl {
  constructor(tag = 'DIV') {
    this.tagName = String(tag).toUpperCase();
    this.attrs = new Map();
    this.style = { setProperty: () => {} };
    this.children = [];
    this.parentElement = null;
    this.hidden = false;
    this.disabled = false;
    this.offsetParent = {};
    this._text = '';
    this.textWriteCount = 0;
    this.listeners = new Map();
  }

  get isConnected() {
    let cur = this;
    while (cur.parentElement) cur = cur.parentElement;
    return cur.tagName === 'HTML';
  }
  get className() { return this.attrs.get('class') || ''; }
  set className(v) { this.attrs.set('class', String(v)); }
  get id() { return this.attrs.get('id') || ''; }
  set id(v) { this.attrs.set('id', String(v)); }
  get dataset() {
    const cid = this.attrs.get('data-cascade-id');
    return cid !== undefined ? { cascadeId: cid } : {};
  }
  get textContent() { return this.children.length > 0 ? this.children.map((c) => c.textContent).join('') : this._text; }
  set textContent(v) { this.textWriteCount += 1; this.children = []; this._text = String(v ?? ''); }
  get nextSibling() {
    if (!this.parentElement) return null;
    const i = this.parentElement.children.indexOf(this);
    return i >= 0 ? (this.parentElement.children[i + 1] || null) : null;
  }

  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  removeAttribute(k) { this.attrs.delete(k); }
  focus() {}

  appendChild(ch) {
    if (ch.parentElement) {
      const i = ch.parentElement.children.indexOf(ch);
      if (i >= 0) ch.parentElement.children.splice(i, 1);
    }
    ch.parentElement = this;
    this.children.push(ch);
    return ch;
  }

  insertBefore(ch, ref) {
    if (ch.parentElement) {
      const i = ch.parentElement.children.indexOf(ch);
      if (i >= 0) ch.parentElement.children.splice(i, 1);
    }
    ch.parentElement = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i >= 0) this.children.splice(i, 0, ch);
    else this.children.push(ch);
    return ch;
  }

  remove() {
    if (!this.parentElement) return;
    const i = this.parentElement.children.indexOf(this);
    if (i >= 0) this.parentElement.children.splice(i, 1);
    this.parentElement = null;
  }

  addEventListener(ev, fn) {
    if (!this.listeners.has(ev)) this.listeners.set(ev, new Set());
    this.listeners.get(ev).add(fn);
  }
  removeEventListener(ev, fn) { this.listeners.get(ev)?.delete(fn); }
  dispatchEvent(ev) { for (const fn of (this.listeners.get(ev.type) || [])) fn(ev); }

  click({ trusted = true } = {}) {
    if (this.disabled) return;
    let stopped = false;
    const ev = { type: 'click', target: this, isTrusted: trusted, preventDefault() {}, stopPropagation() { stopped = true; } };
    for (let node = this; node && !stopped; node = node.parentElement) node.dispatchEvent(ev);
  }

  contains(target) {
    let cur = target;
    while (cur) { if (cur === this) return true; cur = cur.parentElement; }
    return false;
  }

  matches(sel) {
    const matchSimple = (el, simple) => {
      const tagMatch = simple.match(/^([a-z][a-z0-9-]*)/i);
      if (tagMatch && el.tagName !== tagMatch[1].toUpperCase()) return false;
      for (const [, cls] of simple.matchAll(/\.([a-z0-9_-]+)/gi)) {
        if (!el.className.split(/\s+/).includes(cls)) return false;
      }
      for (const [, name, op, val] of simple.matchAll(/\[([^\]=^$*]+)(?:(\^|\$|\*)?="([^"]*)")?\]/g)) {
        if (!el.attrs.has(name)) return false;
        const cur = el.attrs.get(name);
        if (val !== undefined) {
          if (op === '^' && !cur.startsWith(val)) return false;
          if (op === '$' && !cur.endsWith(val)) return false;
          if (op === '*' && !cur.includes(val)) return false;
          if (!op && cur !== val) return false;
        }
      }
      return true;
    };

    return sel.split(',').map((s) => s.trim()).filter(Boolean).some((part) => {
      const segs = part.split(/\s+/);
      if (!matchSimple(this, segs[segs.length - 1])) return false;
      let cur = this.parentElement;
      for (let i = segs.length - 2; i >= 0; i--) {
        while (cur && !matchSimple(cur, segs[i])) cur = cur.parentElement;
        if (!cur) return false;
        cur = cur.parentElement;
      }
      return true;
    });
  }

  closest(sel) {
    let cur = this;
    while (cur) { if (cur.matches(sel)) return cur; cur = cur.parentElement; }
    return null;
  }

  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const ch of n.children) {
        if (ch instanceof MockEl) { if (ch.matches(sel)) out.push(ch); walk(ch); }
      }
    };
    walk(this);
    return out;
  }

  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

export function createMockDocument({ pathname = '/', realTimers = false } = {}) {
  const htmlEl = new MockEl('html');
  const headEl = new MockEl('head');
  const bodyEl = new MockEl('body');
  htmlEl.appendChild(headEl);
  htmlEl.appendChild(bodyEl);

  const winListeners = new Map();
  const docListeners = new Map();
  const activeIntervals = [];
  const win = {
    location: { pathname },
    localStorage: { _m: new Map(), getItem(k) { return this._m.get(k) ?? null; }, setItem(k, v) { this._m.set(k, String(v)); } },
    setInterval: realTimers ? (fn, ms) => { const id = setInterval(fn, ms); activeIntervals.push(id); return id; } : () => 1,
    clearInterval: realTimers ? (id) => clearInterval(id) : () => {},
    setTimeout: realTimers ? (fn, ms) => setTimeout(fn, ms) : () => 1,
    clearTimeout: realTimers ? (id) => clearTimeout(id) : () => {},
    addEventListener: (ev, fn) => { if (!winListeners.has(ev)) winListeners.set(ev, new Set()); winListeners.get(ev).add(fn); },
    removeEventListener: (ev, fn) => { winListeners.get(ev)?.delete(fn); },
    dispatchEvent: (ev) => { for (const fn of (winListeners.get(ev.type) || [])) fn(ev); },
  };
  const doc = {
    hasFocus: () => true, hidden: false, documentElement: htmlEl, head: headEl, body: bodyEl,
    createElement: (t) => new MockEl(t),
    createTextNode: (t) => ({ textContent: String(t), parentElement: null }),
    getElementById: (id) => htmlEl.querySelectorAll('[id]').find((e) => e.id === id) || null,
    querySelector: (s) => htmlEl.querySelector(s),
    querySelectorAll: (s) => htmlEl.querySelectorAll(s),
    addEventListener: (ev, fn) => { if (!docListeners.has(ev)) docListeners.set(ev, new Set()); docListeners.get(ev).add(fn); },
    removeEventListener: (ev, fn) => { docListeners.get(ev)?.delete(fn); },
    dispatchEvent: (ev) => { for (const fn of (docListeners.get(ev.type) || [])) fn(ev); },
  };
  win.document = doc;
  win.window = win;

  const mountHud = () => {
    const src = assembleHudClientSource();
    vm.runInNewContext(src, {
      globalThis: win, window: win, document: doc,
      Date, Math, Number, String, Boolean, Array, Object, Set, Map, JSON, RegExp, Error, Promise,
    });
    return win.__agCtxGuardHud;
  };
  const cleanup = () => {
    win.__agCtxGuardHud?.destroy?.();
    for (const id of activeIntervals) clearInterval(id);
  };
  return { htmlEl, headEl, bodyEl, win, doc, mountHud, cleanup };
}
