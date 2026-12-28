#!/usr/bin/env node
// Context Guard HUD Sidecar Daemon: thin CLI entrypoint, CDP page sync loop, and module wiring.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isUuid } from '../../lib/core/format.mjs';
import { loadConfig, getPluginDataDir } from '../../lib/infra/config.mjs';
import { saveAutoPref, loadKeepAliveSkips } from '../../lib/infra/brain-store.mjs';
import { buildHudStatsSummary } from '../../lib/app/stats.mjs';
import { HUD_VERSION, assembleHudClientSource } from './bundler.mjs';
import { logLine, acquireSingleInstanceLock, registerPidCleanup, readInstalledPluginVersion } from './runtime.mjs';
import { getDevToolsPortFilePath, readActiveCdpPort, isEligibleAntigravityPage, listEligiblePages, MinimalCdpClient } from './cdp.mjs';
import { selectDetourAssignmentForPages } from './detour.mjs';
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
  selectDetourAssignmentForPages,
  buildConversationSnapshot,
};

const __filename = fileURLToPath(import.meta.url);
const PLUGIN_ROOT = path.resolve(path.dirname(__filename), '..', '..');
const HUD_CLIENT_SOURCE = assembleHudClientSource();

async function pollConnectedPage(page, client, cfg, { dataDir, onEvents }) {
  const curVer = await client.evalValue('window.__agCtxGuardVersion || ""');
  if (curVer !== HUD_VERSION) {
    await client.send('Runtime.evaluate', { expression: HUD_CLIENT_SOURCE, returnByValue: false });
    logLine(`Injected HUD v${HUD_VERSION} into page "${page.title}"`, dataDir);
  }
  const state = await client.evalValue('window.__agCtxGuardHud?.getPageState?.() || null');
  const drained = await client.evalValue('window.__agCtxGuardHud?.drainEvents?.() || []');
  if (Array.isArray(drained) && drained.length > 0) onEvents(drained, cfg);

  const cid = String(state?.conversationId || '').trim();
  const sidebarIds = new Set(Array.isArray(state?.sidebarConversationIds) ? state.sidebarConversationIds.filter(isUuid) : []);
  const visibleCids = new Set(Array.isArray(state?.visibleConversationIds) ? state.visibleConversationIds.filter(isUuid) : []);
  if (isUuid(cid)) visibleCids.add(cid);
  if (isUuid(cid) && typeof state?.autoEnabled === 'boolean') saveAutoPref(dataDir, cid, state.autoEnabled);

  return {
    client,
    wsUrl: page.webSocketDebuggerUrl,
    cid,
    hidden: Boolean(state?.hidden),
    streaming: Boolean(state?.streaming),
    editorEmpty: Boolean(state?.editorEmpty),
    detourBusy: Boolean(state?.detourBusy),
    globalIdleSec: Number.isFinite(Number(state?.globalIdleSec)) ? Number(state.globalIdleSec) : null,
    sidebarIds,
    visibleCids,
  };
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
  const detourCooldownUntil = new Map();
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
    dataDir, once, detourCooldownUntil,
    onStatsDirty: () => { lastStatsRefreshAt = 0; },
  });

  const onEvents = (drained, cfg) => recordHudFrontendEvents(drained, cfg, {
    dataDir, detourCooldownUntil,
    onStatsDirty: () => { lastStatsRefreshAt = 0; },
    onKeepAliveSkipUpdated: (cid, epoch) => bgRunner.onKeepAliveSkipUpdated(cid, epoch),
  });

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

    const fgVisibleIds = new Set();
    const fgHiddenIds = new Set();
    const allVisibleSidebarIds = new Set();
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
        if (!entry.hidden) for (const sid of entry.sidebarIds) allVisibleSidebarIds.add(sid);
        for (const vcid of entry.visibleCids) (entry.hidden ? fgHiddenIds : fgVisibleIds).add(vcid);
        pageEntries.push(entry);
      } catch {
        client.close();
        clients.delete(wsUrl);
      }
    }

    await bgRunner.maybeScan(cfg, fgVisibleIds, fgHiddenIds, allVisibleSidebarIds);

    const freshCfg = loadConfig(dataDir);
    const keepAliveSkips = loadKeepAliveSkips(dataDir);
    const statsSummary = getStatsSummary(once);
    const { targetByWsUrl, assignedTarget } = selectDetourAssignmentForPages(
      pageEntries, bgRunner.getEvaluatedItems(),
      { cooldownUntilByConv: detourCooldownUntil, nowMs: Date.now(), globalIdleBeforeDetourSec: Number(freshCfg.idleAutoCompact?.globalIdleBeforeDetourSec) || 60 },
    );

    let synced = 0;
    for (const { client, wsUrl, cid } of pageEntries) {
      try {
        const snap = buildConversationSnapshot(cid, freshCfg, {
          bgSummary: bgRunner.getSummary(),
          detourCompactTarget: targetByWsUrl.get(wsUrl) || null,
          statsSummary, keepAliveSkips, dataDir,
        });
        await client.send('Runtime.evaluate', { expression: `window.__agCtxGuardHud?.update?.(${JSON.stringify(snap)})`, returnByValue: false });
        synced += 1;
      } catch {
        client.close();
        clients.delete(wsUrl);
      }
    }

    return { synced, activePort, pageCount: pages.length, bgSummary: bgRunner.getSummary(), detourCompactTarget: assignedTarget, statsSummary };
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
