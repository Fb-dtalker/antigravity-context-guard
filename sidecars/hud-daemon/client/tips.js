// Pure declarative hovercard specs and localized HUD status text formatters.

function buildMainStatusTipSpec(snap, vm, lang = 'zh') {
  if (!snap || !vm.hasData) {
    const syncing = Boolean(snap?.isSyncing);
    const streaming = vm?.state === 'streaming';
    return {
      title: `Context Guard v${HUD_VERSION}`,
      pill: streaming ? L(lang, '生成中', 'Running') : (syncing ? L(lang, '同步中', 'Syncing') : L(lang, '待命', 'Ready')),
      rows: [{
        k: L(lang, '状态', 'Status'),
        v: streaming
          ? L(lang, '首轮生成中，结束后刷新上下文', 'First turn running; updates when done')
          : (syncing ? L(lang, '正在读取当前会话上下文…', 'Reading conversation context…') : L(lang, '等待会话产生首次模型调用', 'Waiting for first model call')),
      }],
    };
  }
  const profile = snap.profile || {};
  const cal = profile.calibration || null;
  const st = snap.statsSummary || null;
  const isPostCompact = Boolean(snap.isPostCompactEstimate);
  const rows = [
    { k: L(lang, '缓存状态', 'Cache'), v: vm.cacheStatusText, tone: vm.cacheStatusTone },
    { k: L(lang, '下一步自动', 'Next auto'), v: vm.nextActionText, tone: vm.nextActionTone },
    {
      k: isPostCompact ? L(lang, '压后估算', 'Est. context') : L(lang, '当前上下文', 'Context'),
      v: `${isPostCompact ? L(lang, '约 ', '~') : ''}${formatK(vm.total)} / ${formatK(vm.cap)} (${(vm.ratio * 100).toFixed(1)}%)`,
      tone: vm.fillTier || 'ok',
    },
  ];
  const hit = resolveSessionHitMetric(snap);
  if (isPostCompact) {
    const cacheRead = snap.checkpointUsage?.cacheReadTokens;
    rows.push({ k: L(lang, '压缩调用缓存读', 'Compact cache read'), v: cacheRead == null ? L(lang, '未知', 'Unknown') : formatK(cacheRead) });
  } else if (hit.pct != null) {
    const readNote = hit.cacheReadTokens > 0 ? L(lang, `（缓存读 ${formatK(hit.cacheReadTokens)}）`, ` (CR ${formatK(hit.cacheReadTokens)})`) : '';
    rows.push({
      k: hit.turns > 0 ? L(lang, `近 ${hit.turns} 回合命中`, `Last ${hit.turns}t hit`) : L(lang, '近 5 回合命中', 'Last 5t hit'),
      v: `${hit.pct}%${readNote}`,
      tone: hit.pct >= 80 ? 'ok' : 'warn',
    });
  }

  const turnInv = Number(snap.turnInvocations) || 0;
  const turnNet = Number(snap.turnWorkNetTokens) || 0;
  if (turnInv > 0 && turnNet > 0) {
    rows.push({
      k: L(lang, '本轮新增', 'Turn new'),
      v: L(lang, `${formatK(turnNet)}（${turnInv} 步 · 命中 ${formatK(snap.turnCacheReadTokens || 0)}）`, `${formatK(turnNet)} (${turnInv} steps · Hit ${formatK(snap.turnCacheReadTokens || 0)})`),
    });
  }

  rows.push(
    {
      k: L(lang, '缓存有效期', 'Cache expiry'),
      v: cal?.isCalibrated
        ? L(lang, `${vm.expiryMin}m（默认 ${Math.round((cal.defaultExpirySec || vm.expirySec) / 60)}m · 提前失效 ${cal.earlyEvictionCount || 0} 次）`, `${vm.expiryMin}m (def ${Math.round((cal.defaultExpirySec || vm.expirySec) / 60)}m · ${cal.earlyEvictionCount || 0} evict)`)
        : L(lang, `${vm.expiryMin}m（默认）`, `${vm.expiryMin}m (default)`),
      tone: cal?.isCalibrated ? 'warn' : '',
    },
    { k: L(lang, '自动压缩', 'Auto compact'), v: L(lang, `≥${vm.heavyPct}% 闲 ${vm.heavyMin}m ｜ ${vm.modPct}~${vm.heavyPct}% 闲 ${vm.modMin}m`, `≥${vm.heavyPct}% @ ${vm.heavyMin}m | ${vm.modPct}-${vm.heavyPct}% @ ${vm.modMin}m`) },
  );

  if (st) {
    const savedTok = Number(st.verifiedTotalSavedTokens ?? st.estimatedSavedRefillTokens) || 0;
    rows.push({
      k: L(lang, `近 ${st.windowDays || 7} 天累计`, `${st.windowDays || 7}d total`),
      v: [
        L(lang, `压缩 ${st.autoCompactTotal + (st.manualAndFocusCompactTotal || 0)}`, `Cmp ${st.autoCompactTotal + (st.manualAndFocusCompactTotal || 0)}`),
        L(lang, `保活 ${st.keepAliveTotal || 0}`, `KA ${st.keepAliveTotal || 0}`),
        L(lang, `已省 ${formatK(savedTok)}`, `Saved ${formatK(savedTok)}`),
      ].join(' · '),
      tone: 'ok',
    });
  }

  return {
    title: profile.label || snap.model || 'Context Guard',
    pill: cal?.isCalibrated ? L(lang, '实测校准', 'Calibrated') : L(lang, '默认档', 'Default'),
    pillTone: cal?.isCalibrated ? 'warn' : 'ok',
    rows,
    foot: vm.hoverFootText,
  };
}

