// Pure HUD ViewModel projection decomposed into cache-state, next-action, and regime helpers.
import { L } from './i18n.js';
import { formatMMSS, formatK, resolveEffectiveKeepAliveSkipped, resolveSessionHitMetric } from './state.js';

function buildEmptyViewModel(snap, { streaming, version, lang = 'zh' }) {
  const syncing = Boolean(snap?.isSyncing);
  const firstTurn = Boolean(streaming && snap?.conversationId);
  return {
    hasData: false,
    state: firstTurn ? 'streaming' : 'ok',
    ctxLabel: syncing ? 'CTX --%' : 'CTX 0%',
    fillPct: 0,
    fillTier: '',
    notchPct: 40,
    ttlText: firstTurn ? L(lang, '● 生成中', '● Running') : (syncing ? L(lang, '同步中…', 'Syncing…') : L(lang, '缓存待命', 'Cache ready')),
    infoText: '',
    suggestCompact: false,
    isExpired: false,
    tier: 'light',
    keepAliveSkipped: false,
    showKeepAliveToggle: false,
    keepAliveLabel: '',
    cacheStatusText: firstTurn ? L(lang, '生成中（本轮结束后开始倒计时）', 'Running (timer starts after turn)') : (syncing ? L(lang, '正在读取当前会话上下文', 'Reading session context') : L(lang, '等待首次对话', 'Waiting for first turn')),
    cacheStatusTone: '',
    nextActionText: firstTurn ? L(lang, '本轮结束后开始计时', 'Timer starts after turn') : (syncing ? L(lang, '同步完成后恢复自动守护', 'Auto-guard resumes after sync') : L(lang, '产生首轮对话后开始守护', 'Guard activates on first turn')),
    nextActionTone: '',
    hoverFootText: `Context Guard v${version}`,
  };
}

function resolveCacheDisplay({ streaming, isPostCompact, isExpired, idleSec, remainingSec, actionAtSec, warnAtSec, expirySec, expiryMin, lang }) {
  if (streaming) {
    return { state: 'streaming', ttlText: L(lang, '● 生成中', '● Running'), cacheStatusText: L(lang, '生成中（本轮结束后重新倒计时）', 'Running (timer resets after turn)'), cacheStatusTone: '' };
  }
  if (isPostCompact) {
    return { state: 'ok', ttlText: L(lang, '待续聊', 'Compacted'), cacheStatusText: L(lang, '等待下一轮生成', 'Waiting for next turn'), cacheStatusTone: '' };
  }
  if (isExpired) {
    return { state: 'cold', ttlText: L(lang, `❄ 已失效 · 空闲 ${formatMMSS(idleSec)}`, `❄ Cold · idle ${formatMMSS(idleSec)}`), cacheStatusText: L(lang, `已失效（空闲 ${formatMMSS(idleSec)}，超出 ${expiryMin}m）`, `Expired (idle ${formatMMSS(idleSec)}, > ${expiryMin}m)`), cacheStatusTone: 'cold' };
  }
  if (idleSec >= actionAtSec || remainingSec <= Math.max(45, expirySec * 0.15)) {
    return { state: 'danger', ttlText: L(lang, `🔥 即将失效 ${formatMMSS(remainingSec)}`, `🔥 Expiring ${formatMMSS(remainingSec)}`), cacheStatusText: L(lang, `即将失效（剩余 ${formatMMSS(remainingSec)}）`, `Expiring soon (${formatMMSS(remainingSec)} left)`), cacheStatusTone: 'danger' };
  }
  if (idleSec >= warnAtSec) {
    return { state: 'warn', ttlText: L(lang, `⏳ 即将失效 ${formatMMSS(remainingSec)}`, `⏳ Expiring ${formatMMSS(remainingSec)}`), cacheStatusText: L(lang, `即将失效（剩余 ${formatMMSS(remainingSec)}）`, `Expiring soon (${formatMMSS(remainingSec)} left)`), cacheStatusTone: 'warn' };
  }
  return { state: 'ok', ttlText: L(lang, `⚡ 失效倒计时 ${formatMMSS(remainingSec)}`, `⚡ TTL ${formatMMSS(remainingSec)}`), cacheStatusText: L(lang, `失效倒计时中（剩余 ${formatMMSS(remainingSec)}）`, `Cache warm (${formatMMSS(remainingSec)} left)`), cacheStatusTone: 'ok' };
}

