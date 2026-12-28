// Pure declarative hovercard specs and HUD status text formatters.

function buildMainStatusTipSpec(snap, vm) {
  if (!snap || !vm.hasData) {
    const syncing = Boolean(snap?.isSyncing);
    const streaming = vm?.state === 'streaming';
    return {
      title: `Context Guard v${HUD_VERSION}`,
      pill: streaming ? '生成中' : (syncing ? '同步中' : '待命'),
      rows: [{ k: '状态', v: streaming ? '首轮生成中，结束后刷新上下文' : (syncing ? '正在读取当前会话上下文…' : '等待会话产生首次模型调用') }],
    };
  }
  const profile = snap.profile || {};
  const cal = profile.calibration || null;
  const st = snap.statsSummary || null;
  const isPostCompact = Boolean(snap.isPostCompactEstimate);
  const rows = [
    { k: '缓存状态', v: vm.cacheStatusText, tone: vm.cacheStatusTone },
    { k: '下一步自动', v: vm.nextActionText, tone: vm.nextActionTone },
    { k: isPostCompact ? '压后估算' : '当前上下文', v: `${isPostCompact ? '约 ' : ''}${formatK(vm.total)} / ${formatK(vm.cap)} (${(vm.ratio * 100).toFixed(1)}%)`, tone: vm.fillTier || 'ok' },
  ];
  if (isPostCompact) {
    const cacheRead = snap.checkpointUsage?.cacheReadTokens;
    rows.push({ k: '压缩调用缓存读', v: cacheRead == null ? '未知' : formatK(cacheRead) });
  }

  const turnInv = Number(snap.turnInvocations) || 0;
  const turnNet = Number(snap.turnWorkNetTokens) || 0;
  const turnBudget = Number(snap.turnNetTokenBudget) || 400_000;
  if (turnInv > 0 && turnNet > 0) {
    rows.push({
      k: '本轮净耗',
      v: `${formatK(turnNet)} / ${formatK(turnBudget)}（${turnInv} 步 · 缓存读 ${formatK(snap.turnCacheReadTokens || 0)}）`,
      tone: turnNet >= turnBudget * 0.75 ? 'warn' : '',
    });
  }

  rows.push(
    {
      k: '失效时间线',
      v: cal?.isCalibrated
        ? `${vm.expiryMin}m（默认 ${Math.round((cal.defaultExpirySec || vm.expirySec) / 60)}m · 提前失效 ${cal.earlyEvictionCount || 0} 次）`
        : `${vm.expiryMin}m（默认档）`,
      tone: cal?.isCalibrated ? 'warn' : '',
    },
    { k: '自动压缩', v: `≥${vm.heavyPct}% 闲 ${vm.heavyMin}m ｜ ${vm.modPct}~${vm.heavyPct}% 闲 ${vm.modMin}m` },
  );

  if (st) {
    const hitTxt = st.overallCacheHitRate != null ? `命中 ${Math.round(st.overallCacheHitRate * 100)}%` : '';
    const savedTok = Number(st.verifiedTotalSavedTokens ?? st.estimatedSavedRefillTokens) || 0;
    rows.push({
      k: `近 ${st.windowDays || 7} 天战绩`,
      v: [`压缩 ${st.autoCompactTotal + (st.manualAndFocusCompactTotal || 0)}`, `保活 ${st.keepAliveTotal || 0}`, hitTxt, `实省 ${formatK(savedTok)}`].filter(Boolean).join(' · '),
      tone: 'ok',
    });
  }

  return {
    title: profile.label || snap.model || 'Context Guard',
    pill: cal?.isCalibrated ? '实测校准' : '默认档',
    pillTone: cal?.isCalibrated ? 'warn' : 'ok',
    rows,
    foot: vm.hoverFootText,
  };
}

function buildCalTagTipSpec(snap) {
  const profile = snap?.profile || {};
  const cal = profile.calibration;
  if (!cal?.isCalibrated) return null;
  const rows = [
    { k: '当前模型', v: profile.label || snap?.model || 'Unknown' },
    { k: '失效线变化', v: `${Math.round((cal.defaultExpirySec || 1560) / 60)}m → ${Math.round((Number(profile.expirySec) || 1500) / 60)}m`, tone: 'warn' },
    { k: '提前失效样本', v: `${cal.earlyEvictionCount || 0} 次`, tone: 'warn' },
  ];
  if (cal.longestWarmHitSec > 0) rows.push({ k: '实测最长命中', v: formatMMSS(cal.longestWarmHitSec), tone: 'ok' });
  return {
    title: '失效时间实测校准', pill: '自适应', pillTone: 'warn', rows,
    foot: '倒计时归零前发生缓存失效时自动缩短；连续 3 次在上限附近命中将自动缓步放宽。',
  };
}