function buildCalTagTipSpec(snap, lang = 'zh') {
  const profile = snap?.profile || {};
  const cal = profile.calibration;
  if (!cal?.isCalibrated) return null;
  const rows = [
    { k: L(lang, '当前模型', 'Model'), v: profile.label || snap?.model || 'Unknown' },
    { k: L(lang, '失效线变化', 'TTL shift'), v: `${Math.round((cal.defaultExpirySec || 1560) / 60)}m → ${Math.round((Number(profile.expirySec) || 1500) / 60)}m`, tone: 'warn' },
    { k: L(lang, '提前失效样本', 'Early misses'), v: L(lang, `${cal.earlyEvictionCount || 0} 次`, `${cal.earlyEvictionCount || 0}`), tone: 'warn' },
  ];
  if (cal.longestWarmHitSec > 0) rows.push({ k: L(lang, '实测最长命中', 'Longest warm'), v: formatMMSS(cal.longestWarmHitSec), tone: 'ok' });
  return {
    title: L(lang, '失效时间实测校准', 'Adaptive TTL'), pill: L(lang, '自适应', 'Auto'), pillTone: 'warn', rows,
    foot: L(lang, '倒计时归零前发生缓存失效时自动缩短；连续 3 次在上限附近命中将自动缓步放宽。', 'Tightens after confirmed early misses; relaxes after 3 warm hits near cap.'),
  };
}

function formatBackgroundStatus(item, lang = 'zh') {
  const zh = { ready: item.needsCompact ? '待压缩' : '待保活', cooldown: '冷却中', monitor: '监测中', running: '执行中', skipped: '已跳过', failed: '执行失败', unknown: '待核实', verified: '已验证' };
  const en = { ready: item.needsCompact ? 'Compact due' : 'Ping due', cooldown: 'Cooldown', monitor: 'Watching', running: 'Running', skipped: 'Skipped', failed: 'Failed', unknown: 'Unverified', verified: 'Verified' };
  return (lang === 'en' ? en : zh)[item.nativeState] || L(lang, '监测中', 'Watching');
}

