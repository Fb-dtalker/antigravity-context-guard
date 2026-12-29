#!/usr/bin/env node
// Context Guard HUD Sidecar Daemon: thin CLI entrypoint, CDP page sync loop, and module wiring.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isUuid } from '../../lib/core/format.mjs';
import { loadConfig, getPluginDataDir } from '../../lib/infra/config.mjs';
import { saveAutoPref, saveBgKeepAlivePref, loadKeepAliveSkips } from '../../lib/infra/brain-store.mjs';
import { buildHudStatsSummary } from '../../lib/app/stats.mjs';
import { HUD_VERSION, HUD_BUILD_SIG, assembleHudClientSource } from './bundler.mjs';
import { logLine, acquireSingleInstanceLock, registerPidCleanup, readInstalledPluginVersion } from './runtime.mjs';
import { getDevToolsPortFilePath, readActiveCdpPort, isEligibleAntigravityPage, listEligiblePages, MinimalCdpClient } from './cdp.mjs';
import { buildConversationSnapshot } from './snapshot.mjs';
import { recordHudFrontendEvents } from './events.mjs';
import { createBackgroundRunner } from './bg-runner.mjs';

export {
  HUD_VERSION,
  assembleHudClientSource,
  getDevToolsPortFilePath,
  readActiveCdpPort,
  isEligibleAntigravityPage,
  listEligiblePages,
  buildConversationSnapshot,
};

const __filename = fileURLToPath(import.meta.url);
const PLUGIN_ROOT = path.resolve(path.dirname(__filename), '..', '..');
const HUD_CLIENT_SOURCE = assembleHudClientSource();

async function pollConnectedPage(page, client, cfg, { dataDir, onEvents }) {
  const curBuild = await client.evalValue('window.__agCtxGuardBuild || ""');
  if (curBuild !== HUD_BUILD_SIG) {
    await client.send('Runtime.evaluate', { expression: HUD_CLIENT_SOURCE, returnByValue: false });
    logLine(`Injected HUD v${HUD_VERSION} (${HUD_BUILD_SIG}) into page "${page.title}"`, dataDir);
  }
  return readPageEntry(page, client, cfg, { dataDir, onEvents });
}

async function readPageEntry(page, client, cfg, { dataDir, onEvents }) {
  const { state, drained } = await client.evalValue(
    '({state: window.__agCtxGuardHud?.getPageState?.(), drained: window.__agCtxGuardHud?.drainEvents?.()})',
  );
  if (Array.isArray(drained) && drained.length > 0) onEvents(drained, cfg);
  if (typeof state?.focused !== 'boolean' || !Array.isArray(state.visibleConversationIds)) throw new Error('Incomplete page state');

  const cid = String(state?.conversationId || '').trim();
  const visibleCids = new Set(state.visibleConversationIds.filter(isUuid));
  if (isUuid(cid)) visibleCids.add(cid);
  const routeId = String(page.url || '').match(/\/c\/([a-f\d-]+)/i)?.[1];
  if (isUuid(routeId)) visibleCids.add(routeId);
  if (isUuid(cid) && typeof state?.autoEnabled === 'boolean') saveAutoPref(dataDir, cid, state.autoEnabled);
  if (isUuid(cid) && typeof state?.bgKeepAliveEnabled === 'boolean') saveBgKeepAlivePref(dataDir, cid, state.bgKeepAliveEnabled);

  return {
    client,
    wsUrl: page.webSocketDebuggerUrl,
    cid,
    focused: state.focused === true,
    safeForBackground: state.safeForBackground === true && state.autoEnabled === true,
    visibleCids,
  };
}

export function protectedConversationIds(entries) {
  const blocked = new Set();
  for (const entry of entries) {
    for (const id of entry.visibleCids) {
      if (entry.focused !== false || entry.safeForBackground !== true || entry.cid !== id) blocked.add(id);
    }
  }
  return blocked;
}

