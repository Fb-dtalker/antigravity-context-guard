import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { DEFAULT_CONFIG } from '../lib/domain/defaults.mjs';
import {
  isAgentApiModelUnsupported,
  evaluateBackgroundConversation,
  selectDetourCompactTarget,
  buildBgSummary,
} from '../lib/domain/bg-policy.mjs';
import { resolveAgentApiCommand, getConversationViaService } from '../lib/infra/agentapi.mjs';
import { loadAutoPrefs, saveAutoPref } from '../lib/infra/brain-store.mjs';
import { isEligibleAntigravityPage } from '../sidecars/hud-daemon/cdp.mjs';
import { selectDetourAssignmentForPages } from '../sidecars/hud-daemon/detour.mjs';
import { ROOT, mkTmpDir } from './helpers/fixtures.mjs';

test('background policy evaluates 3 tiers, Orchestrator detour keepalive, sidebar & cooldown filters', () => {
  const nowMs = Date.parse('2026-12-25T07:00:00Z');
  const fgVisible = new Set(['11111111-1111-1111-1111-111111111111']);
  const fgHidden = new Set(['22222222-2222-2222-2222-222222222222']);

  const heavyBg = evaluateBackgroundConversation({
    conversation: { id: '33333333-3333-3333-3333-333333333333', title: 'HeavyRepo', runState: 'RUN_STATE_IDLE' },
    stats: { exists: true, lastPlannerStepIndex: 20, lastPlannerAtMs: nowMs - 310_000, idleSec: 310, model: 'gemini-4-neon-xhigh', totalContextTokens: 420_000, consecutiveKeepAlivePings: 0 },
    config: DEFAULT_CONFIG, nowMs, fgVisibleIds: fgVisible, fgHiddenIds: fgHidden,
  });
  assert.equal(heavyBg.action, 'detour-compact');
  assert.equal(heavyBg.needsRescueKeepAlive, false);

  const modNearTtl = evaluateBackgroundConversation({
    conversation: { id: '44444444-4444-4444-4444-444444444444', title: 'ModRepo', runState: 'RUN_STATE_IDLE' },
    stats: { exists: true, lastPlannerStepIndex: 15, lastPlannerAtMs: nowMs - 1210_000, idleSec: 1210, model: 'gemini-4-neon-xhigh', totalContextTokens: 256_000, consecutiveKeepAlivePings: 0 },
    config: DEFAULT_CONFIG, nowMs, fgVisibleIds: fgVisible, fgHiddenIds: fgHidden,
  });
  assert.equal(modNearTtl.action, 'detour-compact');
  assert.equal(modNearTtl.needsRescueKeepAlive, false);

  const modOptIn = evaluateBackgroundConversation({
    conversation: { id: '44444444-4444-4444-4444-444444444444', title: 'ModRepo', runState: 'RUN_STATE_IDLE' },
    stats: { exists: true, lastPlannerStepIndex: 15, lastPlannerAtMs: nowMs - 1210_000, idleSec: 1210, model: 'gemini-4-neon-xhigh', totalContextTokens: 256_000, consecutiveKeepAlivePings: 0 },
    config: { ...DEFAULT_CONFIG, backgroundKeeper: { ...DEFAULT_CONFIG.backgroundKeeper, rescueHeavyWithOnePing: true } },
    nowMs, fgVisibleIds: fgVisible, fgHiddenIds: fgHidden,
  });
  assert.equal(modOptIn.needsRescueKeepAlive, true);

  // Default v2.6.0: minimized window does NOT fire agentapi keepalive (avoids 0% prefix-mismatch cold refill)
  const lightMin = evaluateBackgroundConversation({
    conversation: { id: '22222222-2222-2222-2222-222222222222', title: 'MinWin', runState: 'RUN_STATE_IDLE' },
    stats: { exists: true, lastPlannerStepIndex: 8, lastPlannerAtMs: nowMs - 1210_000, idleSec: 1210, model: 'gemini-4-neon-xhigh', totalContextTokens: 90_000, consecutiveKeepAlivePings: 0 },
    config: DEFAULT_CONFIG, nowMs, fgVisibleIds: fgVisible, fgHiddenIds: fgHidden,
  });
  assert.equal(lightMin.action, 'monitor');
  assert.equal(lightMin.isMinimizedFg, true);

  // Regular background <40% Neon routes to native UI detour-keepalive by default
  const lightBgNeon = evaluateBackgroundConversation({
    conversation: { id: '77777777-7777-7777-7777-777777777777', title: 'LightNeon', runState: 'RUN_STATE_IDLE' },
    stats: { exists: true, lastPlannerStepIndex: 8, lastPlannerAtMs: nowMs - 1210_000, idleSec: 1210, model: 'gemini-4-neon-xhigh', totalContextTokens: 90_000, consecutiveKeepAlivePings: 0 },
    config: DEFAULT_CONFIG, nowMs, fgVisibleIds: fgVisible, fgHiddenIds: fgHidden,
  });
  assert.equal(lightBgNeon.action, 'detour-keepalive');
  assert.equal(lightBgNeon.detourKeepAliveEligible, true);

  // Opt-in legacy useAgentApiKeepAlive still uses agentapi for Neon while blocking all gemini-helium-* models
  const lightMinOptIn = evaluateBackgroundConversation({
    conversation: { id: '22222222-2222-2222-2222-222222222222', title: 'MinWin', runState: 'RUN_STATE_IDLE' },
    stats: { exists: true, lastPlannerStepIndex: 8, lastPlannerAtMs: nowMs - 1210_000, idleSec: 1210, model: 'gemini-4-neon-xhigh', totalContextTokens: 90_000, consecutiveKeepAlivePings: 0 },
    config: { ...DEFAULT_CONFIG, backgroundKeeper: { ...DEFAULT_CONFIG.backgroundKeeper, useAgentApiKeepAlive: true } },
    nowMs, fgVisibleIds: fgVisible, fgHiddenIds: fgHidden,
  });
  assert.equal(lightMinOptIn.action, 'keepalive');

  assert.equal(isAgentApiModelUnsupported('gemini-helium-xhigh'), true);
  assert.equal(isAgentApiModelUnsupported('gemini-helium-medium'), true);
  assert.equal(isAgentApiModelUnsupported('gemini-4-neon-xhigh'), false);
  assert.equal(isAgentApiModelUnsupported('custom-preview', new Set(['custom-preview'])), true);

  const orchLightBg = evaluateBackgroundConversation({
    conversation: { id: '66666666-6666-6666-6666-666666666666', title: 'OrchLight', runState: 'RUN_STATE_IDLE' },
    stats: { exists: true, lastPlannerStepIndex: 12, lastPlannerAtMs: nowMs - 1210_000, idleSec: 1210, model: 'gemini-helium-xhigh', totalContextTokens: 120_000, consecutiveKeepAlivePings: 0 },
    config: DEFAULT_CONFIG, nowMs, fgVisibleIds: fgVisible, fgHiddenIds: fgHidden,
  });
  assert.equal(orchLightBg.action, 'detour-keepalive');

  assert.equal(selectDetourCompactTarget([orchLightBg, modNearTtl]).detourKind, 'compact');
  assert.equal(selectDetourCompactTarget([orchLightBg, lightMin]).detourKind, 'keepalive');
  assert.equal(selectDetourCompactTarget([lightMin, modNearTtl, heavyBg]).title, 'HeavyRepo');

  const sidebarOnlyMod = new Set(['44444444-4444-4444-4444-444444444444']);
  assert.equal(selectDetourCompactTarget([lightMin, modNearTtl, heavyBg], { visibleSidebarIds: sidebarOnlyMod, nowMs }).title, 'ModRepo');
  const cooldownMap = new Map([['44444444-4444-4444-4444-444444444444', nowMs + 120_000]]);
  assert.equal(selectDetourCompactTarget([lightMin, modNearTtl, heavyBg], { visibleSidebarIds: sidebarOnlyMod, cooldownUntilByConv: cooldownMap, nowMs }), null);

  const summary = buildBgSummary([lightMin, modNearTtl, heavyBg], { allVisibleSidebarIds: sidebarOnlyMod, cooldownUntilByConv: cooldownMap, nowMs });
  assert.equal(summary.monitoredCount, 2);
  assert.equal(summary.items.find((x) => x.title === 'HeavyRepo').detourState, 'not-in-sidebar');
  assert.equal(summary.items.find((x) => x.title === 'ModRepo').detourState, 'cooldown');

  // Visible FG or AUTO OFF -> null
  assert.equal(evaluateBackgroundConversation({
    conversation: { id: '11111111-1111-1111-1111-111111111111', title: 'FG', runState: 'RUN_STATE_IDLE' },
    stats: { exists: true, lastPlannerStepIndex: 1, lastPlannerAtMs: nowMs - 500_000, idleSec: 500, model: 'gemini-4-neon-xhigh', totalContextTokens: 420_000, consecutiveKeepAlivePings: 0 },
    config: DEFAULT_CONFIG, nowMs, fgVisibleIds: fgVisible,
  }), null);
  assert.equal(evaluateBackgroundConversation({
    conversation: { id: '55555555-5555-5555-5555-555555555555', title: 'OptOut', runState: 'RUN_STATE_IDLE' },
    stats: { exists: true, lastPlannerStepIndex: 1, lastPlannerAtMs: nowMs - 500_000, idleSec: 500, model: 'gemini-4-neon-xhigh', totalContextTokens: 420_000, consecutiveKeepAlivePings: 0 },
    config: DEFAULT_CONFIG, nowMs, autoPrefs: { '55555555-5555-5555-5555-555555555555': false },
  }), null);
});

