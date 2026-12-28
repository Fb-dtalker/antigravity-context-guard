// Async multi-session background scanner, adaptive TTL observer, and silent agentapi keepalive runner.
import fs from 'node:fs';
import { isUuid } from '../../lib/core/format.mjs';
import { appendJsonlCapped } from '../../lib/core/fs-store.mjs';
import { analyzeTranscript } from '../../lib/domain/transcript.mjs';
import { evaluateBackgroundConversation, buildBgSummary } from '../../lib/domain/bg-policy.mjs';
import { loadConfig, getTelemetryPath } from '../../lib/infra/config.mjs';
import { listConversationsViaService, getConversationViaService, sendMessageAsUser } from '../../lib/infra/agentapi.mjs';
import { getTranscriptPath, scanRecentBrainConversations, loadAutoPrefs, loadKeepAliveSkips } from '../../lib/infra/brain-store.mjs';
import { evaluateAndRecordAdaptiveTtl } from '../../lib/app/adaptive-ttl.mjs';
import { logLine } from './runtime.mjs';

const EMPTY_BG_SUMMARY = { monitoredCount: 0, needsCompactCount: 0, keptAliveCount: 0, items: [] };

function pushCappedSet(set, key, limit) {
  set.add(key);
  if (set.size > limit) {
    const first = set.values().next().value;
    if (first !== undefined) set.delete(first);
  }
}

