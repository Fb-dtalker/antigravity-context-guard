// Lifecycle hook handlers (PreInvocation, PreToolUse, Stop) decomposed into isolated guards.
import path from 'node:path';
import { formatK, formatMinutes } from '../core/format.mjs';
import { appendJsonlCapped } from '../core/fs-store.mjs';
import { evaluateIdleAction } from '../domain/policy.mjs';
import { analyzeTranscript, isKeepAliveText } from '../domain/transcript.mjs';
import { evaluateCommandForBloat } from '../domain/command-guard.mjs';
import { loadConfig, resolveModelProfile, getPluginDataDir, getTelemetryPath } from '../infra/config.mjs';
import { getHookStatePath, readHookState, writeHookState } from '../infra/brain-store.mjs';
import { evaluateAndRecordAdaptiveTtl } from './adaptive-ttl.mjs';

export { formatK, formatMinutes };

export function decideIdlePolicyAction({
  totalContextTokens,
  contextCapTokens,
  idleSec,
  actionAtSec,
  expirySec,
  autoCompactContextRatio = 0.40,
  minKeepWarmTokens = 30_000,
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
      hud: { minKeepWarmTokens, maxKeepWarmPings },
    },
  });
}

function userNoticeStep(markdown) {
  return { systemMessage: { systemMessage: '', metadata: { user_markdown: markdown } } };
}

function evaluateHardBreaker(config, invocationNum, workNet) {
  const hb = config.hardCircuitBreaker || {};
  if (hb.enabled === false || invocationNum <= 0) return null;
  const maxNet = Number(hb.maxTurnNetTokens) || 1_000_000;
  const maxInv = Number(hb.maxInvocationsPerTurn) || 60;
  const reasons = [];
  if (invocationNum >= maxInv) reasons.push(`单轮已连续调用模型 ${invocationNum} 次（阈值 ${maxInv}）`);
  if (workNet >= maxNet) reasons.push(`单轮新增净消耗 ${formatK(workNet)} tokens（阈值 ${formatK(maxNet)}，不含缓存命中与首步冷重灌）`);
  if (reasons.length === 0) return null;
  return {
    injectSteps: [{
      errorMessage: {
        userMessage:
          `🛡️ Context Guard 空气开关已触发：${reasons.join('，')}。` +
          '已暂停继续自动调用，防止死循环耗尽配额。确认需要继续时，直接回复「继续」即可重置本轮计数。',
      },
    }],
    terminationBehavior: 'terminate',
  };
}

function evaluateAdaptiveNotice({ conversationId, stats, config, dataDir, nowMs, convState }) {
  const res = evaluateAndRecordAdaptiveTtl({ conversationId, stats, config, dataDir, nowMs });
  if (config.adaptiveTtl?.chatNoticeEnabled !== true) return null;
  if (!res.detected || !res.notice || convState.notifiedEarlyEvictionKey === res.notice.eventKey) return null;
  convState.notifiedEarlyEvictionKey = res.notice.eventKey;
  const n = res.notice;
  const adjustTxt = n.adjusted
    ? `动态将 **${n.profileLabel}** 倒计时下调为 **${formatMinutes(n.newExpirySec)}**（触发线 **${formatMinutes(n.newActionAtSec)}**）`
    : `当前已处于安全下限 **${formatMinutes(n.newExpirySec)}**`;
  return userNoticeStep(
    `> ⏱️ **Context Guard · 缓存提前失效校准**：空闲 **${formatMinutes(n.gapSec)}**（原倒计时 ${formatMinutes(n.oldExpirySec)} 尚未归零）即发生缓存失效（命中 ${Math.round(n.cacheHitRate * 100)}%）。已记录样本，并${adjustTxt}，不中断当前任务。`,
  );
}

function evaluateColdRefillNotice({ config, profile, stats, invocationNum, convState }) {
  const cr = config.coldRefillGuard || {};
  if (cr.enabled === false || invocationNum !== 0 || convState.notifiedColdTurn || stats.idleSec === null) return null;
  if (stats.totalContextTokens < (Number(cr.minContextTokens) || 100_000)) return null;
  if (stats.idleSec < (Number(profile.expirySec) || 1800)) return null;
  convState.notifiedColdTurn = true;
  const cap = Number(profile.contextCapTokens) || Number(config.hud?.defaultContextCapTokens) || 512_000;
  const pct = Math.round((stats.totalContextTokens / cap) * 100);
  return userNoticeStep(
    `> ❄️ **Context Guard · 缓存已失效**：本会话已空闲约 **${formatMinutes(stats.idleSec)}**（超出 ${profile.label} ~${formatMinutes(profile.expirySec)} 缓存窗口），` +
    `当前上下文 **${formatK(stats.totalContextTokens)}**（约 ${pct}%）。如本轮可切换话题建议新开对话避免重算；需继续原任务时可趁本轮后执行 \`/compact\` 瘦身。`,
  );
}

