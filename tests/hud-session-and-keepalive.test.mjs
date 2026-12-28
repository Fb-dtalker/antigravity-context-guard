import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { DEFAULT_CONFIG } from '../lib/domain/defaults.mjs';
import { resolveModelProfile } from '../lib/infra/config.mjs';
import { evaluateIdleAction, isKeepAliveSkippedForEpoch } from '../lib/domain/policy.mjs';
import { evaluateBackgroundConversation, buildBgSummary } from '../lib/domain/bg-policy.mjs';
import { loadKeepAliveSkips, saveKeepAliveSkip } from '../lib/infra/brain-store.mjs';
import {
  formatMMSS,
  formatK,
  resolveEffectiveSnapshot,
  resolveEffectiveKeepAliveSkipped,
  reconcileKeepAliveOverrides,
  filterBgSummaryWithOverrides,
} from '../sidecars/hud-daemon/client/state.js';
import { computeHudViewModel } from '../sidecars/hud-daemon/client/viewmodel.js';
import { MockEl, createMockDocument } from './helpers/mock-dom.mjs';
import { mkTmpDir, makeNeonSnap } from './helpers/fixtures.mjs';

test('HUD ViewModel, New Task & session switch isolation, and split-pane focus scoping', () => {
  const cidA = 'c98cf5c4-191f-4844-86c6-2dd1f82ec2a0';
  const cidB = 'e2b4a418-92dd-4042-b44e-d95db1271f5c';

  assert.equal(formatMMSS(125), '02:05');
  assert.equal(formatMMSS(3665), '1:01:05');
  assert.equal(formatK(1_260_000), '1.26M');

  const vmWarm = computeHudViewModel(makeNeonSnap(cidA, { totalContextTokens: 290_000, lastPlannerAtMs: 1_000_000 }), { nowMs: 1_180_000, version: '2.5.0' });
  assert.equal(vmWarm.state, 'ok');
  assert.match(vmWarm.ttlText, /^⚡ 失效倒计时 12:00$/);
  assert.match(vmWarm.nextActionText, /07:00 后自动裸 \/compact/);

  const vmExpired = computeHudViewModel(makeNeonSnap(cidA, { totalContextTokens: 290_000, lastPlannerAtMs: 1_000_000 }), { nowMs: 2_200_000, version: '2.5.0' });
  assert.equal(vmExpired.state, 'cold');
  assert.equal(vmExpired.suggestCompact, true);

  const vmFirstTurn = computeHudViewModel({ hasData: false, conversationId: cidA, isSyncing: false }, { streaming: true, version: '2.5.0' });
  assert.equal(vmFirstTurn.state, 'streaming');
  assert.equal(vmFirstTurn.ttlText, '● 生成中');

  // Snapshot isolation on New Task and A -> B switch
  const prevSnap = makeNeonSnap(cidA, { totalContextTokens: 315_000, statsSummary: { estimatedSavedRefillTokens: 1_990_000 }, detourCompactTarget: { conversationId: cidB } });
  const newSnap = resolveEffectiveSnapshot(prevSnap, '');
  assert.equal(newSnap.hasData, false);
  assert.equal(newSnap.detourCompactTarget, undefined);
  assert.equal(newSnap.statsSummary.estimatedSavedRefillTokens, 1_990_000);
  assert.equal(resolveEffectiveSnapshot(prevSnap, cidB).isSyncing, true);
  assert.equal(resolveEffectiveSnapshot(prevSnap, cidA), prevSnap);

  // DOM: New Task never inherits unselected sidebar rows; in-place switch clears stale CTX immediately
  const env = createMockDocument({ pathname: `/c/${cidA}` });
  const sidebar = new MockEl('aside');
  const sRowA = new MockEl('div');
  sRowA.setAttribute('data-testid', 'conversation-row-sidebar');
  sRowA.setAttribute('data-cascade-id', cidA);
  sRowA.setAttribute('data-selected', 'true');
  sidebar.appendChild(sRowA);
  env.bodyEl.appendChild(sidebar);

  const view = new MockEl('div');
  view.setAttribute('data-testid', 'conversation-view');
  view.setAttribute('data-cascade-id', cidA);
  view.setAttribute('data-chat-drop-id', cidA);
  const box = new MockEl('div');
  box.setAttribute('data-testid', 'agent-input-box');
  const ed = new MockEl('div');
  ed.setAttribute('data-lexical-editor', 'true');
  box.appendChild(ed);
  view.appendChild(box);
  env.bodyEl.appendChild(view);

  const hud = env.mountHud();
  assert.equal(hud.getConversationId(), cidA);
  hud.update(prevSnap);
  assert.match(env.doc.querySelector('[data-ag-ctx-guard="1"]').textContent, /CTX 62%/);

  env.win.location.pathname = '/';
  view.setAttribute('data-chat-drop-id', 'new-conversation');
  view.removeAttribute('data-testid');
  view.removeAttribute('data-cascade-id');
  sRowA.setAttribute('data-selected', 'false');
  env.win.dispatchEvent({ type: 'popstate' });
  assert.equal(hud.getConversationId(), '');
  assert.match(env.doc.querySelector('[data-ag-ctx-guard="1"]').textContent, /CTX 0%/);
  assert.doesNotMatch(env.doc.querySelector('[data-ag-ctx-guard="1"]').textContent, /62%/);
  env.cleanup();

  // Split-pane focus scoping & non-composer cleanup
  const split = createMockDocument({ pathname: `/c/${cidB}` });
  const makePane = (id, cid, unfocused, withStop) => {
    const pane = new MockEl('div');
    pane.setAttribute('data-pane-id', id);
    if (unfocused) pane.setAttribute('data-pane-unfocused', '');
    const v = new MockEl('div');
    v.setAttribute('data-testid', 'conversation-view');
    v.setAttribute('data-cascade-id', cid);
    v.setAttribute('data-chat-drop-id', cid);
    const b = new MockEl('div');
    b.setAttribute('data-testid', 'agent-input-box');
    const e = new MockEl('div');
    e.setAttribute('data-lexical-editor', 'true');
    b.appendChild(e);
    if (withStop) {
      const stop = new MockEl('button');
      stop.setAttribute('data-testid', 'input-cancel-button');
      b.appendChild(stop);
    }
    v.appendChild(b);
    pane.appendChild(v);
    return { pane, v };
  };
  const left = makePane('pane-1', cidA, true, true);
  const right = makePane('pane-2', cidB, false, false);
  const side = new MockEl('div');
  side.setAttribute('data-testid', 'side-question-panel');
  const sideStop = new MockEl('button');
  sideStop.setAttribute('data-testid', 'cancel-button');
  side.appendChild(sideStop);
  split.bodyEl.appendChild(left.pane);
  split.bodyEl.appendChild(right.pane);
  split.bodyEl.appendChild(side);

  const shud = split.mountHud();
  assert.equal(shud.getPageState().conversationId, cidB);
  assert.equal(shud.getPageState().streaming, false);

  left.pane.removeAttribute('data-pane-unfocused');
  right.pane.setAttribute('data-pane-unfocused', '');
  split.win.dispatchEvent({ type: 'focus' });
  assert.equal(shud.getPageState().conversationId, cidA);
  assert.equal(shud.getPageState().streaming, true);

  const styleNode = split.doc.getElementById('ag-ctx-guard-style');
  const writesBefore = styleNode.textWriteCount;
  shud.update({ hasData: false, conversationId: cidA });
  assert.equal(styleNode.textWriteCount, writesBefore);

  left.pane.remove();
  right.pane.remove();
  split.win.location.pathname = '/settings';
  split.win.dispatchEvent({ type: 'popstate' });
  assert.equal(shud.getConversationId(), '');
  assert.equal(split.doc.querySelector('[data-ag-ctx-guard="1"]'), null);
  split.cleanup();
});

