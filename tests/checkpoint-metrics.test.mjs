import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { handleStop } from '../lib/app/hooks.mjs';
import { buildHudStatsSummary, computeTelemetryStats } from '../lib/app/stats.mjs';
import { evaluateAndRecordAdaptiveTtl } from '../lib/app/adaptive-ttl.mjs';
import { appendJsonlCapped, readJsonlRecords } from '../lib/core/fs-store.mjs';
import { DEFAULT_CONFIG } from '../lib/domain/defaults.mjs';
import { analyzeTranscript } from '../lib/domain/transcript.mjs';
import { getTelemetryPath } from '../lib/infra/config.mjs';
import { makeNeonSnap, mkTmpDir, writeJsonl } from './helpers/fixtures.mjs';
import { createMockDocument, MockEl } from './helpers/mock-dom.mjs';

const conversationId = '1a56c898-a6ec-418a-b54a-2539d99d02ae';
const model = 'gemini-4-neon-xhigh';
const initialAt = Date.parse('2026-12-29T02:41:12+08:00');
const checkpointAt = initialAt + 16_000;
const resumedAt = initialAt + 108_000;
const usage = { inputTokens: 2969, cacheReadTokens: 91159, outputTokens: 1384 };
const checkpointRow = {
  step_index: 31,
  type: 'CHECKPOINT',
  created_at: new Date(checkpointAt).toISOString(),
  content: '# Resuming',
};

test('checkpoint usage reaches Stop telemetry without counting as an ordinary generation', (t) => {
  const dataDir = mkTmpDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const transcriptPath = path.join(dataDir, 'transcript.jsonl');
  const telemetryPath = getTelemetryPath(dataDir);
  const rows = [
    { step_index: 28, type: 'USER_INPUT', content: '继续' },
    { step_index: 29, type: 'PLANNER_RESPONSE', model, created_at: new Date(initialAt).toISOString(), input_tokens: 2147, cache_read_tokens: 91061, output_tokens: 9 },
  ];
  writeJsonl(transcriptPath, rows);
  handleStop({ conversationId, transcriptPath }, { nowMs: initialAt, dataDir });

  rows.push(
    { step_index: 30, type: 'USER_INPUT', content: ' ' },
    { ...checkpointRow, input_tokens: usage.inputTokens, cache_read_tokens: usage.cacheReadTokens, output_tokens: usage.outputTokens },
  );
  writeJsonl(transcriptPath, rows);
  const checkpoint = analyzeTranscript(transcriptPath, { nowMs: checkpointAt });
  assert.equal(checkpoint.isPostCompactEstimate, true);
  assert.equal(checkpoint.totalContextTokens, 23_384);
  assert.deepEqual(checkpoint.checkpointUsage, usage);
  assert.equal(checkpoint.turnInvocations, 0);
  assert.equal(checkpoint.rollingCacheHitRate, null);
  assert.equal(checkpoint.rollingCacheHitTurns, 0);
  assert.equal(checkpoint.latestGapObservation, null);

  handleStop({ conversationId, transcriptPath }, { nowMs: checkpointAt, dataDir });
  const stop = readJsonlRecords(telemetryPath).at(-1);
  assert.equal(stop.isPostCompactEstimate, true);
  assert.equal(stop.turnCacheReadTokens, null);
  assert.deepEqual(stop.checkpointUsage, usage);
  appendJsonlCapped(telemetryPath, { ts: stop.ts, event: 'auto_compact_native', model, totalContextTokens: 93_208 });

  const statsBeforeResume = computeTelemetryStats({ dataDir, nowMs: checkpointAt });
  assert.equal(statsBeforeResume.turnsCount, 1);
  assert.equal(statsBeforeResume.totalCacheReadTokens, 91_061);
  assert.equal(statsBeforeResume.overallCacheHitRate, 0.977);
  assert.equal(statsBeforeResume.actions.autoCompactTotal, 1);
  assert.equal(statsBeforeResume.actions.autoCompactNativeCount, 1);
  assert.equal(statsBeforeResume.savings.estimatedSavedRefillTokens, 0);
  assert.equal(buildHudStatsSummary({ dataDir, nowMs: checkpointAt }).autoCompactNativeCount, 1);

  rows.push(
    { step_index: 32, type: 'USER_INPUT', content: '续聊' },
    { step_index: 33, type: 'PLANNER_RESPONSE', model, created_at: new Date(resumedAt).toISOString(), input_tokens: 93014, cache_read_tokens: 0, output_tokens: 85 },
  );
  writeJsonl(transcriptPath, rows);
  const resumed = analyzeTranscript(transcriptPath, { nowMs: resumedAt });
  assert.equal(resumed.checkpointUsage, null);
  assert.equal(resumed.isPostCompactEstimate, false);
  assert.equal(resumed.totalContextTokens, 93_014);
  assert.equal(resumed.turnInvocations, 1);
  assert.equal(resumed.rollingCacheHitRate, 0);
  assert.equal(resumed.rollingCacheHitTurns, 1);
  assert.equal(resumed.rollingCacheReadTokens, 0);
  assert.equal(resumed.rollingCacheUncachedTokens, 93_014);
  assert.equal(resumed.latestGapObservation.hadCheckpointSince, true);
  const adaptive = evaluateAndRecordAdaptiveTtl({ conversationId, stats: resumed, config: DEFAULT_CONFIG, dataDir, nowMs: resumedAt });
  assert.equal(adaptive.kind, 'filtered-out');

  handleStop({ conversationId, transcriptPath }, { nowMs: resumedAt, dataDir });
  const resumedStop = readJsonlRecords(telemetryPath).at(-1);
  assert.equal(resumedStop.turnCacheReadTokens, 0);
  assert.equal(resumedStop.turnUncachedInput, 93_014);
  assert.equal(resumedStop.checkpointUsage, null);
  assert.equal(computeTelemetryStats({ dataDir, nowMs: resumedAt }).turnsCount, 2);
});

