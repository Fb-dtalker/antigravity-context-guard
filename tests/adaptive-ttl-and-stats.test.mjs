import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { analyzeTranscript } from '../lib/domain/transcript.mjs';
import { loadConfig, resolveModelProfile } from '../lib/infra/config.mjs';
import { getLatestCustomizationMtimeMs } from '../lib/infra/customization-mtime.mjs';
import { readCalibrationStore, resetProfileCalibration } from '../lib/infra/calibration-store.mjs';
import { evaluateAndRecordAdaptiveTtl, getProfileCalibrationSummary } from '../lib/app/adaptive-ttl.mjs';
import { computeTelemetryStats, buildHudStatsSummary } from '../lib/app/stats.mjs';
import { ROOT, mkTmpDir, writeJsonl } from './helpers/fixtures.mjs';

test('adaptive TTL filters prefix invalidation, shrinks early eviction to floor, relaxes on warm hits, and resets', () => {
  const tmp = mkTmpDir();
  const dataDir = path.join(tmp, 'data');
  const t0 = Date.parse('2026-12-25T05:00:00Z');
  const cfg0 = loadConfig(dataDir);
  assert.equal(resolveModelProfile('gemini-4-neon-xhigh', cfg0).expirySec, 1560);

  // 1. Short-gap miss (140s) -> prefix invalidation, must NOT shrink TTL
  const tShort = path.join(tmp, 'short.jsonl');
  writeJsonl(tShort, [
    { step_index: 0, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0).toISOString(), input_tokens: 325000, cache_read_tokens: 0, output_tokens: 500 },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + 140000).toISOString(), input_tokens: 327000, cache_read_tokens: 0, output_tokens: 500 },
  ]);
  const rShort = evaluateAndRecordAdaptiveTtl({ conversationId: 'conv-short', stats: analyzeTranscript(tShort, { nowMs: t0 + 145000 }), config: cfg0, dataDir, nowMs: t0 + 145000 });
  assert.equal(rShort.detected, false);
  assert.equal(rShort.kind, 'prefix_invalidation_suspected');
  assert.equal(resolveModelProfile('gemini-4-neon-xhigh', loadConfig(dataDir)).expirySec, 1560);

  // 2. Customization mtime shield -> rule/plugin edit between turns must NOT shrink TTL
  const fakeGeminiCfg = path.join(tmp, 'gemini-cfg');
  const fakeRuleFile = path.join(fakeGeminiCfg, 'plugins', 'demo', 'rules', 'AGENTS.md');
  fs.mkdirSync(path.dirname(fakeRuleFile), { recursive: true });
  fs.writeFileSync(fakeRuleFile, '# rule updated\n', 'utf8');
  assert.ok(getLatestCustomizationMtimeMs({ geminiConfigDir: fakeGeminiCfg }) > 0);

  const tRuleEdit = path.join(tmp, 'rule-edit.jsonl');
  writeJsonl(tRuleEdit, [
    { step_index: 0, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0).toISOString(), input_tokens: 240000, cache_read_tokens: 0, output_tokens: 500 },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + 508000).toISOString(), input_tokens: 245000, cache_read_tokens: 0, output_tokens: 500 },
  ]);
  const rRuleEdit = evaluateAndRecordAdaptiveTtl({
    conversationId: 'conv-rule-edit',
    stats: analyzeTranscript(tRuleEdit, { nowMs: t0 + 510000 }),
    config: cfg0, dataDir, nowMs: t0 + 510000, customizationMtimeMs: t0 + 490000,
  });
  assert.equal(rRuleEdit.kind, 'customization_prefix_invalidation');
  assert.equal(resolveModelProfile('gemini-4-neon-xhigh', loadConfig(dataDir)).expirySec, 1560);

  // 3. Early-eviction debounce: 1st miss in 24h stays pending (no shrink), 2nd miss confirms & shrinks
  const tEarly1 = path.join(tmp, 'early1.jsonl');
  writeJsonl(tEarly1, [
    { step_index: 0, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0).toISOString(), input_tokens: 180000, cache_read_tokens: 0, output_tokens: 500 },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + 1080000).toISOString(), input_tokens: 182000, cache_read_tokens: 0, output_tokens: 500 },
  ]);
  const rPending = evaluateAndRecordAdaptiveTtl({
    conversationId: 'conv-early-1',
    stats: analyzeTranscript(tEarly1, { nowMs: t0 + 1085000 }),
    config: loadConfig(dataDir), dataDir, nowMs: t0 + 1085000, customizationMtimeMs: t0 - 60000,
  });
  assert.equal(rPending.detected, false);
  assert.equal(rPending.kind, 'early_eviction_pending');
  assert.equal(resolveModelProfile('gemini-4-neon-xhigh', loadConfig(dataDir)).expirySec, 1560);

  const tEarly2 = path.join(tmp, 'early2.jsonl');
  writeJsonl(tEarly2, [
    { step_index: 0, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + 3600000).toISOString(), input_tokens: 180000, cache_read_tokens: 0, output_tokens: 500 },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + 4680000).toISOString(), input_tokens: 182000, cache_read_tokens: 0, output_tokens: 500 },
  ]);
  const rEarly = evaluateAndRecordAdaptiveTtl({
    conversationId: 'conv-early-2',
    stats: analyzeTranscript(tEarly2, { nowMs: t0 + 4685000 }),
    config: loadConfig(dataDir), dataDir, nowMs: t0 + 4685000, customizationMtimeMs: t0 - 60000,
  });
  assert.equal(rEarly.detected, true);
  assert.equal(resolveModelProfile('gemini-4-neon-xhigh', loadConfig(dataDir)).expirySec, Math.round(1080 * 0.92));
  assert.equal(readCalibrationStore(dataDir).history.length, 1);

  // 4. Calibration summary reports calibrated vs default accurately
  const calNeon = getProfileCalibrationSummary('gemini-neon', resolveModelProfile('gemini-4-neon-xhigh', loadConfig(dataDir)), { dataDir });
  assert.equal(calNeon.isCalibrated, true);
  assert.equal(calNeon.earlyEvictionCount, 1);
  assert.equal(getProfileCalibrationSummary('gemini-carbon', resolveModelProfile('gemini-4-carbon-high', loadConfig(dataDir)), { dataDir }).isCalibrated, false);

  // 5. Three keepalive warm hits at actionAtSec (~80%, < 85%) unlock relaxation recovery without deadlock
  const shrunkProf = resolveModelProfile('gemini-4-neon-xhigh', loadConfig(dataDir));
  const kaGapMs = (shrunkProf.actionAtSec + 5) * 1000;
  for (let i = 1; i <= 3; i++) {
    const tw = path.join(tmp, `warm-${i}.jsonl`);
    writeJsonl(tw, [
      { step_index: 0, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0).toISOString(), input_tokens: 100000, cache_read_tokens: 0, output_tokens: 500 },
      { step_index: 1, type: 'USER_INPUT', content: '[cache-keepalive] 仅回复 ok', created_at: new Date(t0 + kaGapMs).toISOString() },
      { step_index: 2, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + kaGapMs + 1000).toISOString(), input_tokens: 2200, cache_read_tokens: 100000, output_tokens: 15 },
    ]);
    evaluateAndRecordAdaptiveTtl({ conversationId: `conv-w-${i}`, stats: analyzeTranscript(tw, { nowMs: t0 + kaGapMs + 5000 }), config: loadConfig(dataDir), dataDir, nowMs: t0 + kaGapMs + 5000 });
  }
  assert.ok(resolveModelProfile('gemini-4-neon-xhigh', loadConfig(dataDir)).expirySec > shrunkProf.expirySec);

  // 6. One-click reset restores default expiry & clears calibrated flag (and keepalive at default never inflates > default)
  const resetRes = resetProfileCalibration('gemini-neon', { dataDir });
  assert.equal(resetRes.ok, true);
  assert.equal(resolveModelProfile('gemini-4-neon-xhigh', loadConfig(dataDir)).expirySec, 1560);
  assert.equal(getProfileCalibrationSummary('gemini-neon', resolveModelProfile('gemini-4-neon-xhigh', loadConfig(dataDir)), { dataDir }).isCalibrated, false);
  for (let i = 1; i <= 3; i++) {
    const td = path.join(tmp, `def-ka-${i}.jsonl`);
    writeJsonl(td, [
      { step_index: 0, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0).toISOString(), input_tokens: 100000, cache_read_tokens: 0, output_tokens: 500 },
      { step_index: 1, type: 'USER_INPUT', content: '[cache-keepalive] 仅回复 ok', created_at: new Date(t0 + 1210000).toISOString() },
      { step_index: 2, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + 1211000).toISOString(), input_tokens: 2200, cache_read_tokens: 100000, output_tokens: 15 },
    ]);
    evaluateAndRecordAdaptiveTtl({ conversationId: `conv-def-${i}`, stats: analyzeTranscript(td, { nowMs: t0 + 1215000 }), config: loadConfig(dataDir), dataDir, nowMs: t0 + 1215000 });
  }
  assert.equal(resolveModelProfile('gemini-4-neon-xhigh', loadConfig(dataDir)).expirySec, 1560);
});

