#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, resolveModelProfile, getPluginDataDir } from '../../lib/config.mjs';
import { analyzeTranscript } from '../../lib/transcript.mjs';
import { appendJsonlCapped } from '../../lib/state.mjs';
import {
  evaluateAndRecordAdaptiveTtl,
  getRecentEarlyEvictionNotice,
  getProfileCalibrationSummary,
  resetProfileCalibration,
} from '../../lib/adaptive-ttl.mjs';
import { buildHudStatsSummary } from '../../lib/stats.mjs';
import { resolveTierCompactIdleSec } from '../../lib/policy.mjs';
import {
  sendMessageAsUser,
  listConversationsViaService,
  getConversationViaService,
  scanRecentBrainConversations,
  getTranscriptPath,
  loadAutoPrefs,
  saveAutoPref,
  isKeepAliveSkippedForEpoch,
  loadKeepAliveSkips,
  saveKeepAliveSkip,
  evaluateBackgroundConversation,
  selectDetourCompactTarget,
  buildBgSummary,
} from '../../lib/bg-keeper.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const HUD_VERSION = '2.4.0';
const HUD_CLIENT_PARTS = ['dom.js', 'state.js', 'composer.js', 'popover.js', 'panels.js', 'auto.js', 'index.js'];

/**
 * Assembles the modular `client/` files (CSS + 6 small JS modules) into one
 * idempotent browser IIFE at daemon startup — zero build step, zero node_modules.
 */
export function assembleHudClientSource({
  version = HUD_VERSION,
  clientDir = path.join(__dirname, 'client'),
} = {}) {
  const css = fs.readFileSync(path.join(clientDir, 'hud.css'), 'utf8');
  const body = HUD_CLIENT_PARTS.map((name) => {
    const raw = fs.readFileSync(path.join(clientDir, name), 'utf8');
    return `// --- ${name} ---\n${raw.replace(/^export\s+/gm, '')}`;
  }).join('\n\n');

  return [
    '(function (root) {',
    "  'use strict';",
    `  const HUD_VERSION = ${JSON.stringify(version)};`,
    '  const G = root || (typeof globalThis !== "undefined" ? globalThis : window);',
    '  if (!G || !G.document) return;',
    '  const doc = G.document;',
    '  const win = G.window || G;',
    '  if (G.__agCtxGuardHud && typeof G.__agCtxGuardHud.destroy === "function") {',
    '    if (G.__agCtxGuardVersion === HUD_VERSION && doc.querySelector(\'[data-ag-ctx-guard="1"]\')) return;',
    '    try { G.__agCtxGuardHud.destroy(); } catch {}',
    '  }',
    `  const CSS = ${JSON.stringify(css)};`,
    body,
    '})(typeof globalThis !== "undefined" ? globalThis : window);',
  ].join('\n');
}

const HUD_CLIENT_SOURCE = assembleHudClientSource();
const UUID_RE = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const ALLOWED_HUD_EVENTS = new Set([
  'auto_compact_fg',
  'auto_compact_detour',
  'fg_keepalive',
  'bg_keepalive_detour',
  'manual_compact',
  'focus_compact',
  'compact_cancelled',
  'detour_failed',
  'detour_skipped',
  'reset_ttl_profile',
  'set_keepalive_skip',
]);

function logLine(msg) {
  const line = `[${new Date().toISOString()}] [context-guard-hud] ${msg}\n`;
  try {
    const dir = getPluginDataDir();
    fs.mkdirSync(dir, { recursive: true });
    const logPath = path.join(dir, 'hud-daemon.log');
    fs.appendFileSync(logPath, line, 'utf8');
    const st = fs.statSync(logPath);
    if (st.size > 512 * 1024) {
      const tail = fs.readFileSync(logPath, 'utf8').slice(-256 * 1024);
      fs.writeFileSync(logPath, tail, 'utf8');
    }
  } catch {}
}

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
  if (
    low.startsWith('devtools://') ||
    low.startsWith('data:') ||
    low.startsWith('about:') ||
    low.startsWith('chrome:') ||
    low.startsWith('chrome-extension:') ||
    low.startsWith('blob:') ||
    low.startsWith('plugin:')
  ) {
    return false;
  }
  if (/^(?:untitled|launchpad)$/i.test(title) || /\/(?:launchpad(?:\.html)?|settings-standalone|terminal-standalone|artifact)(?:[/?#]|$)/i.test(low)) {
    return false;
  }
  if (low.startsWith('vscode-file://') || low.startsWith('app://')) return true;
  if (low.startsWith('file://')) return /workbench|antigravity/i.test(low) || /\bantigravity\b/i.test(title);
  if (/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?/i.test(low)) {
    return /\bantigravity\b/i.test(title) || low.startsWith('https://');
  }
  return false;
}

export async function listEligiblePages(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(2000),
  });
  if (!res.ok) return [];
  const targets = await res.json();
  return Array.isArray(targets) ? targets.filter(isEligibleAntigravityPage) : [];
}

