// Pure HUD ViewModel projection decomposed into cache-state, next-action, and regime helpers.
import { formatMMSS, formatK, resolveEffectiveKeepAliveSkipped } from './state.js';

function buildEmptyViewModel(snap, { streaming, version }) {
  const syncing = Boolean(snap?.isSyncing);
  const firstTurn = Boolean(streaming && snap?.conversationId);
  return {
    hasData: false,
    state: firstTurn ? 'streaming' : 'ok',
    ctxLabel: syncing ? 'CTX --%' : 'CTX 0%',
    fillPct: 0,
    fillTier: '',
    notchPct: 40,
    ttlText: firstTurn ? '● 生成中' : (syncing ? '同步中…' : '缓存待命'),
    infoText: '',
    suggestCompact: false,
    isExpired: false,
    tier: 'light',
    keepAliveSkipped: false,
    showKeepAliveToggle: false,
    keepAliveLabel: '',
    cacheStatusText: firstTurn ? '生成中（本轮结束后开始倒计时）' : (syncing ? '正在读取当前会话上下文' : '等待首次对话'),
    cacheStatusTone: '',
    nextActionText: firstTurn ? '本轮结束后开始计时' : (syncing ? '同步完成后恢复自动守护' : '产生首轮对话后开始守护'),
    nextActionTone: '',
    hoverFootText: `Context Guard v${version}`,
  };
}

function resolveCacheDisplay({ streaming, isPostCompact, isExpired, idleSec, remainingSec, actionAtSec, warnAtSec, expirySec, expiryMin }) {
  if (streaming) {
    return { state: 'streaming', ttlText: '● 生成中', cacheStatusText: '生成中（本轮结束后重新倒计时）', cacheStatusTone: '' };
  }
  if (isPostCompact) {
    return { state: 'ok', ttlText: '待续聊', cacheStatusText: '等待下一轮生成', cacheStatusTone: '' };
  }
  if (isExpired) {
    return { state: 'cold', ttlText: `❄ 已失效 · 空闲 ${formatMMSS(idleSec)}`, cacheStatusText: `已失效（空闲 ${formatMMSS(idleSec)}，超出 ${expiryMin}m）`, cacheStatusTone: 'cold' };
  }
  if (idleSec >= actionAtSec || remainingSec <= Math.max(45, expirySec * 0.15)) {
    return { state: 'danger', ttlText: `🔥 即将失效 ${formatMMSS(remainingSec)}`, cacheStatusText: `即将失效（剩余 ${formatMMSS(remainingSec)}）`, cacheStatusTone: 'danger' };
  }
  if (idleSec >= warnAtSec) {
    return { state: 'warn', ttlText: `⏳ 即将失效 ${formatMMSS(remainingSec)}`, cacheStatusText: `即将失效（剩余 ${formatMMSS(remainingSec)}）`, cacheStatusTone: 'warn' };
  }
  return { state: 'ok', ttlText: `⚡ 失效倒计时 ${formatMMSS(remainingSec)}`, cacheStatusText: `失效倒计时中（剩余 ${formatMMSS(remainingSec)}）`, cacheStatusTone: 'ok' };
}

function resolveNextAction({ autoOn, streaming, isExpired, isPostCompact, idleCompactEnabled, tier, compactTriggerSec, idleSec, total, minKeepWarm, kaSkipped, curPings, maxPings, actionAtSec }) {
  if (!autoOn) return { nextActionText: '已暂停自动守护（点击 AUTO 开启）', nextActionTone: 'warn' };
  if (streaming) return { nextActionText: '本轮结束后开始计时', nextActionTone: '' };
  if (isExpired) return { nextActionText: '已停用自动触发（避免冷重灌）', nextActionTone: 'cold' };
  if (isPostCompact) return { nextActionText: '已压缩就绪，等待新对话', nextActionTone: 'ok' };
  if (idleCompactEnabled && tier !== 'light') {
    const leftCmp = Math.max(0, Math.ceil(compactTriggerSec - idleSec));
    return leftCmp > 0
      ? { nextActionText: `${formatMMSS(leftCmp)} 后自动裸 /compact`, nextActionTone: 'warn' }
      : { nextActionText: '条件已满，即将自动 /compact', nextActionTone: 'danger' };
  }
  if (total < minKeepWarm) return { nextActionText: `上下文 < ${formatK(minKeepWarm)}，无需保活`, nextActionTone: '' };
  if (kaSkipped) return { nextActionText: '本轮已停保活（发新消息自动恢复）', nextActionTone: 'warn' };
  if (curPings >= maxPings) return { nextActionText: `已达保活上限 ${curPings}/${maxPings}，不再自动触发`, nextActionTone: '' };
  const leftPing = Math.max(0, Math.ceil(actionAtSec - idleSec));
  return {
    nextActionText: leftPing > 0 ? `${formatMMSS(leftPing)} 后自动保活 (${curPings + 1}/${maxPings})` : `即将自动保活 (${curPings + 1}/${maxPings})`,
    nextActionTone: 'ok',
  };
}

function resolveRegimeTag({ isPostCompact, isExpired, tier, streaming, autoOn, idleCompactEnabled, compactTriggerSec, idleSec, heavyPct, notchPct, heavyMin, modMin, showKeepAliveToggle, kaSkipped, curPings, maxPings }) {
  if (isPostCompact) return '已压缩 · 估算';
  if (isExpired) return curPings > 0 ? `已保活 ${curPings}/${maxPings}` : '';
  if (tier !== 'light') {
    const left = Math.max(0, Math.ceil(compactTriggerSec - idleSec));
    return (!streaming && autoOn && idleCompactEnabled && left > 0)
      ? `${formatMMSS(left)} 后压缩`
      : `≥${tier === 'heavy' ? heavyPct : notchPct}%·${tier === 'heavy' ? heavyMin : modMin}m压`;
  }
  return showKeepAliveToggle ? '' : (kaSkipped ? '已停保活' : `保活 ${curPings}/${maxPings}`);
}

