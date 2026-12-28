import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { DEFAULT_CONFIG } from '../lib/domain/defaults.mjs';
import { evaluateBackgroundConversation, buildBgSummary } from '../lib/domain/bg-policy.mjs';
import { getConversationViaService } from '../lib/infra/agentapi.mjs';
import { isEligibleAntigravityPage, listEligiblePages, protectedConversationIds } from '../sidecars/hud-daemon/main.mjs';
import { createBackgroundRunner } from '../sidecars/hud-daemon/bg-runner.mjs';
import { getConfigPath, getTelemetryPath } from '../lib/infra/config.mjs';
import { getTranscriptPath, saveAutoPref, saveBgKeepAlivePref, saveKeepAliveSkip } from '../lib/infra/brain-store.mjs';
import { readJsonlRecords, writeJsonAtomic } from '../lib/core/fs-store.mjs';
import { ROOT, mkTmpDir, writeJsonl } from './helpers/fixtures.mjs';

const lightId = '11111111-1111-4111-8111-111111111111';
const heavyId = '22222222-2222-4222-8222-222222222222';
const model = 'gemini-4-neon-xhigh';
const config = {
  ...DEFAULT_CONFIG,
  backgroundKeeper: { ...DEFAULT_CONFIG.backgroundKeeper, keepAliveUnder40: true, useAgentApiKeepAlive: true, rescueHeavyWithOnePing: true },
  idleAutoCompact: { ...DEFAULT_CONFIG.idleAutoCompact, backgroundDetourEnabled: true },
};
const nowMs = Date.now();
const evaluate = (tokens, idleSec, overrides = {}, stats = {}) => evaluateBackgroundConversation({
  conversation: { id: lightId, runState: 'RUN_STATE_IDLE' }, nowMs, config,
  stats: {
    exists: true, lastPlannerStepIndex: 8, lastPlannerAtMs: nowMs - idleSec * 1000, model,
    totalContextTokens: tokens, consecutiveKeepAlivePings: 0, ...stats,
  },
  ...overrides,
});

test('background thresholds are unrounded, model-specific and independent of legacy rescue and transport flags', () => {
  assert.equal(evaluate(204799, 1200, { config: DEFAULT_CONFIG }).action, 'monitor');
  assert.equal(evaluate(204799, 1200, { config: DEFAULT_CONFIG, bgKeepAlivePrefs: { [lightId]: true } }).action, 'keepalive');
  assert.equal(evaluate(204799, 1200, { config: DEFAULT_CONFIG, bgKeepAlivePrefs: { [heavyId]: true } }).action, 'monitor');
  assert.equal(evaluate(204799, 1200, { bgKeepAlivePrefs: { [lightId]: false } }).action, 'monitor');
  assert.equal(evaluate(204799, 1199).action, 'monitor');
  assert.equal(evaluate(204799, 1200).action, 'keepalive');
  assert.equal(evaluate(204800, 599).action, 'monitor');
  assert.equal(evaluate(204800, 600).action, 'compact');
  assert.equal(evaluate(358399, 300).action, 'monitor');
  assert.equal(evaluate(358400, 300).action, 'compact');
  assert.equal(evaluate(358400, 1210).action, 'compact');
  assert.equal(evaluate(358400, 1210, { config: { ...config, idleAutoCompact: { enabled: false } } }).action, 'monitor');
  assert.equal(evaluate(100000, 210, {}, { model: 'claude-sonnet' }).action, 'keepalive');
  assert.equal(evaluate(358400, 150, {}, { model: 'gemini-hydrogen' }).action, 'compact');
  assert.equal(evaluate(100000, 1200, {}, { consecutiveKeepAlivePings: 2 }).action, 'monitor');
  assert.equal(evaluate(100000, 1200, {}, { model: 'gemini-helium-xhigh' }).action, 'keepalive');
  const summary = buildBgSummary([evaluate(100000, 1200), evaluate(358400, 300)]);
  assert.deepEqual(summary.items.map(x => [x.needsCompact, x.needsKeepAlive, x.nativeState]),
    [[true, false, 'ready'], [false, true, 'ready']]);
});

test('exclude foreground, AUTO off, skipped, expired, pending, archived, child and post-compact conversations', () => {
  for (const override of [
    { fgVisibleIds: new Set([lightId]) },
    { autoPrefs: { [lightId]: false } },
    { keepAliveSkips: { [lightId]: nowMs } },
    ...[{ archived: true }, { parentConversationId: heavyId }, { runState: 'RUN_STATE_RUNNING' },
      { runState: 'RUN_STATE_CANCELLING' }].map(x => ({ conversation: { id: lightId, ...x } })),
  ]) assert.equal(evaluate(100000, 1200, override), null);
  assert.equal(evaluate(358400, 300, { keepAliveSkips: { [lightId]: nowMs } }).action, 'compact');
  assert.equal(evaluate(400000, 1560), null);
  assert.equal(evaluate(400000, 1500, {}, { lastUserStepIndex: 9 }), null);
  assert.equal(evaluate(400000, 1500, {}, { isPostCompactEstimate: true }), null);
});

