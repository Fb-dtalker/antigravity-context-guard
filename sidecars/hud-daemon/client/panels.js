// Declarative h() hovercard specs and interactive popup panels.

const DEFAULT_CMP_PRESETS = [
  { id: 'bare', label: '裸 /compact（压完即停）', instruction: '' },
  {
    id: 'task-focus',
    label: '聚焦：未完成任务与关键文件',
    instruction: '请压缩上下文并重点保留：当前目标、硬约束、已修改文件路径、已验证与未验证边界、下一步待办；丢弃冗长日志与废弃试错。压缩完成后先停住等我确认，不要自动继续执行。',
  },
  {
    id: 'arch-focus',
    label: '聚焦：架构决策与接口契约',
    instruction: '请压缩上下文并重点保留：最终架构决策、模块边界、关键接口契约与配置路径；压缩全部中间排查过程。压缩完成后先停住等我指示。',
  },
];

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
  const rows = [
    { k: '缓存状态', v: vm.cacheStatusText, tone: vm.cacheStatusTone },
    { k: '下一步自动', v: vm.nextActionText, tone: vm.nextActionTone },
    { k: '当前上下文', v: `${snap.isPostCompactEstimate ? '约 ' : ''}${formatK(vm.total)} / ${formatK(vm.cap)} (${(vm.ratio * 100).toFixed(1)}%)`, tone: vm.fillTier || 'ok' },
  ];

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
    const savedTxt = `省 ${formatK(st.estimatedSavedRefillTokens || 0)}`;
    rows.push({
      k: `近 ${st.windowDays || 7} 天战绩`,
      v: [`压缩 ${st.autoCompactTotal + (st.manualAndFocusCompactTotal || 0)}`, `保活 ${st.keepAliveTotal || 0}`, hitTxt, savedTxt].filter(Boolean).join(' · '),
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

function buildBgBadgeTipSpec(bg) {
  if (!bg?.monitoredCount) return null;
  const rows = (bg.items || []).slice(0, 5).map((it) => {
    const tag = it.needsCompact
      ? (it.detourState === 'not-in-sidebar' ? '跨窗待压' : (it.detourState === 'cooldown' ? '冷却中' : '排队自动压缩'))
      : (it.needsDetourKeepAlive
        ? (it.detourState === 'not-in-sidebar' ? '跨窗待保活' : (it.detourState === 'cooldown' ? '冷却中' : '排队闪切保活'))
        : `保活 ${it.pings}/${it.maxPings}`);
    return { k: it.title.slice(0, 18), v: `${it.contextPct}% · 倒计时 ${formatMMSS(it.remainingSec)} · ${tag}`, tone: it.needsCompact ? 'warn' : 'ok' };
  });
  return {
    title: '多会话后台守护',
    pill: bg.needsCompactCount > 0 ? `${bg.needsCompactCount} 待压缩` : `${bg.monitoredCount} 守护中`,
    pillTone: bg.needsCompactCount > 0 ? 'warn' : 'ok',
    rows,
    foot: '全局空闲 ≥60s 自动后台 1 秒闪切压缩；点击可展开列表直达。',
  };
}

function formatCompactSkipReason(reason) {
  if (reason === 'draft-not-empty') return '输入框有草稿，请先清空';
  if (reason === 'streaming') return '正在生成中，请稍候';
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

function buildAutoBtnTipSpec(snap, autoOn) {
  const prof = snap?.profile || {};
  const heavyMin = Math.round((Number(prof.compactIdleHeavySec) || 300) / 60);
  const modMin = Math.round((Number(prof.compactIdleModerateSec) || 600) / 60);
  const modPct = Math.round((Number(snap?.autoCompactContextRatio) || 0.40) * 100);
  const heavyPct = Math.round((Number(snap?.heavyCompactContextRatio) || 0.70) * 100);
  return {
    title: '无人值守三档自动守护', pill: autoOn ? '已开启' : '已暂停', pillTone: autoOn ? 'ok' : 'warn',
    rows: [
      { k: `≥${heavyPct}% 重上下文`, v: `空闲 ${heavyMin}m 自动裸 /compact`, tone: 'danger' },
      { k: `${modPct}~${heavyPct}% 中上下文`, v: `空闲 ${modMin}m 自动裸 /compact`, tone: 'warn' },
      { k: `<${modPct}% 轻上下文`, v: `临近失效自动保活最多 ${Number(snap?.maxKeepWarmPings) || 2} 次`, tone: 'ok' },
    ],
    foot: '点击切换当前会话的自动守护开关。',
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

function renderStatsPanel(el, snap, { onClose, onResetProfile }) {
  const st = snap?.statsSummary || null;
  const hitRate = st?.overallCacheHitRate;
  const hitPct = hitRate != null ? Math.round(hitRate * 1000) / 10 : null;
  const cards = [
    { k: '估算省下冷重灌', v: formatK(st?.estimatedSavedRefillTokens || 0), tone: 'ok' },
    { k: '自动 / 手动压缩', v: `${st?.autoCompactTotal || 0} / ${st?.manualAndFocusCompactTotal || 0}` },
    { k: '保活护航上下文', v: `${st?.keepAliveTotal || 0} 次 · ${formatK(st?.keepAliveProtectedTokens || 0)}`, tone: 'ok' },
  ];
  const profiles = Array.isArray(st?.modelTtlProfiles) ? st.modelTtlProfiles : [];

  mountChildren(
    el,
    h('div', { class: 'cg-sp-hdr' },
      h('span', { class: 'cg-sp-title' }, `📊 近 ${st?.windowDays || 7} 天缓存战报与校准管理`),
      h('button', { type: 'button', class: 'cg-toast-close', 'aria-label': '关闭战报面板', onClick: (e) => { e.preventDefault(); e.stopPropagation(); onClose(); } }, '×'),
    ),
    h('div', { class: 'cg-sp-hitbar' },
      h('div', { class: 'cg-sp-hitrow' },
        h('span', null, `综合命中率 ${hitPct != null ? `${hitPct.toFixed(1)}%` : '暂无'}（${st?.turnsCount || 0} 轮）`),
        h('span', { class: 'cg-sp-muted' }, `缓存读 ${formatK(st?.totalCacheReadTokens || 0)}`),
      ),
      h('div', { class: 'cg-sp-track' }, h('div', { class: 'cg-sp-fill', style: { width: `${hitPct != null ? Math.max(0, Math.min(100, hitPct)) : 0}%` } })),
    ),
    h('div', { class: 'cg-sp-grid' },
      cards.map((c) => h('div', { class: 'cg-sp-card' },
        h('span', { class: 'cg-sp-ck' }, c.k),
        h('span', { class: 'cg-sp-cv', 'data-tone': c.tone }, c.v),
      )),
    ),
    snap?.hasData && (Number(snap.turnInvocations) || 0) > 0 && h('div', { class: 'cg-sp-turn' },
      h('span', null, `本轮净耗 ${formatK(snap.turnWorkNetTokens || 0)} / ${formatK(snap.turnNetTokenBudget || 400000)}`),
      h('span', null, `${snap.turnInvocations} 步 · 缓存读 ${formatK(snap.turnCacheReadTokens || 0)}`),
    ),
    profiles.length > 0 && h('div', { class: 'cg-sp-sec' },
      h('div', { class: 'cg-sp-sec-title' }, '各模型失效时间线（异常收紧可一键恢复默认）'),
      profiles.map((p) => {
        const expMin = Math.round((Number(p.expirySec) || 1560) / 60);
        const defMin = Math.round((Number(p.defaultExpirySec) || expMin * 60) / 60);
        return h('div', { class: 'cg-sp-ttl-row' },
          h('span', { class: 'cg-sp-ttl-left' },
            h('span', null, p.label || p.id),
            p.isCalibrated && h('span', { class: 'cg-cal-tag' }, '实测'),
          ),
          h('span', { class: 'cg-sp-ttl-right' },
            h('span', { class: 'cg-sp-ttl-meta', 'data-cal': p.isCalibrated ? '1' : '' }, p.isCalibrated ? `${expMin}m（默认 ${defMin}m）` : `${expMin}m 默认`),
            p.isCalibrated && h('button', {
              type: 'button', class: 'cg-sp-reset-btn',
              onClick: (e) => { e.preventDefault(); e.stopPropagation(); onResetProfile(p, defMin); },
            }, '恢复默认'),
          ),
        );
      }),
    ),
  );
}

function renderCmpMenu(el, snap, { onSelect, onClose }) {
  const presets = Array.isArray(snap?.focusCompactPresets) && snap.focusCompactPresets.length > 0
    ? snap.focusCompactPresets : DEFAULT_CMP_PRESETS;
  const input = h('input', {
    type: 'text', class: 'cg-cmp-input', placeholder: '自定义聚焦要点，回车发送...',
    onKeydown: (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); fireCustom(); }
      else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    },
  });
  const fireCustom = () => {
    const txt = String(input.value || '').trim();
    if (txt) onSelect({ instruction: `请压缩上下文并重点保留：${txt}。压缩完成后先停住等我确认，不要继续展开。`, presetId: 'custom', focused: true });
  };

  mountChildren(
    el,
    h('div', { class: 'cg-bg-menu-hdr' }, '选择压缩模式（左键直接裸 /compact 压完即停）'),
    presets.map((p) => h('button', {
      type: 'button', class: 'cg-bg-row',
      onClick: (e) => { e.preventDefault(); e.stopPropagation(); onSelect({ instruction: String(p.instruction || ''), presetId: p.id || 'preset', focused: Boolean(p.instruction) }); },
    },
      h('span', { class: 'cg-bg-row-title' }, `${p.instruction ? '🎯' : '⚡'} ${p.label}`),
      h('span', { class: 'cg-bg-row-meta' }, p.instruction ? '聚焦保留' : '压完即停'),
    )),
    h('div', { class: 'cg-cmp-custom' },
      input,
      h('button', { type: 'button', class: 'cg-btn', onClick: (e) => { e.preventDefault(); e.stopPropagation(); fireCustom(); } }, '压'),
    ),
  );
}

function renderBgMenu(el, bg, { onJump, onSkipKeepAlive }) {
  const items = bg?.items || [];
  mountChildren(
    el,
    h('div', { class: 'cg-bg-menu-hdr' }, '后台守护会话（点击直达；<40% 可一键停本轮保活）'),
    items.map((it) => {
      let statusTxt = '';
      if (it.needsCompact) {
        statusTxt = it.detourState === 'not-in-sidebar' ? '跨窗·需切窗压' : (it.detourState === 'cooldown' ? '绕道冷却中' : (it.detourCompactEligible ? '排队自动压' : '≥40%待压'));
      } else if (it.needsDetourKeepAlive) {
        statusTxt = it.detourState === 'not-in-sidebar' ? '跨窗待保活' : (it.detourState === 'cooldown' ? '绕道冷却中' : '排队闪切保活');
      } else {
        statusTxt = it.tier === 'heavy' ? '≥70%·5m压' : (it.tier === 'moderate' ? '≥40%·10m压' : `保活 ${it.pings}/${it.maxPings}`);
      }
      const label = it.title || it.conversationId.slice(0, 8);
      const canSkip = !it.needsCompact && it.tier === 'light' && (Number(it.pings) || 0) < (Number(it.maxPings) || 2) && typeof onSkipKeepAlive === 'function';
      return h('div', { class: 'cg-bg-item' },
        h('button', {
          type: 'button', class: 'cg-bg-row',
          onClick: (e) => { e.preventDefault(); e.stopPropagation(); onJump(it); },
        },
          h('span', { class: 'cg-bg-row-title' }, label),
          h('span', { class: 'cg-bg-row-meta', 'data-warn': it.needsCompact ? '1' : '' }, `${it.contextPct}% · 倒计时 ${formatMMSS(it.remainingSec)} · ${statusTxt}`),
        ),
        canSkip && h('button', {
          type: 'button', class: 'cg-btn cg-bg-skip-btn', 'aria-label': `停保活 ${label}`,
          onClick: (e) => { e.preventDefault(); e.stopPropagation(); onSkipKeepAlive(it); },
        }, '停保活'),
      );
    }),
  );
}
