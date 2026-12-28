import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { DEFAULT_CONFIG, CONFIG_SCHEMA_VERSION, resolveModelProfile, loadConfig, ensureConfigSeeded } from '../lib/infra/config.mjs';
import { evaluateIdleAction } from '../lib/domain/policy.mjs';
import { analyzeTranscript, isKeepAliveText } from '../lib/domain/transcript.mjs';
import { evaluateCommandForBloat } from '../lib/domain/command-guard.mjs';
import { handlePreInvocation, decideIdlePolicyAction } from '../lib/app/hooks.mjs';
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
  assert.ok(afterCmp.totalContextTokens >= 20000 && afterCmp.totalContextTokens <= 40000);
});

test('PreInvocation hooks, command-guard, config v4->v10 migration, and CLI hook scripts', () => {
  const tmp = mkTmpDir();
  const dataDir = path.join(tmp, 'data');
  const artDir = path.join(tmp, 'art');
  const now = Date.parse('2026-12-25T06:00:00Z');

  // Cold refill exclusion & keepalive skip
  const tCold = path.join(tmp, 'cold.jsonl');
  writeJsonl(tCold, [
    { step_index: 0, type: 'USER_INPUT', content: 't1', created_at: new Date(now - 2000000).toISOString() },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(now - 1995000).toISOString(), input_tokens: 100000, cache_read_tokens: 200000, output_tokens: 2000 },
    { step_index: 2, type: 'USER_INPUT', content: '短追问', created_at: new Date(now).toISOString() },
    { step_index: 3, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(now + 2000).toISOString(), input_tokens: 304000, cache_read_tokens: 0, output_tokens: 1200 },
  ]);
  assert.deepEqual(handlePreInvocation({ conversationId: 'conv-cold', invocationNum: 0, transcriptPath: tCold, artifactDirectoryPath: artDir, lastUserInput: '回来继续' }, { nowMs: now + 9000000, dataDir }), {});
  assert.deepEqual(handlePreInvocation({ conversationId: 'conv-cold', invocationNum: 1, transcriptPath: tCold, artifactDirectoryPath: artDir, lastUserInput: '短追问' }, { nowMs: now + 3000, dataDir }), {});
  assert.deepEqual(handlePreInvocation({ conversationId: 'conv-cold', invocationNum: 0, transcriptPath: tCold, artifactDirectoryPath: artDir, lastUserInput: '[cache-keepalive] ok' }, { nowMs: now + 9000000, dataDir }), {});

  // Soft budget deduplication, hard breaker, high-water hint
  const tSoft = path.join(tmp, 'soft.jsonl');
  writeJsonl(tSoft, [
    { step_index: 0, type: 'USER_INPUT', content: 'big refactor', created_at: new Date(now).toISOString() },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(now + 1000).toISOString(), input_tokens: 300000, cache_read_tokens: 50000, output_tokens: 12000 },
  ]);
  const r75 = handlePreInvocation({ conversationId: 'conv-soft', invocationNum: 3, transcriptPath: tSoft, artifactDirectoryPath: artDir }, { nowMs: now + 2000, dataDir });
  assert.match(r75.injectSteps[0].systemMessage.systemMessage, /Advisory/);
  assert.deepEqual(handlePreInvocation({ conversationId: 'conv-soft', invocationNum: 4, transcriptPath: tSoft, artifactDirectoryPath: artDir }, { nowMs: now + 3000, dataDir }), {});

  const tHard = path.join(tmp, 'hard.jsonl');
  writeJsonl(tHard, [
    { step_index: 0, type: 'USER_INPUT', content: 'run', created_at: new Date(now).toISOString() },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(now + 1000).toISOString(), input_tokens: 950000, cache_read_tokens: 50000, output_tokens: 100000 },
  ]);
  assert.equal(handlePreInvocation({ conversationId: 'conv-hard', invocationNum: 12, transcriptPath: tHard, artifactDirectoryPath: artDir }, { nowMs: now + 2000, dataDir }).terminationBehavior, 'terminate');

  const tHw = path.join(tmp, 'hw.jsonl');
  writeJsonl(tHw, [
    { step_index: 0, type: 'USER_INPUT', content: 'work', created_at: new Date(now - 30000).toISOString() },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(now - 20000).toISOString(), input_tokens: 10000, cache_read_tokens: 380000, output_tokens: 1000 },
    { step_index: 2, type: 'USER_INPUT', content: 'next', created_at: new Date(now).toISOString() },
  ]);
  // High-water chat card is OFF by default (HUD bar already displays red CTX %); opt-in still fires once per epoch
  assert.deepEqual(handlePreInvocation({ conversationId: 'conv-hw', invocationNum: 0, transcriptPath: tHw, artifactDirectoryPath: artDir }, { nowMs: now + 1000, dataDir }), {});
  const hwOptDir = path.join(tmp, 'data-hw-on');
  ensureConfigSeeded(hwOptDir);
  const hwCfg = loadConfig(hwOptDir);
  hwCfg.highWaterGuard.enabled = true;
  fs.writeFileSync(path.join(hwOptDir, 'config.json'), JSON.stringify(hwCfg), 'utf8');
  const hw1 = handlePreInvocation({ conversationId: 'conv-hw', invocationNum: 0, transcriptPath: tHw, artifactDirectoryPath: artDir }, { nowMs: now + 1000, dataDir: hwOptDir });
  assert.match(hw1.injectSteps[0].systemMessage.metadata.user_markdown, /高水位提醒/);
  assert.deepEqual(handlePreInvocation({ conversationId: 'conv-hw', invocationNum: 0, transcriptPath: tHw, artifactDirectoryPath: artDir }, { nowMs: now + 5000, dataDir: hwOptDir }), {});

  // Command guard
  const bigLog = path.join(tmp, 'huge.log');
  fs.writeFileSync(bigLog, 'line\n'.repeat(60000), 'utf8');
  assert.equal(evaluateCommandForBloat(`Get-Content '${bigLog}'`, { cwd: tmp, config: DEFAULT_CONFIG.logBloatGuard }).action, 'overwrite');
  const lockFile = path.join(tmp, 'package-lock.json');
  fs.writeFileSync(lockFile, '{"lockfileVersion":3}\n'.repeat(100), 'utf8');
  assert.equal(evaluateCommandForBloat(`type '${lockFile}'`, { cwd: tmp, config: DEFAULT_CONFIG.logBloatGuard }).action, 'overwrite');
  assert.equal(evaluateCommandForBloat('git log -p', { cwd: tmp, config: DEFAULT_CONFIG.logBloatGuard }).newCommandLine, 'git log -n 10 -p');
  assert.equal(evaluateCommandForBloat('git log -n 5 -p', { cwd: tmp, config: DEFAULT_CONFIG.logBloatGuard }).action, 'allow');
  assert.equal(evaluateCommandForBloat('dir /s C:\\Workspace', { cwd: tmp, config: DEFAULT_CONFIG.logBloatGuard }).action, 'deny');

  // Config v4 -> v11 migration
  const migDir = path.join(tmp, 'mig');
  fs.mkdirSync(migDir, { recursive: true });
  fs.writeFileSync(path.join(migDir, 'config.json'), JSON.stringify({
    version: 4,
    coldRefillGuard: { enabled: true, minContextTokens: 100000 },
    highWaterGuard: { enabled: true, contextRatioThreshold: 0.80, minContextTokens: 380000 },
    backgroundKeeper: { enabled: true, useAgentApiKeepAlive: true, rescueHeavyWithOnePing: true },
    adaptiveTtl: { enabled: true, chatNoticeEnabled: true },
    hud: { compactInstruction: '保留当前目标、硬约束、已修改文件路径与验证状态、下一步待办；丢弃冗长日志与已废弃试错。' },
    modelProfiles: [{ id: 'gemini-neon', match: 'neon|argon|helium', label: 'Gemini Neon', contextCapTokens: 512000, warnAtSec: 960, actionAtSec: 1200, expirySec: 1500, autoEnabledByDefault: true }],
  }), 'utf8');
  ensureConfigSeeded(migDir);
  const migrated = loadConfig(migDir);
  assert.equal(migrated.version, CONFIG_SCHEMA_VERSION);
  assert.equal(migrated.coldRefillGuard.enabled, false);
  assert.equal(migrated.highWaterGuard.enabled, false);
  assert.equal(migrated.backgroundKeeper.useAgentApiKeepAlive, false);
  assert.equal(migrated.adaptiveTtl.chatNoticeEnabled, false);
  assert.equal(migrated.hud.compactInstruction, '');
  assert.equal(migrated.highWaterGuard.contextRatioThreshold, 0.75);
  assert.equal(migrated.highWaterGuard.minContextTokens, 350000);
  assert.equal(migrated.backgroundKeeper.rescueHeavyWithOnePing, false);
  assert.equal(migrated.modelProfiles[0].expirySec, 1500);

  // CLI hook scripts end-to-end
  const env = { ...process.env, CONTEXT_GUARD_DATA_DIR: dataDir };
  const preToolOut = JSON.parse(execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'pre-tool-use.mjs')], {
    input: JSON.stringify({ toolCall: { id: 't1', name: 'run_command', args: { CommandLine: 'tree /f D:\\' } }, cwd: tmp }),
    encoding: 'utf8',
    env,
  }));
  assert.equal(preToolOut.decision, 'deny');

  const stopOut = JSON.parse(execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'stop.mjs')], {
    input: JSON.stringify({ conversationId: 'cli-1', terminationReason: 'NO_TOOL_CALL', transcriptPath: tCold }),
    encoding: 'utf8',
    env,
  }));
  assert.deepEqual(stopOut, {});
});
