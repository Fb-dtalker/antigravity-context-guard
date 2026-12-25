import path from 'node:path';
import { loadConfig, resolveModelProfile, getPluginDataDir } from './config.mjs';
import { analyzeTranscript, isKeepAliveText } from './transcript.mjs';
import { getHookStatePath, readHookState, writeHookState, appendJsonlCapped } from './state.mjs';
import { evaluateCommandForBloat } from './command-guard.mjs';
import { evaluateAndRecordAdaptiveTtl } from './adaptive-ttl.mjs';
import { evaluateIdleAction } from './policy.mjs';

export function formatK(n) {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${Math.round(num / 1_000)}k`;
  return String(Math.round(num));
}

export function formatMinutes(sec) {
  const s = Math.max(0, Number(sec) || 0);
  if (s >= 3600) {
    const h = Math.floor(s / 3600);
    const m = Math.round((s % 3600) / 60);
    return `${h}h${m}m`;
  }
  return `${Math.round(s / 60)}m`;
}

/**
 * Backwards-compatible wrapper around unified v2.0.0 `evaluateIdleAction`.
 */
export function decideIdlePolicyAction({
  totalContextTokens,
  contextCapTokens,
  idleSec,
  actionAtSec,
  expirySec,
  autoCompactContextRatio = 0.40,
  minKeepWarmTokens = 30000,
  consecutiveKeepAlivePings = 0,
  maxKeepWarmPings = 2,
  compactIdleModerateSec,
  compactIdleHeavySec,
}) {
  return evaluateIdleAction({
    totalContextTokens,
    contextCapTokens,
    idleSec,
    consecutiveKeepAlivePings,
    profile: {
      contextCapTokens,
      actionAtSec,
      expirySec,
      compactIdleModerateSec: compactIdleModerateSec ?? actionAtSec,
      compactIdleHeavySec: compactIdleHeavySec ?? actionAtSec,
    },
    config: {
      idleAutoCompact: {
        enabled: true,
        moderateRatio: autoCompactContextRatio,
        heavyRatio: Math.max(0.70, autoCompactContextRatio + 0.05),
      },
      hud: {
        minKeepWarmTokens,
        maxKeepWarmPings,
      },
    },
  });
}

/**
 * Pure-ish core for PreInvocation so both CLI hook and unit tests execute identical logic.
 */
export function handlePreInvocation(payload, { nowMs = Date.now(), dataDir = getPluginDataDir() } = {}) {
  const config = loadConfig(dataDir);
  if (config.enabled === false) return {};

  // Never inject budget / cold-refill notices on lightweight keep-alive pings
  if (isKeepAliveText(payload?.lastUserInput)) {
    return {};
  }

  const conversationId = String(payload?.conversationId || 'unknown');
  const invocationNum = Number.isFinite(Number(payload?.invocationNum)) ? Number(payload.invocationNum) : 0;
  const transcriptPath = payload?.transcriptPath || '';
  const artifactDir = payload?.artifactDirectoryPath || '';

  const stats = analyzeTranscript(transcriptPath, { nowMs });
  if (!stats.exists) return {};
  if (stats.lastUserWasKeepAlive) return {};

  const modelName = stats.model || payload?.modelName || '';
  const profile = resolveModelProfile(modelName, config);
  const statePath = getHookStatePath(artifactDir, path.join(dataDir, 'state'));
  const allState = readHookState(statePath);
  const convState = allState[conversationId] && typeof allState[conversationId] === 'object'
    ? allState[conversationId]
    : {};

  const turnKey = `${stats.turnIndex}:${stats.lastUserStepIndex}`;
  if (convState.turnKey !== turnKey) {
    convState.turnKey = turnKey;
    convState.notifiedSoft75 = false;
    convState.notifiedSoft90 = false;
    convState.notifiedColdTurn = false;
  }

  let stateDirty = false;
  // Use incremental turn work tokens so unavoidable turn-start cold refills never false-trigger
  const workNet = stats.turnWorkNetTokens;

  // -------------------------------------------------------------------------
  // 1. Hard Circuit Breaker (空气开关 — runs before everything else)
  // -------------------------------------------------------------------------
  const hb = config.hardCircuitBreaker || {};
  if (hb.enabled !== false && invocationNum > 0) {
    const maxNet = Number(hb.maxTurnNetTokens) || 1_000_000;
    const maxInv = Number(hb.maxInvocationsPerTurn) || 60;
    const hitInv = invocationNum >= maxInv;
    const hitTok = workNet >= maxNet;

    if (hitInv || hitTok) {
      const reasons = [];
      if (hitInv) reasons.push(`单轮已连续调用模型 ${invocationNum} 次（阈值 ${maxInv}）`);
      if (hitTok) reasons.push(`单轮新增净消耗 ${formatK(workNet)} tokens（阈值 ${formatK(maxNet)}，不含缓存命中与首步冷重灌）`);

      allState[conversationId] = convState;
      writeHookState(statePath, allState);
      return {
        injectSteps: [
          {
            errorMessage: {
              userMessage:
                `🛡️ Context Guard 空气开关已触发：${reasons.join('，')}。` +
                `已暂停继续自动调用，防止死循环耗尽配额。确认需要继续时，直接回复「继续」即可重置本轮计数。`,
            },
          },
        ],
        terminationBehavior: 'terminate',
      };
    }
  }

  const injectSteps = [];

  // -------------------------------------------------------------------------
  // 2. Adaptive Early Cache Eviction Detection (非阻断气泡提醒 + 动态调短倒计时)
  // -------------------------------------------------------------------------
  const adaptiveRes = evaluateAndRecordAdaptiveTtl({
    conversationId,
    stats,
    config,
    dataDir,
    nowMs,
  });
  if (adaptiveRes.detected && adaptiveRes.notice && convState.notifiedEarlyEvictionKey !== adaptiveRes.notice.eventKey) {
    convState.notifiedEarlyEvictionKey = adaptiveRes.notice.eventKey;
    stateDirty = true;
    const n = adaptiveRes.notice;
    const adjustTxt = n.adjusted
      ? `动态将 **${n.profileLabel}** 倒计时下调为 **${formatMinutes(n.newExpirySec)}**（触发线 **${formatMinutes(n.newActionAtSec)}**）`
      : `当前已处于安全下限 **${formatMinutes(n.newExpirySec)}**`;
    injectSteps.push({
      systemMessage: {
        systemMessage: '',
        metadata: {
          user_markdown:
            `> ⏱️ **Context Guard · 缓存提前失效校准**：空闲 **${formatMinutes(n.gapSec)}**（原倒计时 ${formatMinutes(n.oldExpirySec)} 尚未归零）即发生缓存失效（命中 ${Math.round(n.cacheHitRate * 100)}%）。已记录样本，并${adjustTxt}，不中断当前任务。`,
        },
      },
    });
  }

  // -------------------------------------------------------------------------
  // 3. Cold Refill Advisory (仅在新用户轮 invocationNum === 0 提示用户，0 模型 token 税)
  // -------------------------------------------------------------------------
  const cr = config.coldRefillGuard || {};
  if (
    cr.enabled !== false &&
    invocationNum === 0 &&
    !convState.notifiedColdTurn &&
    stats.idleSec !== null &&
    stats.totalContextTokens >= (Number(cr.minContextTokens) || 100_000) &&
    stats.idleSec >= (Number(profile.expirySec) || 1800)
  ) {
    convState.notifiedColdTurn = true;
    stateDirty = true;
    const cap = Number(profile.contextCapTokens) || Number(config.hud?.defaultContextCapTokens) || 512_000;
    const pct = Math.round((stats.totalContextTokens / cap) * 100);
    injectSteps.push({
      systemMessage: {
        systemMessage: '',
        metadata: {
          user_markdown:
            `> ❄️ **Context Guard · 缓存已失效**：本会话已空闲约 **${formatMinutes(stats.idleSec)}**（超出 ${profile.label} ~${formatMinutes(profile.expirySec)} 缓存窗口），` +
            `当前上下文 **${formatK(stats.totalContextTokens)}**（约 ${pct}%）。如本轮可切换话题建议新开对话避免重算；需继续原任务时可趁本轮后执行 \`/compact\` 瘦身。`,
        },
      },
    });
  }

  // -------------------------------------------------------------------------
  // 4. High-Water Active Slimming Hint (≥75% 持续干活高水位提前提醒，每压缩周期只提 1 次，0 token 税)
  // -------------------------------------------------------------------------
  const hw = config.highWaterGuard || {};
  if (hw.enabled !== false && invocationNum === 0 && !stats.isPostCompactEstimate) {
    const cap = Number(profile.contextCapTokens) || Number(config.hud?.defaultContextCapTokens) || 512_000;
    const hwRatio = Number(hw.contextRatioThreshold) || 0.75;
    const hwMinTok = Number(hw.minContextTokens) || 350_000;
    const curRatio = cap > 0 ? stats.totalContextTokens / cap : 0;
    const compactEpoch = String(stats.lastCompactedAtMs || 0);

    if (curRatio < hwRatio - 0.10 && convState.notifiedHighWaterEpoch) {
      convState.notifiedHighWaterEpoch = '';
      stateDirty = true;
    } else if (
      stats.totalContextTokens >= hwMinTok &&
      curRatio >= hwRatio &&
      convState.notifiedHighWaterEpoch !== compactEpoch
    ) {
      convState.notifiedHighWaterEpoch = compactEpoch;
      stateDirty = true;
      const pct = Math.round(curRatio * 100);
      injectSteps.push({
        systemMessage: {
          systemMessage: '',
          metadata: {
            user_markdown:
              `> 📏 **Context Guard · 高水位提醒**：当前上下文已达 **${formatK(stats.totalContextTokens)} / ${formatK(cap)}**（**${pct}%**），` +
              `继续长对话每步都会重读巨量缓存且易滚雪球撞 512k。建议在当前阶段节点点输入框上方 \`/compact\`（或点旁边 \`▾\` / 右键选**聚焦压缩**）主动保真瘦身。`,
          },
        },
      });
    }
  }

  // -------------------------------------------------------------------------
  // 3. Soft Token Budget Countdown (75% / 90% 温和收口，严格去重保热缓存)
  // -------------------------------------------------------------------------
  const sb = config.softTokenBudget || {};
  if (sb.enabled !== false && invocationNum > 0) {
    const budget = Number(sb.turnNetTokenBudget) || 400_000;
    const warnAt = Number(sb.warnRatio) || 0.75;
    const critAt = Number(sb.criticalRatio) || 0.90;
    const ratio = budget > 0 ? workNet / budget : 0;

    if (ratio >= critAt && !convState.notifiedSoft90) {
      convState.notifiedSoft90 = true;
      convState.notifiedSoft75 = true;
      stateDirty = true;
      const pctUsed = Math.min(999, Math.round(ratio * 100));
      const rem = Math.max(0, budget - workNet);
      injectSteps.push({
        systemMessage: {
          systemMessage:
            `[Context Guard · Token Budget Critical] 本轮新增净消耗已达 ${formatK(workNet)} / ${formatK(budget)} tokens (${pctUsed}%，剩余约 ${formatK(rem)}，不含缓存命中与冷重灌)。` +
            `请立刻停止次要探索，优先完成当前关键验证，并向用户汇报已完成进度、未完成项与下一步建议。`,
        },
      });
    } else if (ratio >= warnAt && !convState.notifiedSoft75) {
      convState.notifiedSoft75 = true;
      stateDirty = true;
      const pctUsed = Math.round(ratio * 100);
      const rem = Math.max(0, budget - workNet);
      injectSteps.push({
        systemMessage: {
          systemMessage:
            `[Context Guard · Token Budget Advisory] 本轮新增净消耗已达 ${formatK(workNet)} / ${formatK(budget)} tokens (${pctUsed}%，剩余约 ${formatK(rem)}，不含缓存命中与冷重灌)。` +
            `请收窄范围、合并并行调用并避免大面积重复读取，准备收敛交付。`,
        },
      });
    }
  }

  if (stateDirty) {
    allState[conversationId] = convState;
    writeHookState(statePath, allState);
  }

  if (injectSteps.length === 0) return {};
  return { injectSteps };
}

