// Pure transcript.jsonl parser & token/cache-hit metric extractor.
import fs from 'node:fs';
import { readTailLines } from '../core/fs-store.mjs';

export const KEEPALIVE_MARKER = '[cache-keepalive]';
const POST_COMPACT_BASE_TOKENS = 22_000;
const ROLLING_HIT_TURN_WINDOW = 5;

export function unwrapUserInputText(text) {
  let s = String(text || '').trim();
  const m = s.match(/^<USER_REQUEST>\s*([\s\S]*?)(?:<\/USER_REQUEST>|$)/i);
  if (m) s = m[1].trim();
  return s;
}

export function isKeepAliveText(text) {
  return unwrapUserInputText(text).toLowerCase().startsWith(KEEPALIVE_MARKER);
}

export function isCompactCommandText(text) {
  return /^\/compact(?:\s|$)/i.test(unwrapUserInputText(text));
}

function createEmptyStats(exists) {
  return {
    exists,
    turnIndex: 0,
    lastUserStepIndex: -1,
    lastUserWasKeepAlive: false,
    lastUserWasCompact: false,
    consecutiveKeepAlivePings: 0,
    lastPlannerStepIndex: -1,
    lastPlannerAtMs: null,
    lastCompactedAtMs: null,
    isPostCompactEstimate: false,
    checkpointUsage: null,
    idleSec: null,
    model: '',
    lastInputUncached: 0,
    lastCacheRead: 0,
    lastOutputTokens: 0,
    totalContextTokens: 0,
    turnInvocations: 0,
    turnNetTokens: 0,
    turnWorkNetTokens: 0,
    turnColdRefillTokens: 0,
    turnUncachedInput: 0,
    turnOutputTokens: 0,
    turnCacheReadTokens: 0,
    sessionNetTokens: 0,
    rollingCacheHitRate: null,
    rollingCacheHitTurns: 0,
    rollingCacheReadTokens: 0,
    rollingCacheUncachedTokens: 0,
    latestGapObservation: null,
    recentTurns: [],
  };
}

function finalizeCurrentTurn(res, ctx) {
  if (ctx.curTurn && ctx.curTurn.steps > 0) {
    res.recentTurns.push(ctx.curTurn);
    if (res.recentTurns.length > ROLLING_HIT_TURN_WINDOW) res.recentTurns.shift();
  }
  ctx.curTurn = null;
}

function resetTurnCounters(res) {
  res.turnInvocations = 0;
  res.turnNetTokens = 0;
  res.turnWorkNetTokens = 0;
  res.turnColdRefillTokens = 0;
  res.turnUncachedInput = 0;
  res.turnOutputTokens = 0;
  res.turnCacheReadTokens = 0;
}

function applyUserInput(res, entry, stepIdx, ctx) {
  finalizeCurrentTurn(res, ctx);
  ctx.curTurn = { inputUncached: 0, cacheRead: 0, steps: 0 };
  res.turnIndex += 1;
  res.lastUserStepIndex = stepIdx;
  const ka = isKeepAliveText(entry.content);
  res.lastUserWasKeepAlive = ka;
  res.lastUserWasCompact = isCompactCommandText(entry.content);
  res.consecutiveKeepAlivePings = ka ? res.consecutiveKeepAlivePings + 1 : 0;
  resetTurnCounters(res);
}

function readCheckpointTokenCount(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const count = Number(value);
  return Number.isFinite(count) && count >= 0 ? count : null;
}

function applyCheckpoint(res, entry, stepIdx) {
  const usage = {
    inputTokens: readCheckpointTokenCount(entry.input_tokens),
    cacheReadTokens: readCheckpointTokenCount(entry.cache_read_tokens),
    outputTokens: readCheckpointTokenCount(entry.output_tokens),
  };
  const createdAtMs = entry.created_at ? Date.parse(entry.created_at) : NaN;

  res.lastPlannerStepIndex = stepIdx;
  if (entry.model) res.model = String(entry.model);
  if (Number.isFinite(createdAtMs)) {
    res.lastPlannerAtMs = createdAtMs;
    res.lastCompactedAtMs = createdAtMs;
  }
  const summaryTokens = usage.outputTokens || Math.ceil(String(entry.content || '').length / 3.5);
  res.totalContextTokens = Math.max(18_000, Math.round(summaryTokens + POST_COMPACT_BASE_TOKENS));
  res.isPostCompactEstimate = true;
  res.checkpointUsage = usage;
  res.consecutiveKeepAlivePings = 0;
  res.lastInputUncached = usage.inputTokens ?? 0;
  res.lastCacheRead = usage.cacheReadTokens ?? 0;
  res.lastOutputTokens = usage.outputTokens ?? 0;
  res.sessionNetTokens += res.lastInputUncached + res.lastOutputTokens;
  res.recentTurns = [];
  resetTurnCounters(res);
}

