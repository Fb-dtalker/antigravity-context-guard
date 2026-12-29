// Interactive popup panel renderers: 7-day all-session quota/savings panel, focus-compact menu, and background session menu.

function renderStatsPanel(el, snap, { onClose, onResetProfile, onToggleLang, lang = 'zh' }) {
  const st = snap?.statsSummary || null;
  const days = st?.windowDays || 7;
  const sessions = Number(st?.sessionsCount) || 0;
  const turns = Number(st?.turnsCount) || 0;
  const cacheRead = Number(st?.totalCacheReadTokens) || 0;
  const workNet = Number(st?.totalWorkNetTokens) || 0;
  const coldRefill = Number(st?.totalColdRefillTokens) || 0;
  const uncachedIn = Number(st?.totalUncachedInputTokens) || (workNet + coldRefill);
  const totalInput = cacheRead + uncachedIn;

  const verifiedTotal = Number(st?.verifiedTotalSavedTokens ?? st?.estimatedSavedRefillTokens) || 0;
  const cmpReduced = Number(st?.verifiedCompactReducedTokens) || 0;
  const kaSaved = Number(st?.verifiedKeepAliveSavedTokens) || 0;
  const cmpTotal = (Number(st?.autoCompactTotal) || 0) + (Number(st?.manualAndFocusCompactTotal) || 0);
  const cmpVerified = Number(st?.compactsVerifiedCount) || 0;
  const cmpPending = Number(st?.compactsPendingFollowUpCount) || 0;
  const kaCycles = Number(st?.keepAliveCyclesCount) || 0;
  const kaRedeemed = Number(st?.keepAliveRedeemedCount) || 0;
  const kaExpired = Number(st?.keepAliveExpiredCount) || 0;
  const kaCost = Number(st?.keepAliveCostTokens) || 0;

  const quotaCards = [
    { k: L(lang, '缓存命中', 'Cache Hit'), v: formatK(cacheRead), tone: cacheRead > 0 ? 'ok' : '', detail: L(lang, '直接复用缓存', 'Reused cache') },
    { k: L(lang, '新增输入', 'New Input'), v: formatK(workNet), tone: '', detail: L(lang, '正常对话增量', 'New chat tokens') },
    { k: L(lang, '失效重算', 'Cache Miss'), v: formatK(coldRefill), tone: coldRefill > 0 ? 'warn' : '', detail: L(lang, '过期重新计费', 'Rebuilt expired') },
  ];

  const nativeBg = Number(st?.autoCompactNativeCount) || 0;
  const cmpParts = [
    cmpPending > 0 ? L(lang, `待下轮 ${cmpPending}`, `${cmpPending} pending`) : '',
    nativeBg > 0 ? L(lang, `后台 ${nativeBg}`, `${nativeBg} bg`) : '',
  ].filter(Boolean);
  if (!cmpParts.length) cmpParts.push(cmpTotal > 0 ? L(lang, '均已下轮生效', 'All verified') : L(lang, '暂无记录', 'None yet'));
  const kaParts = [
    L(lang, `耗约 ${formatK(kaCost)}`, `cost ~${formatK(kaCost)}`),
    kaExpired > 0 ? L(lang, `未命中 ${kaExpired}`, `${kaExpired} unused`) : '',
  ].filter(Boolean);
  const savingsCards = [
    {
      k: L(lang, '实测已省', 'Verified Saved'), v: formatK(verifiedTotal), tone: 'ok',
      parts: [L(lang, `压缩 ${formatK(cmpReduced)}`, `Cmp ${formatK(cmpReduced)}`), L(lang, `保活 ${formatK(kaSaved)}`, `KA ${formatK(kaSaved)}`)],
    },
    { k: L(lang, '压缩生效', 'Compacts'), v: cmpTotal > 0 ? L(lang, `${cmpVerified}/${cmpTotal} 次`, `${cmpVerified}/${cmpTotal}`) : L(lang, '0 次', '0'), parts: cmpParts },
    { k: L(lang, '保活生效', 'Keep-Alive'), v: kaCycles > 0 ? L(lang, `${kaRedeemed}/${kaCycles} 次`, `${kaRedeemed}/${kaCycles}`) : L(lang, '0 次', '0'), tone: kaRedeemed > 0 ? 'ok' : '', parts: kaParts },
  ];
  const renderDetail = (c) => {
    if (c.parts?.length) {
      return h('span', { class: 'cg-sp-muted cg-sp-cd' }, c.parts.map((p, i) => h('span', { class: 'cg-sp-part' }, i > 0 ? `· ${p}` : p)));
    }
    return c.detail ? h('span', { class: 'cg-sp-muted cg-sp-cd' }, c.detail) : null;
  };
  const models = Array.isArray(st?.modelBreakdown) ? st.modelBreakdown.slice(0, 4) : [];
  const profiles = Array.isArray(st?.modelTtlProfiles) ? st.modelTtlProfiles : [];

  mountChildren(
    el,
    h('div', { class: 'cg-sp-hdr' },
      h('span', { class: 'cg-sp-title' }, L(lang, `📊 近 ${days} 天用量与省量`, `📊 ${days}-Day Usage & Savings`)),
      h('span', { class: 'cg-sp-hdr-actions' },
        typeof onToggleLang === 'function' && h('button', {
          type: 'button', class: 'cg-sp-lang-btn', 'aria-label': L(lang, '切换界面语言', 'Switch UI language'),
          onClick: (e) => { e.preventDefault(); e.stopPropagation(); onToggleLang(); },
        }, lang === 'en' ? '中' : 'EN'),
        h('button', { type: 'button', class: 'cg-toast-close', 'aria-label': L(lang, '关闭用量面板', 'Close usage panel'), onClick: (e) => { e.preventDefault(); e.stopPropagation(); onClose(); } }, '×'),
      ),
    ),
    h('div', { class: 'cg-sp-quota' },
      h('div', { class: 'cg-sp-hitrow' },
        h('span', null, L(lang, `全部会话（${sessions} 个 · ${turns} 轮）`, `All chats (${sessions} chats · ${turns} turns)`)),
        h('span', { class: 'cg-sp-muted' }, L(lang, `总输入 ${formatK(totalInput)}`, `Total ${formatK(totalInput)}`)),
      ),
      h('div', { class: 'cg-sp-grid' },
        quotaCards.map((c) => h('div', { class: 'cg-sp-card' },
          h('span', { class: 'cg-sp-ck' }, c.k),
          h('span', { class: 'cg-sp-cv', 'data-tone': c.tone }, c.v),
          renderDetail(c),
        )),
      ),
    ),
    h('div', { class: 'cg-sp-grid' },
      savingsCards.map((c) => h('div', { class: 'cg-sp-card' },
        h('span', { class: 'cg-sp-ck' }, c.k),
        h('span', { class: 'cg-sp-cv', 'data-tone': c.tone }, c.v),
        renderDetail(c),
      )),
    ),
    models.length > 0 && h('div', { class: 'cg-sp-sec' },
      h('div', { class: 'cg-sp-sec-title' }, L(lang, `各模型用量（近 ${days} 天）`, `Usage by Model (${days}d)`)),
      models.map((m) => h('div', { class: 'cg-sp-model-row' },
        h('span', { class: 'cg-sp-model-name' }, m.model),
        h('span', { class: 'cg-sp-muted cg-sp-model-meta' }, L(lang, `${m.turns} 轮 · 命中 ${formatK(m.cacheReadTokens)} · 新增 ${formatK(m.workNetTokens)}`, `${m.turns}t · Hit ${formatK(m.cacheReadTokens)} · New ${formatK(m.workNetTokens)}`)),
      )),
    ),
    h('div', { class: 'cg-sp-note' }, L(lang, `说明：统计近 ${days} 天全部会话实测值；压缩后继续聊、保活后热命中才计入「实测已省」。`, `Note: Measured across all chats in ${days}d. Savings count only after a compacted or kept-alive chat resumes.`)),
    profiles.length > 0 && h('div', { class: 'cg-sp-sec' },
      h('div', { class: 'cg-sp-sec-title' }, L(lang, '各模型缓存有效期', 'Model Cache Expiry')),
      profiles.map((p) => {
        const expMin = Math.round((Number(p.expirySec) || 1560) / 60);
        const defMin = Math.round((Number(p.defaultExpirySec) || expMin * 60) / 60);
        return h('div', { class: 'cg-sp-ttl-row' },
          h('span', { class: 'cg-sp-ttl-left' },
            h('span', null, p.label || p.id),
            p.isCalibrated && h('span', { class: 'cg-cal-tag' }, L(lang, '实测', 'Cal')),
          ),
          h('span', { class: 'cg-sp-ttl-right' },
            h('span', { class: 'cg-sp-ttl-meta', 'data-cal': p.isCalibrated ? '1' : '' }, p.isCalibrated ? L(lang, `${expMin}m（默认 ${defMin}m）`, `${expMin}m (def ${defMin}m)`) : L(lang, `${expMin}m 默认`, `${expMin}m default`)),
            p.isCalibrated && h('button', {
              type: 'button', class: 'cg-sp-reset-btn',
              onClick: (e) => { e.preventDefault(); e.stopPropagation(); onResetProfile(p, defMin); },
            }, L(lang, '恢复默认', 'Reset')),
          ),
        );
      }),
    ),
  );
}

