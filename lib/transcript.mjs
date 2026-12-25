import fs from 'node:fs';

export const KEEPALIVE_MARKER = '[cache-keepalive]';
const POST_COMPACT_BASE_TOKENS = 22000;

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

/**
 * Reads up to the last `maxBytes` of a file to keep hook/HUD reads O(1) fast
 * even on multi-megabyte transcripts.
 */
export function readTailLines(filePath, maxBytes = 256 * 1024) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  const stat = fs.statSync(filePath);
  if (stat.size === 0) return [];

  let text = '';
  if (stat.size <= maxBytes) {
    text = fs.readFileSync(filePath, 'utf8');
  } else {
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.allocUnsafe(maxBytes);
      const start = stat.size - maxBytes;
      const bytesRead = fs.readSync(fd, buf, 0, maxBytes, start);
      text = buf.subarray(0, bytesRead).toString('utf8');
      const firstNewline = text.indexOf('\n');
      if (firstNewline >= 0) {
        text = text.slice(firstNewline + 1);
      }
    } finally {
      fs.closeSync(fd);
    }
  }

  return text.split(/\r?\n/).filter((l) => l.trim().length > 0);
}

/**
 * Summarizes the active conversation transcript for Context Guard hooks & HUD.
 *
 * Antigravity transcript.jsonl semantics (empirically verified):
 * - `input_tokens`: uncached (fresh) input tokens
 * - `cache_read_tokens`: cached prefix input tokens
 * - total context size = input_tokens + cache_read_tokens
 * - `turnNetTokens`: raw sum of (input_tokens + output_tokens) in current turn
 * - `turnWorkNetTokens`: incremental turn work excluding the turn-start cold-refill
 *   input penalty (when turn > 1 starts with cache_read_tokens == 0 after idle expiry)
 * - `consecutiveKeepAlivePings`: count of consecutive `[cache-keepalive]` user turns
 *   since the last genuine human prompt (resets to 0 on any real message)
 */