class MinimalCdpClient {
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

      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(this);
      });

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
        for (const [, p] of this.pending) {
          clearTimeout(p.t);
          p.rej(new Error('CDP socket closed'));
        }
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
    const r = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: false,
    });
    return r?.result?.value;
  }

  close() {
    this.closed = true;
    try { this.ws?.close(); } catch {}
  }
}

export function selectDetourAssignmentForPages(
  pageEntries,
  evaluatedBgItems,
  { cooldownUntilByConv = null, nowMs = Date.now(), globalIdleBeforeDetourSec = 60 } = {},
) {
  const entries = Array.isArray(pageEntries) ? pageEntries : [];
  if (!entries.length || !Array.isArray(evaluatedBgItems) || evaluatedBgItems.length === 0) {
    return { targetByWsUrl: new Map(), assignedTarget: null };
  }

  // If the user is actively interacting with ANY visible Antigravity window, defer background detour globally
  const visibleEntries = entries.filter((p) => !p.hidden);
  const idleValues = visibleEntries
    .map((p) => (typeof p.globalIdleSec === 'number' && Number.isFinite(p.globalIdleSec) ? p.globalIdleSec : null))
    .filter((v) => v !== null);
  if (idleValues.length > 0 && Math.min(...idleValues) < globalIdleBeforeDetourSec) {
    return { targetByWsUrl: new Map(), assignedTarget: null };
  }

  // Only assign to a visible window on an active conversation that is idle, not streaming, has empty editor, and isn't already detouring
  const eligibleHosts = visibleEntries
    .filter((p) => Boolean(p.cid) && UUID_RE.test(p.cid) && !p.streaming && p.editorEmpty && !p.detourBusy)
    .sort((a, b) => (Number(b.globalIdleSec) || 0) - (Number(a.globalIdleSec) || 0));

  for (const host of eligibleHosts) {
    const candidate = selectDetourCompactTarget(evaluatedBgItems, {
      visibleSidebarIds: host.sidebarIds,
      cooldownUntilByConv,
      nowMs,
    });
    if (candidate && candidate.conversationId !== host.cid && !host.visibleCids?.has?.(candidate.conversationId)) {
      return {
        targetByWsUrl: new Map([[host.wsUrl, candidate]]),
        assignedTarget: candidate,
      };
    }
  }
  return { targetByWsUrl: new Map(), assignedTarget: null };
}