test('checkpoints distinguish missing usage from a measured cold read', (t) => {
  const dataDir = mkTmpDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const transcriptPath = path.join(dataDir, 'transcript.jsonl');
  writeJsonl(transcriptPath, [checkpointRow]);
  const withoutUsage = analyzeTranscript(transcriptPath);
  assert.deepEqual(withoutUsage.checkpointUsage, { inputTokens: null, cacheReadTokens: null, outputTokens: null });
  assert.equal(withoutUsage.rollingCacheHitRate, null);

  writeJsonl(transcriptPath, [{ ...checkpointRow, input_tokens: 5000, cache_read_tokens: 0, output_tokens: 0 }]);
  const coldCheckpoint = analyzeTranscript(transcriptPath);
  assert.deepEqual(coldCheckpoint.checkpointUsage, { inputTokens: 5000, cacheReadTokens: 0, outputTokens: 0 });
  assert.equal(coldCheckpoint.rollingCacheHitRate, null);
});

test('HUD labels the post-compact estimate and shows the checkpoint read separately', (t) => {
  const env = createMockDocument({ pathname: `/c/${conversationId}` });
  t.after(env.cleanup);
  const composer = new MockEl('div');
  composer.setAttribute('data-testid', 'agent-input-box');
  env.bodyEl.appendChild(composer);
  const hud = env.mountHud();

  const compactSnap = makeNeonSnap(conversationId, {
    totalContextTokens: 23_384,
    isPostCompactEstimate: true,
    checkpointUsage: usage,
  });
  hud.update(compactSnap);
  const hudBar = env.doc.querySelector('[data-ag-ctx-guard="1"]');
  assert.match(hudBar.textContent, /CTX ~5%/);
  assert.match(hudBar.textContent, /已压缩 · 估算/);
  assert.doesNotMatch(hudBar.textContent, /命中|失效倒计时/);

  hudBar.querySelector('.cg-ttl').dispatchEvent({ type: 'focus' });
  const hovercard = env.doc.querySelector('[role="tooltip"]');
  assert.match(hovercard.textContent, /压后估算约 23k/);
  assert.match(hovercard.textContent, /压缩调用缓存读91k/);
  assert.match(hovercard.textContent, /固定基础值和摘要估算，下一轮生成后按实际输入刷新/);
  hud.update({ ...compactSnap, checkpointUsage: { ...usage, cacheReadTokens: null } });
  assert.match(hovercard.textContent, /压缩调用缓存读未知/);
  hud.update({ ...compactSnap, checkpointUsage: { ...usage, cacheReadTokens: 0 } });
  assert.match(hovercard.textContent, /压缩调用缓存读0/);

  hud.update(makeNeonSnap(conversationId, {
    totalContextTokens: 93_014,
    rollingCacheHitRate: 0.49,
    rollingCacheHitTurns: 2,
    rollingCacheReadTokens: 91_000,
    statsSummary: {
      windowDays: 7, sessionsCount: 9, turnsCount: 42,
      totalCacheReadTokens: 1_500_000_000, totalWorkNetTokens: 95_000_000, totalColdRefillTokens: 4_200_000,
      overallCacheHitRate: 0.93, autoCompactTotal: 3, autoCompactNativeCount: 2, manualAndFocusCompactTotal: 1,
    },
  }));
  assert.match(hudBar.textContent, /CTX 18%/);
  assert.match(hudBar.textContent, /命中 49%/);
  assert.match(hovercard.textContent, /当前上下文93k/);
  assert.match(hovercard.textContent, /近 2 回合命中49%（缓存读 91k）/);
  assert.doesNotMatch(hovercard.textContent, /93%/);
  assert.doesNotMatch(hovercard.textContent, /估算|压缩调用缓存读/);

  hudBar.querySelector('.cg-stats-btn').click();
  const panel = hudBar.querySelector('.cg-stats-panel');
  assert.equal(panel.hidden, false);
  assert.match(panel.textContent, /全部会话（9 个 · 42 轮）/);
  assert.match(panel.textContent, /缓存命中1\.50B直接复用缓存/);
  assert.match(panel.textContent, /新增输入95\.00M正常对话增量/);
  assert.match(panel.textContent, /失效重算4\.20M过期重新计费/);
  assert.doesNotMatch(panel.textContent, /综合命中率|93%/);
  assert.match(panel.textContent, /压缩生效0\/4 次后台 2/);
});