export function handlePreToolUse(payload, { dataDir = getPluginDataDir() } = {}) {
  const config = loadConfig(dataDir);
  if (config.enabled === false) return { decision: 'allow' };

  const toolName = String(payload?.toolCall?.name || '');
  if (toolName !== 'run_command') return { decision: 'allow' };

  const args = payload?.toolCall?.args || {};
  const cmd = args.CommandLine ?? args.commandLine ?? '';
  const cwd = payload?.cwd || (Array.isArray(payload?.workspacePaths) ? payload.workspacePaths[0] : '') || '';

  const verdict = evaluateCommandForBloat(cmd, { cwd, config: config.logBloatGuard });
  if (verdict.action === 'overwrite') {
    return {
      decision: 'allow',
      reason: verdict.reason,
      overwrite: {
        CommandLine: verdict.newCommandLine,
      },
    };
  }
  if (verdict.action === 'deny') {
    return {
      decision: 'deny',
      reason: verdict.reason,
    };
  }
  return { decision: 'allow' };
}

export function handleStop(payload, { nowMs = Date.now(), dataDir = getPluginDataDir() } = {}) {
  const config = loadConfig(dataDir);
  if (config.enabled === false) return {};

  const transcriptPath = payload?.transcriptPath || '';
  const stats = analyzeTranscript(transcriptPath, { nowMs });
  if (!stats.exists) return {};

  // Also check early cache eviction on Stop (covers single-step turns where PreInvocation only ran at step 0)
  if (payload?.conversationId) {
    evaluateAndRecordAdaptiveTtl({
      conversationId: String(payload.conversationId),
      stats,
      config,
      dataDir,
      nowMs,
    });
  }

  appendJsonlCapped(path.join(dataDir, 'telemetry.jsonl'), {
    ts: new Date(nowMs).toISOString(),
    conversationId: payload?.conversationId || '',
    model: stats.model || payload?.modelName || '',
    terminationReason: payload?.terminationReason || '',
    totalContextTokens: stats.totalContextTokens,
    turnInvocations: stats.turnInvocations,
    turnNetTokens: stats.turnNetTokens,
    turnWorkNetTokens: stats.turnWorkNetTokens,
    turnColdRefillTokens: stats.turnColdRefillTokens,
    turnCacheReadTokens: stats.turnCacheReadTokens,
    consecutiveKeepAlivePings: stats.consecutiveKeepAlivePings,
    rollingCacheHitRate: stats.rollingCacheHitRate === null ? null : Number(stats.rollingCacheHitRate.toFixed(4)),
  });

  return {};
}
