import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAndRecordAdaptiveTtl } from '../lib/app/adaptive-ttl.mjs';
import { analyzeTranscript } from '../lib/domain/transcript.mjs';
import { DEFAULT_CONFIG } from '../lib/domain/defaults.mjs';
import { readCalibrationStore } from '../lib/infra/calibration-store.mjs';
import { nativeReservation } from '../lib/infra/native-ledger.mjs';
import { getTranscriptPath } from '../lib/infra/brain-store.mjs';
import { mkTmpDir, writeJsonl } from './helpers/fixtures.mjs';

const cid = '11111111-1111-4111-8111-111111111111';
const model = 'gemini-4-neon-xhigh';

function scenario(cacheRead) {
  const dataDir = mkTmpDir(), transcript = getTranscriptPath(cid, dataDir);
  const initial = Date.now() - 1200_000;
  writeJsonl(transcript, [
    { step_index: 4, type: 'PLANNER_RESPONSE', model, created_at: new Date(initial).toISOString(), input_tokens: 100000 },
    { step_index: 5, type: 'USER_INPUT', content: '[cache-keepalive] ok' },
    { step_index: 6, type: 'PLANNER_RESPONSE', model, created_at: new Date(initial + 1200_000).toISOString(),
      input_tokens: 102000 - cacheRead, cache_read_tokens: cacheRead, output_tokens: 8 },
  ]);
  const stats = analyzeTranscript(transcript);
  const finish = nativeReservation({ dataDir, conversationId: cid, lastPlannerStepIndex: 4, action: 'keepalive' })
    .claim('test', 'test-message');
  return {
    finish,
    evaluate: () => evaluateAndRecordAdaptiveTtl({ dataDir, conversationId: cid, stats, config: DEFAULT_CONFIG, customizationMtimeMs: 0 }),
    store: () => readCalibrationStore(dataDir),
  };
}

test('native pending, uncertain or failed samples never count toward a TTL shrink or relaxation', () => {
  for (const [status, cacheRead] of [['unknown', 0], ['failed', 0], ['failed', 100000]]) {
    const ctx = scenario(cacheRead);
    assert.equal(ctx.evaluate().kind, 'native-sample-excluded');
    ctx.finish({ status, ok: false, reason: 'unverified' }, false);
    assert.equal(ctx.evaluate().kind, 'native-sample-excluded');
    assert.deepEqual(ctx.store().profiles, {});
    assert.deepEqual(ctx.store().processedEventKeys, []);
  }
});

test('verified warm sample is eligible exactly once even when stop observed the pending reservation first', () => {
  const ctx = scenario(100000);
  assert.equal(ctx.evaluate().kind, 'native-sample-excluded');
  ctx.finish({ status: 'verified', ok: true }, false);
  assert.equal(ctx.evaluate().kind, 'warm_hit');
  assert.equal(ctx.evaluate().kind, 'already-processed');
  assert.equal(ctx.store().processedEventKeys.length, 1);
});