test('light-context (<40%) manual stop-keepalive: policy, persistence, auto-resume, HUD pill, and bg menu', () => {
  const neon = resolveModelProfile('gemini-4-neon-xhigh', DEFAULT_CONFIG);
  const cid = 'aaaaaaaa-1111-4111-8111-111111111111';
  const cidLightBg = 'bbbbbbbb-2222-4222-8222-222222222222';
  const cidHeavyBg = 'cccccccc-3333-4333-8333-333333333333';
  const nowMs = 1_750_000_000_000;
  const t1 = nowMs - 1250_000;
  const t2 = nowMs - 120_000;

  // Policy: stops <40% keepalive, never blocks >=40% auto-compact
  assert.equal(evaluateIdleAction({ totalContextTokens: 120_000, contextCapTokens: 512_000, idleSec: 1250, profile: neon, config: DEFAULT_CONFIG, keepAliveSkipped: true }).reason, 'keepalive-skipped-by-user');
  assert.equal(evaluateIdleAction({ totalContextTokens: 250_000, contextCapTokens: 512_000, idleSec: 650, profile: neon, config: DEFAULT_CONFIG, keepAliveSkipped: true }).action, 'compact');

  // Epoch persistence & auto-resume
  const tmpDir = mkTmpDir();
  saveKeepAliveSkip(tmpDir, 'not-a-uuid', t1);
  assert.deepEqual(loadKeepAliveSkips(tmpDir), {});
  saveKeepAliveSkip(tmpDir, cidLightBg, t1);
  assert.equal(isKeepAliveSkippedForEpoch(t1, t1), true);
  assert.equal(isKeepAliveSkippedForEpoch(t1, t2), false);

  const bgStats = { exists: true, lastPlannerStepIndex: 4, model: 'gemini-4-neon-xhigh', totalContextTokens: 120_000, lastPlannerAtMs: t1, idleSec: 1250, consecutiveKeepAlivePings: 0, isPostCompactEstimate: false };
  assert.equal(evaluateBackgroundConversation({ conversation: { id: cidLightBg, title: 'Light' }, stats: bgStats, config: DEFAULT_CONFIG, nowMs, keepAliveSkips: loadKeepAliveSkips(tmpDir) }), null);
  const resumed = evaluateBackgroundConversation({ conversation: { id: cidLightBg, title: 'Light' }, stats: { ...bgStats, lastPlannerAtMs: t2, idleSec: 120 }, config: DEFAULT_CONFIG, nowMs, keepAliveSkips: loadKeepAliveSkips(tmpDir) });
  assert.equal(buildBgSummary([resumed]).items[0].lastPlannerAtMs, t2);

  // Override helpers
  const baseLight = makeNeonSnap(cid, { totalContextTokens: 120_000, lastPlannerAtMs: t1, idleSec: 1250, profile: { id: 'gemini-neon', label: 'Gemini Neon', warnAtSec: 960, actionAtSec: 1200, expirySec: 1560, compactIdleModerateSec: 600, compactIdleHeavySec: 300, autoEnabledByDefault: true } });
  const ov = new Map([[cid, { conversationId: cid, skipEpochMs: t1, expiresAt: nowMs + 8000 }]]);
  assert.equal(resolveEffectiveKeepAliveSkipped(baseLight, ov.get(cid), nowMs), true);
  reconcileKeepAliveOverrides(ov, { ...baseLight, keepAliveSkippedEpochMs: t1 }, nowMs);
  assert.equal(ov.size, 0);

  const bgMixed = {
    monitoredCount: 2, needsCompactCount: 1, keptAliveCount: 1,
    items: [
      { conversationId: cidLightBg, title: 'LightBG', contextPct: 24, remainingSec: 400, tier: 'light', lastPlannerAtMs: t1, pings: 1, maxPings: 2, needsCompact: false },
      { conversationId: cidHeavyBg, title: 'HeavyBG', contextPct: 72, remainingSec: 300, tier: 'heavy', lastPlannerAtMs: t1, pings: 0, maxPings: 2, needsCompact: true },
    ],
  };
  assert.equal(filterBgSummaryWithOverrides(bgMixed, new Map([[cidLightBg, { conversationId: cidLightBg, skipEpochMs: t1, expiresAt: nowMs + 8000 }]]), nowMs).items.length, 1);

  // HUD pill click -> cancels active keepalive grace, emits event, undo, auto-resume, and non-nested bg menu button
  const env = createMockDocument({ pathname: `/c/${cid}` });
  const v = new MockEl('div');
  v.setAttribute('data-testid', 'conversation-view');
  v.setAttribute('data-cascade-id', cid);
  v.setAttribute('data-chat-drop-id', cid);
  const b = new MockEl('div');
  b.setAttribute('data-testid', 'agent-input-box');
  const e = new MockEl('div');
  e.setAttribute('data-lexical-editor', 'true');
  b.appendChild(e);
  v.appendChild(b);
  env.bodyEl.appendChild(v);

  const hud = env.mountHud();
  const liveNow = Date.now();
  const liveT1 = liveNow - 1250_000;
  const liveSnap = { ...baseLight, lastPlannerAtMs: liveT1, bgSummary: { ...bgMixed, items: bgMixed.items.map((x) => ({ ...x, lastPlannerAtMs: liveT1 })) } };
  hud.update(liveSnap);

  const kaBtn = env.doc.querySelector('.cg-ka-btn');
  const banner = env.doc.querySelector('.cg-banner');
  assert.equal(kaBtn.textContent, '保活 0/2');
  assert.equal(banner.hidden, false);

  kaBtn.click();
  assert.equal(kaBtn.textContent, '已停保活');
  assert.equal(banner.hidden, true);
  assert.equal(hud.drainEvents()[0].skipEpochMs, liveT1);

  kaBtn.click();
  assert.equal(kaBtn.textContent, '保活 0/2');
  assert.equal(hud.drainEvents()[0].skipEpochMs, 0);

  env.doc.querySelector('.cg-bg-badge').click();
  const skipBtns = env.doc.querySelectorAll('.cg-bg-skip-btn');
  assert.equal(skipBtns.length, 1);
  assert.equal(skipBtns[0].closest('.cg-bg-row'), null);
  skipBtns[0].click();
  assert.equal(hud.drainEvents()[0].conversationId, cidLightBg);

  env.cleanup();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
