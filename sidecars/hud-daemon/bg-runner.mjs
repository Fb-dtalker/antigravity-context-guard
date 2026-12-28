// Background scans never navigate a window. All writes go through the native adapter.
import fs from 'node:fs';
import path from 'node:path';
import { isUuid } from '../../lib/core/format.mjs';
import { appendJsonlCapped } from '../../lib/core/fs-store.mjs';
import { analyzeTranscript, isKeepAliveText } from '../../lib/domain/transcript.mjs';
import { evaluateBackgroundConversation, compareBackgroundPriority, buildBgSummary } from '../../lib/domain/bg-policy.mjs';
import { getConfigPath, loadConfig, getTelemetryPath } from '../../lib/infra/config.mjs';
import { listConversationsViaService, getConversationViaService } from '../../lib/infra/agentapi.mjs';
import { runNativeAction } from '../../lib/infra/native-action.mjs';
import { getTranscriptPath, scanRecentBrainConversations, loadAutoPrefs, loadBgKeepAlivePrefs, loadKeepAliveSkips } from '../../lib/infra/brain-store.mjs';
import { evaluateAndRecordAdaptiveTtl } from '../../lib/app/adaptive-ttl.mjs';
import { logLine } from './runtime.mjs';

// UI reads tolerate broken files. A dispatch must distinguish absent preferences
// from damaged opt-outs, and must never silently regenerate a missing config.
function readControls(dataDir, cid) {
  function readObject(file, optional = false) {
    try {
      const value = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid controls');
      return value;
    } catch (error) {
      if (optional && error.code === 'ENOENT') return {};
      throw error;
    }
  }
  const raw = readObject(getConfigPath(dataDir));
  for (const section of [raw, raw.backgroundKeeper, raw.hud, raw.idleAutoCompact]) {
    if (section === undefined) continue;
    if (!section || typeof section !== 'object' || Array.isArray(section) ||
        ('enabled' in section && typeof section.enabled !== 'boolean')) throw new Error('Invalid configuration');
  }
  const autoPrefs = readObject(path.join(dataDir, 'auto-prefs.json'), true);
  const bgKeepAlivePrefs = readObject(path.join(dataDir, 'bg-keepalive-prefs.json'), true);
  const keepAliveSkips = readObject(path.join(dataDir, 'keepalive-skips.json'), true);
  if (cid in autoPrefs && typeof autoPrefs[cid] !== 'boolean') throw new Error('Invalid AUTO preference');
  if (cid in bgKeepAlivePrefs && typeof bgKeepAlivePrefs[cid] !== 'boolean') throw new Error('Invalid bg keepalive preference');
  if (cid in keepAliveSkips && (!Number.isSafeInteger(keepAliveSkips[cid]) || keepAliveSkips[cid] < 0)) {
    throw new Error('Invalid keepalive preference');
  }
  return { autoPrefs, bgKeepAlivePrefs, keepAliveSkips };
}

function normalizeConversation(c) {
  return {
    id: c.id,
    title: c.annotations?.title || c.state?.summary || c.id.slice(0, 8),
    parentConversationId: c.metadata?.parentConversationId || '',
    archived: Boolean(c.annotations?.archived),
    runState: c.state?.runState || 'UNKNOWN',
  };
}

