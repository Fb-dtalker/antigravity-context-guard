import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { createNativeRpc, loopbackOrigin } from '../lib/infra/native-rpc.mjs';
import { runNativeAction } from '../lib/infra/native-action.mjs';
import { excludeNativeSample } from '../lib/infra/native-ledger.mjs';

const command = { name: 'compact', type: 'SLASH_COMMAND_TYPE_SYSTEM', icon: 'dynamic' };
const version = 'hub-test';
const model = 'MODEL_A';
const override = { plannerConfig: { planModel: model, toolConfig: { viewFile: { includeLineNumbers: false } } } };
const spec = { builtinAgent: { defaultAgent: { surface: 'AGENT_SURFACE_HUB', isInteractive: true } } };
function fixture(t, action = 'keepalive', dir) {
  const dataDir = dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'cg-rpc-'));
  if (!dir) t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const cid = randomUUID(), trajectoryId = randomUUID(), now = Date.now();
  const opts = { dataDir, conversationId: cid, lastPlannerStepIndex: 8, lastPlannerAtMs: now,
    model: 'model-a', action, keepWarmPrompt: '[cache-keepalive] ok', beforeSend: async () => true };
  const make = (index, executionId) => {
    const meta = { executionId, createdAt: new Date(now).toISOString(), sourceTrajectoryStepInfo: { cascadeId: cid, trajectoryId } };
    const user = { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', metadata: meta, userInput: {} };
    const reply = { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: user.status, plannerResponse: { response: 'ok' },
      metadata: { ...meta, generatorModel: model, modelUsage: { model, inputTokens: '100', cacheReadTokens: '9900' } } };
    return { conversationId: cid, trajectoryId, status: 'CASCADE_RUN_STATUS_IDLE', fullyIdle: true,
      executorMetadata: { executionId, lastStepIdx: index, requestOverrideConfig: structuredClone(override),
        agentConfigResolution: { requestedAgentSpec: structuredClone(spec) } },
      mainTrajectoryUpdate: { metadata: { rootConversationId: cid, interactionMode: 'INTERACTION_MODE_INTERACTIVE' },
        stepsUpdate: { indices: [index - 1, index], steps: [user, reply], totalLength: index + 1 } },
      contextWindowUsage: { lastStepIndex: index } };
  };
  const pre = make(8, 'before'), post = make(10, 'after'), sent = [];
  const [input, output] = post.mainTrajectoryUpdate.stepsUpdate.steps;
  if (action === 'compact') {
    output.type = 'CORTEX_STEP_TYPE_CHECKPOINT';
    output.checkpoint = { sessionSummary: 'summary' };
    delete output.plannerResponse;
    post.contextWindowUsage.estimatedAfterCompaction = true;
  }
  const rpc = { version, state: async () => sent.length ? post : pre,
    commands: async () => ({ commands: [{ info: { name: 'compact', type: 'CUSTOM' } }, { info: command }] }),
    send: async body => { sent.push(body); Object.assign(input.userInput, body); } };
  const deps = { rpc, readModel: () => opts.model, timeoutMs: 0, pollMs: 1 };
  return { opts, deps, pre, post, rpc, sent, input, output, run: () => runNativeAction(opts, deps) };
}