function evaluateHighWaterNotice({ config, profile, stats, invocationNum, convState }) {
  const hw = config.highWaterGuard || {};
  if (hw.enabled === false || invocationNum !== 0 || stats.isPostCompactEstimate) return { step: null, dirty: false };
  const cap = Number(profile.contextCapTokens) || Number(config.hud?.defaultContextCapTokens) || 512_000;
  const hwRatio = Number(hw.contextRatioThreshold) || 0.75;
  const hwMinTok = Number(hw.minContextTokens) || 350_000;
  const curRatio = cap > 0 ? stats.totalContextTokens / cap : 0;
  const compactEpoch = String(stats.lastCompactedAtMs || 0);

  if (curRatio < hwRatio - 0.10 && convState.notifiedHighWaterEpoch) {
    convState.notifiedHighWaterEpoch = '';
    return { step: null, dirty: true };
  }
  if (stats.totalContextTokens < hwMinTok || curRatio < hwRatio || convState.notifiedHighWaterEpoch === compactEpoch) {
    return { step: null, dirty: false };
  }
  convState.notifiedHighWaterEpoch = compactEpoch;
  return {
    dirty: true,
    step: userNoticeStep(
      `> 📏 **Context Guard · 高水位提醒**：当前上下文已达 **${formatK(stats.totalContextTokens)} / ${formatK(cap)}**（**${Math.round(curRatio * 100)}%**），` +
      '继续长对话每步都会重读巨量缓存且易滚雪球撞 512k。建议在当前阶段节点点输入框上方 `/compact`（或点旁边 `▾` / 右键选**聚焦压缩**）主动保真瘦身。',
    ),
  };
}

function evaluateSoftBudgetNotice({ config, invocationNum, workNet, convState }) {
  const sb = config.softTokenBudget || {};
  if (sb.enabled === false || invocationNum <= 0) return null;
  const budget = Number(sb.turnNetTokenBudget) || 400_000;
  const ratio = budget > 0 ? workNet / budget : 0;
  const rem = Math.max(0, budget - workNet);

  if (ratio >= (Number(sb.criticalRatio) || 0.90) && !convState.notifiedSoft90) {
    convState.notifiedSoft90 = true;
    convState.notifiedSoft75 = true;
    return {
      systemMessage: {
        systemMessage:
          `[Context Guard · Token Budget Critical] 本轮新增净消耗已达 ${formatK(workNet)} / ${formatK(budget)} tokens (${Math.min(999, Math.round(ratio * 100))}%，剩余约 ${formatK(rem)}，不含缓存命中与冷重灌)。` +
          '请立刻停止次要探索，优先完成当前关键验证，并向用户汇报已完成进度、未完成项与下一步建议。',
      },
    };
  }
  if (ratio >= (Number(sb.warnRatio) || 0.75) && !convState.notifiedSoft75) {
    convState.notifiedSoft75 = true;
    return {
      systemMessage: {
        systemMessage:
          `[Context Guard · Token Budget Advisory] 本轮新增净消耗已达 ${formatK(workNet)} / ${formatK(budget)} tokens (${Math.round(ratio * 100)}%，剩余约 ${formatK(rem)}，不含缓存命中与冷重灌)。` +
          '请收窄范围、合并并行调用并避免大面积重复读取，准备收敛交付。',
      },
    };
  }
  return null;
}