export function analyzeTranscript(transcriptPath, { nowMs = Date.now(), maxBytes = 512 * 1024 } = {}) {
  const empty = {
    exists: false,
    turnIndex: 0,
    lastUserStepIndex: -1,
    lastUserWasKeepAlive: false,
    lastUserWasCompact: false,
    consecutiveKeepAlivePings: 0,
    lastPlannerStepIndex: -1,
    lastPlannerAtMs: null,
    lastCompactedAtMs: null,
    isPostCompactEstimate: false,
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
    latestGapObservation: null,
    recentSteps: [],
  };

  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return empty;
  }

  const lines = readTailLines(transcriptPath, maxBytes);
  const res = { ...empty, exists: true, recentSteps: [] };
  let lastUserStep = -1;
  let hadPreviousContext = false;
  let prevPlanner = null;
  let hadCheckpointSincePrevPlanner = false;

  for (const line of lines) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const type = entry?.type;
    const stepIdx = typeof entry?.step_index === 'number' ? entry.step_index : -1;

    if (type === 'USER_INPUT') {
      res.turnIndex += 1;
      lastUserStep = stepIdx;
      res.lastUserStepIndex = stepIdx;
      const ka = isKeepAliveText(entry.content);
      const isCmp = isCompactCommandText(entry.content);
      res.lastUserWasKeepAlive = ka;
      res.lastUserWasCompact = isCmp;
      if (ka) {
        res.consecutiveKeepAlivePings += 1;
      } else {
        res.consecutiveKeepAlivePings = 0;
      }
      res.turnInvocations = 0;
      res.turnNetTokens = 0;
      res.turnWorkNetTokens = 0;
      res.turnColdRefillTokens = 0;
      res.turnUncachedInput = 0;
      res.turnOutputTokens = 0;
      res.turnCacheReadTokens = 0;
      continue;
    }

    if (type === 'CHECKPOINT') {
      const inp = Math.max(0, Number(entry.input_tokens) || 0);
      const cr = Math.max(0, Number(entry.cache_read_tokens) || 0);
      const out = Math.max(0, Number(entry.output_tokens) || 0);
      const createdAtMs = entry.created_at ? Date.parse(entry.created_at) : NaN;

      res.lastPlannerStepIndex = stepIdx;
      if (entry.model) res.model = String(entry.model);
      if (Number.isFinite(createdAtMs)) {
        res.lastPlannerAtMs = createdAtMs;
        res.lastCompactedAtMs = createdAtMs;
      }

      const summaryTokens = out > 0 ? out : Math.ceil(String(entry.content || '').length / 3.5);
      res.totalContextTokens = Math.max(18000, Math.round(summaryTokens + POST_COMPACT_BASE_TOKENS));
      res.isPostCompactEstimate = true;
      res.consecutiveKeepAlivePings = 0;
      res.lastInputUncached = inp;
      res.lastCacheRead = cr;
      res.lastOutputTokens = out;
      res.sessionNetTokens += inp + out;
      res.turnInvocations = 0;
      res.turnNetTokens = 0;
      res.turnWorkNetTokens = 0;
      res.turnColdRefillTokens = 0;
      hadPreviousContext = false;
      hadCheckpointSincePrevPlanner = true;

      if (inp + cr >= 4096) {
        res.recentSteps.push({
          stepIndex: stepIdx,
          createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : null,
          inputUncached: inp,
          cacheRead: cr,
          outputTokens: out,
          totalContext: inp + cr,
        });
        if (res.recentSteps.length > 6) {
          res.recentSteps.shift();
        }
      }
      continue;
    }

    if (type !== 'PLANNER_RESPONSE') continue;

    const inp = Math.max(0, Number(entry.input_tokens) || 0);
    const cr = Math.max(0, Number(entry.cache_read_tokens) || 0);
    const out = Math.max(0, Number(entry.output_tokens) || 0);
    const tot = inp + cr;
    const net = inp + out;
    const createdAtMs = entry.created_at ? Date.parse(entry.created_at) : NaN;

    res.lastPlannerStepIndex = stepIdx;
    // Guard against cross-model keep-alive misfires poisoning the session's active model profile
    const isCrossModelKeepAliveMiss =
      res.lastUserWasKeepAlive &&
      Boolean(res.model) &&
      Boolean(entry.model) &&
      String(entry.model).toLowerCase() !== String(res.model).toLowerCase() &&
      cr === 0;
    if (entry.model && !isCrossModelKeepAliveMiss) {
      res.model = String(entry.model);
    }
    if (Number.isFinite(createdAtMs)) {
      res.lastPlannerAtMs = createdAtMs;
    }

    res.lastInputUncached = inp;
    res.lastCacheRead = cr;
    res.lastOutputTokens = out;
    res.totalContextTokens = tot;
    res.isPostCompactEstimate = false;
    res.sessionNetTokens += net;

    if (stepIdx > lastUserStep || lastUserStep === -1) {
      const isFirstStepOfTurn = res.turnInvocations === 0;
      const isColdRefill = isFirstStepOfTurn && hadPreviousContext && cr === 0 && inp >= 20000;
      res.turnInvocations += 1;
      res.turnUncachedInput += inp;
      res.turnOutputTokens += out;
      res.turnCacheReadTokens += cr;
      res.turnNetTokens += net;
      if (isColdRefill) {
        res.turnColdRefillTokens = inp;
        res.turnWorkNetTokens += out; // Exclude unavoidable historical cold-refill input from runaway budget
      } else {
        res.turnWorkNetTokens += net;
      }
    }

    if (tot > 0) hadPreviousContext = true;

    const curModel = String(entry.model || res.model || '');
    if (prevPlanner && Number.isFinite(createdAtMs) && Number.isFinite(prevPlanner.createdAtMs)) {
      const gapSec = Math.max(0, (createdAtMs - prevPlanner.createdAtMs) / 1000);
      if (gapSec >= 60) {
        const norm = (m) => String(m || '').trim().toLowerCase();
        res.latestGapObservation = {
          stepIndex: stepIdx,
          prevStepIndex: prevPlanner.stepIndex,
          createdAtMs,
          prevCreatedAtMs: prevPlanner.createdAtMs,
          gapSec,
          model: curModel,
          prevModel: prevPlanner.model,
          sameModel: Boolean(norm(curModel) && norm(curModel) === norm(prevPlanner.model)),
          hadCheckpointSince: hadCheckpointSincePrevPlanner,
          totalContext: tot,
          prevTotalContext: prevPlanner.totalContext,
          inputUncached: inp,
          cacheRead: cr,
          cacheHitRate: tot > 0 ? cr / tot : 0,
        };
      }
    }
    if (Number.isFinite(createdAtMs)) {
      prevPlanner = {
        stepIndex: stepIdx,
        createdAtMs,
        model: curModel,
        totalContext: tot,
        cacheRead: cr,
      };
      hadCheckpointSincePrevPlanner = false;
    }

    res.recentSteps.push({
      stepIndex: stepIdx,
      createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : null,
      inputUncached: inp,
      cacheRead: cr,
      outputTokens: out,
      totalContext: tot,
    });
    if (res.recentSteps.length > 6) {
      res.recentSteps.shift();
    }
  }

  if (res.lastPlannerAtMs !== null) {
    res.idleSec = Math.max(0, (nowMs - res.lastPlannerAtMs) / 1000);
  }

  const hitSteps = res.recentSteps.slice(-5).filter((s) => s.totalContext >= 4096);
  if (hitSteps.length > 0) {
    const sumTot = hitSteps.reduce((a, s) => a + s.totalContext, 0);
    const sumCr = hitSteps.reduce((a, s) => a + s.cacheRead, 0);
    res.rollingCacheHitRate = sumTot > 0 ? sumCr / sumTot : null;
  }

  return res;
}