function formatBackgroundStatus(item) {
  const states = {
    ready: item.needsCompact ? '待压缩' : '待保活', cooldown: '冷却中', monitor: '监测中',
    running: '执行中', skipped: '已跳过', failed: '执行失败', unknown: '待核实', verified: '已验证',
  };
  return states[item.nativeState] || '监测中';
}

function buildBgBadgeTipSpec(bg) {
  if (!bg?.monitoredCount) return null;
  const rows = (bg.items || []).slice(0, 5).map((it) => {
    const tag = formatBackgroundStatus(it);
    return { k: it.title.slice(0, 18), v: `${it.contextPct}% · 倒计时 ${formatMMSS(it.remainingSec)} · ${tag}`, tone: it.needsCompact ? 'warn' : 'ok' };
  });
  return {
    title: '多会话后台守护',
    pill: bg.needsCompactCount > 0 ? `${bg.needsCompactCount} 待压缩` : `${bg.monitoredCount} 守护中`,
    pillTone: bg.needsCompactCount > 0 ? 'warn' : 'ok',
    rows,
    foot: '点击展开后台会话与执行状态。',
  };
}

function formatCompactSkipReason(reason) {
  if (reason === 'draft-not-empty') return '输入框有草稿，请先清空';
  if (reason === 'streaming') return '正在生成中，请稍候';
  if (reason === 'interaction-pending') return '等待确认/问答，暂不压缩';
  if (reason === 'queued-streaming') return '正在生成中，已进入排队';
  if (reason === 'queued-not-sent') return '已进入排队，请点 → 立即发送';
  if (reason === 'session-changed') return '会话已切换，已取消';
  return '未找到输入框';
}

function formatBgBadgeText(bg) {
  if (bg.needsCompactCount > 0) return `后台 ${bg.needsCompactCount} 待压缩`;
  return bg.keptAliveCount > 0 ? `后台 ${bg.monitoredCount} 保活中` : `后台 ${bg.monitoredCount} 守护中`;
}

function formatEarlyEvictionToast(notice) {
  const adj = notice.adjusted
    ? `已调短 ${notice.profileLabel} 倒计时 → ${formatMMSS(notice.newExpirySec)}（触发 ${formatMMSS(notice.newActionAtSec)}）`
    : `已记录样本（当前倒计时 ${formatMMSS(notice.newExpirySec)}）`;
  return `⏱️ 缓存提前失效 (${formatMMSS(notice.gapSec)} < ${formatMMSS(notice.oldExpirySec)}) · ${adj}`;
}

function buildToastTipSpec(snap) {
  const n = snap?.earlyEvictionNotice;
  if (!n) return null;
  return {
    title: '缓存提前失效自动校准', pill: '非阻断', pillTone: 'warn',
    rows: [
      { k: '触发模型', v: n.model || n.profileLabel || '' },
      { k: '失效间隔', v: `${formatMMSS(n.gapSec)}（命中 ${Math.round((n.cacheHitRate || 0) * 100)}%）`, tone: 'warn' },
      { k: '失效线调整', v: `${formatMMSS(n.oldExpirySec)} → ${formatMMSS(n.newExpirySec)}` },
      { k: '保活触发线', v: `${formatMMSS(n.oldActionAtSec)} → ${formatMMSS(n.newActionAtSec)}` },
    ],
    foot: '已记录样本并自动更新配置，不打断当前任务。',
  };
}