test('only idle, safe, inactive current views are eligible across all mounted windows', () => {
  const inactive = { cid: lightId, visibleCids: new Set([lightId, heavyId]), focused: false, safeForBackground: true };
  assert.deepEqual(protectedConversationIds([inactive]), new Set([heavyId]));
  for (const extra of [{ focused: true }, { focused: undefined }, { safeForBackground: false }, { safeForBackground: undefined }]) {
    assert.deepEqual(protectedConversationIds([inactive, { ...inactive, ...extra }]), new Set([heavyId, lightId]));
  }
  const target = { type: 'page', title: 'Antigravity', webSocketDebuggerUrl: 'ws://1' };
  for (const route of ['/', '/c/' + lightId, '/terminal-standalone', '/settings-standalone']) {
    assert.equal(isEligibleAntigravityPage({ ...target, url: 'http://127.0.0.1:14124' + route }), !route.includes('standalone'));
  }
});

function setup({ ids = [lightId], once, cfg = config, getConversation, canSendInBackground, prepare, result } = {}) {
  const dataDir = mkTmpDir(), brainRoot = path.join(dataDir, 'brain');
  writeJsonAtomic(getConfigPath(dataDir), cfg);
  const conversations = ids.map(id => ({ id, state: { runState: 'RUN_STATE_IDLE' } }));
  const transcript = id => getTranscriptPath(id, brainRoot);
  for (const id of ids) {
    const date = new Date(Date.now() - 1210_000);
    writeJsonl(transcript(id), [{
      step_index: 8, type: 'PLANNER_RESPONSE', model, created_at: date.toISOString(), input_tokens: 2000,
      cache_read_tokens: id === heavyId ? 395000 : 100000, output_tokens: 10,
    }]);
    fs.utimesSync(transcript(id), date, date);
  }
  const attempts = [], writes = [];
  const runner = createBackgroundRunner({
    dataDir, brainRoot, once,
    listConversations: async () => ({ ok: true, conversations }),
    getConversation: getConversation ?? (async cid => ({ ok: true, conversation: conversations.find(x => x.id === cid) })),
    canSendInBackground: canSendInBackground ?? (async () => true),
    async executeNative(opts) {
      attempts.push(opts);
      await prepare?.({ opts, dataDir, transcript });
      if (!await opts.beforeSend()) return { status: 'skipped', reason: 'target-changed' };
      writes.push(opts);
      return result ?? { ok: true, status: 'verified', stepIndex: 10, cacheReadTokens: 95000, inputTokens: 2000 };
    },
  });
  return { dataDir, attempts, writes, runner, events: () => readJsonlRecords(getTelemetryPath(dataDir)), scan: (ids, opts) => runner.maybeScan(cfg, ids, opts) };
}

test('single native action per cycle, compact priority, verified telemetry only, no fallback', async () => {
  const pair = setup({ ids: [lightId, heavyId] });
  await pair.scan();
  assert.deepEqual(pair.writes.map(x => [x.action, x.conversationId, x.lastPlannerStepIndex]), [['compact', heavyId, 8]]);
  assert.equal(pair.events()[0].event, 'auto_compact_native');
  const single = setup();
  await single.scan();
  assert.equal(single.writes[0].action, 'keepalive');
  assert.equal(single.writes[0].model, model);
  assert.equal(single.writes[0].keepWarmPrompt, config.hud.keepWarmPrompt);
  assert.equal(single.events()[0].event, 'bg_keepalive');
  for (const status of ['unknown', 'failed', 'skipped']) {
    const env = setup({ result: { ok: false, status } });
    await env.scan();
    env.runner.onKeepAliveSkipUpdated(lightId, 0);
    await env.scan();
    assert.equal(env.attempts.length, 1);
    assert.equal(env.events()[0].event, 'native_action_' + status);
    assert.equal(env.runner.getSummary().items[0].nativeState, status);
  }
  for (const file of ['main.mjs', 'bg-runner.mjs']) {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'sidecars', 'hud-daemon', file), 'utf8'),
      /sendMessageAsUser|execAgentApi|selectDetour|detourCompactTarget/);
  }
});