export function computeHudViewModel(
  snap,
  { nowMs = Date.now(), lastSnapshotReceivedAt = 0, streaming = false, autoOn = true, version = '', keepAliveSkipped = null } = {},
) {
  if (!snap || !snap.hasData) return buildEmptyViewModel(snap, { streaming, version });

  const profile = snap.profile || {};
  const cap = Number(snap.contextCapTokens) || 512_000;
  const total = Number(snap.totalContextTokens) || 0;
  const ratio = cap > 0 ? total / cap : 0;
  const pct = Math.min(999, Math.round(ratio * 100));
  const modRatio = Number(snap.autoCompactContextRatio) || 0.40;
  const heavyRatio = Number(snap.heavyCompactContextRatio) || 0.70;
  const modPct = Math.round(modRatio * 100);
  const heavyPct = Math.round(heavyRatio * 100);
  const notchPct = Math.max(5, Math.min(95, modPct));
  const minKeepWarm = Number(snap.minKeepWarmTokens) || 30_000;
  const maxPings = Number(snap.maxKeepWarmPings) || 2;
  const curPings = Number(snap.consecutiveKeepAlivePings) || 0;

  const expirySec = Number(profile.expirySec) || 1560;
  const warnAtSec = Number(profile.warnAtSec) || Math.round(expirySec * 0.65);
  const actionAtSec = Number(profile.actionAtSec) || Math.round(expirySec * 0.78);
  const compactModSec = Number(profile.compactIdleModerateSec) || 600;
  const compactHeavySec = Number(profile.compactIdleHeavySec) || 300;
  const expiryMin = Math.round(expirySec / 60);
  const actionMin = Math.round(actionAtSec / 60);
  const modMin = Math.round(compactModSec / 60);
  const heavyMin = Math.round(compactHeavySec / 60);
  const idleCompactEnabled = snap.idleAutoCompactEnabled !== false;
  const isPostCompact = Boolean(snap.isPostCompactEstimate);

  const driftSec = lastSnapshotReceivedAt > 0 ? Math.max(0, (nowMs - lastSnapshotReceivedAt) / 1000) : 0;
  const idleSec = snap.lastPlannerAtMs ? Math.max(0, (nowMs - snap.lastPlannerAtMs) / 1000) : (Number(snap.idleSec || 0) + driftSec);
  const remainingSec = Math.max(0, expirySec - idleSec);
  const isExpired = !streaming && !isPostCompact && idleSec >= expirySec;
  const tier = ratio >= heavyRatio ? 'heavy' : (ratio >= modRatio ? 'moderate' : 'light');
  const compactTriggerSec = tier === 'heavy' ? compactHeavySec : compactModSec;
  const kaSkipped = keepAliveSkipped === null ? resolveEffectiveKeepAliveSkipped(snap, null, nowMs) : Boolean(keepAliveSkipped);
  const showKeepAliveToggle = Boolean(
    tier === 'light' && !isExpired && !isPostCompact && !streaming && autoOn && total >= minKeepWarm && (curPings < maxPings || kaSkipped),
  );

  const display = resolveCacheDisplay({ streaming, isPostCompact, isExpired, idleSec, remainingSec, actionAtSec, warnAtSec, expirySec, expiryMin });
  const nextAct = resolveNextAction({ autoOn, streaming, isExpired, isPostCompact, idleCompactEnabled, tier, compactTriggerSec, idleSec, total, minKeepWarm, kaSkipped, curPings, maxPings, actionAtSec });
  const regimeTag = resolveRegimeTag({ isPostCompact, isExpired, tier, streaming, autoOn, idleCompactEnabled, compactTriggerSec, idleSec, heavyPct, notchPct, heavyMin, modMin, showKeepAliveToggle, kaSkipped, curPings, maxPings });
  const hitPct = !isPostCompact && snap.rollingCacheHitRate != null ? `命中 ${Math.round(snap.rollingCacheHitRate * 100)}%` : '';

  let hoverFootText = `点击倒计时或右侧战报展开 7 天统计 · v${version}`;
  if (isPostCompact) hoverFootText = '占用根据固定基础值和摘要估算，下一轮生成后按实际输入刷新。';
  else if (isExpired && tier !== 'light') hoverFootText = '⚠️ 重上下文缓存已失效！换话题建议新开对话，继续原任务建议先点 /compact。';
  else if (isExpired) hoverFootText = '缓存已失效，下次发消息将重新加载上下文；如切换话题建议新开对话。';

  return {
    hasData: true,
    cap, total, ratio, pct, modPct, heavyPct, notchPct,
    minKeepWarm, curPings, maxPings, idleCompactEnabled,
    expirySec, warnAtSec, actionAtSec, compactTriggerSec,
    expiryMin, actionMin, modMin, heavyMin,
    idleSec, remainingSec, isExpired, tier,
    ...display,
    ...nextAct,
    ctxLabel: isPostCompact ? `CTX ~${pct}%` : `CTX ${pct}%`,
    fillPct: Math.min(100, Math.round(ratio * 100)),
    fillTier: ratio >= heavyRatio ? 'danger' : (ratio >= modRatio ? 'warn' : ''),
    infoText: [hitPct, regimeTag].filter(Boolean).join(' · '),
    keepAliveSkipped: kaSkipped,
    showKeepAliveToggle,
    keepAliveLabel: kaSkipped ? '已停保活' : `保活 ${curPings}/${maxPings}`,
    suggestCompact: isExpired && tier !== 'light' && !isPostCompact,
    hoverFootText,
  };
}