function buildBgBadgeTipSpec(bg, lang = 'zh') {
  if (!bg?.monitoredCount) return null;
  const rows = (bg.items || []).slice(0, 5).map((it) => ({
    k: it.title.slice(0, 18),
    v: L(lang, `${it.contextPct}% · 倒计时 ${formatMMSS(it.remainingSec)} · ${formatBackgroundStatus(it, lang)}`, `${it.contextPct}% · TTL ${formatMMSS(it.remainingSec)} · ${formatBackgroundStatus(it, lang)}`),
    tone: it.needsCompact ? 'warn' : 'ok',
  }));
  return {
    title: L(lang, '多会话后台守护', 'Background Guard'),
    pill: bg.needsCompactCount > 0 ? L(lang, `${bg.needsCompactCount} 待压缩`, `${bg.needsCompactCount} compact`) : L(lang, `${bg.monitoredCount} 守护中`, `${bg.monitoredCount} watched`),
    pillTone: bg.needsCompactCount > 0 ? 'warn' : 'ok',
    rows,
    foot: L(lang, '点击展开后台会话与执行状态。', 'Click to view background chats and status.'),
  };
}

function formatCompactSkipReason(reason, lang = 'zh') {
  const map = {
    'draft-not-empty': L(lang, '输入框有草稿，请先清空', 'Composer has draft text'),
    streaming: L(lang, '正在生成中，请稍候', 'Generation in progress'),
    'interaction-pending': L(lang, '等待确认/问答，暂不压缩', 'Waiting on prompt confirmation'),
    'queued-streaming': L(lang, '正在生成中，已进入排队', 'Queued while generating'),
    'queued-not-sent': L(lang, '已进入排队，请点 → 立即发送', 'Queued; click → to send now'),
    'session-changed': L(lang, '会话已切换，已取消', 'Cancelled: session changed'),
  };
  return map[reason] || L(lang, '未找到输入框', 'Composer not found');
}

function formatBgBadgeText(bg, lang = 'zh') {
  if (bg.needsCompactCount > 0) return L(lang, `后台 ${bg.needsCompactCount} 待压缩`, `BG ${bg.needsCompactCount} cmp`);
  return bg.keptAliveCount > 0 ? L(lang, `后台 ${bg.monitoredCount} 保活中`, `BG ${bg.monitoredCount} KA`) : L(lang, `后台 ${bg.monitoredCount} 守护中`, `BG ${bg.monitoredCount}`);
}

function formatEarlyEvictionToast(notice, lang = 'zh') {
  const adj = notice.adjusted
    ? L(lang, `已调短 ${notice.profileLabel} 倒计时 → ${formatMMSS(notice.newExpirySec)}（触发 ${formatMMSS(notice.newActionAtSec)}）`, `Shrank ${notice.profileLabel} TTL → ${formatMMSS(notice.newExpirySec)} (ping ${formatMMSS(notice.newActionAtSec)})`)
    : L(lang, `已记录样本（当前倒计时 ${formatMMSS(notice.newExpirySec)}）`, `Recorded (TTL ${formatMMSS(notice.newExpirySec)})`);
  return L(lang, `⏱️ 缓存提前失效 (${formatMMSS(notice.gapSec)} < ${formatMMSS(notice.oldExpirySec)}) · ${adj}`, `⏱️ Early eviction (${formatMMSS(notice.gapSec)} < ${formatMMSS(notice.oldExpirySec)}) · ${adj}`);
}

function buildToastTipSpec(snap, lang = 'zh') {
  const n = snap?.earlyEvictionNotice;
  if (!n) return null;
  return {
    title: L(lang, '缓存提前失效自动校准', 'Adaptive TTL Calibration'), pill: L(lang, '非阻断', 'Non-blocking'), pillTone: 'warn',
    rows: [
      { k: L(lang, '触发模型', 'Model'), v: n.model || n.profileLabel || '' },
      { k: L(lang, '失效间隔', 'Gap'), v: L(lang, `${formatMMSS(n.gapSec)}（命中 ${Math.round((n.cacheHitRate || 0) * 100)}%）`, `${formatMMSS(n.gapSec)} (hit ${Math.round((n.cacheHitRate || 0) * 100)}%)`), tone: 'warn' },
      { k: L(lang, '失效线调整', 'TTL'), v: `${formatMMSS(n.oldExpirySec)} → ${formatMMSS(n.newExpirySec)}` },
      { k: L(lang, '保活触发线', 'Keep-alive'), v: `${formatMMSS(n.oldActionAtSec)} → ${formatMMSS(n.newActionAtSec)}` },
    ],
    foot: L(lang, '已记录样本并自动更新配置，不打断当前任务。', 'Sample saved and profile updated automatically.'),
  };
}

