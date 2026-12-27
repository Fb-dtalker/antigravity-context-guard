// Interactive popup panel renderers: 7-day stats panel, focus-compact menu, and background session menu.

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