async function runDaemon() {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has('--dry-run');
  const once = args.has('--once') || dryRun;
  const config = loadConfig();

  if (dryRun) {
    const port = readActiveCdpPort();
    const pages = port ? await listEligiblePages(port).catch(() => []) : [];
    console.log(JSON.stringify({
      ok: true, mode: 'dry-run', version: HUD_VERSION,
      portFile: getDevToolsPortFilePath(), activePort: port,
      eligiblePages: pages.map((p) => ({ title: p.title, url: p.url })),
      hudEnabled: config.hud?.enabled !== false,
      idleAutoCompact: config.idleAutoCompact,
      backgroundKeeperEnabled: config.backgroundKeeper?.enabled !== false,
      adaptiveTtlEnabled: config.adaptiveTtl?.enabled !== false,
    }, null, 2));
    return;
  }

  const dataDir = getPluginDataDir();
  if (!once) {
    const lock = acquireSingleInstanceLock(dataDir);
    if (!lock.acquired) {
      logLine(`Another HUD daemon is already active (pid=${lock.existingPid}), exiting.`, dataDir);
      return;
    }
    registerPidCleanup(lock);
    logLine(`Started HUD daemon v${HUD_VERSION} pid=${process.pid}`, dataDir);
  }

  const clients = new Map();
  let cachedStats = null;
  let lastStatsRefreshAt = 0;

  const getStatsSummary = (force = false) => {
    const now = Date.now();
    if (!force && cachedStats && now - lastStatsRefreshAt < 30_000) return cachedStats;
    cachedStats = buildHudStatsSummary({ dataDir, days: 7, nowMs: now });
    lastStatsRefreshAt = now;
    return cachedStats;
  };

  const bgRunner = createBackgroundRunner({
    dataDir, once, canSendInBackground,
    onStatsDirty: () => { lastStatsRefreshAt = 0; },
  });

  const onEvents = (drained, cfg) => recordHudFrontendEvents(drained, cfg, {
    dataDir,
    onStatsDirty: () => { lastStatsRefreshAt = 0; },
    onKeepAliveSkipUpdated: (cid, epoch) => bgRunner.onKeepAliveSkipUpdated(cid, epoch),
  });

  async function canSendInBackground(cid) {
    // Refresh every mounted view after native preparation. A newly opened or unreadable
    // window makes the ownership check inconclusive, so defer to a later scan.
    const port = readActiveCdpPort();
    if (!port) return false;
    const pages = await listEligiblePages(port);
    if (!pages.length) return false;
    const cfg = loadConfig(dataDir);
    const entries = await Promise.all(pages.map((page) => {
      const client = clients.get(page.webSocketDebuggerUrl);
      if (!client || client.closed) throw new Error('Window changed during preparation');
      return readPageEntry(page, client, cfg, { dataDir, onEvents });
    }));
    return !protectedConversationIds(entries).has(cid);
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
    const pages = activePort ? await listEligiblePages(activePort).catch(() => []) : [];
    const liveUrls = new Set(pages.map((p) => p.webSocketDebuggerUrl));
    for (const [wsUrl, c] of clients) {
      if (!liveUrls.has(wsUrl) || c.closed) { c.close(); clients.delete(wsUrl); }
    }

    const pageEntries = [];

    for (const page of pages) {
      const wsUrl = page.webSocketDebuggerUrl;
      let client = clients.get(wsUrl);
      if (!client || client.closed) {
        client = new MinimalCdpClient(wsUrl);
        try { await client.connect(); clients.set(wsUrl, client); } catch { continue; }
      }
      try {
        const entry = await pollConnectedPage(page, client, cfg, { dataDir, onEvents });
        pageEntries.push(entry);
      } catch {
        client.close();
        clients.delete(wsUrl);
      }
    }

    const scan = bgRunner.maybeScan(cfg, protectedConversationIds(pageEntries), {
      allowActions: pages.length > 0 && pageEntries.length === pages.length,
    });
    if (once) await scan;

    const freshCfg = loadConfig(dataDir);
    const keepAliveSkips = loadKeepAliveSkips(dataDir);
    const statsSummary = getStatsSummary(once);

    let synced = 0;
    for (const { client, wsUrl, cid } of pageEntries) {
      try {
        const snap = buildConversationSnapshot(cid, freshCfg, {
          bgSummary: bgRunner.getSummary(),
          statsSummary, keepAliveSkips, dataDir,
        });
        await client.send('Runtime.evaluate', { expression: `window.__agCtxGuardHud?.update?.(${JSON.stringify(snap)})`, returnByValue: false });
        synced += 1;
      } catch {
        client.close();
        clients.delete(wsUrl);
      }
    }

    return { synced, activePort, pageCount: pages.length, bgSummary: bgRunner.getSummary(), statsSummary };
  }

  if (once) {
    const result = await syncOnce();
    for (const [, c] of clients) c.close();
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  const pollMs = Math.max(1000, Number(config.hud?.pollIntervalMs) || 2000);
  let syncInFlight = false;
  const tick = async () => {
    if (syncInFlight) return;
    const diskVer = readInstalledPluginVersion(PLUGIN_ROOT);
    if (diskVer && diskVer !== HUD_VERSION) {
      logLine(`Detected plugin upgrade (v${HUD_VERSION} -> v${diskVer}); exiting for host sidecar reload.`, dataDir);
      for (const [, c] of clients) c.close();
      process.exit(0);
    }
    syncInFlight = true;
    try { await syncOnce(); } catch (err) { logLine(`sync error: ${err?.message || err}`, dataDir); }
    finally { syncInFlight = false; setTimeout(tick, pollMs); }
  };
  await tick();
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  runDaemon().catch((err) => { logLine(`fatal: ${err?.message || err}`); process.exitCode = 1; });
}