export function buildConversationSnapshot(
  conversationId,
  config,
  { nowMs = Date.now(), bgSummary = null, detourCompactTarget = null, statsSummary = null, keepAliveSkips = null, dataDir = getPluginDataDir() } = {},
) {
  const idleCfg = config?.idleAutoCompact || {};
  const detourMeta = {
    backgroundDetourEnabled: idleCfg.backgroundDetourEnabled !== false,
    globalIdleBeforeDetourSec: Number(idleCfg.globalIdleBeforeDetourSec) || 60,
    detourGraceSeconds: Number(idleCfg.detourGraceSeconds) || 5,
    detourCompactTarget,
    bgSummary,
    statsSummary,
    focusCompactPresets: Array.isArray(config?.hud?.focusCompactPresets) ? config.hud.focusCompactPresets : [],
  };

  if (!conversationId || !UUID_RE.test(conversationId)) {
    return { hasData: false, conversationId: conversationId || '', ...detourMeta };
  }
  const transcriptPath = getTranscriptPath(conversationId);
  const stats = analyzeTranscript(transcriptPath, { nowMs, maxBytes: 256 * 1024 });
  if (!stats.exists || stats.lastPlannerStepIndex < 0) {
    return { hasData: false, conversationId, ...detourMeta };
  }

  let effectiveConfig = config;
  const adaptive = evaluateAndRecordAdaptiveTtl({
    conversationId,
    stats,
    config,
    dataDir,
    nowMs,
  });
  if (adaptive.detected) {
    logLine(
      `Early cache eviction detected on ${conversationId.slice(0, 8)} (${adaptive.notice.profileLabel}): ` +
      `gap=${adaptive.notice.gapSec}s < expiry=${adaptive.notice.oldExpirySec}s -> newExpiry=${adaptive.notice.newExpirySec}s, newAction=${adaptive.notice.newActionAtSec}s`,
    );
    effectiveConfig = loadConfig(dataDir);
  }

  const earlyEvictionNotice =
    adaptive.notice || getRecentEarlyEvictionNotice(conversationId, { dataDir, nowMs });

  const profile = resolveModelProfile(stats.model, effectiveConfig);
  const calibration = getProfileCalibrationSummary(profile.id, profile, { dataDir });
  const cap = Number(profile.contextCapTokens) || Number(effectiveConfig.hud?.defaultContextCapTokens) || 512_000;
  const actionAtSec = Number(profile.actionAtSec || profile.warnAtSec) || 1200;
  const effIdleCfg = effectiveConfig.idleAutoCompact || {};
  const skips = keepAliveSkips || loadKeepAliveSkips(dataDir);
  const rawSkipMs = Number(skips?.[conversationId]) || 0;
  const keepAliveSkippedEpochMs = isKeepAliveSkippedForEpoch(rawSkipMs, stats.lastPlannerAtMs) ? rawSkipMs : 0;

  return {
    hasData: true,
    conversationId,
    model: stats.model,
    profile: {
      id: profile.id,
      label: profile.label,
      warnAtSec: profile.warnAtSec,
      actionAtSec,
      expirySec: profile.expirySec,
      compactIdleModerateSec: resolveTierCompactIdleSec(profile, effectiveConfig, 'moderate'),
      compactIdleHeavySec: resolveTierCompactIdleSec(profile, effectiveConfig, 'heavy'),
      autoEnabledByDefault: profile.autoEnabledByDefault !== false,
      calibration,
    },
    totalContextTokens: stats.totalContextTokens,
    contextCapTokens: cap,
    turnInvocations: stats.turnInvocations || 0,
    turnWorkNetTokens: stats.turnWorkNetTokens || 0,
    turnCacheReadTokens: stats.turnCacheReadTokens || 0,
    turnColdRefillTokens: stats.turnColdRefillTokens || 0,
    turnNetTokenBudget: Number(effectiveConfig.softTokenBudget?.turnNetTokenBudget) || 400_000,
    isPostCompactEstimate: Boolean(stats.isPostCompactEstimate),
    lastCompactedAtMs: stats.lastCompactedAtMs,
    lastPlannerAtMs: stats.lastPlannerAtMs,
    idleSec: stats.idleSec,
    rollingCacheHitRate: stats.rollingCacheHitRate,
    consecutiveKeepAlivePings: stats.consecutiveKeepAlivePings,
    keepAliveSkippedEpochMs,
    idleAutoCompactEnabled: effIdleCfg.enabled !== false,
    autoCompactContextRatio: Number(effIdleCfg.moderateRatio ?? effectiveConfig.hud?.autoCompactContextRatio) || 0.40,
    heavyCompactContextRatio: Number(effIdleCfg.heavyRatio) || 0.70,
    minKeepWarmTokens: Number(effectiveConfig.hud?.minKeepWarmTokens) || 30000,
    maxKeepWarmPings: Number(effectiveConfig.hud?.maxKeepWarmPings) || 2,
    keepWarmPrompt: String(effectiveConfig.hud?.keepWarmPrompt || '[cache-keepalive] 仅回复 ok，不要调用任何工具。'),
    compactInstruction: String(effectiveConfig.hud?.compactInstruction || ''),
    autoCompactGraceSeconds: Number(effectiveConfig.hud?.autoCompactGraceSeconds) || 10,
    userTypingCooldownSeconds: Number(effectiveConfig.hud?.userTypingCooldownSeconds) || 30,
    earlyEvictionNotice,
    ...detourMeta,
  };
}

function acquireSingleInstanceLock(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const pidPath = path.join(dataDir, 'hud-daemon.pid');
  try {
    if (fs.existsSync(pidPath)) {
      const oldPid = Number(fs.readFileSync(pidPath, 'utf8').trim());
      if (Number.isInteger(oldPid) && oldPid > 0 && oldPid !== process.pid) {
        try {
          process.kill(oldPid, 0);
          return { acquired: false, existingPid: oldPid, pidPath };
        } catch {
          // Stale PID file
        }
      }
    }
  } catch {}
  fs.writeFileSync(pidPath, String(process.pid), 'utf8');
  return { acquired: true, pidPath };
}

