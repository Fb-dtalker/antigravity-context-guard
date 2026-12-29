import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { DEFAULT_CONFIG, CONFIG_SCHEMA_VERSION, resolveModelProfile, loadConfig, ensureConfigSeeded } from '../lib/infra/config.mjs';
import { evaluateIdleAction } from '../lib/domain/policy.mjs';
import { analyzeTranscript, isKeepAliveText } from '../lib/domain/transcript.mjs';
import { decideIdlePolicyAction } from '../lib/app/hooks.mjs';
import { ROOT, mkTmpDir, writeJsonl } from './helpers/fixtures.mjs';

test('resolveModelProfile matches calibrated TTL & 3-tier idle compact thresholds', () => {
  const neon = resolveModelProfile('gemini-4-neon-xhigh', DEFAULT_CONFIG);
  assert.equal(neon.id, 'gemini-neon');
  assert.equal(neon.actionAtSec, 1200);
  assert.equal(neon.expirySec, 1560);
  assert.equal(neon.compactIdleModerateSec, 600);
  assert.equal(neon.compactIdleHeavySec, 300);

  const hydro = resolveModelProfile('gemini-4-hydrogen-high', DEFAULT_CONFIG);
  assert.equal(hydro.id, 'gemini-hydrogen');
  assert.equal(hydro.actionAtSec, 210);
  assert.equal(hydro.expirySec, 360);
  assert.equal(hydro.compactIdleHeavySec, 150);

  const claude = resolveModelProfile('claude-sonnet-5-5-medium', DEFAULT_CONFIG);
  assert.equal(claude.id, 'claude');
  assert.equal(claude.actionAtSec, 210);
  assert.equal(claude.expirySec, 300);

  const carbon = resolveModelProfile('gemini-4-carbon-high', DEFAULT_CONFIG);
  assert.equal(carbon.id, 'gemini-carbon');
  assert.equal(carbon.compactIdleModerateSec, 600);
});

test('evaluateIdleAction enforces 3-tier unattended policy (>=70% @ 5m, 40~70% @ 10m, <40% keepalive x2)', () => {
  const neon = resolveModelProfile('gemini-4-neon-xhigh', DEFAULT_CONFIG);

  const hWait = evaluateIdleAction({ totalContextTokens: 400_000, contextCapTokens: 512_000, idleSec: 240, profile: neon, config: DEFAULT_CONFIG });
  assert.equal(hWait.action, 'none');
  assert.equal(hWait.tier, 'heavy');
  assert.equal(hWait.nextActionInSec, 60);

  const hFire = evaluateIdleAction({ totalContextTokens: 400_000, contextCapTokens: 512_000, idleSec: 305, profile: neon, config: DEFAULT_CONFIG });
  assert.equal(hFire.action, 'compact');
  assert.equal(hFire.tier, 'heavy');

  const mWait = evaluateIdleAction({ totalContextTokens: 250_000, contextCapTokens: 512_000, idleSec: 360, profile: neon, config: DEFAULT_CONFIG });
  assert.equal(mWait.action, 'none');
  assert.equal(mWait.tier, 'moderate');

  const mFire = evaluateIdleAction({ totalContextTokens: 250_000, contextCapTokens: 512_000, idleSec: 605, profile: neon, config: DEFAULT_CONFIG });
  assert.equal(mFire.action, 'compact');
  assert.equal(mFire.tier, 'moderate');

  const lWait = evaluateIdleAction({ totalContextTokens: 120_000, contextCapTokens: 512_000, idleSec: 610, profile: neon, config: DEFAULT_CONFIG });
  assert.equal(lWait.action, 'none');
  assert.equal(lWait.tier, 'light');

  const lPing1 = evaluateIdleAction({ totalContextTokens: 120_000, contextCapTokens: 512_000, idleSec: 1210, profile: neon, config: DEFAULT_CONFIG, consecutiveKeepAlivePings: 0 });
  assert.equal(lPing1.action, 'keepalive');
  assert.equal(lPing1.pingNumber, 1);

  const lPing2 = evaluateIdleAction({ totalContextTokens: 120_000, contextCapTokens: 512_000, idleSec: 1210, profile: neon, config: DEFAULT_CONFIG, consecutiveKeepAlivePings: 1 });
  assert.equal(lPing2.action, 'keepalive');
  assert.equal(lPing2.pingNumber, 2);

  const lMaxed = evaluateIdleAction({ totalContextTokens: 120_000, contextCapTokens: 512_000, idleSec: 1210, profile: neon, config: DEFAULT_CONFIG, consecutiveKeepAlivePings: 2 });
  assert.equal(lMaxed.action, 'none');
  assert.equal(lMaxed.reason, 'max-keepwarm-pings-reached');

  const justCmp = evaluateIdleAction({ totalContextTokens: 250_000, contextCapTokens: 512_000, idleSec: 700, profile: neon, config: DEFAULT_CONFIG, isPostCompactEstimate: true });
  assert.equal(justCmp.reason, 'just-compacted');

  const exp = evaluateIdleAction({ totalContextTokens: 400_000, contextCapTokens: 512_000, idleSec: 1600, profile: neon, config: DEFAULT_CONFIG });
  assert.equal(exp.reason, 'already-expired');

  assert.equal(decideIdlePolicyAction({ totalContextTokens: 250_000, contextCapTokens: 512_000, idleSec: 1210, actionAtSec: 1200, expirySec: 1560 }).action, 'compact');
});