function buildAutoBtnTipSpec(snap, autoMode = 'on', hasCid = true, lang = 'zh') {
  const prof = snap?.profile || {};
  const heavyMin = Math.round((Number(prof.compactIdleHeavySec) || 300) / 60);
  const modMin = Math.round((Number(prof.compactIdleModerateSec) || 600) / 60);
  const modPct = Math.round((Number(snap?.autoCompactContextRatio) || 0.40) * 100);
  const heavyPct = Math.round((Number(snap?.heavyCompactContextRatio) || 0.70) * 100);
  const autoOn = autoMode !== 'off';
  const bgOn = autoMode === 'bg';
  const pill = !autoOn ? L(lang, '已暂停', 'Paused') : (bgOn ? L(lang, '前台 + 后台保活', 'FG + BG Keep-Alive') : L(lang, '仅前台保活', 'FG Keep-Alive'));
  return {
    title: L(lang, '无人值守自动守护（三档 · 按会话独立）', 'Auto Guard (3-Mode · Per Chat)'), pill, pillTone: autoOn ? 'ok' : 'warn',
    rows: [
      { k: L(lang, '生效范围', 'Scope'), v: hasCid ? L(lang, '仅本会话独立生效（不受其他会话影响）', 'Pinned to this chat only') : L(lang, '新会话默认继承此档位', 'Default inherited by new chats') },
      { k: L(lang, `≥${heavyPct}% 重上下文`, `≥${heavyPct}% Heavy`), v: L(lang, `空闲 ${heavyMin}m 自动裸 /compact`, `Idle ${heavyMin}m auto /compact`), tone: 'danger' },
      { k: L(lang, `${modPct}~${heavyPct}% 中上下文`, `${modPct}-${heavyPct}% Mod`), v: L(lang, `空闲 ${modMin}m 自动裸 /compact`, `Idle ${modMin}m auto /compact`), tone: 'warn' },
      { k: L(lang, `<${modPct}% 轻上下文`, `<${modPct}% Light`), v: L(lang, `临近失效保活最多 ${Number(snap?.maxKeepWarmPings) || 2} 次`, `Keep-alive up to ${Number(snap?.maxKeepWarmPings) || 2}x`), tone: 'ok' },
      { k: L(lang, '本会话后台保活', 'BG Keep-Alive'), v: bgOn ? L(lang, '已开启（零切屏原生保活）', 'Enabled (zero-switch native)') : L(lang, '已关闭（仅前台保活）', 'Off (foreground only)'), tone: bgOn ? 'cold' : '' },
    ],
    foot: L(lang, '点击切换：AUTO ON → AUTOB ON → AUTO OFF；新会话继承上次选择，已设会话互不干扰。', 'Click to cycle AUTO ON → AUTOB ON → AUTO OFF; new chats inherit last mode.'),
  };
}

function buildStatsBtnTipSpec(snap, lang = 'zh') {
  const st = snap?.statsSummary;
  const savedTok = Number(st?.verifiedTotalSavedTokens ?? st?.estimatedSavedRefillTokens) || 0;
  const totalIn = (Number(st?.totalCacheReadTokens) || 0) + (Number(st?.totalUncachedInputTokens) || 0);
  return {
    title: L(lang, `近 ${st?.windowDays || 7} 天用量与省量`, `${st?.windowDays || 7}-Day Usage & Savings`),
    pill: savedTok > 0 ? L(lang, `已省 ${formatK(savedTok)}`, `Saved ${formatK(savedTok)}`) : L(lang, '点击展开', 'Click'),
    pillTone: 'ok',
    rows: [
      { k: L(lang, '统计范围', 'Scope'), v: L(lang, `${st?.sessionsCount || 0} 个会话 · ${st?.turnsCount || 0} 轮`, `${st?.sessionsCount || 0} chats · ${st?.turnsCount || 0} turns`) },
      { k: L(lang, '总输入', 'Total input'), v: L(lang, `${formatK(totalIn)}（命中 ${formatK(st?.totalCacheReadTokens || 0)}）`, `${formatK(totalIn)} (Hit ${formatK(st?.totalCacheReadTokens || 0)})`), tone: 'ok' },
      { k: L(lang, '实测已省', 'Verified saved'), v: L(lang, `压缩 ${formatK(st?.verifiedCompactReducedTokens || 0)} + 保活 ${formatK(st?.verifiedKeepAliveSavedTokens || 0)}`, `Cmp ${formatK(st?.verifiedCompactReducedTokens || 0)} + KA ${formatK(st?.verifiedKeepAliveSavedTokens || 0)}`), tone: savedTok > 0 ? 'ok' : '' },
    ],
    foot: L(lang, '点击查看全部会话明细、各模型用量与缓存有效期。', 'Click for all-chat usage, per-model stats, and cache expiry.'),
  };
}