function renderCmpMenu(el, snap, { onSelect, onClose, lang = 'zh' }) {
  const presets = resolveLocalizedPresets(snap?.focusCompactPresets, lang);
  const input = h('input', {
    type: 'text', class: 'cg-cmp-input', placeholder: L(lang, '自定义聚焦要点，回车发送...', 'Custom retention focus, press Enter...'),
    onKeydown: (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); fireCustom(); }
      else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    },
  });
  const fireCustom = () => {
    const txt = String(input.value || '').trim();
    if (txt) {
      const instruction = lang === 'en'
        ? `Compact the context and preserve: ${txt}. Stop and wait for confirmation after compacting.`
        : `请压缩上下文并重点保留：${txt}。压缩完成后先停住等我确认，不要继续展开。`;
      onSelect({ instruction, presetId: 'custom', focused: true });
    }
  };

  mountChildren(
    el,
    h('div', { class: 'cg-bg-menu-hdr' }, L(lang, '选择压缩模式（左键直接裸 /compact 压完即停）', 'Compact presets (left-click runs bare /compact)')),
    presets.map((p) => h('button', {
      type: 'button', class: 'cg-bg-row',
      onClick: (e) => { e.preventDefault(); e.stopPropagation(); onSelect({ instruction: String(p.instruction || ''), presetId: p.id || 'preset', focused: Boolean(p.instruction) }); },
    },
      h('span', { class: 'cg-bg-row-title' }, `${p.instruction ? '🎯' : '⚡'} ${p.label}`),
      h('span', { class: 'cg-bg-row-meta' }, p.instruction ? L(lang, '聚焦保留', 'Focused') : L(lang, '压完即停', 'Bare')),
    )),
    h('div', { class: 'cg-cmp-custom' },
      input,
      h('button', { type: 'button', class: 'cg-btn', onClick: (e) => { e.preventDefault(); e.stopPropagation(); fireCustom(); } }, L(lang, '压', 'Go')),
    ),
  );
}