test('analyzeTranscript handles keepalive, cold-refill exclusion, cross-model guard, and CHECKPOINT refresh', () => {
  const tmp = mkTmpDir();
  const tPath = path.join(tmp, 'transcript.jsonl');
  const t0 = Date.parse('2026-12-25T05:00:00Z');

  assert.equal(isKeepAliveText('<USER_REQUEST>\n[cache-keepalive] 仅回复 ok\n</USER_REQUEST>'), true);
  assert.equal(isKeepAliveText('<USER_REQUEST>\n普通提问\n</USER_REQUEST>'), false);

  writeJsonl(tPath, [
    { step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\nstart\n</USER_REQUEST>', created_at: new Date(t0).toISOString() },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + 5000).toISOString(), input_tokens: 40000, cache_read_tokens: 0, output_tokens: 2000 },
    { step_index: 2, type: 'USER_INPUT', content: '<USER_REQUEST>\n[cache-keepalive] 仅回复 ok\n</USER_REQUEST>', created_at: new Date(t0 + 1200000).toISOString() },
    { step_index: 3, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + 1202000).toISOString(), input_tokens: 2100, cache_read_tokens: 40000, output_tokens: 15 },
    { step_index: 4, type: 'USER_INPUT', content: '<USER_REQUEST>\n[cache-keepalive] 仅回复 ok\n</USER_REQUEST>', created_at: new Date(t0 + 2400000).toISOString() },
    { step_index: 5, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + 2402000).toISOString(), input_tokens: 2100, cache_read_tokens: 42000, output_tokens: 15 },
  ]);
  const stKa = analyzeTranscript(tPath, { nowMs: t0 + 2410000 });
  assert.equal(stKa.consecutiveKeepAlivePings, 2);
  assert.equal(stKa.lastUserWasKeepAlive, true);

  writeJsonl(tPath, [
    { step_index: 0, type: 'USER_INPUT', content: 'start', created_at: new Date(t0).toISOString() },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + 5000).toISOString(), input_tokens: 300000, cache_read_tokens: 0, output_tokens: 2000 },
    { step_index: 2, type: 'USER_INPUT', content: '回来继续', created_at: new Date(t0 + 9000000).toISOString() },
    { step_index: 3, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + 9002000).toISOString(), input_tokens: 300000, cache_read_tokens: 0, output_tokens: 1500 },
    { step_index: 4, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + 9008000).toISOString(), input_tokens: 4000, cache_read_tokens: 300000, output_tokens: 1000 },
  ]);
  const stBack = analyzeTranscript(tPath, { nowMs: t0 + 9010000 });
  assert.equal(stBack.consecutiveKeepAlivePings, 0);
  assert.equal(stBack.turnColdRefillTokens, 300000);
  assert.equal(stBack.turnWorkNetTokens, 6500);

  writeJsonl(tPath, [
    { step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\nwork\n</USER_REQUEST>', created_at: new Date(t0).toISOString() },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + 5000).toISOString(), input_tokens: 3000, cache_read_tokens: 325000, output_tokens: 500 },
    { step_index: 2, type: 'USER_INPUT', content: '<USER_REQUEST>\n[cache-keepalive] 仅回复 ok\n</USER_REQUEST>', created_at: new Date(t0 + 725000).toISOString() },
    { step_index: 3, type: 'PLANNER_RESPONSE', model: 'gemini-4-hydrogen-tiered-high', created_at: new Date(t0 + 726000).toISOString(), input_tokens: 294000, cache_read_tokens: 0, output_tokens: 20 },
  ]);
  assert.equal(analyzeTranscript(tPath, { nowMs: t0 + 730000 }).model, 'gemini-4-neon-xhigh');

  writeJsonl(tPath, [
    { step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\nwork\n</USER_REQUEST>', created_at: new Date(t0).toISOString() },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + 5000).toISOString(), input_tokens: 350000, cache_read_tokens: 0, output_tokens: 2000 },
    { step_index: 2, type: 'USER_INPUT', content: '<USER_REQUEST>\n/compact\n</USER_REQUEST>', created_at: new Date(t0 + 605000).toISOString() },
    { step_index: 3, type: 'CHECKPOINT', created_at: new Date(t0 + 615000).toISOString(), input_tokens: 3844, cache_read_tokens: 350636, output_tokens: 5434, content: '# Resuming' },
  ]);
  const afterCmp = analyzeTranscript(tPath, { nowMs: t0 + 625000 });
  assert.equal(afterCmp.isPostCompactEstimate, true);
  assert.equal(afterCmp.idleSec, 10);
  assert.equal(afterCmp.rollingCacheHitRate, null);
  assert.equal(afterCmp.rollingCacheHitTurns, 0);
  assert.ok(afterCmp.totalContextTokens >= 20000 && afterCmp.totalContextTokens <= 40000);

  // Rolling 5-turn pure-input hit window: drops turn 1 when 6 turns exist & excludes output_tokens
  const sixTurns = [];
  let idx = 0;
  for (let turn = 1; turn <= 6; turn++) {
    sixTurns.push({ step_index: idx++, type: 'USER_INPUT', content: `turn-${turn}`, created_at: new Date(t0 + turn * 60000).toISOString() });
    if (turn === 1) {
      // Cold turn 1 should be evicted once turn 6 completes
      sixTurns.push({ step_index: idx++, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + turn * 60000 + 1000).toISOString(), input_tokens: 100000, cache_read_tokens: 0, output_tokens: 50000 });
    } else if (turn === 6) {
      // Multi-step turn counts as ONE turn in the 5-turn window
      sixTurns.push({ step_index: idx++, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + turn * 60000 + 1000).toISOString(), input_tokens: 5000, cache_read_tokens: 95000, output_tokens: 30000 });
      sixTurns.push({ step_index: idx++, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + turn * 60000 + 2000).toISOString(), input_tokens: 5000, cache_read_tokens: 95000, output_tokens: 30000 });
    } else {
      sixTurns.push({ step_index: idx++, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + turn * 60000 + 1000).toISOString(), input_tokens: 10000, cache_read_tokens: 90000, output_tokens: 20000 });
    }
  }
  writeJsonl(tPath, sixTurns);
  const stSix = analyzeTranscript(tPath, { nowMs: t0 + 400000 });
  assert.equal(stSix.rollingCacheHitTurns, 5);
  assert.equal(stSix.rollingCacheReadTokens, 4 * 90000 + 2 * 95000);
  assert.equal(stSix.rollingCacheUncachedTokens, 4 * 10000 + 2 * 5000);
  assert.equal(stSix.rollingCacheHitRate, 550000 / 600000);
});