function applyPlannerResponse(res, entry, stepIdx, ctx) {
  const inp = Math.max(0, Number(entry.input_tokens) || 0);
  const cr = Math.max(0, Number(entry.cache_read_tokens) || 0);
  const out = Math.max(0, Number(entry.output_tokens) || 0);
  const tot = inp + cr;
  const net = inp + out;
  const createdAtMs = entry.created_at ? Date.parse(entry.created_at) : NaN;

  res.lastPlannerStepIndex = stepIdx;
  const isCrossModelKaMiss =
    res.lastUserWasKeepAlive &&
    Boolean(res.model) &&
    Boolean(entry.model) &&
    String(entry.model).toLowerCase() !== String(res.model).toLowerCase() &&
    cr === 0;
  if (entry.model && !isCrossModelKaMiss) res.model = String(entry.model);
  if (Number.isFinite(createdAtMs)) res.lastPlannerAtMs = createdAtMs;

  res.lastInputUncached = inp;
  res.lastCacheRead = cr;
  res.lastOutputTokens = out;
  res.totalContextTokens = tot;
  res.isPostCompactEstimate = false;
  res.checkpointUsage = null;
  res.sessionNetTokens += net;

  if (stepIdx > res.lastUserStepIndex || res.lastUserStepIndex === -1) {
    const isColdRefill = res.turnInvocations === 0 && ctx.hadPreviousContext && cr === 0 && inp >= 20_000;
    res.turnInvocations += 1;
    res.turnUncachedInput += inp;
    res.turnOutputTokens += out;
    res.turnCacheReadTokens += cr;
    res.turnNetTokens += net;
    if (isColdRefill) {
      res.turnColdRefillTokens = inp;
      res.turnWorkNetTokens += out;
    } else {
      res.turnWorkNetTokens += net;
    }
  }
  if (tot > 0) ctx.hadPreviousContext = true;

  const curModel = String(entry.model || res.model || '');
  if (ctx.prevPlanner && Number.isFinite(createdAtMs) && Number.isFinite(ctx.prevPlanner.createdAtMs)) {
    const gapSec = Math.max(0, (createdAtMs - ctx.prevPlanner.createdAtMs) / 1000);
    if (gapSec >= 60) {
      const norm = (m) => String(m || '').trim().toLowerCase();
      res.latestGapObservation = {
        stepIndex: stepIdx,
        prevStepIndex: ctx.prevPlanner.stepIndex,
        createdAtMs,
        prevCreatedAtMs: ctx.prevPlanner.createdAtMs,
        gapSec,
        model: curModel,
        prevModel: ctx.prevPlanner.model,
        sameModel: Boolean(norm(curModel) && norm(curModel) === norm(ctx.prevPlanner.model)),
        hadCheckpointSince: ctx.hadCheckpointSincePrev,
        totalContext: tot,
        prevTotalContext: ctx.prevPlanner.totalContext,
        inputUncached: inp,
        cacheRead: cr,
        cacheHitRate: tot > 0 ? cr / tot : 0,
        isKeepAlive: Boolean(res.lastUserWasKeepAlive),
      };
    }
  }
  if (Number.isFinite(createdAtMs)) {
    ctx.prevPlanner = { stepIndex: stepIdx, createdAtMs, model: curModel, totalContext: tot, cacheRead: cr };
    ctx.hadCheckpointSincePrev = false;
  }

  if (tot >= 4096) {
    if (!ctx.curTurn) ctx.curTurn = { inputUncached: 0, cacheRead: 0, steps: 0 };
    ctx.curTurn.inputUncached += inp;
    ctx.curTurn.cacheRead += cr;
    ctx.curTurn.steps += 1;
  }
}

export function analyzeTranscript(transcriptPath, { nowMs = Date.now(), maxBytes = 512 * 1024 } = {}) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return createEmptyStats(false);

  const res = createEmptyStats(true);
  const ctx = { hadPreviousContext: false, prevPlanner: null, hadCheckpointSincePrev: false, curTurn: null };

  for (const line of readTailLines(transcriptPath, maxBytes)) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const stepIdx = typeof entry?.step_index === 'number' ? entry.step_index : -1;
    if (entry?.type === 'USER_INPUT') applyUserInput(res, entry, stepIdx, ctx);
    else if (entry?.type === 'CHECKPOINT') {
      applyCheckpoint(res, entry, stepIdx);
      ctx.hadPreviousContext = false;
      ctx.hadCheckpointSincePrev = true;
      ctx.curTurn = null;
    } else if (entry?.type === 'PLANNER_RESPONSE') {
      applyPlannerResponse(res, entry, stepIdx, ctx);
    }
  }

  if (res.lastPlannerAtMs !== null) {
    res.idleSec = Math.max(0, (nowMs - res.lastPlannerAtMs) / 1000);
  }
  finalizeCurrentTurn(res, ctx);
  const hitTurns = res.recentTurns.slice(-ROLLING_HIT_TURN_WINDOW);
  if (hitTurns.length > 0) {
    const sumCr = hitTurns.reduce((a, t) => a + t.cacheRead, 0);
    const sumIn = hitTurns.reduce((a, t) => a + t.inputUncached, 0);
    const sumTot = sumCr + sumIn;
    res.rollingCacheHitTurns = hitTurns.length;
    res.rollingCacheReadTokens = sumCr;
    res.rollingCacheUncachedTokens = sumIn;
    res.rollingCacheHitRate = sumTot > 0 ? sumCr / sumTot : null;
  }
  return res;
}
