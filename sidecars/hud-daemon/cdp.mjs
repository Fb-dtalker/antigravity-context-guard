// DevToolsActivePort discovery, eligible Antigravity page filtering, and minimal CDP WebSocket client.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const EXCLUDED_SCHEME_RE = /^(?:devtools|data|about|chrome|chrome-extension|blob|plugin):/i;
const EXCLUDED_ROUTE_RE = /\/(?:launchpad(?:\.html)?|settings-standalone|terminal-standalone|artifact)(?:[/?#]|$)/i;
const LOCALHOST_RE = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:[/?#]|$)/i;

export function getDevToolsPortFilePath() {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort');
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'Antigravity', 'DevToolsActivePort');
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(xdg, 'Antigravity', 'DevToolsActivePort');
}

export function readActiveCdpPort() {
  const portFile = getDevToolsPortFilePath();
  if (!fs.existsSync(portFile)) return null;
  try {
    const firstLine = fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0]?.trim();
    const port = Number(firstLine);
    return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
  } catch {
    return null;
  }
}

export function isEligibleAntigravityPage(target) {
  if (!target || target.type !== 'page' || !target.webSocketDebuggerUrl) return false;
  const url = String(target.url || '').trim();
  const title = String(target.title || '').trim();
  if (!url) return false;

  const low = url.toLowerCase();
  if (EXCLUDED_SCHEME_RE.test(low)) return false;
  if (/^(?:untitled|launchpad)$/i.test(title) || EXCLUDED_ROUTE_RE.test(low)) return false;

  if (low.startsWith('vscode-file://') || low.startsWith('app://')) return true;
  if (low.startsWith('file://')) return /workbench|antigravity/i.test(low) || /\bantigravity\b/i.test(title);
  if (LOCALHOST_RE.test(low)) return /\bantigravity\b/i.test(title) || low.startsWith('https://');
  return false;
}

export async function listEligiblePages(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return [];
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, { redirect: 'error', signal: AbortSignal.timeout(2000) });
  if (!res.ok) return [];
  const targets = await res.json();
  const pages = Array.isArray(targets) ? targets.filter(isEligibleAntigravityPage) : [];
  for (const page of pages) {
    const ws = new URL(page.webSocketDebuggerUrl);
    if (ws.protocol !== 'ws:' || ws.username || ws.password || Number(ws.port) !== port ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(ws.hostname)) throw Error('Unexpected debugger endpoint');
  }
  return pages;
}

export class MinimalCdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
  }

  connect(timeoutMs = 3000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        reject(new Error('CDP WebSocket connect timeout'));
      }, timeoutMs);

      ws.addEventListener('open', () => { clearTimeout(timer); resolve(this); });
      ws.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(String(ev.data));
          if (msg.id && this.pending.has(msg.id)) {
            const { res, rej, t } = this.pending.get(msg.id);
            clearTimeout(t);
            this.pending.delete(msg.id);
            if (msg.error) rej(new Error(msg.error.message || 'CDP error'));
            else res(msg.result);
          }
        } catch {}
      });
      ws.addEventListener('close', () => {
        this.closed = true;
        clearTimeout(timer);
        for (const [, p] of this.pending) { clearTimeout(p.t); p.rej(new Error('CDP socket closed')); }
        this.pending.clear();
      });
      ws.addEventListener('error', (err) => {
        this.closed = true;
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error('CDP WebSocket error'));
      });
    });
  }

  send(method, params = {}, timeoutMs = 3000) {
    if (!this.ws || this.closed || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP socket not open'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { res: resolve, rej: reject, t });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalValue(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: false });
    return r?.result?.value;
  }

  close() {
    this.closed = true;
    try { this.ws?.close(); } catch {}
  }
}