function buildKeepAliveBtnTipSpec(vm, lang = 'zh') {
  if (!vm?.showKeepAliveToggle) return null;
  if (vm.keepAliveSkipped) {
    return {
      title: L(lang, '本轮已停止自动保活', 'Keep-Alive Skipped'), pill: L(lang, '不再续费', 'Skipped'), pillTone: 'warn',
      rows: [
        { k: L(lang, '生效范围', 'Scope'), v: L(lang, '当前空闲周期（前后台同步停用）', 'Current idle cycle (FG + BG)'), tone: 'warn' },
        { k: L(lang, '自动恢复', 'Auto resume'), v: L(lang, '此会话发送新消息后自动恢复', 'Resumes on next message') },
        { k: L(lang, '自动压缩', 'Auto compact'), v: L(lang, `不受影响（≥${vm.modPct || 40}% 照常自动 /compact）`, `Unaffected (≥${vm.modPct || 40}% still compacts)`), tone: 'ok' },
      ],
      foot: L(lang, '点击此胶囊可立即恢复本轮保活。', 'Click to re-enable keep-alive for this cycle.'),
    };
  }
  return {
    title: L(lang, `轻上下文自动保活 (<${vm.modPct || 40}%)`, `Light Keep-Alive (<${vm.modPct || 40}%)`), pill: `${vm.curPings}/${vm.maxPings}`, pillTone: 'ok',
    rows: [
      { k: L(lang, '当前计划', 'Schedule'), v: vm.nextActionText || L(lang, '临近失效自动保活', 'Keep-alive before expiry'), tone: vm.nextActionTone || 'ok' },
      { k: L(lang, '点击效果', 'On click'), v: L(lang, '本轮空闲不再续费（任务已做完时适用）', 'Skip keep-alive for this idle cycle') },
      { k: L(lang, '自动恢复', 'Auto resume'), v: L(lang, '发新消息自动恢复，不影响 ≥40% 自动压缩', 'Resumes on next message; ≥40% compact stays on') },
    ],
    foot: L(lang, '点击停止本轮保活（前后台立即同步）。', 'Click to skip keep-alive this cycle.'),
  };
}

function buildCompactBtnTipSpec(lang = 'zh') {
  return {
    title: L(lang, '快速上下文瘦身', 'Quick Context Compact'), pill: L(lang, '压完即停', 'Stop after'), pillTone: 'ok',
    rows: [
      { k: L(lang, '左键点击', 'Left click'), v: L(lang, '发送原生裸 /compact', 'Send bare /compact') },
      { k: L(lang, '右键 / ▾', 'Right / ▾'), v: L(lang, '展开聚焦压缩模板与自定义', 'Open focused compact presets') },
    ],
  };
}

function buildCompactCaretTipSpec(lang = 'zh') {
  return {
    title: L(lang, '聚焦压缩菜单', 'Focus Compact Menu'),
    rows: [{ k: L(lang, '包含', 'Presets'), v: L(lang, '裸压缩 / 任务聚焦 / 架构聚焦 / 自定义', 'Bare / Task focus / Arch focus / Custom') }],
  };
}