function buildAutoBtnTipSpec(snap, autoMode = 'on', hasCid = true) {
  const prof = snap?.profile || {};
  const heavyMin = Math.round((Number(prof.compactIdleHeavySec) || 300) / 60);
  const modMin = Math.round((Number(prof.compactIdleModerateSec) || 600) / 60);
  const modPct = Math.round((Number(snap?.autoCompactContextRatio) || 0.40) * 100);
  const heavyPct = Math.round((Number(snap?.heavyCompactContextRatio) || 0.70) * 100);
  const autoOn = autoMode !== 'off';
  const bgOn = autoMode === 'bg';
  const pill = !autoOn ? '已暂停' : (bgOn ? '前台 + 后台保活' : '仅前台保活');
  return {
    title: '无人值守自动守护（三档 · 按会话独立）', pill, pillTone: autoOn ? 'ok' : 'warn',
    rows: [
      { k: '生效范围', v: hasCid ? '仅本会话独立生效（不受其他会话影响）' : '新会话默认继承此档位' },
      { k: `≥${heavyPct}% 重上下文`, v: `空闲 ${heavyMin}m 自动裸 /compact`, tone: 'danger' },
      { k: `${modPct}~${heavyPct}% 中上下文`, v: `空闲 ${modMin}m 自动裸 /compact`, tone: 'warn' },
      { k: `<${modPct}% 轻上下文`, v: `临近失效保活最多 ${Number(snap?.maxKeepWarmPings) || 2} 次`, tone: 'ok' },
      { k: '本会话后台保活', v: bgOn ? '已开启（零切屏原生保活）' : '已关闭（仅前台保活）', tone: bgOn ? 'cold' : '' },
    ],
    foot: '点击切换：AUTO ON → AUTOB ON → AUTO OFF；新会话继承上次选择，已设会话互不干扰。',
  };
}

function buildStatsBtnTipSpec(snap) {
  const st = snap?.statsSummary;
  const savedTok = Number(st?.verifiedTotalSavedTokens ?? st?.estimatedSavedRefillTokens) || 0;
  const cmpRed = Number(st?.verifiedCompactReducedTokens) || 0;
  const kaSaved = Number(st?.verifiedKeepAliveSavedTokens) || 0;
  return {
    title: `近 ${st?.windowDays || 7} 天实测缓存战报`,
    pill: savedTok > 0 ? `实省 ${formatK(savedTok)}` : '点击展开',
    pillTone: 'ok',
    rows: [
      { k: '压缩实测减负', v: `${formatK(cmpRed)}（压后下轮实测差值）`, tone: cmpRed > 0 ? 'ok' : '' },
      { k: '保活续命净省', v: `${formatK(kaSaved)}（回归热读扣支出）`, tone: kaSaved > 0 ? 'ok' : '' },
    ],
    foot: '点击展开详细统计与模型失效线校准管理。',
  };
}

function buildKeepAliveBtnTipSpec(vm) {
  if (!vm?.showKeepAliveToggle) return null;
  if (vm.keepAliveSkipped) {
    return {
      title: '本轮已停止自动保活', pill: '不再续费', pillTone: 'warn',
      rows: [
        { k: '生效范围', v: '当前空闲周期（前后台同步停用）', tone: 'warn' },
        { k: '自动恢复', v: '此会话发送新消息后自动恢复' },
        { k: '自动压缩', v: `不受影响（≥${vm.modPct || 40}% 照常自动 /compact）`, tone: 'ok' },
      ],
      foot: '点击此胶囊可立即恢复本轮保活。',
    };
  }
  return {
    title: `轻上下文自动保活 (<${vm.modPct || 40}%)`, pill: `${vm.curPings}/${vm.maxPings} 次`, pillTone: 'ok',
    rows: [
      { k: '当前计划', v: vm.nextActionText || '临近失效自动保活', tone: vm.nextActionTone || 'ok' },
      { k: '点击效果', v: '本轮空闲不再续费（任务已做完时适用）' },
      { k: '自动恢复', v: '发新消息自动恢复，不影响 ≥40% 自动压缩' },
    ],
    foot: '点击停止本轮保活（前后台立即同步）。',
  };
}

function buildCompactBtnTipSpec() {
  return {
    title: '快速上下文瘦身', pill: '压完即停', pillTone: 'ok',
    rows: [{ k: '左键点击', v: '发送原生裸 /compact' }, { k: '右键 / ▾', v: '展开聚焦压缩模板与自定义' }],
  };
}

function buildCompactCaretTipSpec() {
  return { title: '聚焦压缩菜单', rows: [{ k: '包含', v: '裸压缩 / 任务聚焦 / 架构聚焦 / 自定义' }] };
}