function resolveNextAction({ autoOn, streaming, isExpired, isPostCompact, idleCompactEnabled, tier, compactTriggerSec, idleSec, total, minKeepWarm, kaSkipped, curPings, maxPings, actionAtSec, lang }) {
  if (!autoOn) return { nextActionText: L(lang, '已暂停自动守护（点击 AUTO 开启）', 'Auto-guard paused (click AUTO)'), nextActionTone: 'warn' };
  if (streaming) return { nextActionText: L(lang, '本轮结束后开始计时', 'Timer starts after turn'), nextActionTone: '' };
  if (isExpired) return { nextActionText: L(lang, '已停用自动触发（避免冷重灌）', 'Auto-actions off (avoid cold refill)'), nextActionTone: 'cold' };
  if (isPostCompact) return { nextActionText: L(lang, '已压缩就绪，等待新对话', 'Compacted & ready'), nextActionTone: 'ok' };
  if (idleCompactEnabled && tier !== 'light') {
    const leftCmp = Math.max(0, Math.ceil(compactTriggerSec - idleSec));
    return leftCmp > 0
      ? { nextActionText: L(lang, `${formatMMSS(leftCmp)} 后自动裸 /compact`, `Auto /compact in ${formatMMSS(leftCmp)}`), nextActionTone: 'warn' }
      : { nextActionText: L(lang, '条件已满，即将自动 /compact', 'Ready for auto /compact'), nextActionTone: 'danger' };
  }
  if (total < minKeepWarm) return { nextActionText: L(lang, `上下文 < ${formatK(minKeepWarm)}，无需保活`, `Context < ${formatK(minKeepWarm)}, no ping needed`), nextActionTone: '' };
  if (kaSkipped) return { nextActionText: L(lang, '本轮已停保活（发新消息自动恢复）', 'Keep-alive skipped this cycle'), nextActionTone: 'warn' };
  if (curPings >= maxPings) return { nextActionText: L(lang, `已达保活上限 ${curPings}/${maxPings}，不再自动触发`, `Keep-alive cap reached (${curPings}/${maxPings})`), nextActionTone: '' };
  const leftPing = Math.max(0, Math.ceil(actionAtSec - idleSec));
  return {
    nextActionText: leftPing > 0 ? L(lang, `${formatMMSS(leftPing)} 后自动保活 (${curPings + 1}/${maxPings})`, `Keep-alive in ${formatMMSS(leftPing)} (${curPings + 1}/${maxPings})`) : L(lang, `即将自动保活 (${curPings + 1}/${maxPings})`, `Keep-alive imminent (${curPings + 1}/${maxPings})`),
    nextActionTone: 'ok',
  };
}

function resolveRegimeTag({ isPostCompact, isExpired, tier, streaming, autoOn, idleCompactEnabled, compactTriggerSec, idleSec, heavyPct, notchPct, heavyMin, modMin, showKeepAliveToggle, kaSkipped, curPings, maxPings, lang }) {
  if (isPostCompact) return L(lang, '已压缩 · 估算', 'Compacted · est.');
  if (isExpired) return curPings > 0 ? L(lang, `已保活 ${curPings}/${maxPings}`, `Pinged ${curPings}/${maxPings}`) : '';
  if (tier !== 'light') {
    const left = Math.max(0, Math.ceil(compactTriggerSec - idleSec));
    return (!streaming && autoOn && idleCompactEnabled && left > 0)
      ? L(lang, `${formatMMSS(left)} 后压缩`, `Compact in ${formatMMSS(left)}`)
      : L(lang, `≥${tier === 'heavy' ? heavyPct : notchPct}%·${tier === 'heavy' ? heavyMin : modMin}m压`, `≥${tier === 'heavy' ? heavyPct : notchPct}%·${tier === 'heavy' ? heavyMin : modMin}m cmp`);
  }
  return showKeepAliveToggle ? '' : (kaSkipped ? L(lang, '已停保活', 'KA off') : L(lang, `保活 ${curPings}/${maxPings}`, `KA ${curPings}/${maxPings}`));
}

export function computeHudViewModel(
  snap,
  { nowMs = Date.now(), lastSnapshotReceivedAt = 0, streaming = false, autoOn = true, version = '', keepAliveSkipped = null, lang = 'zh' } = {},
) {
  if (!snap || !snap.hasData) return buildEmptyViewModel(snap, { streaming, version, lang });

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

  const display = resolveCacheDisplay({ streaming, isPostCompact, isExpired, idleSec, remainingSec, actionAtSec, warnAtSec, expirySec, expiryMin, lang });
  const nextAct = resolveNextAction({ autoOn, streaming, isExpired, isPostCompact, idleCompactEnabled, tier, compactTriggerSec, idleSec, total, minKeepWarm, kaSkipped, curPings, maxPings, actionAtSec, lang });
  const regimeTag = resolveRegimeTag({ isPostCompact, isExpired, tier, streaming, autoOn, idleCompactEnabled, compactTriggerSec, idleSec, heavyPct, notchPct, heavyMin, modMin, showKeepAliveToggle, kaSkipped, curPings, maxPings, lang });
  const hit = resolveSessionHitMetric(snap);
  const hitPct = hit.pct != null ? L(lang, `命中 ${hit.pct}%`, `Hit ${hit.pct}%`) : '';

  let hoverFootText = L(lang, `点击右侧战报按钮展开 7 天全会话额度 · v${version}`, `Click the stats pill for 7-day all-session usage · v${version}`);
  if (isPostCompact) hoverFootText = L(lang, '占用根据固定基础值和摘要估算，下一轮生成后按实际输入刷新。', 'Post-compact size is estimated until the next normal generation.');
  else if (isExpired && tier !== 'light') hoverFootText = L(lang, '⚠️ 重上下文缓存已失效！换话题建议新开对话，继续原任务建议先点 /compact。', '⚠️ Heavy cache expired! Start a new chat for new topics, or run /compact first.');
  else if (isExpired) hoverFootText = L(lang, '缓存已失效，下次发消息将重新加载上下文；如切换话题建议新开对话。', 'Cache expired; next message reloads full context.');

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
    keepAliveLabel: kaSkipped ? L(lang, '已停保活', 'KA off') : L(lang, `保活 ${curPings}/${maxPings}`, `KA ${curPings}/${maxPings}`),
    suggestCompact: isExpired && tier !== 'light' && !isPostCompact,
    hoverFootText,
  };
}