test('loopback authorization, split Connect frame, pinned target, and no redirects', async t => {
  for (const address of ['localhost.evil:42', 'localhost:80@other', '192.168.0.1:1', '127.0.0.1:0',
    '127.0.0.1:65536', 'http://localhost:2', '::1:1', 'localhost:4/a', '127.0.0.1:9?']) {
    assert.throws(() => loopbackOrigin(address));
  }
  assert.equal(loopbackOrigin('[::1]:412'), 'http://[::1]:412');
  const cid = randomUUID(), requests = [];
  const server = http.createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    const buf = Buffer.concat(parts);
    requests.push([req.url, req.headers['x-antigravity-csrf-token']]);
    if (req.url.endsWith('/StreamAgentStateUpdates')) {
      assert.equal(JSON.parse(buf.subarray(5)).conversationId, cid);
      const message = Buffer.from(JSON.stringify({ update: { conversationId: cid } }));
      const header = Buffer.alloc(5);
      header.writeUInt32BE(message.length, 1);
      res.write(header.subarray(0, 2));
      setTimeout(() => res.write(Buffer.concat([header.subarray(2), message])), 10);
    } else {
      assert.equal(JSON.parse(buf).cascadeId, cid);
      res.writeHead(307, { location: '/other' }).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const env = { ANTIGRAVITY_LS_ADDRESS: 'localhost:' + server.address().port, ANTIGRAVITY_LS_VERSION: version,
    ANTIGRAVITY_CSRF_TOKEN: 'test-auth' };
  assert.throws(() => createNativeRpc(cid, { ...env, ANTIGRAVITY_CSRF_TOKEN: '' }));
  const rpc = createNativeRpc(cid, env);
  assert.equal((await rpc.state()).conversationId, cid);
  await assert.rejects(rpc.send({ cascadeId: randomUUID() }));
  assert.equal(requests.length, 2);
  assert.ok(requests.every(([, auth]) => auth === 'test-auth'));
});

test('desktop override and SYSTEM compact are re-used exactly, one separate space, no window spoof', async t => {
  const f = fixture(t, 'compact');
  assert.equal((await f.run()).status, 'verified');
  const [body] = f.sent;
  assert.deepEqual(body, { cascadeConfig: override, customAgentSpec: spec, clientMessageId: body.clientMessageId,
    deliveryStrategy: 'MESSAGE_DELIVERY_STRATEGY_NEXT_INVOCATION',
    items: [{ item: { slashCommand: { info: command, argumentValues: {} } } }, { text: ' ' }] });
  assert.match(body.clientMessageId, /^[a-f0-9-]{36}$/);
  assert.equal((await f.run()).reason, 'already-reserved');
  assert.equal(f.sent.length, 1);
});

test('fail closed on stale steps, active session, wrong target, ambiguous command or changed preferences', async t => {
  for (const mutate of [
    f => { f.pre.fullyIdle = false; }, f => { f.pre.executorMetadata.lastStepIdx--; },
    f => { f.pre.conversationId = randomUUID(); }, f => { f.pre.executorMetadata.agentConfigResolution = {}; },
    f => { f.pre.executorMetadata.requestOverrideConfig = {}; }, f => { f.opts.beforeSend = () => false; },
    f => { f.rpc.commands = async () => ({ commands: [] }); },
    f => { f.rpc.commands = async () => ({ commands: [{ info: command }, { info: command }] }); },
    f => { f.rpc.commands = async () => { f.pre.trajectoryId = randomUUID(); return { commands: [{ info: command }] }; }; },
  ]) {
    const f = fixture(t, 'compact'); mutate(f);
    assert.equal((await f.run()).status, 'skipped');
    assert.equal(f.sent.length, 0);
  }
});

test('checkpoint requires exact user ID, nonempty summary, idle and no extra generation', async t => {
  for (const mutate of [
    f => { f.output.checkpoint.sessionSummary = ' '; }, f => { f.output.status = 'FAILED'; },
    f => { f.output.type = 'CORTEX_STEP_TYPE_PLANNER_RESPONSE'; }, f => { f.post.fullyIdle = false; },
    f => { f.post.mainTrajectoryUpdate.stepsUpdate.totalLength++; }, f => { f.output.metadata.executionId = 'other'; },
    f => { f.output.checkpoint.failed = true; }, f => { f.post.contextWindowUsage.estimatedAfterCompaction = false; },
  ]) {
    const f = fixture(t, 'compact'); mutate(f);
    assert.equal((await f.run()).ok, false);
    assert.equal(f.sent.length, 1);
  }
});

test('timeout after acceptance reconciles by ID, not status code; persistent exclusive claim wins once', async t => {
  const f = fixture(t);
  const accept = f.rpc.send;
  f.rpc.send = async body => {
    assert.ok(excludeNativeSample(f.opts.dataDir, f.opts.conversationId, 8));
    await accept(body); throw Error('timeout');
  };
  const results = await Promise.all([f.run(), f.run()]);
  assert.equal(f.sent.length, 1);
  assert.equal(results.filter(x => x.ok && x.cacheHitRate === 0.99).length, 1);
  assert.equal(excludeNativeSample(f.opts.dataDir, f.opts.conversationId, 8), false);
  assert.equal((await f.run()).reason, 'already-reserved');
});

test('wrong ID remains unknown, cannot retry or learn', async t => {
  const f = fixture(t);
  f.rpc.send = async body => { f.sent.push(body); f.input.userInput.clientMessageId = randomUUID(); };
  assert.equal((await f.run()).status, 'unknown');
  assert.equal((await f.run()).reason, 'already-reserved');
  assert.ok(excludeNativeSample(f.opts.dataDir, f.opts.conversationId, 8));
  assert.equal(f.sent.length, 1);
});

test('cold read and model drift trip persisted version/config circuit, isolated from compact and new hosts', async t => {
  for (const mutate of [
    f => { delete f.output.metadata.modelUsage.cacheReadTokens; },
    f => { f.output.metadata.modelUsage.model = 'other'; },
    f => { f.deps.readModel = (_, step) => step === 8 ? f.opts.model : 'other'; },
    f => { f.post.executorMetadata.requestOverrideConfig.plannerConfig.extra = true; },
  ]) {
    const f = fixture(t); mutate(f);
    assert.equal((await f.run()).status, 'failed');
    assert.ok(excludeNativeSample(f.opts.dataDir, f.opts.conversationId, 8));
    const other = fixture(t, 'keepalive', f.opts.dataDir);
    assert.equal((await other.run()).reason, 'circuit-open');
    assert.equal(other.sent.length, 0);
    assert.ok((await fixture(t, 'compact', f.opts.dataDir).run()).ok);
    other.rpc.version = 'hub-new';
    assert.ok((await other.run()).ok);
  }
});