test('Hook manifest (Stop-only), config v4->v14 migration, and CLI stop hook', () => {
  const tmp = mkTmpDir();
  const dataDir = path.join(tmp, 'data');
  const now = Date.parse('2026-12-25T06:00:00Z');

  // Only the silent Stop telemetry hook remains for zero agent interference
  const hooksManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks.json'), 'utf8'));
  assert.deepEqual(Object.keys(hooksManifest['context-guard-lifecycle']), ['Stop']);
  assert.equal(fs.existsSync(path.join(ROOT, 'scripts', 'pre-invocation.mjs')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'scripts', 'pre-tool-use.mjs')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'lib', 'domain', 'command-guard.mjs')), false);

  // Config v4 -> v14 migration
  const migDir = path.join(tmp, 'mig');
  fs.mkdirSync(migDir, { recursive: true });
  fs.writeFileSync(path.join(migDir, 'config.json'), JSON.stringify({
    version: 4,
    coldRefillGuard: { enabled: true, minContextTokens: 100000 },
    highWaterGuard: { enabled: true, contextRatioThreshold: 0.80, minContextTokens: 380000 },
    softTokenBudget: { enabled: true, turnNetTokenBudget: 400000, warnRatio: 0.75, criticalRatio: 0.9 },
    hardCircuitBreaker: { enabled: true, maxTurnNetTokens: 1000000, maxInvocationsPerTurn: 60 },
    logBloatGuard: { enabled: true },
    backgroundKeeper: { enabled: true, useAgentApiKeepAlive: true, rescueHeavyWithOnePing: true },
    adaptiveTtl: { enabled: true, chatNoticeEnabled: true },
    hud: { compactInstruction: '保留当前目标、硬约束、已修改文件路径与验证状态、下一步待办；丢弃冗长日志与已废弃试错。' },
    modelProfiles: [{ id: 'gemini-neon', match: 'neon|argon|helium', label: 'Gemini Neon', contextCapTokens: 512000, warnAtSec: 960, actionAtSec: 1200, expirySec: 1500, autoEnabledByDefault: true }],
  }), 'utf8');
  ensureConfigSeeded(migDir);
  const migrated = loadConfig(migDir);
  assert.equal(migrated.version, CONFIG_SCHEMA_VERSION);
  assert.equal('coldRefillGuard' in migrated, false);
  assert.equal('highWaterGuard' in migrated, false);
  assert.equal('softTokenBudget' in migrated, false);
  assert.equal('hardCircuitBreaker' in migrated, false);
  assert.equal('logBloatGuard' in migrated, false);
  assert.equal('chatNoticeEnabled' in migrated.adaptiveTtl, false);
  assert.equal(migrated.backgroundKeeper.useAgentApiKeepAlive, false);
  assert.equal(migrated.hud.compactInstruction, '');
  assert.equal(migrated.backgroundKeeper.rescueHeavyWithOnePing, false);
  assert.equal(migrated.modelProfiles[0].expirySec, 1500);

  // CLI stop hook end-to-end
  const tStop = path.join(tmp, 'stop.jsonl');
  writeJsonl(tStop, [
    { step_index: 0, type: 'USER_INPUT', content: 't1', created_at: new Date(now - 5000).toISOString() },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(now).toISOString(), input_tokens: 10000, cache_read_tokens: 20000, output_tokens: 500 },
  ]);
  const env = { ...process.env, CONTEXT_GUARD_DATA_DIR: dataDir };
  const stopOut = JSON.parse(execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'stop.mjs')], {
    input: JSON.stringify({ conversationId: 'cli-1', terminationReason: 'NO_TOOL_CALL', transcriptPath: tStop }),
    encoding: 'utf8',
    env,
  }));
  assert.deepEqual(stopOut, {});
});
