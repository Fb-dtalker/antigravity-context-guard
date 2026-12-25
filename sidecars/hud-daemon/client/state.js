// Pure single-source-of-truth ViewModel for HUD bar, hovercard, and auto-action engine.
// Valid ES module so `node:test` can unit-test directly; `main.mjs` strips `export ` on assembly.

export function formatMMSS(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n) => (n < 10 ? '0' + n : String(n));
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

export function formatK(n) {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${Math.round(num / 1_000)}k`;
  return String(Math.round(num));
}

export function buildTelemetryEvent(event, extra = {}, { liveCid = '', snap = null } = {}) {
  const cap = Number(snap?.contextCapTokens) || 0;
  const fallbackPct = cap > 0 ? Math.round(((snap?.totalContextTokens || 0) / cap) * 100) : 0;
  const row = {
    ts: new Date().toISOString(),
    event,
    conversationId: extra.conversationId ?? (liveCid || snap?.conversationId || ''),
    title: extra.title ?? '',
    model: extra.model ?? snap?.model ?? '',
    profileId: extra.profileId ?? '',
    totalContextTokens: Number(extra.totalContextTokens ?? snap?.totalContextTokens ?? 0) || 0,
    contextPct: Number(extra.contextPct ?? fallbackPct) || 0,
    tier: extra.tier ?? '',
    reason: extra.reason ?? '',
    presetId: extra.presetId ?? '',
    focused: Boolean(extra.focused),
    epochKey: extra.epochKey ?? '',
  };
  if (extra.skipEpochMs !== undefined) row.skipEpochMs = Math.max(0, Math.floor(Number(extra.skipEpochMs) || 0));
  return row;
}

export function resolveEffectiveKeepAliveSkipped(snap, override = null, nowMs = Date.now()) {
  const lastMs = Number(snap?.lastPlannerAtMs) || 0;
  if (!snap?.hasData || lastMs <= 0) return false;
  if (override && override.conversationId === snap.conversationId && nowMs < (Number(override.expiresAt) || 0)) {
    const ovMs = Number(override.skipEpochMs) || 0;
    return ovMs > 0 && lastMs <= ovMs;
  }
  const snapSkipMs = Number(snap?.keepAliveSkippedEpochMs) || 0;
  return snapSkipMs > 0 && lastMs <= snapSkipMs;
}

export function reconcileKeepAliveOverrides(overrides, snap, nowMs = Date.now()) {
  if (!overrides || overrides.size === 0) return;
  for (const [cid, ov] of overrides) {
    if (!ov || nowMs >= (Number(ov.expiresAt) || 0)) {
      overrides.delete(cid);
      continue;
    }
    if (snap?.hasData && snap.conversationId === cid) {
      const snapSkip = Number(snap.keepAliveSkippedEpochMs) || 0;
      const lastMs = Number(snap.lastPlannerAtMs) || 0;
      const ovSkip = Number(ov.skipEpochMs) || 0;
      if (snapSkip === ovSkip || (ovSkip > 0 && lastMs > ovSkip)) {
        overrides.delete(cid);
      }
    }
  }
}

export function filterBgSummaryWithOverrides(bg, overrides, nowMs = Date.now()) {
  if (!bg?.items?.length || !overrides || overrides.size === 0) return bg;
  const kept = bg.items.filter((it) => {
    const ov = overrides.get(it.conversationId);
    if (!ov || nowMs >= (Number(ov.expiresAt) || 0)) return true;
    const skipMs = Number(ov.skipEpochMs) || 0;
    const lastMs = Number(it.lastPlannerAtMs) || 0;
    if (it.tier === 'light' && !it.needsCompact && skipMs > 0 && (!lastMs || lastMs <= skipMs)) return false;
    return true;
  });
  if (kept.length === bg.items.length) return bg;
  const removed = bg.items.length - kept.length;
  return {
    ...bg,
    monitoredCount: Math.max(0, (Number(bg.monitoredCount) || 0) - removed),
    needsCompactCount: kept.filter((x) => x.needsCompact).length,
    keptAliveCount: kept.filter((x) => (x.pings || 0) > 0 || x.needsDetourKeepAlive).length,
    items: kept,
  };
}

export function resolveEffectiveSnapshot(snap, liveCid) {
  const curCid = String(liveCid || '').trim();
  if (!snap) {
    return curCid ? { hasData: false, conversationId: curCid, isSyncing: true } : null;
  }
  const snapCid = String(snap.conversationId || '').trim();
  if (curCid === snapCid) return snap;
  return {
    hasData: false,
    conversationId: curCid,
    isSyncing: Boolean(curCid),
    bgSummary: snap.bgSummary || null,
    statsSummary: snap.statsSummary || null,
    focusCompactPresets: Array.isArray(snap.focusCompactPresets) ? snap.focusCompactPresets : [],
    backgroundDetourEnabled: snap.backgroundDetourEnabled,
    globalIdleBeforeDetourSec: snap.globalIdleBeforeDetourSec,
    detourGraceSeconds: snap.detourGraceSeconds,
    detourCompactTarget: null,
  };
}

export function computeHudViewModel(
  snap,
  { nowMs = Date.now(), lastSnapshotReceivedAt = 0, streaming = false, autoOn = true, version = '', keepAliveSkipped = null } = {},
) {
  if (!snap || !snap.hasData) {
    const syncing = Boolean(snap?.isSyncing);
    const firstTurnStreaming = Boolean(streaming && snap?.conversationId);
    return {
      hasData: false,
      state: firstTurnStreaming ? 'streaming' : 'ok',
      ctxLabel: syncing ? 'CTX --%' : 'CTX 0%',
      fillPct: 0,
      fillTier: '',
      notchPct: 40,
      ttlText: firstTurnStreaming ? '● 生成中' : (syncing ? '同步中…' : '缓存待命'),
      infoText: '',
      suggestCompact: false,
      isExpired: false,
      tier: 'light',
      keepAliveSkipped: false,
      showKeepAliveToggle: false,
      keepAliveLabel: '',
      cacheStatusText: firstTurnStreaming
        ? '生成中（本轮结束后开始倒计时）'
        : (syncing ? '正在读取当前会话上下文' : '等待首次对话'),
      cacheStatusTone: '',
      nextActionText: firstTurnStreaming
        ? '本轮结束后开始计时'
        : (syncing ? '同步完成后恢复自动守护' : '产生首轮对话后开始守护'),
      nextActionTone: '',
      hoverFootText: `Context Guard v${version}`,
    };
  }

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

  const driftSec = lastSnapshotReceivedAt > 0 ? Math.max(0, (nowMs - lastSnapshotReceivedAt) / 1000) : 0;
  const idleSec = snap.lastPlannerAtMs
    ? Math.max(0, (nowMs - snap.lastPlannerAtMs) / 1000)
    : (Number(snap.idleSec || 0) + driftSec);
  const remainingSec = Math.max(0, expirySec - idleSec);
  const isExpired = !streaming && idleSec >= expirySec;
  const tier = ratio >= heavyRatio ? 'heavy' : (ratio >= modRatio ? 'moderate' : 'light');
  const compactTriggerSec = tier === 'heavy' ? compactHeavySec : compactModSec;
  const kaSkipped = keepAliveSkipped === null ? resolveEffectiveKeepAliveSkipped(snap, null, nowMs) : Boolean(keepAliveSkipped);
  const showKeepAliveToggle = Boolean(
    tier === 'light' && !isExpired && !snap.isPostCompactEstimate && !streaming &&
    autoOn && total >= minKeepWarm && (curPings < maxPings || kaSkipped),
  );
  const keepAliveLabel = kaSkipped ? '已停保活' : `保活 ${curPings}/${maxPings}`;

  let state = 'ok';
  let ttlText = `⚡ 失效倒计时 ${formatMMSS(remainingSec)}`;
  let cacheStatusText = `失效倒计时中（剩余 ${formatMMSS(remainingSec)}）`;
  let cacheStatusTone = 'ok';

  if (streaming) {
    state = 'streaming';
    ttlText = '● 生成中';
    cacheStatusText = '生成中（本轮结束后重新倒计时）';
    cacheStatusTone = '';
  } else if (isExpired) {
    state = 'cold';
    ttlText = `❄ 已失效 · 空闲 ${formatMMSS(idleSec)}`;
    cacheStatusText = `已失效（空闲 ${formatMMSS(idleSec)}，超出 ${expiryMin}m）`;
    cacheStatusTone = 'cold';
  } else if (idleSec >= actionAtSec || remainingSec <= Math.max(45, expirySec * 0.15)) {
    state = 'danger';
    ttlText = `🔥 即将失效 ${formatMMSS(remainingSec)}`;
    cacheStatusText = `即将失效（剩余 ${formatMMSS(remainingSec)}）`;
    cacheStatusTone = 'danger';
  } else if (idleSec >= warnAtSec) {
    state = 'warn';
    ttlText = `⏳ 即将失效 ${formatMMSS(remainingSec)}`;
    cacheStatusText = `即将失效（剩余 ${formatMMSS(remainingSec)}）`;
    cacheStatusTone = 'warn';
  }

  let nextActionText = '';
  let nextActionTone = '';
  if (!autoOn) {
    nextActionText = '已暂停自动守护（点击 AUTO 开启）';
    nextActionTone = 'warn';
  } else if (streaming) {
    nextActionText = '本轮结束后开始计时';
  } else if (isExpired) {
    nextActionText = '已停用自动触发（避免冷重灌）';
    nextActionTone = 'cold';
  } else if (snap.isPostCompactEstimate) {
    nextActionText = '已压缩就绪，等待新对话';
    nextActionTone = 'ok';
  } else if (idleCompactEnabled && tier !== 'light') {
    const leftCmp = Math.max(0, Math.ceil(compactTriggerSec - idleSec));
    nextActionText = leftCmp > 0 ? `${formatMMSS(leftCmp)} 后自动裸 /compact` : '条件已满，即将自动 /compact';
    nextActionTone = leftCmp > 0 ? 'warn' : 'danger';
  } else if (total < minKeepWarm) {
    nextActionText = `上下文 < ${formatK(minKeepWarm)}，无需保活`;
  } else if (kaSkipped) {
    nextActionText = '本轮已停保活（发新消息自动恢复）';
    nextActionTone = 'warn';
  } else if (curPings >= maxPings) {
    nextActionText = `已达保活上限 ${curPings}/${maxPings}，不再自动触发`;
  } else {
    const leftPing = Math.max(0, Math.ceil(actionAtSec - idleSec));
    nextActionText = leftPing > 0
      ? `${formatMMSS(leftPing)} 后自动保活 (${curPings + 1}/${maxPings})`
      : `即将自动保活 (${curPings + 1}/${maxPings})`;
    nextActionTone = 'ok';
  }

  const hitPct = snap.rollingCacheHitRate !== null && snap.rollingCacheHitRate !== undefined
    ? `命中 ${Math.round(snap.rollingCacheHitRate * 100)}%`
    : '';
  let regimeTag = showKeepAliveToggle ? '' : (kaSkipped ? '已停保活' : `保活 ${curPings}/${maxPings}`);
  if (snap.isPostCompactEstimate) {
    regimeTag = '已压缩';
  } else if (isExpired) {
    regimeTag = curPings > 0 ? `已保活 ${curPings}/${maxPings}` : '';
  } else if (tier !== 'light') {
    const leftToCompact = Math.max(0, Math.ceil(compactTriggerSec - idleSec));
    regimeTag = (!streaming && autoOn && idleCompactEnabled && leftToCompact > 0)
      ? `${formatMMSS(leftToCompact)} 后压缩`
      : `≥${tier === 'heavy' ? heavyPct : notchPct}%·${tier === 'heavy' ? heavyMin : modMin}m压`;
  }

  let hoverFootText = `点击倒计时或右侧战报展开 7 天统计 · v${version}`;
  if (snap.isPostCompactEstimate) {
    hoverFootText = '刚完成 /compact，精确上下文体积将在下轮刷新。';
  } else if (isExpired && tier !== 'light') {
    hoverFootText = '⚠️ 重上下文缓存已失效！换话题建议新开对话，继续原任务建议先点 /compact。';
  } else if (isExpired) {
    hoverFootText = '缓存已失效，下次发消息将重新加载上下文；如切换话题建议新开对话。';
  }

  return {
    hasData: true,
    cap, total, ratio, pct, modPct, heavyPct, notchPct,
    minKeepWarm, curPings, maxPings, idleCompactEnabled,
    expirySec, warnAtSec, actionAtSec, compactTriggerSec,
    expiryMin, actionMin, modMin, heavyMin,
    idleSec, remainingSec, isExpired, tier, state,
    ctxLabel: snap.isPostCompactEstimate ? `CTX ~${pct}%` : `CTX ${pct}%`,
    fillPct: Math.min(100, Math.round(ratio * 100)),
    fillTier: ratio >= heavyRatio ? 'danger' : (ratio >= modRatio ? 'warn' : ''),
    ttlText,
    infoText: [hitPct, regimeTag].filter(Boolean).join(' · '),
    keepAliveSkipped: kaSkipped,
    showKeepAliveToggle,
    keepAliveLabel,
    suggestCompact: isExpired && tier !== 'light' && !snap.isPostCompactEstimate,
    cacheStatusText, cacheStatusTone,
    nextActionText, nextActionTone,
    hoverFootText,
  };
}