export function createBackgroundRunner({ dataDir, once = false, detourCooldownUntil, onStatsDirty }) {
  const sentBgEpochs = new Set();
  const loggedNotInSidebarEpochs = new Set();
  const lastBgSendAt = new Map();
  const unsupportedAgentApiModels = new Set();

  let latestEvaluatedItems = [];
  let latestSummary = { ...EMPTY_BG_SUMMARY };
  let lastScanAt = 0;
  let scanInFlight = false;

  async function discoverCandidates(maxAgeMs, nowMs) {
    const svc = await listConversationsViaService({ pageSize: 40 });
    if (!svc.ok) return scanRecentBrainConversations({ maxAgeMs, nowMs });

    const out = [];
    for (const c of svc.conversations) {
      if (!isUuid(c?.id)) continue;
      const updMs = c?.state?.updateTime ? Date.parse(c.state.updateTime) : NaN;
      if (Number.isFinite(updMs) && nowMs - updMs > maxAgeMs) continue;
      out.push({
        id: c.id,
        title: c?.annotations?.title || c?.state?.summary || c.id.slice(0, 8),
        parentConversationId: c?.metadata?.parentConversationId || '',
        archived: Boolean(c?.annotations?.archived),
        runState: c?.state?.runState || 'UNKNOWN',
      });
    }
    return out;
  }

  function logNotInSidebarDetours(evaluated, allVisibleSidebarIds, nowMs) {
    if (!(allVisibleSidebarIds instanceof Set) || allVisibleSidebarIds.size === 0) return;
    for (const item of evaluated) {
      if (!item.detourCompactEligible || item.isMinimizedFg || allVisibleSidebarIds.has(item.conversationId)) continue;
      if (loggedNotInSidebarEpochs.has(item.epochKey)) continue;
      pushCappedSet(loggedNotInSidebarEpochs, item.epochKey, 300);
      logLine(`Background detour deferred (not in visible sidebar): "${item.title}" (${item.conversationId.slice(0, 8)}, ctx=${item.contextPct}%)`, dataDir);
      appendJsonlCapped(getTelemetryPath(dataDir), {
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

  async function executeSilentKeepAlives(evaluated, activeCfg, nowMs) {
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
      if (nowMs - (lastBgSendAt.get(item.conversationId) || 0) < 90_000) continue;

      const freshConv = await getConversationViaService(item.conversationId);
      const freshState = freshConv.conversation?.state?.runState || '';
      if (freshState === 'RUN_STATE_RUNNING' || freshState === 'RUN_STATE_CANCELLING') continue;

      const tp = getTranscriptPath(item.conversationId);
      try { if (Date.now() - fs.statSync(tp).mtimeMs < 15_000) continue; } catch { continue; }

      const recheck = analyzeTranscript(tp, { nowMs: Date.now(), maxBytes: 256 * 1024 });
      if (`${item.conversationId}:${recheck.lastPlannerAtMs || 0}` !== item.epochKey) continue;
      if (doLightPing && recheck.consecutiveKeepAlivePings >= item.maxKeepWarmPings) continue;
      if (doHeavyRescue && recheck.consecutiveKeepAlivePings >= 1) continue;

      const targetModel = String(recheck.model || item.model || '').trim();
      if (!targetModel) {
        logLine(`Background ${kind} skipped for ${item.conversationId.slice(0, 8)}: missing model id`, dataDir);
        continue;
      }

      pushCappedSet(sentBgEpochs, actionEpoch, 500);
      lastBgSendAt.set(item.conversationId, Date.now());

      const res = await sendMessageAsUser(item.conversationId, keepWarmPrompt, { model: targetModel });
      acted += 1;
      if (res.ok) {
        logLine(
          `Background ${kind} sent to "${item.title}" (${item.conversationId.slice(0, 8)}, ` +
          `model=${targetModel}, ctx=${item.contextPct}%, pings=${item.consecutiveKeepAlivePings + 1}/${item.maxKeepWarmPings}, minimized=${item.isMinimizedFg})`,
          dataDir,
        );
        appendJsonlCapped(getTelemetryPath(dataDir), {
          ts: new Date(nowMs).toISOString(),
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
          unsupportedAgentApiModels.add(targetModel.toLowerCase());
          logLine(`Background ${kind} model "${targetModel}" not accepted by agentapi; switching to UI detour keepalive fallback`, dataDir);
        } else {
          sentBgEpochs.delete(actionEpoch);
        }
        logLine(`Background ${kind} failed for ${item.conversationId.slice(0, 8)} (model=${targetModel}): ${res.reason}`, dataDir);
      }
    }
  }

  async function scan(cfg, fgVisibleIds, fgHiddenIds, allVisibleSidebarIds, { allowActions = true } = {}) {
    if (cfg.backgroundKeeper?.enabled === false) {
      latestEvaluatedItems = [];
      latestSummary = { ...EMPTY_BG_SUMMARY };
      return latestSummary;
    }
    if (scanInFlight) return latestSummary;
    scanInFlight = true;
    try {
      const nowMs = Date.now();
      const maxAgeMs = Math.max(10, Number(cfg.backgroundKeeper?.maxRecentMinutes) || 90) * 60 * 1000;
      const autoPrefs = loadAutoPrefs(dataDir);
      const keepAliveSkips = loadKeepAliveSkips(dataDir);
      const candidates = await discoverCandidates(maxAgeMs, nowMs);

      let activeCfg = cfg;
      const evaluated = [];
      for (const conv of candidates) {
        const stats = analyzeTranscript(getTranscriptPath(conv.id), { nowMs, maxBytes: 256 * 1024 });
        const adaptive = evaluateAndRecordAdaptiveTtl({ conversationId: conv.id, stats, config: activeCfg, dataDir, nowMs });
        if (adaptive.detected) {
          logLine(`Background early eviction detected on "${conv.title}" (${conv.id.slice(0, 8)}): gap=${adaptive.notice.gapSec}s < ${adaptive.notice.oldExpirySec}s -> newExpiry=${adaptive.notice.newExpirySec}s`, dataDir);
          activeCfg = loadConfig(dataDir);
          onStatsDirty?.();
        }
        const item = evaluateBackgroundConversation({
          conversation: conv, stats, config: activeCfg, nowMs,
          fgVisibleIds, fgHiddenIds, autoPrefs, keepAliveSkips, unsupportedAgentApiModels,
        });
        if (item) evaluated.push(item);
      }

      latestEvaluatedItems = evaluated;
      latestSummary = buildBgSummary(evaluated, { allVisibleSidebarIds, cooldownUntilByConv: detourCooldownUntil, nowMs });
      logNotInSidebarDetours(evaluated, allVisibleSidebarIds, nowMs);
      const allowBgApi = activeCfg.backgroundKeeper?.useAgentApiKeepAlive === true || activeCfg.backgroundKeeper?.rescueHeavyWithOnePing === true;
      if (allowActions && !once && allowBgApi) await executeSilentKeepAlives(evaluated, activeCfg, nowMs);
      return latestSummary;
    } catch (err) {
      logLine(`bg-keeper error: ${err?.message || err}`, dataDir);
      return latestSummary;
    } finally {
      scanInFlight = false;
    }
  }

  return {
    getEvaluatedItems: () => latestEvaluatedItems,
    getSummary: () => latestSummary,
    refreshSummary(allVisibleSidebarIds, nowMs = Date.now()) {
      latestSummary = buildBgSummary(latestEvaluatedItems, { allVisibleSidebarIds, cooldownUntilByConv: detourCooldownUntil, nowMs });
      return latestSummary;
    },
    onKeepAliveSkipUpdated(targetCid, skipEpochMs) {
      if (skipEpochMs > 0) {
        latestEvaluatedItems = latestEvaluatedItems.filter(
          (x) => !(x.conversationId === targetCid && x.tier === 'light' && (!x.lastPlannerAtMs || x.lastPlannerAtMs <= skipEpochMs)),
        );
      } else {
        lastScanAt = 0;
      }
    },
    async maybeScan(cfg, fgVisibleIds, fgHiddenIds, allVisibleSidebarIds) {
      const intervalMs = Math.max(3000, Number(cfg.backgroundKeeper?.scanIntervalMs) || 10_000);
      if (once) {
        lastScanAt = Date.now();
        await scan(cfg, fgVisibleIds, fgHiddenIds, allVisibleSidebarIds, { allowActions: false });
      } else if (Date.now() - lastScanAt >= intervalMs && !scanInFlight) {
        lastScanAt = Date.now();
        scan(cfg, new Set(fgVisibleIds), new Set(fgHiddenIds), new Set(allVisibleSidebarIds), { allowActions: true })
          .catch((err) => logLine(`bg-keeper async error: ${err?.message || err}`, dataDir));
      } else {
        this.refreshSummary(allVisibleSidebarIds);
      }
    },
  };
}