async function runDaemon() {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has('--dry-run');
  const once = args.has('--once') || dryRun;

  const config = loadConfig();
  const port = readActiveCdpPort();

  if (dryRun) {
    const pages = port ? await listEligiblePages(port).catch(() => []) : [];
    console.log(JSON.stringify({
      ok: true,
      mode: 'dry-run',
      version: HUD_VERSION,
      portFile: getDevToolsPortFilePath(),
      activePort: port,
      eligiblePages: pages.map((p) => ({ title: p.title, url: p.url })),
      hudEnabled: config.hud?.enabled !== false,
      idleAutoCompact: config.idleAutoCompact,
      backgroundKeeperEnabled: config.backgroundKeeper?.enabled !== false,
      adaptiveTtlEnabled: config.adaptiveTtl?.enabled !== false,
    }, null, 2));
    return;
  }

  const dataDir = getPluginDataDir();
  let lock = null;
  if (!once) {
    lock = acquireSingleInstanceLock(dataDir);
    if (!lock.acquired) {
      logLine(`Another HUD daemon is already active (pid=${lock.existingPid}), exiting.`);
      return;
    }
    const cleanup = () => {
      try {
        if (lock?.pidPath && fs.existsSync(lock.pidPath)) {
          const cur = Number(fs.readFileSync(lock.pidPath, 'utf8').trim());
          if (cur === process.pid) fs.unlinkSync(lock.pidPath);
        }
      } catch {}
    };
    process.on('exit', cleanup);
    process.on('SIGINT', () => { cleanup(); process.exit(0); });
    process.on('SIGTERM', () => { cleanup(); process.exit(0); });
    logLine(`Started HUD daemon v${HUD_VERSION} pid=${process.pid}`);
  }

  const clients = new Map();
  const sentBgEpochs = new Set();
  const loggedNotInSidebarEpochs = new Set();
  const lastBgSendAt = new Map();
  const detourCooldownUntil = new Map();
  const unsupportedAgentApiModels = new Set();
  let latestEvaluatedBgItems = [];
  let latestBgSummary = { monitoredCount: 0, needsCompactCount: 0, keptAliveCount: 0, items: [] };
  let cachedStatsSummary = null;
  let lastStatsRefreshAt = 0;
  let lastBgScanAt = 0;
  let bgScanInFlight = false;

  function getCachedStatsSummary(force = false) {
    const now = Date.now();
    if (!force && cachedStatsSummary && now - lastStatsRefreshAt < 30_000) {
      return cachedStatsSummary;
    }
    cachedStatsSummary = buildHudStatsSummary({ dataDir, days: 7, nowMs: now });
    lastStatsRefreshAt = now;
    return cachedStatsSummary;
  }

  function recordHudFrontendEvents(events, cfg) {
    if (!Array.isArray(events) || events.length === 0) return;
    const cooldownSec = Math.max(30, Number(cfg?.idleAutoCompact?.detourFailureCooldownSec) || 300);
    let recorded = 0;
    for (const ev of events) {
      const name = String(ev?.event || '');
      if (!ALLOWED_HUD_EVENTS.has(name)) continue;
      const nowMs = Date.now();
      if (name === 'reset_ttl_profile') {
        const pid = String(ev.profileId || '').trim();
        if (pid) {
          const r = resetProfileCalibration(pid, { dataDir, nowMs });
          logLine(`HUD reset_ttl_profile profileId=${pid} ok=${r.ok} resetIds=${(r.resetIds || []).join(',')}`);
          recorded += 1;
        }
        continue;
      }
      if (name === 'set_keepalive_skip') {
        const targetCid = String(ev.conversationId || '').trim();
        const skipEpochMs = Math.max(0, Math.floor(Number(ev.skipEpochMs) || 0));
        if (targetCid && UUID_RE.test(targetCid)) {
          saveKeepAliveSkip(dataDir, targetCid, skipEpochMs);
          logLine(`HUD set_keepalive_skip cid=${targetCid.slice(0, 8)} skipEpochMs=${skipEpochMs}`);
          if (skipEpochMs > 0) {
            latestEvaluatedBgItems = latestEvaluatedBgItems.filter(
              (x) => !(x.conversationId === targetCid && x.tier === 'light' && (!x.lastPlannerAtMs || x.lastPlannerAtMs <= skipEpochMs)),
            );
          } else {
            lastBgScanAt = 0;
          }
        }
        continue;
      }
      const cid = String(ev.conversationId || '');
      const row = {
        ts: ev.ts || new Date(nowMs).toISOString(),
        event: name,
        conversationId: cid,
        title: String(ev.title || '').slice(0, 60),
        model: String(ev.model || ''),
        totalContextTokens: Math.max(0, Number(ev.totalContextTokens) || 0),
        contextPct: Math.max(0, Number(ev.contextPct) || 0),
        tier: String(ev.tier || ''),
        reason: String(ev.reason || ''),
        presetId: String(ev.presetId || ''),
        focused: Boolean(ev.focused),
        epochKey: String(ev.epochKey || ''),
      };
      appendJsonlCapped(path.join(dataDir, 'telemetry.jsonl'), row);
      recorded += 1;

      const shortCid = cid ? cid.slice(0, 8) : '-';
      logLine(
        `HUD event ${name} cid=${shortCid} ctx=${row.contextPct}% (${row.totalContextTokens} tok)` +
        (row.reason ? ` reason=${row.reason}` : '') +
        (row.presetId ? ` preset=${row.presetId}` : ''),
      );

      if ((name === 'detour_failed' || name === 'detour_skipped') && cid) {
        const effCooldownSec = row.reason === 'user-interrupted' ? Math.min(60, cooldownSec) : cooldownSec;
        detourCooldownUntil.set(cid, nowMs + effCooldownSec * 1000);
        if (row.epochKey) detourCooldownUntil.set(row.epochKey, nowMs + effCooldownSec * 1000);
      }
      if ((name === 'auto_compact_detour' || name === 'bg_keepalive_detour') && cid) {
        detourCooldownUntil.delete(cid);
      }
    }
    if (recorded > 0) {
      lastStatsRefreshAt = 0;
    }
  }

  async function runBackgroundKeeper(cfg, fgVisibleIds, fgHiddenIds, allVisibleSidebarIds, { allowActions = true } = {}) {
    if (cfg.backgroundKeeper?.enabled === false) {
      latestEvaluatedBgItems = [];
      latestBgSummary = { monitoredCount: 0, needsCompactCount: 0, keptAliveCount: 0, items: [] };
      return latestBgSummary;
    }
    if (bgScanInFlight) return latestBgSummary;
    bgScanInFlight = true;
    try {
      const nowMs = Date.now();
      const maxAgeMs = Math.max(10, Number(cfg.backgroundKeeper?.maxRecentMinutes) || 90) * 60 * 1000;
      const autoPrefs = loadAutoPrefs(dataDir);
      const keepAliveSkips = loadKeepAliveSkips(dataDir);

      let candidates = [];
      const svc = await listConversationsViaService({ pageSize: 40 });
      if (svc.ok) {
        for (const c of svc.conversations) {
          const cid = c?.id;
          if (!cid || !UUID_RE.test(cid)) continue;
          const updMs = c?.state?.updateTime ? Date.parse(c.state.updateTime) : NaN;
          if (Number.isFinite(updMs) && nowMs - updMs > maxAgeMs) continue;
          candidates.push({
            id: cid,
            title: c?.annotations?.title || c?.state?.summary || cid.slice(0, 8),
            parentConversationId: c?.metadata?.parentConversationId || '',
            archived: Boolean(c?.annotations?.archived),
            runState: c?.state?.runState || 'UNKNOWN',
          });
        }
      } else {
        candidates = scanRecentBrainConversations({ maxAgeMs, nowMs });
      }

      let activeCfg = cfg;
      const evaluated = [];
      for (const conv of candidates) {
        const tp = getTranscriptPath(conv.id);
        const stats = analyzeTranscript(tp, { nowMs, maxBytes: 256 * 1024 });
        const adaptive = evaluateAndRecordAdaptiveTtl({
          conversationId: conv.id,
          stats,
          config: activeCfg,
          dataDir,
          nowMs,
        });
        if (adaptive.detected) {
          logLine(
            `Background early eviction detected on "${conv.title}" (${conv.id.slice(0, 8)}): ` +
            `gap=${adaptive.notice.gapSec}s < ${adaptive.notice.oldExpirySec}s -> newExpiry=${adaptive.notice.newExpirySec}s`,
          );
          activeCfg = loadConfig(dataDir);
          lastStatsRefreshAt = 0;
        }
        const item = evaluateBackgroundConversation({
          conversation: conv,
          stats,
          config: activeCfg,
          nowMs,
          fgVisibleIds,
          fgHiddenIds,
          autoPrefs,
          keepAliveSkips,
          unsupportedAgentApiModels,
        });
        if (item) evaluated.push(item);
      }

      latestEvaluatedBgItems = evaluated;
      latestBgSummary = buildBgSummary(evaluated, {
        allVisibleSidebarIds,
        cooldownUntilByConv: detourCooldownUntil,
        nowMs,
      });

      // Log once per epoch when a heavy session needs detour compact but isn't in any open window's sidebar
      if (allVisibleSidebarIds instanceof Set && allVisibleSidebarIds.size > 0) {
        for (const item of evaluated) {
          if (item.detourCompactEligible && !item.isMinimizedFg && !allVisibleSidebarIds.has(item.conversationId)) {
            if (!loggedNotInSidebarEpochs.has(item.epochKey)) {
              loggedNotInSidebarEpochs.add(item.epochKey);
              if (loggedNotInSidebarEpochs.size > 300) {
                const first = loggedNotInSidebarEpochs.values().next().value;
                if (first) loggedNotInSidebarEpochs.delete(first);
              }
              logLine(
                `Background detour deferred (not in visible sidebar): "${item.title}" (${item.conversationId.slice(0, 8)}, ctx=${item.contextPct}%)`,
              );
              appendJsonlCapped(path.join(dataDir, 'telemetry.jsonl'), {
                ts: new Date(nowMs).toISOString(),
                event: 'detour_skipped',
                conversationId: item.conversationId,
                title: item.title,
                model: item.model,
                totalContextTokens: item.totalContextTokens,
                contextPct: item.contextPct,
                tier: item.tier,
                reason: 'not-in-sidebar',
                epochKey: item.epochKey,
              });
            }
          }
        }
      }

      if (!allowActions || once) return latestBgSummary;

      const maxActions = Math.max(1, Number(activeCfg.backgroundKeeper?.maxActionsPerCycle) || 1);
      const keepWarmPrompt = String(activeCfg.hud?.keepWarmPrompt || '[cache-keepalive] 仅回复 ok，不要调用任何工具。');
      let acted = 0;

      for (const item of evaluated) {
        if (acted >= maxActions) break;
        const doLightPing = item.action === 'keepalive';
        const doHeavyRescue = item.needsRescueKeepAlive === true;
        if (!doLightPing && !doHeavyRescue) continue;

        const kind = doHeavyRescue ? 'keepalive-rescue' : 'keepalive';
        const actionEpoch = `${kind}:${item.epochKey}`;
        if (sentBgEpochs.has(actionEpoch)) continue;

        const lastSent = lastBgSendAt.get(item.conversationId) || 0;
        if (nowMs - lastSent < 90_000) continue;

        const freshConv = await getConversationViaService(item.conversationId);
        const freshState = freshConv.conversation?.state?.runState || '';
        if (freshState === 'RUN_STATE_RUNNING' || freshState === 'RUN_STATE_CANCELLING') {
          continue;
        }

        const tp = getTranscriptPath(item.conversationId);
        try {
          const st = fs.statSync(tp);
          if (Date.now() - st.mtimeMs < 15_000) continue;
        } catch {
          continue;
        }

        const recheck = analyzeTranscript(tp, { nowMs: Date.now(), maxBytes: 256 * 1024 });
        const recheckEpoch = `${item.conversationId}:${recheck.lastPlannerAtMs || 0}`;
        if (recheckEpoch !== item.epochKey) continue;
        if (doLightPing && recheck.consecutiveKeepAlivePings >= item.maxKeepWarmPings) continue;
        if (doHeavyRescue && recheck.consecutiveKeepAlivePings >= 1) continue;

        const targetModel = String(recheck.model || item.model || '').trim();
        if (!targetModel) {
          logLine(`Background ${kind} skipped for ${item.conversationId.slice(0, 8)}: missing model id`);
          continue;
        }

        sentBgEpochs.add(actionEpoch);
        if (sentBgEpochs.size > 500) {
          const first = sentBgEpochs.values().next().value;
          if (first) sentBgEpochs.delete(first);
        }
        lastBgSendAt.set(item.conversationId, Date.now());

        // Always lock --model to the conversation's active model; omitting --model defaults to flash/hydrogen and causes a 0%-hit cold refill
        const res = await sendMessageAsUser(item.conversationId, keepWarmPrompt, { model: targetModel });
        acted += 1;
        if (res.ok) {
          logLine(
            `Background ${kind} sent to "${item.title}" (${item.conversationId.slice(0, 8)}, ` +
            `model=${targetModel}, ctx=${item.contextPct}%, pings=${item.consecutiveKeepAlivePings + 1}/${item.maxKeepWarmPings}, ` +
            `minimized=${item.isMinimizedFg})`,
          );
          appendJsonlCapped(path.join(dataDir, 'telemetry.jsonl'), {
            ts: new Date().toISOString(),
            event: doHeavyRescue ? 'bg_rescue_keepalive' : 'bg_keepalive',
            conversationId: item.conversationId,
            title: item.title,
            model: targetModel,
            totalContextTokens: item.totalContextTokens,
            contextPct: item.contextPct,
            idleSec: item.idleSec,
            pingNumber: item.consecutiveKeepAlivePings + 1,
            isMinimizedFg: item.isMinimizedFg,
          });
        } else {
          if (/unknown model/i.test(String(res.reason || ''))) {
            // Remember unsupported model (e.g. Orchestrator internal sub-model) so next scan falls back to 1s UI detour keepalive
            unsupportedAgentApiModels.add(targetModel.toLowerCase());
            logLine(`Background ${kind} model "${targetModel}" not accepted by agentapi; switching to UI detour keepalive fallback`);
          } else {
            sentBgEpochs.delete(actionEpoch);
          }
          logLine(`Background ${kind} failed for ${item.conversationId.slice(0, 8)} (model=${targetModel}): ${res.reason}`);
        }
      }

      return latestBgSummary;
    } catch (err) {
      logLine(`bg-keeper error: ${err?.message || err}`);
      return latestBgSummary;
    } finally {
      bgScanInFlight = false;
    }
  }

  async function syncOnce() {
    const cfg = loadConfig(dataDir);
    if (cfg.enabled === false || cfg.hud?.enabled === false) {
      for (const [k, c] of clients) {
        await c.evalValue('window.__agCtxGuardHud?.destroy?.()').catch(() => {});
        c.close();
        clients.delete(k);
      }
      return { synced: 0, disabled: true };
    }

    const activePort = readActiveCdpPort();
    let pages = [];
    if (activePort) {
      try {
        pages = await listEligiblePages(activePort);
      } catch {
        pages = [];
      }
    }

    const liveUrls = new Set(pages.map((p) => p.webSocketDebuggerUrl));
    for (const [wsUrl, c] of clients) {
      if (!liveUrls.has(wsUrl) || c.closed) {
        c.close();
        clients.delete(wsUrl);
      }
    }

    const fgVisibleIds = new Set();
    const fgHiddenIds = new Set();
    const allVisibleSidebarIds = new Set();
    const pageEntries = [];

    for (const page of pages) {
      const wsUrl = page.webSocketDebuggerUrl;
      let client = clients.get(wsUrl);
      if (!client || client.closed) {
        client = new MinimalCdpClient(wsUrl);
        try {
          await client.connect();
          clients.set(wsUrl, client);
        } catch {
          continue;
        }
      }

      try {
        const curVer = await client.evalValue('window.__agCtxGuardVersion || ""');
        if (curVer !== HUD_VERSION) {
          await client.send('Runtime.evaluate', { expression: HUD_CLIENT_SOURCE, returnByValue: false });
          logLine(`Injected HUD v${HUD_VERSION} into page "${page.title}"`);
        }
        const state = await client.evalValue('window.__agCtxGuardHud?.getPageState?.() || null');
        const drained = await client.evalValue('window.__agCtxGuardHud?.drainEvents?.() || []');
        if (Array.isArray(drained) && drained.length > 0) {
          recordHudFrontendEvents(drained, cfg);
        }
        const cid = String(state?.conversationId || '').trim();
        const hidden = Boolean(state?.hidden);
        const streaming = Boolean(state?.streaming);
        const editorEmpty = Boolean(state?.editorEmpty);
        const detourBusy = Boolean(state?.detourBusy);
        const globalIdleSec = Number.isFinite(Number(state?.globalIdleSec)) ? Number(state.globalIdleSec) : null;
        const sidebarIds = new Set(
          Array.isArray(state?.sidebarConversationIds)
            ? state.sidebarConversationIds.filter((x) => typeof x === 'string' && UUID_RE.test(x))
            : [],
        );
        const visibleCids = new Set(
          Array.isArray(state?.visibleConversationIds)
            ? state.visibleConversationIds.filter((x) => typeof x === 'string' && UUID_RE.test(x))
            : [],
        );
        if (cid && UUID_RE.test(cid)) visibleCids.add(cid);
        if (!hidden) {
          for (const sid of sidebarIds) allVisibleSidebarIds.add(sid);
        }
        for (const vcid of visibleCids) {
          if (hidden) fgHiddenIds.add(vcid);
          else fgVisibleIds.add(vcid);
        }
        if (cid && UUID_RE.test(cid) && typeof state?.autoEnabled === 'boolean') {
          saveAutoPref(dataDir, cid, state.autoEnabled);
        }
        pageEntries.push({
          client,
          wsUrl,
          cid,
          hidden,
          streaming,
          editorEmpty,
          detourBusy,
          globalIdleSec,
          sidebarIds,
          visibleCids,
        });
      } catch {
        client.close();
        clients.delete(wsUrl);
      }
    }

    const scanIntervalMs = Math.max(3000, Number(cfg.backgroundKeeper?.scanIntervalMs) || 10_000);
    if (once) {
      lastBgScanAt = Date.now();
      await runBackgroundKeeper(cfg, fgVisibleIds, fgHiddenIds, allVisibleSidebarIds, { allowActions: false });
    } else if (Date.now() - lastBgScanAt >= scanIntervalMs && !bgScanInFlight) {
      lastBgScanAt = Date.now();
      // Decouple slow background agentapi keepalives from foreground HUD snapshot pushing
      runBackgroundKeeper(cfg, new Set(fgVisibleIds), new Set(fgHiddenIds), new Set(allVisibleSidebarIds), { allowActions: true })
        .catch((err) => logLine(`bg-keeper async error: ${err?.message || err}`));
    } else {
      latestBgSummary = buildBgSummary(latestEvaluatedBgItems, {
        allVisibleSidebarIds,
        cooldownUntilByConv: detourCooldownUntil,
        nowMs: Date.now(),
      });
    }

    const freshCfg = loadConfig(dataDir);
    const keepAliveSkips = loadKeepAliveSkips(dataDir);
    const statsSummary = getCachedStatsSummary(once);
    const nowMs = Date.now();
    let synced = 0;
    const { targetByWsUrl, assignedTarget: assignedDetourTarget } = selectDetourAssignmentForPages(
      pageEntries,
      latestEvaluatedBgItems,
      {
        cooldownUntilByConv: detourCooldownUntil,
        nowMs,
        globalIdleBeforeDetourSec: Number(freshCfg.idleAutoCompact?.globalIdleBeforeDetourSec) || 60,
      },
    );

    for (const { client, wsUrl, cid } of pageEntries) {
      try {
        const detourForPage = targetByWsUrl.get(wsUrl) || null;
        const snap = buildConversationSnapshot(cid, freshCfg, {
          bgSummary: latestBgSummary,
          detourCompactTarget: detourForPage,
          statsSummary,
          keepAliveSkips,
          dataDir,
        });
        await client.send('Runtime.evaluate', {
          expression: `window.__agCtxGuardHud?.update?.(${JSON.stringify(snap)})`,
          returnByValue: false,
        });
        synced += 1;
      } catch {
        client.close();
        clients.delete(wsUrl);
      }
    }

    return {
      synced,
      activePort,
      pageCount: pages.length,
      bgSummary: latestBgSummary,
      detourCompactTarget: assignedDetourTarget,
      statsSummary,
    };
  }

  if (once) {
    const result = await syncOnce();
    for (const [, c] of clients) c.close();
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  const pollMs = Math.max(1000, Number(config.hud?.pollIntervalMs) || 2000);
  let syncInFlight = false;
  const runScheduledSync = async () => {
    if (syncInFlight) return;
    syncInFlight = true;
    try {
      await syncOnce();
    } catch (err) {
      logLine(`sync error: ${err?.message || err}`);
    } finally {
      syncInFlight = false;
      setTimeout(runScheduledSync, pollMs);
    }
  };
  await runScheduledSync();
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  runDaemon().catch((err) => {
    logLine(`fatal: ${err?.message || err}`);
    process.exitCode = 1;
  });
}