test('telemetry stats aggregation computes verified realized savings and report.mjs CLI (--json and --reset-ttl)', () => {
  const tmp = mkTmpDir();
  const dataDir = path.join(tmp, 'data');
  const t0 = Date.now() - 3_600_000;
  const iso = (sec) => new Date(t0 + sec * 1000).toISOString();

  writeJsonl(path.join(dataDir, 'telemetry.jsonl'), [
    // c1: auto_compact_fg at 428k -> resumed turn drops to 38k (verified reduction = 390k)
    { ts: iso(0), conversationId: 'c1', model: 'gemini-4-neon-xhigh', totalContextTokens: 428000, turnInvocations: 2, turnWorkNetTokens: 10000, turnColdRefillTokens: 0, turnCacheReadTokens: 390000, cacheHitRate: 0.97 },
    { ts: iso(300), event: 'auto_compact_fg', conversationId: 'c1', totalContextTokens: 428000, contextPct: 84, tier: 'heavy' },
    { ts: iso(900), conversationId: 'c1', model: 'gemini-4-neon-xhigh', totalContextTokens: 38000, turnInvocations: 1, turnWorkNetTokens: 4000, turnColdRefillTokens: 34000, turnCacheReadTokens: 0, cacheHitRate: 0 },
    // c2: auto_compact_native at 328k -> resumed turn drops to 48k (verified reduction = 280k)
    { ts: iso(310), event: 'auto_compact_native', conversationId: 'c2', totalContextTokens: 328000, contextPct: 64, tier: 'moderate' },
    { ts: iso(950), conversationId: 'c2', model: 'gemini-4-neon-xhigh', totalContextTokens: 48000, turnInvocations: 1, turnWorkNetTokens: 3000, turnColdRefillTokens: 45000, turnCacheReadTokens: 0, cacheHitRate: 0 },
    // c3: focus_compact at 378k with NO follow-up turn -> pending (0 saved counted!)
    { ts: iso(320), event: 'focus_compact', conversationId: 'c3', totalContextTokens: 378000, contextPct: 74, focused: true, presetId: 'task-focus' },
    // c4: fg_keepalive at 120k -> keepalive self-stop (cost 2k, must be skipped) -> warm user turn (multi-step 360k cache read, capped at 120k - 2k = 118k)
    { ts: iso(400), event: 'fg_keepalive', conversationId: 'c4', totalContextTokens: 120000, contextPct: 23 },
    { ts: iso(405), conversationId: 'c4', model: 'gemini-4-neon-xhigh', totalContextTokens: 121000, turnInvocations: 1, turnWorkNetTokens: 2000, turnColdRefillTokens: 0, turnCacheReadTokens: 120000, cacheHitRate: 0.98, consecutiveKeepAlivePings: 1 },
    { ts: iso(1000), conversationId: 'c4', model: 'gemini-4-neon-xhigh', totalContextTokens: 125000, turnInvocations: 3, turnWorkNetTokens: 5000, turnColdRefillTokens: 0, turnCacheReadTokens: 360000, cacheHitRate: 0.99, consecutiveKeepAlivePings: 0 },
    // c6: bg_keepalive at 110k with NO follow-up turn -> unredeemed / expired (0 saved)
    { ts: iso(410), event: 'bg_keepalive', conversationId: 'c6', totalContextTokens: 110000, contextPct: 21 },
    // c7: fg_keepalive at 90k followed by a COLD miss turn -> failed / expired (0 saved)
    { ts: iso(420), event: 'fg_keepalive', conversationId: 'c7', totalContextTokens: 90000, contextPct: 18 },
    { ts: iso(900), conversationId: 'c7', model: 'gemini-4-neon-xhigh', totalContextTokens: 92000, turnInvocations: 1, turnWorkNetTokens: 2000, turnColdRefillTokens: 90000, turnCacheReadTokens: 0, cacheHitRate: 0, consecutiveKeepAlivePings: 0 },
    { ts: iso(430), event: 'detour_skipped', conversationId: 'c5', reason: 'not-in-sidebar' },
  ]);

  const agg = computeTelemetryStats({ dataDir, days: 7 });
  assert.equal(agg.sessionsCount, 7);
  assert.equal(agg.turnsCount, 6);
  assert.equal(agg.actions.autoCompactTotal, 2);
  assert.equal(agg.actions.autoCompactNativeCount, 1);
  assert.equal(agg.actions.focusCompactCount, 1);
  assert.equal(agg.actions.keepAliveTotal, 3);
  assert.equal(agg.actions.detourSkippedCount, 1);
  assert.equal(agg.savings.compactsVerifiedCount, 2);
  assert.equal(agg.savings.compactsPendingFollowUpCount, 1);
  assert.equal(agg.savings.verifiedCompactReducedTokens, 390000 + 280000);
  assert.equal(agg.savings.keepAliveCyclesCount, 3);
  assert.equal(agg.savings.keepAliveRedeemedCount, 1);
  assert.equal(agg.savings.keepAliveExpiredCount, 2);
  assert.equal(agg.savings.keepAliveCostTokens, 2000 + 2200 + 2200);
  assert.equal(agg.savings.verifiedKeepAliveSavedTokens, 118000);
  assert.equal(agg.savings.verifiedTotalSavedTokens, 390000 + 280000 + 118000);
  assert.equal(agg.savings.estimatedSavedRefillTokens, 670000);
  assert.equal(agg.savings.keepAliveProtectedTokens, 118000);

  const hudSum = buildHudStatsSummary({ dataDir, days: 7 });
  assert.equal(hudSum.sessionsCount, 7);
  assert.equal(hudSum.totalWorkNetTokens, 26000);
  assert.equal(hudSum.modelBreakdown.length, 1);
  assert.equal(hudSum.autoCompactTotal, 2);
  assert.equal(hudSum.verifiedTotalSavedTokens, 788000);
  assert.equal(hudSum.compactsPendingFollowUpCount, 1);
  assert.equal(hudSum.keepAliveRedeemedCount, 1);
  assert.equal(hudSum.modelTtlProfiles[0].id, 'gemini-neon');

  const reportOut = JSON.parse(execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'report.mjs'), '--json', '--data-dir', dataDir], { encoding: 'utf8' }));
  assert.equal(reportOut.actions.autoCompactTotal, 2);
  assert.equal(reportOut.savings.verifiedTotalSavedTokens, 788000);

  const cliResetOut = JSON.parse(execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'report.mjs'), '--reset-ttl', 'gemini-neon', '--json', '--data-dir', dataDir], { encoding: 'utf8' }));
  assert.equal(cliResetOut.ok, true);
});
