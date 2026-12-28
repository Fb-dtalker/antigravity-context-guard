// Target-only native delivery. HTTP acceptance is never a success condition.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { isUuid } from '../core/format.mjs';
import { readTailLines } from '../core/fs-store.mjs';
import { getTranscriptPath } from './brain-store.mjs';
import { createNativeRpc } from './native-rpc.mjs';
import { channelKey, nativeReservation } from './native-ledger.mjs';

const DONE = 'CORTEX_STEP_STATUS_DONE';
const USER = 'CORTEX_STEP_TYPE_USER_INPUT';
const REPLY = 'CORTEX_STEP_TYPE_PLANNER_RESPONSE';
const CHECKPOINT = 'CORTEX_STEP_TYPE_CHECKPOINT';
const skipped = reason => ({ ok: false, status: 'skipped', reason });
const failed = reason => ({ ok: false, status: 'failed', reason });
const idle = s => s?.fullyIdle === true && s.status === 'CASCADE_RUN_STATUS_IDLE';

function configOf(run) {
  return { cascadeConfig: run?.requestOverrideConfig, customAgentSpec: run?.agentConfigResolution?.requestedAgentSpec };
}

function belongs(step, s) {
  const source = step?.metadata?.sourceTrajectoryStepInfo;
  return step?.status === DONE && step.metadata?.executionId === s.executorMetadata?.executionId &&
    source?.cascadeId === s.conversationId && source?.trajectoryId === s.trajectoryId;
}

function baseline(s, opts) {
  const { conversationId, lastPlannerStepIndex: index, lastPlannerAtMs } = opts;
  const run = s?.executorMetadata, update = s?.mainTrajectoryUpdate;
  const page = update?.stepsUpdate, last = page?.steps?.at(-1);
  const config = configOf(run);
  const agent = config.customAgentSpec?.builtinAgent?.defaultAgent;
  const model = config.cascadeConfig?.plannerConfig?.planModel;
  const created = Date.parse(last?.metadata?.createdAt);
  if (!idle(s) || s.conversationId !== conversationId || !s.trajectoryId ||
      update?.metadata?.rootConversationId !== conversationId ||
      update.metadata.interactionMode !== 'INTERACTION_MODE_INTERACTIVE' ||
      agent?.surface !== 'AGENT_SURFACE_HUB' || agent.isInteractive !== true ||
      !run?.executionId || run.lastStepIdx !== index || page?.totalLength !== index + 1 ||
      page.indices?.at(-1) !== index || s.contextWindowUsage?.lastStepIndex !== index ||
      s.contextWindowUsage.estimatedAfterCompaction || last?.type !== REPLY || !belongs(last, s) ||
      !model || last.metadata.modelUsage?.model !== model || last.metadata.generatorModel !== model ||
      !Number.isFinite(created) || Math.abs(created - lastPlannerAtMs) >= 1000) return null;
  return { config, model, execution: run.executionId, trajectory: s.trajectoryId,
    project: update.metadata.projectId, workspaces: update.metadata.workspaceUris };
}

async function buildItems(opts, rpc, config) {
  if (opts.action === 'keepalive') {
    const text = opts.keepWarmPrompt;
    return typeof text === 'string' && text.startsWith('[cache-keepalive]') ? [{ text }] : null;
  }
  const result = await rpc.commands(config);
  const choices = result.commands?.filter(x => x.info?.name === 'compact' && x.info.type === 'SLASH_COMMAND_TYPE_SYSTEM');
  if (choices?.length !== 1) return null;
  return [{ item: { slashCommand: { info: choices[0].info, argumentValues: {} } } }, { text: ' ' }];
}

function transcriptModel(cid, index) {
  const raw = readTailLines(getTranscriptPath(cid), 512 * 1024).at(-1);
  const row = raw && JSON.parse(raw);
  if (row?.step_index === index && row.status === 'DONE' && row.type === 'PLANNER_RESPONSE') return row.model;
}