export function handlePreInvocation(payload, { nowMs = Date.now(), dataDir = getPluginDataDir() } = {}) {
  const config = loadConfig(dataDir);
  if (config.enabled === false || isKeepAliveText(payload?.lastUserInput)) return {};

  const stats = analyzeTranscript(payload?.transcriptPath || '', { nowMs });
  if (!stats.exists || stats.lastUserWasKeepAlive) return {};

  const conversationId = String(payload?.conversationId || 'unknown');
  const invocationNum = Number.isFinite(Number(payload?.invocationNum)) ? Number(payload.invocationNum) : 0;
  const profile = resolveModelProfile(stats.model || payload?.modelName || '', config);
  const statePath = getHookStatePath(payload?.artifactDirectoryPath || '', path.join(dataDir, 'state'));
  const allState = readHookState(statePath);
  const convState = allState[conversationId] && typeof allState[conversationId] === 'object' ? allState[conversationId] : {};

  const turnKey = `${stats.turnIndex}:${stats.lastUserStepIndex}`;
  if (convState.turnKey !== turnKey) {
    convState.turnKey = turnKey;
    convState.notifiedSoft75 = false;
    convState.notifiedSoft90 = false;
    convState.notifiedColdTurn = false;
  }

  const workNet = stats.turnWorkNetTokens;
  const breaker = evaluateHardBreaker(config, invocationNum, workNet);
  if (breaker) {
    allState[conversationId] = convState;
    writeHookState(statePath, allState);
    return breaker;
  }

  const injectSteps = [];
  let stateDirty = false;
  const pushIf = (step) => { if (step) { injectSteps.push(step); stateDirty = true; } };

  pushIf(evaluateAdaptiveNotice({ conversationId, stats, config, dataDir, nowMs, convState }));
  pushIf(evaluateColdRefillNotice({ config, profile, stats, invocationNum, convState }));
  const hw = evaluateHighWaterNotice({ config, profile, stats, invocationNum, convState });
  if (hw.step) injectSteps.push(hw.step);
  if (hw.dirty) stateDirty = true;
  pushIf(evaluateSoftBudgetNotice({ config, invocationNum, workNet, convState }));

  if (stateDirty) {
    allState[conversationId] = convState;
    writeHookState(statePath, allState);
  }
  return injectSteps.length > 0 ? { injectSteps } : {};
}

export function handlePreToolUse(payload, { dataDir = getPluginDataDir() } = {}) {
  const config = loadConfig(dataDir);
  if (config.enabled === false || String(payload?.toolCall?.name || '') !== 'run_command') {
    return { decision: 'allow' };
  }
  const args = payload?.toolCall?.args || {};
  const cmd = args.CommandLine ?? args.commandLine ?? '';
  const cwd = payload?.cwd || (Array.isArray(payload?.workspacePaths) ? payload.workspacePaths[0] : '') || '';
  const verdict = evaluateCommandForBloat(cmd, { cwd, config: config.logBloatGuard });
  if (verdict.action === 'overwrite') return { decision: 'allow', reason: verdict.reason, overwrite: { CommandLine: verdict.newCommandLine } };
  if (verdict.action === 'deny') return { decision: 'deny', reason: verdict.reason };
  return { decision: 'allow' };
}

export function handleStop(payload, { nowMs = Date.now(), dataDir = getPluginDataDir() } = {}) {
  const config = loadConfig(dataDir);
  if (config.enabled === false) return {};
  const stats = analyzeTranscript(payload?.transcriptPath || '', { nowMs });
  if (!stats.exists) return {};

  if (payload?.conversationId) {
    evaluateAndRecordAdaptiveTtl({ conversationId: String(payload.conversationId), stats, config, dataDir, nowMs });
  }
  appendJsonlCapped(getTelemetryPath(dataDir), {
    ts: new Date(nowMs).toISOString(),
    conversationId: payload?.conversationId || '',
    model: stats.model || payload?.modelName || '',
    terminationReason: payload?.terminationReason || '',
    totalContextTokens: stats.totalContextTokens,
    isPostCompactEstimate: stats.isPostCompactEstimate,
    checkpointUsage: stats.checkpointUsage,
    turnInvocations: stats.turnInvocations,
    turnNetTokens: stats.turnNetTokens,
    turnWorkNetTokens: stats.turnWorkNetTokens,
    turnColdRefillTokens: stats.turnColdRefillTokens,
    turnCacheReadTokens: stats.isPostCompactEstimate ? null : stats.turnCacheReadTokens,
    consecutiveKeepAlivePings: stats.consecutiveKeepAlivePings,
    rollingCacheHitRate: stats.rollingCacheHitRate === null ? null : Number(stats.rollingCacheHitRate.toFixed(4)),
  });
  return {};
}