export function createBackgroundRunner({
  dataDir, once = false, onStatsDirty, canSendInBackground = async () => false,
  brainRoot, listConversations = listConversationsViaService, getConversation = getConversationViaService,
  executeNative = runNativeAction,
}) {
  const states = new Map();
  let items = [];
  let lastScanAt = 0;
  let scanInFlight = false;
  let blocked = new Set();
  let actionsEnabled = false;

  const getSummary = () => buildBgSummary(items.filter((x) => !blocked.has(x.conversationId)), states);
  const getPrefs = () => ({
    autoPrefs: loadAutoPrefs(dataDir),
    bgKeepAlivePrefs: loadBgKeepAlivePrefs(dataDir),
    keepAliveSkips: loadKeepAliveSkips(dataDir),
  });

  async function discoverCandidates(maxAgeMs, nowMs) {
    const svc = await listConversations({ pageSize: 40 });
    if (!svc.ok) return scanRecentBrainConversations({ brainRoot, maxAgeMs, nowMs });
    return svc.conversations.filter((c) => {
      if (!isUuid(c?.id)) return false;
      const updated = Date.parse(c.state?.updateTime);
      return !Number.isFinite(updated) || nowMs - updated <= maxAgeMs;
    }).map(normalizeConversation);
  }

  async function beforeSend(item, keepWarmPrompt) {
    const cid = item.conversationId;
    try {
      if (!actionsEnabled || blocked.has(cid)) return false;
      const fresh = await getConversation(cid);
      if (!fresh.ok || fresh.conversation?.id !== cid || fresh.conversation.state?.runState !== 'RUN_STATE_IDLE') return false;
      readControls(dataDir, cid);
      if (await canSendInBackground(cid) !== true || !actionsEnabled || blocked.has(cid)) return false;
      const prefs = readControls(dataDir, cid);
      const config = loadConfig(dataDir);
      if (item.action === 'keepalive' && (config.hud?.keepWarmPrompt !== keepWarmPrompt || !isKeepAliveText(keepWarmPrompt))) return false;
      const tp = getTranscriptPath(cid, brainRoot);
      const nowMs = Date.now();
      if (nowMs - fs.statSync(tp).mtimeMs < 15_000) return false;
      const recheck = evaluateBackgroundConversation({
        conversation: normalizeConversation(fresh.conversation), config, nowMs, ...prefs,
        stats: analyzeTranscript(tp, { nowMs, maxBytes: 256 * 1024 }),
      });
      return recheck?.epochKey === item.epochKey && recheck.action === item.action &&
        recheck.model === item.model && recheck.totalContextTokens === item.totalContextTokens;
    } catch {
      return false;
    }
  }

  function recordResult(item, result) {
    const verified = result?.ok === true && result.status === 'verified';
    const status = verified ? 'verified' : (['failed', 'skipped'].includes(result?.status) ? result.status : 'unknown');
    const reason = String(result?.reason || '').slice(0, 100);
    const nextTry = status === 'skipped' ? Date.now() + 90_000 : Infinity;
    states.set(item.epochKey, { status, reason, nextTry });
    const event = verified ? (item.needsCompact ? 'auto_compact_native' : 'bg_keepalive') : `native_action_${status}`;
    appendJsonlCapped(getTelemetryPath(dataDir), {
      ts: new Date().toISOString(), event, reason, action: item.action, transport: 'native',
      conversationId: item.conversationId, epochKey: item.epochKey, model: item.model,
      totalContextTokens: item.totalContextTokens, contextPct: item.contextPct, tier: item.tier, idleSec: item.idleSec,
      pingNumber: item.needsKeepAlive ? item.consecutiveKeepAlivePings + 1 : undefined,
      clientMessageId: result?.clientMessageId, stepIndex: result?.stepIndex,
      cacheReadTokens: result?.cacheReadTokens, inputTokens: result?.inputTokens, cacheHitRate: result?.cacheHitRate,
    });
    logLine(`Background native ${item.action} ${status} cid=${item.conversationId.slice(0, 8)} ${reason}`, dataDir);
    onStatsDirty?.();
  }

  async function executeActions(cfg) {
    let remaining = Math.max(1, Math.floor(Number(cfg.backgroundKeeper?.maxActionsPerCycle) || 1));
    const keepWarmPrompt = cfg.hud?.keepWarmPrompt;
    for (const item of [...items].sort(compareBackgroundPriority)) {
      if (!actionsEnabled || remaining <= 0) break;
      if (item.action === 'monitor' || blocked.has(item.conversationId)) continue;
      if ((states.get(item.epochKey)?.nextTry || 0) > Date.now()) continue;
      remaining--;
      states.set(item.epochKey, { status: 'running' });
      let result;
      try {
        result = await executeNative({
          dataDir, conversationId: item.conversationId, action: item.action, model: item.model,
          lastPlannerStepIndex: item.lastPlannerStepIndex, lastPlannerAtMs: item.lastPlannerAtMs,
          epochKey: item.epochKey, keepWarmPrompt, beforeSend: () => beforeSend(item, keepWarmPrompt),
        });
      } catch {
        result = { status: 'unknown', reason: 'adapter-error' };
      }
      recordResult(item, result);
    }
  }

  async function scan(cfg) {
    const maxAgeMs = Math.max(10, Number(cfg.backgroundKeeper?.maxRecentMinutes) || 90) * 60_000;
    const candidates = await discoverCandidates(maxAgeMs, Date.now());
    const prefs = getPrefs();
    const nowMs = Date.now();
    const evaluated = [];
    for (const conversation of candidates) {
      const conversationId = conversation.id;
      const stats = analyzeTranscript(getTranscriptPath(conversationId, brainRoot), { nowMs, maxBytes: 256 * 1024 });
      const adaptive = evaluateAndRecordAdaptiveTtl({ conversationId, stats, config: cfg, dataDir, nowMs });
      if (adaptive.detected) {
        logLine(`Background early eviction cid=${conversationId.slice(0, 8)} gap=${adaptive.notice.gapSec}s`, dataDir);
        cfg = loadConfig(dataDir);
        onStatsDirty?.();
      }
      const item = evaluateBackgroundConversation({ conversation, stats, config: cfg, nowMs, fgVisibleIds: blocked, ...prefs });
      if (item) evaluated.push(item);
    }
    items = evaluated;
    // Durable at-most-once reservations live in the adapter. This map only caches HUD states.
    const current = new Set(items.map((x) => x.epochKey));
    for (const epoch of states.keys()) if (!current.has(epoch)) states.delete(epoch);
    if (actionsEnabled) await executeActions(cfg);
  }

  return {
    getSummary,
    onKeepAliveSkipUpdated(targetCid, skipEpochMs) {
      if (skipEpochMs > 0) {
        items = items.filter((x) => !(x.conversationId === targetCid && x.tier === 'light' && x.lastPlannerAtMs <= skipEpochMs));
      } else {
        lastScanAt = 0;
      }
    },
    async maybeScan(cfg, protectedIds, { allowActions = true } = {}) {
      blocked = new Set(protectedIds);
      const enabled = cfg.enabled !== false && cfg.hud?.enabled !== false && cfg.backgroundKeeper?.enabled !== false;
      actionsEnabled = enabled && allowActions && !once;
      if (!enabled) {
        items = [];
        lastScanAt = 0;
        return;
      }
      const intervalMs = Math.max(3000, Number(cfg.backgroundKeeper?.scanIntervalMs) || 10_000);
      if (scanInFlight || (!once && Date.now() - lastScanAt < intervalMs)) return;
      lastScanAt = Date.now();
      scanInFlight = true;
      try { await scan(cfg); }
      catch (err) { logLine(`bg-keeper error: ${err?.message || err}`, dataDir); }
      finally { scanInFlight = false; }
    },
  };
}