test('daemon page filter, multi-window detour assignment, agentapi subcommand & GetConversation RPC', async () => {
  const cidA = '11111111-1111-4111-8111-111111111111';
  const cidB = '22222222-2222-4222-8222-222222222222';
  const cidBg = '33333333-3333-4333-8333-333333333333';

  assert.equal(isEligibleAntigravityPage({ type: 'page', title: 'Antigravity', url: 'http://127.0.0.1:14124/', webSocketDebuggerUrl: 'ws://1' }), true);
  assert.equal(isEligibleAntigravityPage({ type: 'page', title: 'Chat - Antigravity', url: `http://127.0.0.1:14124/c/${cidA}`, webSocketDebuggerUrl: 'ws://1' }), true);
  assert.equal(isEligibleAntigravityPage({ type: 'page', title: 'Terminal - Antigravity', url: 'http://127.0.0.1:14124/terminal-standalone', webSocketDebuggerUrl: 'ws://1' }), false);
  assert.equal(isEligibleAntigravityPage({ type: 'page', title: 'Settings - Antigravity', url: 'http://127.0.0.1:14124/settings-standalone', webSocketDebuggerUrl: 'ws://1' }), false);

  const bgItem = {
    conversationId: cidBg, title: 'HeavyBg', model: 'gemini-4-neon-xhigh',
    totalContextTokens: 360_000, contextPct: 70, tier: 'heavy', epochKey: `${cidBg}:1000`,
    remainingSec: 600, detourCompactEligible: true, detourKeepAliveEligible: false, isMinimizedFg: false,
  };
  const sidebarWithBg = new Set([cidA, cidB, cidBg]);

  const assign1 = selectDetourAssignmentForPages(
    [
      { wsUrl: 'ws://new-task', cid: '', hidden: false, streaming: false, editorEmpty: true, detourBusy: false, globalIdleSec: 120, sidebarIds: sidebarWithBg, visibleCids: new Set() },
      { wsUrl: 'ws://idle-b', cid: cidB, hidden: false, streaming: false, editorEmpty: true, detourBusy: false, globalIdleSec: 90, sidebarIds: sidebarWithBg, visibleCids: new Set([cidB]) },
    ],
    [bgItem],
    { globalIdleBeforeDetourSec: 60 },
  );
  assert.equal(assign1.targetByWsUrl.get('ws://idle-b')?.conversationId, cidBg);

  // Active interaction in another visible window defers detour globally
  const assignActive = selectDetourAssignmentForPages(
    [
      { wsUrl: 'ws://active', cid: cidA, hidden: false, streaming: false, editorEmpty: true, detourBusy: false, globalIdleSec: 5, sidebarIds: sidebarWithBg, visibleCids: new Set([cidA]) },
      { wsUrl: 'ws://idle', cid: cidB, hidden: false, streaming: false, editorEmpty: true, detourBusy: false, globalIdleSec: 180, sidebarIds: sidebarWithBg, visibleCids: new Set([cidB]) },
    ],
    [bgItem],
    { globalIdleBeforeDetourSec: 60 },
  );
  assert.equal(assignActive.assignedTarget, null);

  // Target already open in split pane -> never detour to it
  const assignVisible = selectDetourAssignmentForPages(
    [{ wsUrl: 'ws://split', cid: cidB, hidden: false, streaming: false, editorEmpty: true, detourBusy: false, globalIdleSec: 120, sidebarIds: sidebarWithBg, visibleCids: new Set([cidB, cidBg]) }],
    [bgItem],
    { globalIdleBeforeDetourSec: 60 },
  );
  assert.equal(assignVisible.assignedTarget, null);

  // agentapi exe resolution, autoPrefs roundtrip, and top-level GetConversation response
  const tmp = mkTmpDir();
  const fakeLs = path.join(tmp, 'language_server.exe');
  fs.writeFileSync(fakeLs, '', 'utf8');
  const resolved = resolveAgentApiCommand({ ANTIGRAVITY_AGENTAPI_EXE: fakeLs });
  assert.equal(resolved.exe, fakeLs);
  assert.deepEqual(resolved.prefixArgs, ['agentapi']);

  saveAutoPref(tmp, cidA, false);
  assert.equal(loadAutoPrefs(tmp)[cidA], false);

  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ id: cidA, state: { runState: 'RUN_STATE_RUNNING' } }) });
    const convRes = await getConversationViaService(cidA, { env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9999', ANTIGRAVITY_CSRF_TOKEN: 'tok' } });
    assert.equal(convRes.ok, true);
    assert.equal(convRes.conversation?.state?.runState, 'RUN_STATE_RUNNING');
  } finally {
    globalThis.fetch = origFetch;
  }

  // Daemon locks --model on background keepalive so agentapi never falls back to default model
  const bgRunnerSrc = fs.readFileSync(path.join(ROOT, 'sidecars', 'hud-daemon', 'bg-runner.mjs'), 'utf8');
  assert.match(bgRunnerSrc, /sendMessageAsUser\(item\.conversationId,\s*keepWarmPrompt,\s*\{\s*model:\s*targetModel\s*\}\)/);
});