function renderBgMenu(el, bg, { onJump, onSkipKeepAlive, lang = 'zh' }) {
  const items = bg?.items || [];
  mountChildren(
    el,
    h('div', { class: 'cg-bg-menu-hdr' }, L(lang, '后台守护会话（点击直达；<40% 可一键停本轮保活）', 'Background chats (click to open; skip <40% keep-alive)')),
    items.map((it) => {
      const statusTxt = formatBackgroundStatus(it, lang);
      const label = it.title || it.conversationId.slice(0, 8);
      const canSkip = !it.needsCompact && it.tier === 'light' && (Number(it.pings) || 0) < (Number(it.maxPings) || 2) && typeof onSkipKeepAlive === 'function';
      return h('div', { class: 'cg-bg-item' },
        h('button', {
          type: 'button', class: 'cg-bg-row',
          onClick: (e) => { e.preventDefault(); e.stopPropagation(); onJump(it); },
        },
          h('span', { class: 'cg-bg-row-title' }, label),
          h('span', { class: 'cg-bg-row-meta', 'data-warn': it.needsCompact ? '1' : '' }, L(lang, `${it.contextPct}% · 倒计时 ${formatMMSS(it.remainingSec)} · ${statusTxt}`, `${it.contextPct}% · TTL ${formatMMSS(it.remainingSec)} · ${statusTxt}`)),
        ),
        canSkip && h('button', {
          type: 'button', class: 'cg-btn cg-bg-skip-btn', 'aria-label': L(lang, `停保活 ${label}`, `Skip keep-alive ${label}`),
          onClick: (e) => { e.preventDefault(); e.stopPropagation(); onSkipKeepAlive(it); },
        }, L(lang, '停保活', 'Skip KA')),
      );
    }),
  );
}