test('scan-only and protected sessions do not prepare a write', async () => {
  for (const [opts, blocked, scanOpts] of [
    [{ once: true }], [{}, new Set([lightId])], [{}, undefined, { allowActions: false }],
    [{ cfg: DEFAULT_CONFIG }], [{ cfg: { ...config, backgroundKeeper: { enabled: false } } }],
  ]) {
    const env = setup(opts);
    await env.scan(blocked, scanOpts);
    assert.equal(env.attempts.length, 0);
  }
});

test('final preflight rejects stale state, focus changes, pending input, and late preference changes', async () => {
  for (const opts of [
    { canSendInBackground: async () => false },
    { canSendInBackground: async () => { throw new Error('window disappeared'); } },
    { getConversation: async () => ({ ok: false }) },
    { getConversation: async () => ({ ok: true, conversation: { id: heavyId, state: { runState: 'RUN_STATE_IDLE' } } }) },
    { getConversation: async () => ({ ok: true, conversation: { id: lightId, state: { runState: 'RUN_STATE_RUNNING' } } }) },
    { prepare: ({ dataDir }) => saveAutoPref(dataDir, lightId, false) },
    { prepare: ({ dataDir, opts }) => saveKeepAliveSkip(dataDir, lightId, opts.lastPlannerAtMs) },
    { prepare: ({ dataDir }) => writeJsonAtomic(getConfigPath(dataDir), DEFAULT_CONFIG) },
    { prepare: ({ transcript }) => {
      const file = transcript(lightId);
      const old = fs.statSync(file).mtime;
      fs.appendFileSync(file, JSON.stringify({ type: 'USER_INPUT', step_index: 9 }) + '\n');
      fs.utimesSync(file, old, old);
    } },
  ]) {
    const env = setup(opts);
    await env.scan();
    assert.equal(env.attempts.length, 1);
    assert.equal(env.writes.length, 0);
    assert.equal(env.events()[0].event, 'native_action_skipped');
  }
});

test('damaged config or preferences cannot silently re-enable a background action', async () => {
  for (const [name, contents] of [
    ['config.json', '{'], ['config.json', '{"backgroundKeeper":{"enabled":"false"}}'],
    ['auto-prefs.json', '{'], ['auto-prefs.json', JSON.stringify({ [heavyId]: 'false' })],
    ['bg-keepalive-prefs.json', '{'], ['bg-keepalive-prefs.json', JSON.stringify({ [heavyId]: 'true' })],
    ['keepalive-skips.json', '[]'], ['keepalive-skips.json', JSON.stringify({ [heavyId]: 'invalid' })],
  ]) {
    const env = setup({
      ids: [heavyId],
      prepare: ({ dataDir }) => fs.writeFileSync(path.join(dataDir, name), contents),
    });
    await env.scan();
    assert.equal(env.attempts.length, 1);
    assert.equal(env.writes.length, 0);
  }
});

test('per-session bgKeepAlivePrefs enables native keepalive only for pinned AUTOB sessions', async () => {
  const otherLightId = '33333333-3333-4333-8333-333333333333';
  const env = setup({
    ids: [lightId, otherLightId],
    cfg: DEFAULT_CONFIG,
    prepare: ({ dataDir }) => saveBgKeepAlivePref(dataDir, lightId, true),
  });
  // Pre-seed per-session AUTOB before scan; otherLightId stays unpinned (off under DEFAULT_CONFIG)
  saveBgKeepAlivePref(env.dataDir, lightId, true);
  await env.scan();
  assert.deepEqual(env.writes.map((x) => [x.action, x.conversationId]), [['keepalive', lightId]]);
});

test('ConversationService reads top-level response with mock loopback fetch', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ id: lightId, state: { runState: 'RUN_STATE_RUNNING' } }));
  const res = await getConversationViaService(lightId, { env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9999', ANTIGRAVITY_CSRF_TOKEN: 'tok' } });
  assert.equal(res.ok, true);
  assert.equal(res.conversation.state.runState, 'RUN_STATE_RUNNING');
});

test('HUD discovery rejects redirects, misleading loopback names and foreign debugger sockets', async t => {
  const target = { type: 'page', title: 'Antigravity', webSocketDebuggerUrl: 'ws://other.invalid:5555/page' };
  for (const url of ['http://localhost.invalid/', 'http://127.0.0.1@other.invalid/', 'https://localhost:443.other.invalid/']) {
    assert.equal(isEligibleAntigravityPage({ ...target, url }), false);
  }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'error');
    return Response.json([{ ...target, url: 'http://127.0.0.1:14124/' }]);
  });
  await assert.rejects(listEligiblePages(5555), /Unexpected debugger endpoint/);
});
