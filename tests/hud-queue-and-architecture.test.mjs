import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { loadConfig, getConfigPath } from '../lib/infra/config.mjs';
import { loadAutoPrefs, loadBgKeepAlivePrefs, loadLastAutoMode } from '../lib/infra/brain-store.mjs';
import { recordHudFrontendEvents } from '../sidecars/hud-daemon/events.mjs';
import { buildConversationSnapshot } from '../sidecars/hud-daemon/snapshot.mjs';
import { assembleHudClientSource } from '../sidecars/hud-daemon/bundler.mjs';
import { detectHudLocale, probeUiChromeLocale } from '../sidecars/hud-daemon/client/i18n.js';
import { MockEl, createMockDocument } from './helpers/mock-dom.mjs';
import { ROOT, makeNeonSnap, mkTmpDir } from './helpers/fixtures.mjs';

function createQueuedComposerEnv({ cid, queueMode = 'promote-after-busy', collapsed = false, preUserQueued = true, takeoverVisible = false } = {}) {
  const env = createMockDocument({ pathname: `/c/${cid}`, realTimers: true });
  const view = new MockEl('div');
  view.setAttribute('data-testid', 'conversation-view');
  view.setAttribute('data-cascade-id', cid);
  view.setAttribute('data-chat-drop-id', cid);

  if (takeoverVisible) {
    const takeover = new MockEl('div');
    takeover.setAttribute('data-testid', 'interaction-takeover-card');
    view.appendChild(takeover);
  }

  const box = new MockEl('div');
  box.setAttribute('data-testid', 'agent-input-box');
  const qCard = new MockEl('div');
  qCard.setAttribute('data-testid', 'queued-messages-card');
  const expandBtn = new MockEl('button');
  expandBtn.setAttribute('data-testid', 'queued-messages-expand-button');
  expandBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  let expandClicks = 0;
  expandBtn.addEventListener('click', () => {
    expandClicks += 1;
    expandBtn.setAttribute('aria-expanded', expandBtn.getAttribute('aria-expanded') === 'true' ? 'false' : 'true');
  });
  const qList = new MockEl('div');
  qList.setAttribute('data-testid', 'queued-messages-list');
  qCard.appendChild(expandBtn);
  qCard.appendChild(qList);
  box.appendChild(qCard);

  const sendNowLog = [];
  const addQueuedRow = (msgId, labelText, { disabled = false, ariaDisabled = false, indexNum = null, useTextClip = false } = {}) => {
    const row = new MockEl('div');
    row.setAttribute('data-queued-msg-id', msgId);
    const bodyWrap = new MockEl('div');
    if (indexNum !== null) {
      const idxEl = new MockEl('span');
      idxEl.textContent = String(indexNum);
      bodyWrap.appendChild(idxEl);
    }
    const txtSpan = new MockEl('div');
    if (useTextClip) txtSpan.setAttribute('data-queued-text-clip', '');
    txtSpan.textContent = labelText;
    bodyWrap.appendChild(txtSpan);

    const decWrap = new MockEl('div');
    decWrap.setAttribute('data-no-drag', '');
    const dec = new MockEl('div');
    dec.setAttribute('data-testid', 'queued-decorators');
    const sendNowBtn = new MockEl('button');
    sendNowBtn.setAttribute('data-queued-action', 'send-now');
    sendNowBtn.disabled = disabled;
    if (ariaDisabled) sendNowBtn.setAttribute('aria-disabled', 'true');
    sendNowBtn.addEventListener('click', () => {
      if (sendNowBtn.getAttribute('aria-disabled') === 'true') return;
      sendNowLog.push({ msgId: row.getAttribute('data-queued-msg-id'), labelText });
      row.remove();
    });
    dec.appendChild(sendNowBtn);
    decWrap.appendChild(dec);
    row.appendChild(bodyWrap);
    row.appendChild(decWrap);
    qList.appendChild(row);
    return { row, sendNowBtn };
  };

  if (preUserQueued) addQueuedRow('user-queued-0', '等渲染完把字幕放大一点', { indexNum: 1, useTextClip: true });

  const ed = new MockEl('div');
  ed.setAttribute('data-lexical-editor', 'true');
  box.appendChild(ed);

  let sendClicks = 0;
  const sendBtn = new MockEl('button');
  sendBtn.setAttribute('data-testid', 'send-button');
  sendBtn.addEventListener('click', () => {
    sendClicks += 1;
    const text = ed.textContent.trim();
    ed.textContent = '';
    if (queueMode === 'immediate') return;

    const label = /^\/?compact/i.test(text) ? text.replace(/^\//, '') : text;
    if (queueMode === 'promote-after-busy') {
      qList.setAttribute('aria-busy', 'true');
      const nextIdx = qList.children.length + 1;
      const { row, sendNowBtn } = addQueuedRow(`opt-${sendClicks}`, label, { ariaDisabled: true, indexNum: nextIdx, useTextClip: nextIdx === 2 });
      setTimeout(() => {
        row.setAttribute('data-queued-msg-id', `srv-${sendClicks}`);
        qList.removeAttribute('aria-busy');
        sendNowBtn.removeAttribute('aria-disabled');
      }, 70);
    } else if (queueMode === 'streaming-before-promote') {
      addQueuedRow(`srv-${sendClicks}`, label);
      const stopBtn = new MockEl('button');
      stopBtn.setAttribute('data-testid', 'input-cancel-button');
      box.appendChild(stopBtn);
    } else if (queueMode === 'disabled-send-now') {
      addQueuedRow(`srv-${sendClicks}`, label, { disabled: true, ariaDisabled: true });
    }
  });
  box.appendChild(sendBtn);
  view.appendChild(box);
  env.bodyEl.appendChild(view);

  const hud = env.mountHud();
  return { ...env, box, qList, hud, addQueuedRow, sendNowLog, getSendClicks: () => sendClicks, getExpandClicks: () => expandClicks };
}

test('queued /compact & keepalive auto-promote via Send Now with streaming, takeover, and duplicate guards', async () => {
  const cid = 'dddddddd-4444-4444-8444-444444444444';

  // 1. Collapsed queue + pre-existing user message + opt->srv swap + numbered reorder row
  const env1 = createQueuedComposerEnv({ cid, queueMode: 'promote-after-busy', collapsed: true, preUserQueued: true });
  try {
    env1.hud.update(makeNeonSnap(cid, { lastPlannerAtMs: Date.now() - 60_000, idleSec: 60 }));
    env1.doc.querySelector('.cg-cmp-btn').click();
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(env1.getSendClicks(), 1);
    assert.equal(env1.getExpandClicks(), 1);
    assert.equal(env1.sendNowLog.length, 1);
    assert.equal(env1.sendNowLog[0].msgId, 'srv-1');
    assert.ok(env1.qList.querySelector('[data-queued-msg-id="user-queued-0"]'));
    assert.match(env1.doc.querySelector('.cg-hit').textContent, /跳过排队/);
  } finally { env1.cleanup(); }

  // 2. Foreground light keepalive (<40%) auto-promotes via Send Now
  const env2 = createQueuedComposerEnv({ cid, queueMode: 'promote-after-busy', preUserQueued: false });
  try {
    const snap2 = makeNeonSnap(cid, { totalContextTokens: 120_000, lastPlannerAtMs: Date.now() - 750_000, idleSec: 750 });
    env2.hud.update(snap2);
    await new Promise((r) => setTimeout(r, 1100));
    env2.hud.update(snap2);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(env2.sendNowLog.length, 1);
    assert.equal(env2.hud.drainEvents()[0].reason, 'promoted-from-queue');
  } finally { env2.cleanup(); }

  // 3. Actively streaming before promotion -> never clicks Send Now
  const env3 = createQueuedComposerEnv({ cid, queueMode: 'streaming-before-promote', preUserQueued: false });
  try {
    env3.hud.update(makeNeonSnap(cid, { lastPlannerAtMs: Date.now() - 60_000, idleSec: 60 }));
    env3.doc.querySelector('.cg-cmp-btn').click();
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal(env3.sendNowLog.length, 0);
    assert.equal(env3.hud.drainEvents().length, 0);
  } finally { env3.cleanup(); }

  // 4. Disabled send-now -> honest status & no duplicate stacking
  const env4 = createQueuedComposerEnv({ cid, queueMode: 'disabled-send-now', preUserQueued: false });
  try {
    const snap4 = makeNeonSnap(cid);
    env4.hud.update(snap4);
    await new Promise((r) => setTimeout(r, 1100));
    env4.hud.update(snap4);
    await new Promise((r) => setTimeout(r, 3400));
    assert.equal(env4.getSendClicks(), 1);
    assert.equal(env4.hud.drainEvents().length, 0);
    assert.match(env4.doc.querySelector('.cg-hit').textContent, /排队/);
  } finally { env4.cleanup(); }

  // 5. Interaction takeover card blocks auto & manual compact
  const env5 = createQueuedComposerEnv({ cid, queueMode: 'immediate', takeoverVisible: true, preUserQueued: false });
  try {
    env5.hud.update(makeNeonSnap(cid));
    assert.equal(env5.doc.querySelector('.cg-banner').hidden, true);
    env5.doc.querySelector('.cg-cmp-btn').click();
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(env5.getSendClicks(), 0);
    assert.match(env5.doc.querySelector('.cg-hit').textContent, /等待确认\/问答/);
  } finally { env5.cleanup(); }

  // 6. Pre-existing queued /compact prevents duplicate auto-compact
  const env6 = createQueuedComposerEnv({ cid, queueMode: 'immediate', preUserQueued: false });
  try {
    env6.addQueuedRow('existing-cmp', 'compact');
    env6.hud.update(makeNeonSnap(cid));
    assert.equal(env6.doc.querySelector('.cg-banner').hidden, true);
    assert.equal(env6.getSendClicks(), 0);
  } finally { env6.cleanup(); }

  // A stale detour assignment never navigates or sends, even on a focused idle page.
  const env7 = createQueuedComposerEnv({ cid, preUserQueued: false, queueMode: 'immediate' });
  try {
    const snap = makeNeonSnap(cid, {
      totalContextTokens: 80_000, lastPlannerAtMs: Date.now() - 60_000,
      globalIdleBeforeDetourSec: 0.01, detourGraceSeconds: 0.01, backgroundDetourEnabled: true,
      detourCompactTarget: { conversationId: 'bbbbbbbb-2222-4222-8222-222222222222', detourKind: 'compact' },
    });
    env7.hud.update(snap);
    await new Promise((resolve) => setTimeout(resolve, 75));
    env7.hud.update(snap);
    assert.equal(env7.hud.getConversationId(), cid);
    assert.equal(env7.doc.querySelector('.cg-banner').hidden, true);
    assert.equal(env7.getSendClicks(), 0);
  } finally { env7.cleanup(); }
});

test('per-session 3-state AUTO with new-session inheritance, session isolation, and single stats entry', (t) => {
  const dataDir = mkTmpDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const fresh = loadConfig(dataDir);
  assert.equal(fresh.version, 14);
  assert.equal(fresh.backgroundKeeper.keepAliveUnder40, false);
  assert.equal(fresh.idleAutoCompact.backgroundDetourEnabled, false);
  fs.writeFileSync(getConfigPath(dataDir), JSON.stringify({
    version: 9, hud: { minKeepWarmTokens: 99999 },
    backgroundKeeper: { keepAliveUnder40: true, useAgentApiKeepAlive: true },
    idleAutoCompact: { backgroundDetourEnabled: true },
  }));

  const cfg = loadConfig(dataDir);
  assert.equal(cfg.backgroundKeeper.keepAliveUnder40, false);
  assert.equal(cfg.backgroundKeeper.useAgentApiKeepAlive, false);
  assert.equal(cfg.idleAutoCompact.backgroundDetourEnabled, false);
  assert.equal(cfg.hud.minKeepWarmTokens, 99999);

  // 1. New Task page cycles default mode (AUTO ON -> AUTOB ON -> AUTO OFF -> AUTO ON) without mutating global config.json
  const emptyEnv = createQueuedComposerEnv({ cid: '', preUserQueued: false });
  t.after(emptyEnv.cleanup);
  const makeEmptySnap = () => buildConversationSnapshot('', loadConfig(dataDir), { dataDir });
  emptyEnv.hud.update(makeEmptySnap());
  const emptyAutoBtn = emptyEnv.doc.querySelector('[data-auto-toggle]');
  assert.equal(emptyAutoBtn.textContent, 'AUTO ON');
  for (const [mode, label, dataOn] of [['bg', 'AUTOB ON', 'bg'], ['off', 'AUTO OFF', '0'], ['on', 'AUTO ON', '1']]) {
    emptyAutoBtn.click();
    const events = emptyEnv.hud.drainEvents();
    assert.equal(events.length, 1);
    assert.equal(events[0].event, 'set_session_auto_mode');
    assert.equal(events[0].mode, mode);
    assert.equal(events[0].updateDefault, true);
    recordHudFrontendEvents(events, cfg, { dataDir });
    assert.equal(loadLastAutoMode(dataDir), mode);
    assert.equal(loadConfig(dataDir).backgroundKeeper.keepAliveUnder40, false);
    emptyEnv.hud.update(makeEmptySnap());
    assert.equal(emptyAutoBtn.textContent, label);
    assert.equal(emptyAutoBtn.getAttribute('data-on'), dataOn);
  }

  // 2. Per-session isolation + new-session inheritance across Session A -> Session B -> Session A -> Session C
  const cidA = 'eeeeeeee-5555-4555-8555-555555555551';
  const cidB = 'eeeeeeee-5555-4555-8555-555555555552';
  const cidC = 'eeeeeeee-5555-4555-8555-555555555553';
  const env = createQueuedComposerEnv({ cid: cidA, preUserQueued: false });
  t.after(env.cleanup);
  const viewEl = env.doc.querySelector('[data-testid="conversation-view"]');
  const switchTo = (cid) => {
    env.win.location.pathname = `/c/${cid}`;
    viewEl.setAttribute('data-cascade-id', cid);
    viewEl.setAttribute('data-chat-drop-id', cid);
    const base = buildConversationSnapshot(cid, loadConfig(dataDir), { dataDir });
    env.hud.update(makeNeonSnap(cid, {
      lastAutoMode: base.lastAutoMode,
      sessionAutoMode: base.sessionAutoMode,
      statsSummary: {
        windowDays: 7, sessionsCount: 5, turnsCount: 12, overallCacheHitRate: 0.98,
        totalCacheReadTokens: 1_200_000, totalUncachedInputTokens: 255_000, totalWorkNetTokens: 210_000, totalColdRefillTokens: 45_000,
        modelBreakdown: [{ model: 'gemini-4-neon-xhigh', turns: 12, cacheReadTokens: 1_200_000, workNetTokens: 210_000, coldRefillTokens: 45_000 }],
        autoCompactTotal: 2, manualAndFocusCompactTotal: 1, compactsVerifiedCount: 2, compactsPendingFollowUpCount: 1,
        verifiedCompactReducedTokens: 520_000, keepAliveCyclesCount: 3, keepAliveRedeemedCount: 2, keepAliveExpiredCount: 1,
        verifiedKeepAliveSavedTokens: 180_000, keepAliveCostTokens: 4_000, verifiedTotalSavedTokens: 700_000,
        modelTtlProfiles: [],
      },
    }));
  };

  const autoBtn = env.doc.querySelector('[data-auto-toggle]');
  switchTo(cidA);
  assert.equal(autoBtn.textContent, 'AUTO ON');
  // Click Session A: AUTO ON -> AUTOB ON (pins A=bg, updates default=bg)
  autoBtn.click();
  assert.equal(autoBtn.textContent, 'AUTOB ON');
  recordHudFrontendEvents(env.hud.drainEvents(), cfg, { dataDir });
  assert.equal(loadBgKeepAlivePrefs(dataDir)[cidA], true);
  assert.equal(loadLastAutoMode(dataDir), 'bg');
  assert.equal(env.hud.getPageState().bgKeepAliveEnabled, true);

  // Brand-new Session B inherits lastAutoMode ('bg') and pins itself to 'bg'
  switchTo(cidB);
  assert.equal(autoBtn.textContent, 'AUTOB ON');
  assert.equal(env.hud.getPageState().bgKeepAliveEnabled, true);

  // Click Session B: AUTOB ON -> AUTO OFF (pins B=off, updates default=off)
  autoBtn.click();
  assert.equal(autoBtn.textContent, 'AUTO OFF');
  recordHudFrontendEvents(env.hud.drainEvents(), cfg, { dataDir });
  assert.equal(loadAutoPrefs(dataDir)[cidB], false);
  assert.equal(loadBgKeepAlivePrefs(dataDir)[cidB], false);
  assert.equal(loadLastAutoMode(dataDir), 'off');

  // Return to Session A: MUST remain AUTOB ON (unaffected by Session B's click!)
  switchTo(cidA);
  assert.equal(autoBtn.textContent, 'AUTOB ON');
  assert.equal(env.hud.getPageState().autoEnabled, true);
  assert.equal(env.hud.getPageState().bgKeepAliveEnabled, true);

  // Brand-new Session C inherits latest default ('off')
  switchTo(cidC);
  assert.equal(autoBtn.textContent, 'AUTO OFF');
  assert.equal(env.hud.getPageState().autoEnabled, false);

  // 3. Single stats entry: countdown click is no-op; right-side 📊 button opens realized-savings panel
  const statsPanel = env.doc.querySelector('.cg-stats-panel');
  const statsBtn = env.doc.querySelector('.cg-stats-btn');
  assert.equal(statsBtn.textContent, '📊 实省 700k');
  assert.equal(statsPanel.hidden, true);
  env.doc.querySelector('.cg-ttl').click();
  assert.equal(statsPanel.hidden, true);
  statsBtn.click();
  assert.equal(statsPanel.hidden, false);
  assert.match(statsPanel.textContent, /全部会话（5 个 · 12 轮）/);
  assert.match(statsPanel.textContent, /缓存命中1\.20M直接复用缓存/);
  assert.match(statsPanel.textContent, /gemini-4-neon-xhigh/);
  assert.match(statsPanel.textContent, /实测已省/);
  assert.match(statsPanel.textContent, /压缩生效2\/3 次/);
  assert.match(statsPanel.textContent, /保活生效2\/3 次/);
  assert.match(statsPanel.querySelector('.cg-sp-note').textContent, /压缩后继续聊/);

  // 4. Bilingual EN/ZH auto-detection (including Lexical sibling placeholder on <html lang="en">) & live one-click toggle
  assert.equal(detectHudLocale('auto', { navLang: 'en-US' }), 'en');
  assert.equal(detectHudLocale('auto', { navLang: 'en-US', composerPlaceholder: '描述任务或提出问题' }), 'zh');
  assert.equal(detectHudLocale('auto', { navLang: 'zh-CN', composerPlaceholder: 'Describe a task or ask a question' }), 'en');
  assert.equal(detectHudLocale('en', { navLang: 'zh-CN' }), 'en');
  const lexBox = new MockEl('div');
  const lexEd = new MockEl('div');
  lexEd.textContent = 'user typed English';
  const lexPh = new MockEl('div');
  lexPh.textContent = '描述任务或提出问题';
  lexBox.appendChild(lexEd);
  lexBox.appendChild(lexPh);
  assert.equal(probeUiChromeLocale(null, lexBox, lexEd), 'zh');
  lexPh.textContent = 'Describe a task or ask a question';
  assert.equal(probeUiChromeLocale(null, lexBox, lexEd), 'en');
  const langBtn = statsPanel.querySelector('.cg-sp-lang-btn');
  assert.equal(langBtn.textContent, 'EN');
  langBtn.click();
  const langEvents = env.hud.drainEvents();
  assert.equal(langEvents[0].event, 'set_hud_language');
  assert.equal(langEvents[0].language, 'en');
  recordHudFrontendEvents(langEvents, cfg, { dataDir });
  assert.equal(loadConfig(dataDir).hud.language, 'en');
  assert.equal(statsBtn.textContent, '📊 Saved 700k');
  assert.match(statsPanel.textContent, /7-Day Usage & Savings/);
  assert.match(statsPanel.textContent, /All chats \(5 chats · 12 turns\)/);
  assert.match(statsPanel.textContent, /Cache Hit1\.20MReused cache/);
  assert.equal(statsPanel.querySelector('.cg-sp-lang-btn').textContent, '中');
  statsPanel.querySelector('.cg-sp-lang-btn').click();
  recordHudFrontendEvents(env.hud.drainEvents(), cfg, { dataDir });
  assert.equal(loadConfig(dataDir).hud.language, 'zh');
  assert.equal(statsBtn.textContent, '📊 实省 700k');

  // Non-valid mode guard on daemon event handler
  recordHudFrontendEvents([{ event: 'set_session_auto_mode', conversationId: cidA, mode: 'invalid', updateDefault: true }], cfg, { dataDir });
  assert.equal(loadLastAutoMode(dataDir), 'off');
  assert.equal(loadBgKeepAlivePrefs(dataDir)[cidA], true);
});

test('only a visible focused composer runs foreground actions and inactive page probes reject unsafe inputs', async (t) => {
  const cid = 'dddddddd-4444-4444-8444-444444444444';
  const env = createQueuedComposerEnv({ cid, queueMode: 'immediate', preUserQueued: false });
  t.after(env.cleanup);
  const snap = makeNeonSnap(cid, { autoCompactGraceSeconds: 0.02 });
  const banner = env.doc.querySelector('.cg-banner');
  const editor = env.box.querySelector('[data-lexical-editor]');
  const focus = (on) => { env.doc.hasFocus = () => on; env.win.dispatchEvent({ type: on ? 'focus' : 'blur' }); };
  for (const [hidden, focused] of [[false, false], [true, true]]) {
    env.doc.hidden = hidden; focus(focused);
    env.hud.update(snap);
    await new Promise((resolve) => setTimeout(resolve, 35));
    env.hud.update(snap);
    assert.equal(env.hud.getPageState().focused, false);
    assert.equal(banner.hidden, true);
    assert.equal(env.getSendClicks(), 0);
  }
  env.doc.hidden = false;
  focus(false);
  assert.equal(env.hud.getPageState().safeForBackground, true);
  editor.textContent = '待发送';
  assert.equal(env.hud.getPageState().safeForBackground, false);
  editor.textContent = '';
  const chip = new MockEl('div');
  chip.setAttribute('data-attachment-id', 'file');
  env.box.appendChild(chip);
  assert.equal(env.hud.getPageState().safeForBackground, false);
  chip.remove();
  const { row } = env.addQueuedRow('queued', 'draft');
  assert.equal(env.hud.getPageState().safeForBackground, false);
  row.remove();
  assert.equal(env.hud.getPageState().safeForBackground, true);
  focus(true);
  env.hud.update({ ...snap, nativeActionPending: true });
  assert.equal(banner.hidden, true);
  env.hud.update(snap);
  assert.equal(banner.hidden, false);
  await new Promise((resolve) => setTimeout(resolve, 35));
  env.hud.update(snap);
  assert.equal(editor.textContent, '/compact');
  focus(false);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(editor.textContent, '');
  assert.equal(env.getSendClicks(), 0);
});

test('architecture guardrails: strict file size ceiling, unidirectional layers, and clean IIFE assembly', () => {
  const walkFiles = (dir, out = []) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walkFiles(p, out);
      else if (/\.(?:mjs|js|css)$/.test(ent.name)) out.push(p);
    }
    return out;
  };

  // 1. Every source module under lib/, sidecars/hud-daemon/, scripts/ stays compact & LLM-readable
  for (const sub of ['lib', path.join('sidecars', 'hud-daemon'), 'scripts']) {
    for (const filePath of walkFiles(path.join(ROOT, sub))) {
      const rel = path.relative(ROOT, filePath).replace(/\\/g, '/');
      const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).length;
      const limit = filePath.endsWith('.css') ? 280 : 260;
      assert.ok(lines <= limit, `Source file ${rel} exceeded ${limit}-line guardrail (${lines} lines)`);
    }
  }

  // 2. Enforce unidirectional dependency rules between layers: core -> domain -> infra -> app
  const extractImports = (filePath) => {
    const raw = fs.readFileSync(filePath, 'utf8');
    return [...raw.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
  };
  for (const f of walkFiles(path.join(ROOT, 'lib', 'core'))) {
    for (const imp of extractImports(f)) {
      assert.ok(imp.startsWith('node:') || imp.startsWith('./'), `lib/core must not depend on upper layers: ${f} -> ${imp}`);
    }
  }
  for (const f of walkFiles(path.join(ROOT, 'lib', 'domain'))) {
    for (const imp of extractImports(f)) {
      assert.ok(!/\/(?:infra|app|sidecars)\//.test(imp), `lib/domain must stay pure (no infra/app): ${f} -> ${imp}`);
    }
  }
  for (const f of walkFiles(path.join(ROOT, 'lib', 'infra'))) {
    for (const imp of extractImports(f)) {
      assert.ok(!/\/(?:app|sidecars)\//.test(imp), `lib/infra must not depend on app/sidecars: ${f} -> ${imp}`);
    }
  }

  // 3. Assembled HUD browser IIFE parses cleanly and satisfies WCAG / UI invariants
  const src = assembleHudClientSource();
  assert.doesNotThrow(() => new vm.Script(src, { filename: 'hud-client-assembled.js' }));
  assert.doesNotMatch(src, /\.\s*title\s*=/);
  assert.match(src, /popover', 'hint'/);
  assert.match(src, /promoteNewlyQueuedCommand/);
  assert.match(src, /\.cg-hit\s*\{[^}]*text-overflow:\s*ellipsis/);
  assert.doesNotMatch(src, /executeDetourCompact/);
});