function inspect(s, opts, base, id, readModel) {
  if (!idle(s) || s.conversationId !== opts.conversationId) return null;
  const run = s.executorMetadata, page = s.mainTrajectoryUpdate?.stepsUpdate;
  const end = opts.lastPlannerStepIndex + 2;
  if (!page || page.totalLength <= end) return null;
  if (page.totalLength !== end + 1 || !same(page.indices, [end - 1, end]) || page.steps?.length !== 2)
    return failed('unexpected-steps');
  const [user, last] = page.steps;
  if (user?.type !== USER || user.userInput?.clientMessageId !== id) return null;
  if (s.trajectoryId !== base.trajectory || !run?.executionId || run.executionId === base.execution ||
      run.lastStepIdx !== end || !belongs(user, s) || !belongs(last, s) || s.contextWindowUsage?.lastStepIndex !== end)
    return failed('unexpected-execution');
  const usage = last.metadata.modelUsage;
  if (!usage || usage.model !== base.model || !same(configOf(run), base.config)) return failed('model-or-config-drift');
  const inputTokens = Number(usage.inputTokens), cacheReadTokens = Number(usage.cacheReadTokens ?? 0);
  if (![inputTokens, cacheReadTokens].every(n => Number.isSafeInteger(n) && n >= 0) || inputTokens + cacheReadTokens === 0)
    return failed('invalid-usage');
  if (opts.action === 'compact') {
    const cp = last.checkpoint, items = user.userInput.items, info = items?.[0]?.item?.slashCommand?.info;
    if (last.type !== CHECKPOINT || !cp?.sessionSummary?.trim() || cp.failed || cp.fallback || cp.isFallback ||
        items?.length !== 2 || items[1]?.text !== ' ' || info?.name !== 'compact' || info.type !== 'SLASH_COMMAND_TYPE_SYSTEM' ||
        s.contextWindowUsage.estimatedAfterCompaction !== true) return failed('checkpoint-not-confirmed');
  } else {
    if (last.type !== REPLY || !last.plannerResponse?.response?.trim()) return failed('missing-reply');
    if (last.metadata.generatorModel !== base.model) return failed('model-or-config-drift');
    if (cacheReadTokens === 0) return failed('cold-cache');
    const model = readModel(opts.conversationId, end);
    if (!model) return null; // transcript may lag the status stream
    if (model !== opts.model) return failed('model-or-config-drift');
  }
  return { ok: true, status: 'verified', stepIndex: end, inputTokens, cacheReadTokens,
    cacheHitRate: cacheReadTokens / (cacheReadTokens + inputTokens) };
}

async function reconcile(opts, rpc, base, id, readModel, timeoutMs, pollMs) {
  const deadline = Date.now() + timeoutMs;
  do {
    try {
      const result = inspect(await rpc.state(), opts, base, id, readModel);
      if (result) return result;
    } catch { /* Poll read-only after transient failures. Never repeat Send. */ }
    if (Date.now() >= deadline) break;
    await sleep(Math.min(pollMs, deadline - Date.now()));
  } while (Date.now() <= deadline);
  return { ok: false, status: 'unknown', reason: 'unconfirmed-message-id' };
}

export async function runNativeAction(opts, deps = {}) {
  const { dataDir, conversationId, action, model, lastPlannerStepIndex: index, lastPlannerAtMs, beforeSend } = opts;
  if (!dataDir || !isUuid(conversationId) || !model || !Number.isSafeInteger(index) || index < 0 ||
      !Number.isFinite(lastPlannerAtMs) || !['compact', 'keepalive'].includes(action) || typeof beforeSend !== 'function')
    return skipped('invalid-target');
  let reserved = false;
  try {
    const ledger = nativeReservation(opts);
    if (ledger.exists()) return skipped('already-reserved');
    const rpc = deps.rpc ?? createNativeRpc(conversationId);
    const readModel = deps.readModel ?? transcriptModel;
    const base = baseline(await rpc.state(), opts);
    if (!base || !rpc.version || readModel(conversationId, index) !== model) return skipped('no-desktop-baseline');
    const channel = channelKey(rpc.version, action, base.config);
    if (ledger.blocked(channel)) return skipped('circuit-open');
    const items = await buildItems(opts, rpc, base.config);
    if (!items) return skipped('unsupported-command');
    if (!same(base, baseline(await rpc.state(), opts)) || await beforeSend() !== true)
      return skipped('target-changed');
    if (ledger.blocked(channel)) return skipped('circuit-open');
    const clientMessageId = randomUUID();
    const finish = ledger.claim(channel, clientMessageId);
    if (!finish) return skipped('already-reserved');
    reserved = true;
    try {
      await rpc.send({ ...base.config, items, clientMessageId, deliveryStrategy: 'MESSAGE_DELIVERY_STRATEGY_NEXT_INVOCATION' });
    } catch { /* A timeout can occur after host acceptance. Reconcile by ID below. */ }
    const result = await reconcile(opts, rpc, base, clientMessageId, readModel, deps.timeoutMs ?? 90000, deps.pollMs ?? 1500);
    return finish({ ...result, clientMessageId }, action === 'keepalive' && !result.ok);
  } catch {
    return reserved ? { ok: false, status: 'unknown', reason: 'ledger-error' } : skipped('native-preflight-failed');
  }
}
