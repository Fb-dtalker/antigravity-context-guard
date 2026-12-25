import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { DEFAULT_CONFIG, resolveModelProfile, loadConfig, ensureConfigSeeded, CONFIG_SCHEMA_VERSION } from '../lib/config.mjs';
import { evaluateIdleAction } from '../lib/policy.mjs';
import { analyzeTranscript, isKeepAliveText } from '../lib/transcript.mjs';
import { evaluateCommandForBloat } from '../lib/command-guard.mjs';
import { handlePreInvocation, handlePreToolUse, handleStop, decideIdlePolicyAction } from '../lib/hooks-core.mjs';
import {
  evaluateBackgroundConversation,
  selectDetourCompactTarget,
  buildBgSummary,
  loadAutoPrefs,
  saveAutoPref,
  resolveAgentApiCommand,
  isAgentApiModelUnsupported,
} from '../lib/bg-keeper.mjs';
import {
  evaluateAndRecordAdaptiveTtl,
  readCalibrationStore,
  getProfileCalibrationSummary,
  getLatestCustomizationMtimeMs,
  resetProfileCalibration,
} from '../lib/adaptive-ttl.mjs';
import { computeTelemetryStats, buildHudStatsSummary } from '../lib/stats.mjs';
import { computeHudViewModel, resolveEffectiveSnapshot, formatMMSS, formatK } from '../sidecars/hud-daemon/client/state.js';
import { assembleHudClientSource, isEligibleAntigravityPage, selectDetourAssignmentForPages } from '../sidecars/hud-daemon/main.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function mkTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-guard-test-'));
}

function writeJsonl(filePath, items) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, items.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8');
}

test('resolveModelProfile matches v2.0.0 empirically calibrated TTL & 3-tier idle compact thresholds', () => {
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

  // Heavy (>=70%: 400k / 512k = 78%): waits until 5m, then compacts immediately
  const hWait = evaluateIdleAction({
    totalContextTokens: 400000,
    contextCapTokens: 512000,
    idleSec: 240,
    profile: neon,
    config: DEFAULT_CONFIG,
  });
  assert.equal(hWait.action, 'none');
  assert.equal(hWait.tier, 'heavy');
  assert.equal(hWait.nextActionInSec, 60);

  const hFire = evaluateIdleAction({
    totalContextTokens: 400000,
    contextCapTokens: 512000,
    idleSec: 305,
    profile: neon,
    config: DEFAULT_CONFIG,
  });
  assert.equal(hFire.action, 'compact');
  assert.equal(hFire.tier, 'heavy');

  // Moderate (40~70%: 250k / 512k = 49%): waits at 6m, compacts at 10m
  const mWait = evaluateIdleAction({
    totalContextTokens: 250000,
    contextCapTokens: 512000,
    idleSec: 360,
    profile: neon,
    config: DEFAULT_CONFIG,
  });
  assert.equal(mWait.action, 'none');
  assert.equal(mWait.tier, 'moderate');

  const mFire = evaluateIdleAction({
    totalContextTokens: 250000,
    contextCapTokens: 512000,
    idleSec: 605,
    profile: neon,
    config: DEFAULT_CONFIG,
  });
  assert.equal(mFire.action, 'compact');
  assert.equal(mFire.tier, 'moderate');

  // Light (<40%: 120k / 512k = 23%): does NOT compact at 10m; keeps alive x2 at 20m then stops
  const lWait = evaluateIdleAction({
    totalContextTokens: 120000,
    contextCapTokens: 512000,
    idleSec: 610,
    profile: neon,
    config: DEFAULT_CONFIG,
  });
  assert.equal(lWait.action, 'none');
  assert.equal(lWait.tier, 'light');

  const lPing1 = evaluateIdleAction({
    totalContextTokens: 120000,
    contextCapTokens: 512000,
    idleSec: 1210,
    profile: neon,
    config: DEFAULT_CONFIG,
    consecutiveKeepAlivePings: 0,
  });
  assert.equal(lPing1.action, 'keepalive');
  assert.equal(lPing1.pingNumber, 1);

  const lPing2 = evaluateIdleAction({
    totalContextTokens: 120000,
    contextCapTokens: 512000,
    idleSec: 1210,
    profile: neon,
    config: DEFAULT_CONFIG,
    consecutiveKeepAlivePings: 1,
  });
  assert.equal(lPing2.action, 'keepalive');
  assert.equal(lPing2.pingNumber, 2);

  const lMaxed = evaluateIdleAction({
    totalContextTokens: 120000,
    contextCapTokens: 512000,
    idleSec: 1210,
    profile: neon,
    config: DEFAULT_CONFIG,
    consecutiveKeepAlivePings: 2,
  });
  assert.equal(lMaxed.action, 'none');
  assert.equal(lMaxed.reason, 'max-keepwarm-pings-reached');

  // Just compacted -> never re-compacts
  const justCmp = evaluateIdleAction({
    totalContextTokens: 250000,
    contextCapTokens: 512000,
    idleSec: 700,
    profile: neon,
    config: DEFAULT_CONFIG,
    isPostCompactEstimate: true,
  });
  assert.equal(justCmp.action, 'none');
  assert.equal(justCmp.reason, 'just-compacted');

  // Already expired -> never fires surprise cold compact/ping
  const exp = evaluateIdleAction({
    totalContextTokens: 400000,
    contextCapTokens: 512000,
    idleSec: 1600,
    profile: neon,
    config: DEFAULT_CONFIG,
  });
  assert.equal(exp.action, 'none');
  assert.equal(exp.reason, 'already-expired');

  // Backwards-compatible wrapper still works
  assert.equal(
    decideIdlePolicyAction({
      totalContextTokens: 250000,
      contextCapTokens: 512000,
      idleSec: 1210,
      actionAtSec: 1200,
      expirySec: 1560,
    }).action,
    'compact',
  );
});

test('analyzeTranscript handles <USER_REQUEST> keepalive, cold-refill exclusion, and CHECKPOINT immediate CTX refresh', () => {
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

  // Cold refill on return must not inflate turnWorkNetTokens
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

  // Cross-model misfired keepalive (cr === 0) must NOT poison res.model to hydrogen
  writeJsonl(tPath, [
    { step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\nwork\n</USER_REQUEST>', created_at: new Date(t0).toISOString() },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + 5000).toISOString(), input_tokens: 3000, cache_read_tokens: 325000, output_tokens: 500 },
    { step_index: 2, type: 'USER_INPUT', content: '<USER_REQUEST>\n[cache-keepalive] 仅回复 ok\n</USER_REQUEST>', created_at: new Date(t0 + 725000).toISOString() },
    { step_index: 3, type: 'PLANNER_RESPONSE', model: 'gemini-4-hydrogen-tiered-high', created_at: new Date(t0 + 726000).toISOString(), input_tokens: 294000, cache_read_tokens: 0, output_tokens: 20 },
  ]);
  const stNoPoison = analyzeTranscript(tPath, { nowMs: t0 + 730000 });
  assert.equal(stNoPoison.model, 'gemini-4-neon-xhigh');

  // CHECKPOINT immediately drops estimated CTX and resets idle & pings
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

test('PreInvocation hooks: soft budget, hard breaker, high-water hint, cold-refill exclusion, keepalive skip', () => {
  const tmp = mkTmpDir();
  const dataDir = path.join(tmp, 'data');
  const artDir = path.join(tmp, 'art');
  const tPath = path.join(tmp, 'transcript.jsonl');
  const now = Date.parse('2026-12-25T06:00:00Z');

  // 1. Cold refill after > expiry (2000s > 1560s) must NOT trigger 75% soft budget
  writeJsonl(tPath, [
    { step_index: 0, type: 'USER_INPUT', content: 't1', created_at: new Date(now - 2000000).toISOString() },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(now - 1995000).toISOString(), input_tokens: 100000, cache_read_tokens: 200000, output_tokens: 2000 },
    { step_index: 2, type: 'USER_INPUT', content: '短追问', created_at: new Date(now).toISOString() },
    { step_index: 3, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(now + 2000).toISOString(), input_tokens: 304000, cache_read_tokens: 0, output_tokens: 1200 },
  ]);
  assert.deepEqual(
    handlePreInvocation(
      { conversationId: 'conv-cold', invocationNum: 1, transcriptPath: tPath, artifactDirectoryPath: artDir, lastUserInput: '短追问' },
      { nowMs: now + 3000, dataDir },
    ),
    {},
  );
  assert.deepEqual(
    handlePreInvocation(
      { conversationId: 'conv-cold', invocationNum: 0, transcriptPath: tPath, artifactDirectoryPath: artDir, lastUserInput: '[cache-keepalive] ok' },
      { nowMs: now + 9000000, dataDir },
    ),
    {},
  );

  // 2. Soft token budget 75% / 90% with deduplication
  const tSoft = path.join(tmp, 'soft.jsonl');
  writeJsonl(tSoft, [
    { step_index: 0, type: 'USER_INPUT', content: 'big refactor', created_at: new Date(now).toISOString() },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(now + 1000).toISOString(), input_tokens: 300000, cache_read_tokens: 50000, output_tokens: 12000 },
  ]);
  const r75 = handlePreInvocation({ conversationId: 'conv-soft', invocationNum: 3, transcriptPath: tSoft, artifactDirectoryPath: artDir }, { nowMs: now + 2000, dataDir });
  assert.match(r75.injectSteps[0].systemMessage.systemMessage, /Advisory/);
  assert.deepEqual(
    handlePreInvocation({ conversationId: 'conv-soft', invocationNum: 4, transcriptPath: tSoft, artifactDirectoryPath: artDir }, { nowMs: now + 3000, dataDir }),
    {},
  );

  // 3. Hard circuit breaker terminates runaway and resets after new USER_INPUT
  const tHard = path.join(tmp, 'hard.jsonl');
  writeJsonl(tHard, [
    { step_index: 0, type: 'USER_INPUT', content: 'run', created_at: new Date(now).toISOString() },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(now + 1000).toISOString(), input_tokens: 950000, cache_read_tokens: 50000, output_tokens: 100000 },
  ]);
  const tripped = handlePreInvocation({ conversationId: 'conv-hard', invocationNum: 12, transcriptPath: tHard, artifactDirectoryPath: artDir }, { nowMs: now + 2000, dataDir });
  assert.equal(tripped.terminationBehavior, 'terminate');

  // 4. High-water >=75% / 350k fires once per compaction epoch
  const tHw = path.join(tmp, 'hw.jsonl');
  writeJsonl(tHw, [
    { step_index: 0, type: 'USER_INPUT', content: 'work', created_at: new Date(now - 30000).toISOString() },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(now - 20000).toISOString(), input_tokens: 10000, cache_read_tokens: 380000, output_tokens: 1000 },
    { step_index: 2, type: 'USER_INPUT', content: 'next', created_at: new Date(now).toISOString() },
  ]);
  const hw1 = handlePreInvocation({ conversationId: 'conv-hw', invocationNum: 0, transcriptPath: tHw, artifactDirectoryPath: artDir }, { nowMs: now + 1000, dataDir });
  assert.match(hw1.injectSteps[0].systemMessage.metadata.user_markdown, /高水位提醒/);
  assert.match(hw1.injectSteps[0].systemMessage.metadata.user_markdown, /聚焦压缩/);
  assert.deepEqual(
    handlePreInvocation({ conversationId: 'conv-hw', invocationNum: 0, transcriptPath: tHw, artifactDirectoryPath: artDir }, { nowMs: now + 5000, dataDir }),
    {},
  );
});

test('background keeper selects detour-compact at 5m/10m, never sends >=40% rescue keepalive by default, and keeps light <40% warm', () => {
  const nowMs = Date.parse('2026-12-25T07:00:00Z');
  const fgVisible = new Set(['11111111-1111-1111-1111-111111111111']);
  const fgHidden = new Set(['22222222-2222-2222-2222-222222222222']);

  // 1. Heavy background (>=70% = 420k) idle 5m10s (310s) -> immediately detour-compact eligible, no rescue ping
  const heavyBg = evaluateBackgroundConversation({
    conversation: { id: '33333333-3333-3333-3333-333333333333', title: 'HeavyRepo', runState: 'RUN_STATE_IDLE' },
    stats: {
      exists: true,
      lastPlannerStepIndex: 20,
      lastPlannerAtMs: nowMs - 310 * 1000,
      idleSec: 310,
      model: 'gemini-4-neon-xhigh',
      totalContextTokens: 420000,
      consecutiveKeepAlivePings: 0,
    },
    config: DEFAULT_CONFIG,
    nowMs,
    fgVisibleIds: fgVisible,
    fgHiddenIds: fgHidden,
  });
  assert.equal(heavyBg.action, 'detour-compact');
  assert.equal(heavyBg.detourCompactEligible, true);
  assert.equal(heavyBg.needsRescueKeepAlive, false);

  // 2. Moderate background (50% = 256k) idle 20m10s (1210s) -> detour eligible, MUST NOT send rescue keepalive by default (>=40% compacts only)
  const modNearTtl = evaluateBackgroundConversation({
    conversation: { id: '44444444-4444-4444-4444-444444444444', title: 'ModRepo', runState: 'RUN_STATE_IDLE' },
    stats: {
      exists: true,
      lastPlannerStepIndex: 15,
      lastPlannerAtMs: nowMs - 1210 * 1000,
      idleSec: 1210,
      model: 'gemini-4-neon-xhigh',
      totalContextTokens: 256000,
      consecutiveKeepAlivePings: 0,
    },
    config: DEFAULT_CONFIG,
    nowMs,
    fgVisibleIds: fgVisible,
    fgHiddenIds: fgHidden,
  });
  assert.equal(modNearTtl.action, 'detour-compact');
  assert.equal(modNearTtl.detourCompactEligible, true);
  assert.equal(modNearTtl.needsRescueKeepAlive, false);

  // Only fires rescue ping if user explicitly opted in via rescueHeavyWithOnePing: true
  const modOptIn = evaluateBackgroundConversation({
    conversation: { id: '44444444-4444-4444-4444-444444444444', title: 'ModRepo', runState: 'RUN_STATE_IDLE' },
    stats: {
      exists: true,
      lastPlannerStepIndex: 15,
      lastPlannerAtMs: nowMs - 1210 * 1000,
      idleSec: 1210,
      model: 'gemini-4-neon-xhigh',
      totalContextTokens: 256000,
      consecutiveKeepAlivePings: 0,
    },
    config: { ...DEFAULT_CONFIG, backgroundKeeper: { ...DEFAULT_CONFIG.backgroundKeeper, rescueHeavyWithOnePing: true } },
    nowMs,
    fgVisibleIds: fgVisible,
    fgHiddenIds: fgHidden,
  });
  assert.equal(modOptIn.needsRescueKeepAlive, true);

  // 3. Light minimized window (<40% = 90k) idle 20m10s -> silent keepalive
  const lightMin = evaluateBackgroundConversation({
    conversation: { id: '22222222-2222-2222-2222-222222222222', title: 'MinWin', runState: 'RUN_STATE_IDLE' },
    stats: {
      exists: true,
      lastPlannerStepIndex: 8,
      lastPlannerAtMs: nowMs - 1210 * 1000,
      idleSec: 1210,
      model: 'gemini-4-neon-xhigh',
      totalContextTokens: 90000,
      consecutiveKeepAlivePings: 0,
    },
    config: DEFAULT_CONFIG,
    nowMs,
    fgVisibleIds: fgVisible,
    fgHiddenIds: fgHidden,
  });
  assert.equal(lightMin.action, 'keepalive');
  assert.equal(lightMin.isMinimizedFg, true);

  // Orchestrator internal sub-model (<40% light, e.g. gemini-helium-xhigh) falls back to 1s UI detour keepalive
  assert.equal(isAgentApiModelUnsupported('gemini-helium-xhigh'), true);
  assert.equal(isAgentApiModelUnsupported('gemini-4-neon-xhigh'), false);
  assert.equal(isAgentApiModelUnsupported('custom-preview-model', new Set(['custom-preview-model'])), true);

  const orchLightBg = evaluateBackgroundConversation({
    conversation: { id: '66666666-6666-6666-6666-666666666666', title: 'OrchLight', runState: 'RUN_STATE_IDLE' },
    stats: {
      exists: true,
      lastPlannerStepIndex: 12,
      lastPlannerAtMs: nowMs - 1210 * 1000,
      idleSec: 1210,
      model: 'gemini-helium-xhigh',
      totalContextTokens: 120000,
      consecutiveKeepAlivePings: 0,
    },
    config: DEFAULT_CONFIG,
    nowMs,
    fgVisibleIds: fgVisible,
    fgHiddenIds: fgHidden,
  });
  assert.equal(orchLightBg.action, 'detour-keepalive');
  assert.equal(orchLightBg.detourKeepAliveEligible, true);

  // Detour selector prioritizes >=40% compact ahead of <40% Orchestrator keepalive, and returns keepalive when alone
  const priTarget = selectDetourCompactTarget([orchLightBg, modNearTtl]);
  assert.equal(priTarget.detourKind, 'compact');
  assert.equal(priTarget.title, 'ModRepo');
  const kaTarget = selectDetourCompactTarget([orchLightBg, lightMin]);
  assert.equal(kaTarget.detourKind, 'keepalive');
  assert.equal(kaTarget.title, 'OrchLight');
  assert.equal(kaTarget.pingNumber, 1);

  // Detour target picks highest contextPct first (HeavyRepo 82% over ModRepo 50%)
  const target = selectDetourCompactTarget([lightMin, modNearTtl, heavyBg]);
  assert.equal(target.title, 'HeavyRepo');

  // Multi-window sidebar visibility filter & cooldown protection (v2.1.0)
  const sidebarOnlyMod = new Set(['44444444-4444-4444-4444-444444444444']);
  const filteredTarget = selectDetourCompactTarget([lightMin, modNearTtl, heavyBg], {
    visibleSidebarIds: sidebarOnlyMod,
    nowMs,
  });
  assert.equal(filteredTarget.title, 'ModRepo');

  const cooldownMap = new Map([['44444444-4444-4444-4444-444444444444', nowMs + 120_000]]);
  assert.equal(
    selectDetourCompactTarget([lightMin, modNearTtl, heavyBg], {
      visibleSidebarIds: sidebarOnlyMod,
      cooldownUntilByConv: cooldownMap,
      nowMs,
    }),
    null,
  );

  const summary = buildBgSummary([lightMin, modNearTtl, heavyBg], {
    allVisibleSidebarIds: sidebarOnlyMod,
    cooldownUntilByConv: cooldownMap,
    nowMs,
  });
  assert.equal(summary.monitoredCount, 2);
  assert.equal(summary.needsCompactCount, 2);
  const heavyItem = summary.items.find((x) => x.title === 'HeavyRepo');
  const modItem = summary.items.find((x) => x.title === 'ModRepo');
  assert.equal(heavyItem.detourState, 'not-in-sidebar');
  assert.equal(heavyItem.detourCompactEligible, false);
  assert.equal(modItem.detourState, 'cooldown');
  assert.equal(modItem.detourCompactEligible, false);

  // Safety filters: visible fg / running / subagent / AUTO OFF -> null
  assert.equal(
    evaluateBackgroundConversation({
      conversation: { id: '11111111-1111-1111-1111-111111111111', title: 'FG', runState: 'RUN_STATE_IDLE' },
      stats: { exists: true, lastPlannerStepIndex: 1, lastPlannerAtMs: nowMs - 500000, idleSec: 500, model: 'gemini-4-neon-xhigh', totalContextTokens: 420000, consecutiveKeepAlivePings: 0 },
      config: DEFAULT_CONFIG,
      nowMs,
      fgVisibleIds: fgVisible,
    }),
    null,
  );
  assert.equal(
    evaluateBackgroundConversation({
      conversation: { id: '55555555-5555-5555-5555-555555555555', title: 'OptOut', runState: 'RUN_STATE_IDLE' },
      stats: { exists: true, lastPlannerStepIndex: 1, lastPlannerAtMs: nowMs - 500000, idleSec: 500, model: 'gemini-4-neon-xhigh', totalContextTokens: 420000, consecutiveKeepAlivePings: 0 },
      config: DEFAULT_CONFIG,
      nowMs,
      autoPrefs: { '55555555-5555-5555-5555-555555555555': false },
    }),
    null,
  );
});

test('adaptive TTL filters 140s rule-edit miss, shrinks genuine early eviction to >=15m floor, and relaxes after 3 warm hits', () => {
  const tmp = mkTmpDir();
  const dataDir = path.join(tmp, 'data');
  const t0 = Date.parse('2026-12-25T05:00:00Z');
  const cfg0 = loadConfig(dataDir);
  assert.equal(resolveModelProfile('gemini-4-neon-xhigh', cfg0).expirySec, 1560);

  // 140s miss -> prefix invalidation, MUST NOT shrink TTL
  const tShort = path.join(tmp, 'short.jsonl');
  writeJsonl(tShort, [
    { step_index: 0, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0).toISOString(), input_tokens: 325000, cache_read_tokens: 0, output_tokens: 500 },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + 140000).toISOString(), input_tokens: 327000, cache_read_tokens: 0, output_tokens: 500 },
  ]);
  const rShort = evaluateAndRecordAdaptiveTtl({
    conversationId: 'conv-short',
    stats: analyzeTranscript(tShort, { nowMs: t0 + 145000 }),
    config: cfg0,
    dataDir,
    nowMs: t0 + 145000,
  });
  assert.equal(rShort.detected, false);
  assert.equal(rShort.kind, 'prefix_invalidation_suspected');
  assert.equal(resolveModelProfile('gemini-4-neon-xhigh', loadConfig(dataDir)).expirySec, 1560);

  // Customization mtime shield (v2.2.0): rule/plugin edit between turns (even >8m gap!) MUST NOT shrink TTL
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
    config: cfg0,
    dataDir,
    nowMs: t0 + 510000,
    customizationMtimeMs: t0 + 490000, // modified 18s before next turn
  });
  assert.equal(rRuleEdit.detected, false);
  assert.equal(rRuleEdit.kind, 'customization_prefix_invalidation');
  assert.equal(resolveModelProfile('gemini-4-neon-xhigh', loadConfig(dataDir)).expirySec, 1560);

  // Genuine 18m (1080s < 1560s) early eviction -> shrinks to round(1080 * 0.92) = 994s (>= 900s floor)
  const tEarly = path.join(tmp, 'early.jsonl');
  writeJsonl(tEarly, [
    { step_index: 0, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0).toISOString(), input_tokens: 180000, cache_read_tokens: 0, output_tokens: 500 },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + 1080000).toISOString(), input_tokens: 182000, cache_read_tokens: 0, output_tokens: 500 },
  ]);
  const rEarly = evaluateAndRecordAdaptiveTtl({
    conversationId: 'conv-early',
    stats: analyzeTranscript(tEarly, { nowMs: t0 + 1085000 }),
    config: loadConfig(dataDir),
    dataDir,
    nowMs: t0 + 1085000,
    customizationMtimeMs: t0 - 60000,
  });
  assert.equal(rEarly.detected, true);
  assert.equal(resolveModelProfile('gemini-4-neon-xhigh', loadConfig(dataDir)).expirySec, Math.round(1080 * 0.92));
  assert.equal(readCalibrationStore(dataDir).history.length, 1);

  // One-click resetProfileCalibration restores default expiry & clears calibrated flag (v2.2.0)
  const tmpResetDir = mkTmpDir();
  loadConfig(tmpResetDir);
  evaluateAndRecordAdaptiveTtl({
    conversationId: 'conv-reset-test',
    stats: analyzeTranscript(tEarly, { nowMs: t0 + 1085000 }),
    config: loadConfig(tmpResetDir),
    dataDir: tmpResetDir,
    nowMs: t0 + 1085000,
    customizationMtimeMs: t0 - 60000,
  });
  assert.equal(getProfileCalibrationSummary('gemini-neon', resolveModelProfile('gemini-4-neon-xhigh', loadConfig(tmpResetDir)), { dataDir: tmpResetDir }).isCalibrated, true);
  const resetRes = resetProfileCalibration('gemini-neon', { dataDir: tmpResetDir });
  assert.equal(resetRes.ok, true);
  assert.equal(resolveModelProfile('gemini-4-neon-xhigh', loadConfig(tmpResetDir)).expirySec, 1560);
  assert.equal(getProfileCalibrationSummary('gemini-neon', resolveModelProfile('gemini-4-neon-xhigh', loadConfig(tmpResetDir)), { dataDir: tmpResetDir }).isCalibrated, false);

  // Calibration summary transparently reports calibrated vs default source (v2.1.0)
  const calNeon = getProfileCalibrationSummary('gemini-neon', resolveModelProfile('gemini-4-neon-xhigh', loadConfig(dataDir)), { dataDir });
  assert.equal(calNeon.source, 'calibrated');
  assert.equal(calNeon.isCalibrated, true);
  assert.equal(calNeon.earlyEvictionCount, 1);
  const calCarbon = getProfileCalibrationSummary('gemini-carbon', resolveModelProfile('gemini-4-carbon-high', loadConfig(dataDir)), { dataDir });
  assert.equal(calCarbon.source, 'default');
  assert.equal(calCarbon.isCalibrated, false);

  // 3 warm hits near ceiling relax expiry upward
  for (let i = 1; i <= 3; i++) {
    const tw = path.join(tmp, `warm-${i}.jsonl`);
    writeJsonl(tw, [
      { step_index: 0, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0).toISOString(), input_tokens: 100000, cache_read_tokens: 0, output_tokens: 500 },
      { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: new Date(t0 + 900000).toISOString(), input_tokens: 2200, cache_read_tokens: 100000, output_tokens: 500 },
    ]);
    evaluateAndRecordAdaptiveTtl({
      conversationId: `conv-w-${i}`,
      stats: analyzeTranscript(tw, { nowMs: t0 + 905000 }),
      config: loadConfig(dataDir),
      dataDir,
      nowMs: t0 + 905000,
    });
  }
  assert.ok(resolveModelProfile('gemini-4-neon-xhigh', loadConfig(dataDir)).expirySec > Math.round(1080 * 0.92));
});

test('command-guard, CLI hook scripts, agentapi subcommand fix, config v4->v5 migration, and hud-client.js v2.0.0', () => {
  const tmp = mkTmpDir();
  const dataDir = path.join(tmp, 'data');

  const bigLog = path.join(tmp, 'huge.log');
  fs.writeFileSync(bigLog, 'line\n'.repeat(60000), 'utf8');
  assert.equal(evaluateCommandForBloat(`Get-Content '${bigLog}'`, { cwd: tmp, config: DEFAULT_CONFIG.logBloatGuard }).action, 'overwrite');

  const lockFile = path.join(tmp, 'package-lock.json');
  fs.writeFileSync(lockFile, '{"lockfileVersion":3}\n'.repeat(100), 'utf8');
  assert.equal(evaluateCommandForBloat(`type '${lockFile}'`, { cwd: tmp, config: DEFAULT_CONFIG.logBloatGuard }).action, 'overwrite');

  assert.equal(evaluateCommandForBloat('git log -p', { cwd: tmp, config: DEFAULT_CONFIG.logBloatGuard }).newCommandLine, 'git log -n 10 -p');
  assert.equal(evaluateCommandForBloat('git log -n 5 -p', { cwd: tmp, config: DEFAULT_CONFIG.logBloatGuard }).action, 'allow');
  assert.equal(evaluateCommandForBloat('dir /s D:\\Development', { cwd: tmp, config: DEFAULT_CONFIG.logBloatGuard }).action, 'deny');

  // agentapi subcommand regression
  const fakeLs = path.join(tmp, 'language_server.exe');
  fs.writeFileSync(fakeLs, '', 'utf8');
  const resolved = resolveAgentApiCommand({ ANTIGRAVITY_AGENTAPI_EXE: fakeLs });
  assert.equal(resolved.exe, fakeLs);
  assert.deepEqual(resolved.prefixArgs, ['agentapi']);

  // Config v4/v5/v6 -> v7 migration clears old v1.3.0 compactInstruction, tightens highWaterGuard, disables >=40% rescue keepalive, preserves calibrated expiry
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({
    version: 4,
    highWaterGuard: { enabled: true, contextRatioThreshold: 0.80, minContextTokens: 380000 },
    backgroundKeeper: { enabled: true, rescueHeavyWithOnePing: true },
    hud: {
      compactInstruction: '保留当前目标、硬约束、已修改文件路径与验证状态、下一步待办；丢弃冗长日志与已废弃试错。',
    },
    modelProfiles: [
      { id: 'gemini-neon', match: 'neon|argon|helium', label: 'Gemini Neon', contextCapTokens: 512000, warnAtSec: 960, actionAtSec: 1200, expirySec: 1500, autoEnabledByDefault: true },
    ],
  }), 'utf8');
  ensureConfigSeeded(dataDir);
  const migrated = loadConfig(dataDir);
  assert.equal(migrated.version, CONFIG_SCHEMA_VERSION);
  assert.equal(migrated.hud.compactInstruction, '');
  assert.equal(migrated.highWaterGuard.contextRatioThreshold, 0.75);
  assert.equal(migrated.highWaterGuard.minContextTokens, 350000);
  assert.equal(migrated.backgroundKeeper.rescueHeavyWithOnePing, false);
  assert.equal(migrated.modelProfiles[0].expirySec, 1500);
  assert.equal(migrated.modelProfiles[0].compactIdleModerateSec, 600);
  assert.equal(migrated.modelProfiles[0].compactIdleHeavySec, 300);

  // Auto prefs roundtrip & CLI hook contracts
  saveAutoPref(dataDir, '77777777-7777-7777-7777-777777777777', false);
  assert.equal(loadAutoPrefs(dataDir)['77777777-7777-7777-7777-777777777777'], false);

  const tPath = path.join(tmp, 'cli.jsonl');
  writeJsonl(tPath, [
    { step_index: 0, type: 'USER_INPUT', content: 'hi', created_at: '2026-12-25T04:00:00Z' },
    { step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', created_at: '2026-12-25T04:00:10Z', input_tokens: 15000, cache_read_tokens: 90000, output_tokens: 1000 },
  ]);
  const env = { ...process.env, CONTEXT_GUARD_DATA_DIR: dataDir };
  const preToolOut = JSON.parse(
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'pre-tool-use.mjs')], {
      input: JSON.stringify({ toolCall: { id: 't1', name: 'run_command', args: { CommandLine: 'tree /f D:\\' } }, cwd: tmp }),
      encoding: 'utf8',
      env,
    }),
  );
  assert.equal(preToolOut.decision, 'deny');
  const stopOut = JSON.parse(
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'stop.mjs')], {
      input: JSON.stringify({ conversationId: 'cli-1', terminationReason: 'NO_TOOL_CALL', transcriptPath: tPath }),
      encoding: 'utf8',
      env,
    }),
  );
  assert.deepEqual(stopOut, {});

  // Telemetry stats & CLI report (v2.2.0: includes bg_keepalive_detour, modelTtlProfiles, and --reset-ttl)
  const nowIso = new Date().toISOString();
  writeJsonl(path.join(dataDir, 'telemetry.jsonl'), [
    { ts: nowIso, model: 'gemini-4-neon-xhigh', totalContextTokens: 420000, turnWorkNetTokens: 10000, turnColdRefillTokens: 0, turnCacheReadTokens: 390000 },
    { ts: nowIso, event: 'auto_compact_fg', conversationId: 'c1', totalContextTokens: 428000, contextPct: 84, tier: 'heavy' },
    { ts: nowIso, event: 'auto_compact_detour', conversationId: 'c2', totalContextTokens: 328000, contextPct: 64, tier: 'moderate' },
    { ts: nowIso, event: 'focus_compact', conversationId: 'c3', totalContextTokens: 378000, contextPct: 74, focused: true, presetId: 'task-focus' },
    { ts: nowIso, event: 'fg_keepalive', conversationId: 'c4', totalContextTokens: 120000, contextPct: 23 },
    { ts: nowIso, event: 'bg_keepalive_detour', conversationId: 'c6', totalContextTokens: 110000, contextPct: 21 },
    { ts: nowIso, event: 'detour_skipped', conversationId: 'c5', reason: 'not-in-sidebar' },
  ]);
  const agg = computeTelemetryStats({ dataDir, days: 7 });
  assert.equal(agg.turnsCount, 1);
  assert.equal(agg.actions.autoCompactTotal, 2);
  assert.equal(agg.actions.focusCompactCount, 1);
  assert.equal(agg.actions.keepAliveTotal, 2);
  assert.equal(agg.actions.bgKeepAliveDetourCount, 1);
  assert.equal(agg.actions.detourSkippedCount, 1);
  assert.equal(agg.savings.estimatedSavedRefillTokens, (428000 - 28000) + (328000 - 28000) + (378000 - 28000));
  assert.equal(agg.savings.keepAliveProtectedTokens, 230000);
  const hudSum = buildHudStatsSummary({ dataDir, days: 7 });
  assert.equal(hudSum.autoCompactTotal, 2);
  assert.ok(Array.isArray(hudSum.modelTtlProfiles) && hudSum.modelTtlProfiles.length >= 1);
  assert.equal(hudSum.modelTtlProfiles[0].id, 'gemini-neon');

  const reportOut = JSON.parse(
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'report.mjs'), '--json', '--data-dir', dataDir], {
      encoding: 'utf8',
    }),
  );
  assert.equal(reportOut.actions.autoCompactTotal, 2);
  const cliResetOut = JSON.parse(
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'report.mjs'), '--reset-ttl', 'gemini-neon', '--json', '--data-dir', dataDir], {
      encoding: 'utf8',
    }),
  );
  assert.equal(cliResetOut.ok, true);

  // Modular HUD v2.3.0 client: pure ViewModel unit tests + zero-dep IIFE assembly + per-file size guardrail
  assert.equal(formatMMSS(125), '02:05');
  assert.equal(formatMMSS(3665), '1:01:05');
  assert.equal(formatK(1_260_000), '1.26M');
  const vmWarm = computeHudViewModel(
    {
      hasData: true,
      totalContextTokens: 290_000,
      contextCapTokens: 512_000,
      lastPlannerAtMs: 1_000_000,
      rollingCacheHitRate: 0.99,
      profile: { expirySec: 900, warnAtSec: 576, actionAtSec: 720, compactIdleModerateSec: 600, compactIdleHeavySec: 300 },
    },
    { nowMs: 1_000_000 + 180_000, streaming: false, autoOn: true, version: '2.3.0' },
  );
  assert.equal(vmWarm.state, 'ok');
  assert.match(vmWarm.ttlText, /^⚡ 失效倒计时 12:00$/);
  assert.match(vmWarm.nextActionText, /07:00 后自动裸 \/compact/);
  assert.equal(vmWarm.suggestCompact, false);

  const vmExpired = computeHudViewModel(
    {
      hasData: true,
      totalContextTokens: 290_000,
      contextCapTokens: 512_000,
      lastPlannerAtMs: 1_000_000,
      profile: { expirySec: 900, warnAtSec: 576, actionAtSec: 720, compactIdleModerateSec: 600, compactIdleHeavySec: 300 },
    },
    { nowMs: 1_000_000 + 1200_000, streaming: false, autoOn: true, version: '2.3.0' },
  );
  assert.equal(vmExpired.state, 'cold');
  assert.match(vmExpired.ttlText, /^❄ 已失效 · 空闲 20:00$/);
  assert.equal(vmExpired.suggestCompact, true);

  const clientDir = path.join(ROOT, 'sidecars', 'hud-daemon', 'client');
  for (const name of fs.readdirSync(clientDir)) {
    const lineCount = fs.readFileSync(path.join(clientDir, name), 'utf8').split(/\r?\n/).length;
    assert.ok(lineCount <= 400, `HUD client module ${name} exceeded 400 lines (${lineCount})`);
  }

  const src = assembleHudClientSource();
  assert.doesNotThrow(() => new vm.Script(src, { filename: 'hud-client-assembled.js' }));
  assert.match(src, /executeDetourCompact/);
  assert.match(src, /isTrustedUserEvent/);
  assert.match(src, /localRetryAfterMs/);
  assert.match(src, /失效倒计时/);
  assert.match(src, /即将失效/);
  assert.match(src, /已失效/);
  assert.match(src, /缓存状态/);
  assert.match(src, /下一步自动/);
  assert.match(src, /本轮净耗/);
  assert.match(src, /renderStatsPanel/);
  assert.match(src, /reset_ttl_profile/);
  assert.match(src, /bg_keepalive_detour/);
  assert.match(src, /cg-stats-btn/);
  assert.match(src, /data-suggest/);
  assert.match(src, /\.cg-stats-panel\[hidden\]/);
  assert.doesNotMatch(src, /已冷/);
  assert.doesNotMatch(src, /早冷失/);
  assert.match(src, /drainEvents/);
  assert.match(src, /getVisibleSidebarConversationIds/);
  assert.match(src, /renderCmpMenu/);
  assert.match(src, /popover', 'hint'/);
  assert.doesNotMatch(src, /\.\s*title\s*=/);
  assert.match(src, /\.cg-toast\[hidden\]/);
  assert.match(src, /\.cg-cmp-menu\[hidden\]/);
  assert.match(src, /\.cg-cal-tag\[hidden\]/);
  assert.match(src, /\.cg-bg-menu\[hidden\]/);

  // Daemon locks --model on background keepalive so agentapi never defaults to flash/hydrogen
  const mainSrc = fs.readFileSync(path.join(ROOT, 'sidecars', 'hud-daemon', 'main.mjs'), 'utf8');
  assert.match(mainSrc, /sendMessageAsUser\(item\.conversationId,\s*keepWarmPrompt,\s*\{\s*model:\s*targetModel\s*\}\)/);
});

test('new task window & session switch never leak previous conversation CTX or bind to unselected sidebar rows', () => {
  const prevCid = 'c98cf5c4-191f-4844-86c6-2dd1f82ec2a0';
  const nextCid = 'e2b4a418-92dd-4042-b44e-d95db1271f5c';
  const prevSnap = {
    hasData: true,
    conversationId: prevCid,
    model: 'gemini-4-neon-xhigh',
    totalContextTokens: 315_000,
    contextCapTokens: 512_000,
    lastPlannerAtMs: 1_000_000,
    rollingCacheHitRate: 0.98,
    bgSummary: { monitoredCount: 1, needsCompactCount: 1, items: [] },
    statsSummary: { estimatedSavedRefillTokens: 1_990_000 },
    detourCompactTarget: { conversationId: nextCid, title: 'Other' },
    profile: { expirySec: 900, warnAtSec: 576, actionAtSec: 720, compactIdleModerateSec: 600, compactIdleHeavySec: 300 },
  };

  // 1. Pure snapshot isolation on New Task (liveCid === '')
  const newTaskSnap = resolveEffectiveSnapshot(prevSnap, '');
  assert.equal(newTaskSnap.hasData, false);
  assert.equal(newTaskSnap.isSyncing, false);
  assert.equal(newTaskSnap.conversationId, '');
  assert.equal(newTaskSnap.detourCompactTarget, null);
  assert.equal(newTaskSnap.statsSummary.estimatedSavedRefillTokens, 1_990_000);
  const vmNewTask = computeHudViewModel(newTaskSnap, { nowMs: 1_100_000, version: '2.3.1' });
  assert.equal(vmNewTask.ctxLabel, 'CTX 0%');
  assert.equal(vmNewTask.ttlText, '缓存待命');

  // 2. Pure snapshot isolation when switching A -> B before daemon poll arrives
  const switchingSnap = resolveEffectiveSnapshot(prevSnap, nextCid);
  assert.equal(switchingSnap.hasData, false);
  assert.equal(switchingSnap.isSyncing, true);
  assert.equal(switchingSnap.conversationId, nextCid);
  const vmSwitching = computeHudViewModel(switchingSnap, { nowMs: 1_100_000, version: '2.3.1' });
  assert.equal(vmSwitching.ctxLabel, 'CTX --%');
  assert.equal(vmSwitching.ttlText, '同步中…');

  // 3. Matching liveCid passes through original snapshot
  assert.equal(resolveEffectiveSnapshot(prevSnap, prevCid), prevSnap);

  // 4. End-to-end assembled HUD IIFE in a lightweight mock DOM
  function createMockHudEnv({ pathname, dropId = '', viewCascadeId = null, sidebarRows = [] }) {
    class MockEl {
      constructor(tag) {
        this.tagName = String(tag || 'DIV').toUpperCase();
        this.attrs = new Map();
        this.style = { setProperty: () => {} };
        this.children = [];
        this.parentElement = null;
        this.hidden = false;
        this.offsetParent = {};
        this._text = '';
        this.listeners = new Map();
      }
      get isConnected() { return true; }
      get className() { return this.attrs.get('class') || ''; }
      set className(v) { this.attrs.set('class', String(v)); }
      get id() { return this.attrs.get('id') || ''; }
      set id(v) { this.attrs.set('id', String(v)); }
      get dataset() {
        const cid = this.attrs.get('data-cascade-id');
        return cid !== undefined ? { cascadeId: cid } : {};
      }
      get textContent() {
        return this.children.length > 0 ? this.children.map((c) => c.textContent).join('') : this._text;
      }
      set textContent(v) { this.children = []; this._text = String(v ?? ''); }
      get nextSibling() {
        if (!this.parentElement) return null;
        const idx = this.parentElement.children.indexOf(this);
        return idx >= 0 ? (this.parentElement.children[idx + 1] || null) : null;
      }
      setAttribute(k, v) { this.attrs.set(k, String(v)); }
      getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
      removeAttribute(k) { this.attrs.delete(k); }
      appendChild(child) {
        if (child.parentElement) {
          const i = child.parentElement.children.indexOf(child);
          if (i >= 0) child.parentElement.children.splice(i, 1);
        }
        child.parentElement = this;
        this.children.push(child);
        return child;
      }
      insertBefore(child, ref) {
        if (child.parentElement) {
          const i = child.parentElement.children.indexOf(child);
          if (i >= 0) child.parentElement.children.splice(i, 1);
        }
        child.parentElement = this;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx >= 0) this.children.splice(idx, 0, child);
        else this.children.push(child);
        return child;
      }
      remove() {
        if (!this.parentElement) return;
        const i = this.parentElement.children.indexOf(this);
        if (i >= 0) this.parentElement.children.splice(i, 1);
        this.parentElement = null;
      }
      addEventListener(ev, fn) {
        if (!this.listeners.has(ev)) this.listeners.set(ev, new Set());
        this.listeners.get(ev).add(fn);
      }
      removeEventListener(ev, fn) { this.listeners.get(ev)?.delete(fn); }
      contains(target) {
        let cur = target;
        while (cur) { if (cur === this) return true; cur = cur.parentElement; }
        return false;
      }
      matches(sel) {
        return sel.split(',').map((s) => s.trim()).filter(Boolean).some((part) => {
          const attrMatches = [...part.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
          if (attrMatches.length === 0) {
            if (part.startsWith('.')) return this.className.split(/\s+/).includes(part.slice(1));
            return false;
          }
          return attrMatches.every(([, name, val]) => {
            if (!this.attrs.has(name)) return false;
            return val === undefined ? true : this.attrs.get(name) === val;
          });
        });
      }
      closest(sel) {
        let cur = this;
        while (cur) { if (cur.matches(sel)) return cur; cur = cur.parentElement; }
        return null;
      }
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const ch of node.children) {
            if (ch instanceof MockEl) {
              if (ch.matches(sel)) out.push(ch);
              walk(ch);
            }
          }
        };
        walk(this);
        return out;
      }
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    }

    const rootEl = new MockEl('html');
    const headEl = new MockEl('head');
    const bodyEl = new MockEl('body');
    rootEl.appendChild(headEl);
    rootEl.appendChild(bodyEl);

    // Sidebar comes FIRST in DOM order (just like real Antigravity!)
    const sidebarEl = new MockEl('aside');
    for (const r of sidebarRows) {
      const rowEl = new MockEl('div');
      rowEl.setAttribute('data-testid', 'conversation-row-sidebar');
      rowEl.setAttribute('data-cascade-id', r.cid);
      rowEl.setAttribute('data-selected', r.selected ? 'true' : 'false');
      sidebarEl.appendChild(rowEl);
    }
    bodyEl.appendChild(sidebarEl);

    // Main view & composer
    const mainWrap = new MockEl('div');
    if (dropId) mainWrap.setAttribute('data-chat-drop-id', dropId);
    if (viewCascadeId !== null) {
      mainWrap.setAttribute('data-testid', 'conversation-view');
      mainWrap.setAttribute('data-cascade-id', viewCascadeId);
    }
    const boxParent = new MockEl('div');
    const composerBox = new MockEl('div');
    composerBox.setAttribute('data-testid', 'agent-input-box');
    const editor = new MockEl('div');
    editor.setAttribute('data-lexical-editor', 'true');
    composerBox.appendChild(editor);
    boxParent.appendChild(composerBox);
    mainWrap.appendChild(boxParent);
    bodyEl.appendChild(mainWrap);

    const winListeners = new Map();
    const docListeners = new Map();
    const timers = new Set();
    const win = {
      location: { pathname },
      localStorage: { _m: new Map(), getItem(k) { return this._m.get(k) ?? null; }, setItem(k, v) { this._m.set(k, String(v)); } },
      setInterval: (fn) => { const id = Symbol('int'); timers.add(id); return id; },
      clearInterval: (id) => { timers.delete(id); },
      setTimeout: (fn) => { const id = Symbol('to'); timers.add(id); return id; },
      clearTimeout: (id) => { timers.delete(id); },
      addEventListener: (ev, fn) => {
        if (!winListeners.has(ev)) winListeners.set(ev, new Set());
        winListeners.get(ev).add(fn);
      },
      removeEventListener: (ev, fn) => { winListeners.get(ev)?.delete(fn); },
      dispatchEvent: (ev) => { for (const fn of (winListeners.get(ev.type) || [])) fn(ev); },
    };
    const doc = {
      hidden: false,
      documentElement: rootEl,
      head: headEl,
      body: bodyEl,
      createElement: (tag) => new MockEl(tag),
      createTextNode: (t) => ({ textContent: String(t), parentElement: null }),
      getElementById: (id) => rootEl.querySelectorAll('[id]').find((e) => e.id === id) || null,
      querySelector: (sel) => rootEl.querySelector(sel),
      querySelectorAll: (sel) => rootEl.querySelectorAll(sel),
      addEventListener: (ev, fn) => {
        if (!docListeners.has(ev)) docListeners.set(ev, new Set());
        docListeners.get(ev).add(fn);
      },
      removeEventListener: (ev, fn) => { docListeners.get(ev)?.delete(fn); },
    };
    win.document = doc;
    win.window = win;

    const src = assembleHudClientSource();
    vm.runInNewContext(src, { globalThis: win, window: win, document: doc, Date, Math, Number, String, Boolean, Array, Object, Set, Map, JSON, RegExp, Error, Promise });
    return { win, doc, mainWrap, sidebarEl, hud: win.__agCtxGuardHud };
  }

  // Case A: New Task page ("/") with previous conversation at top of sidebar (unselected)
  const envNew = createMockHudEnv({
    pathname: '/',
    dropId: 'new-conversation',
    sidebarRows: [{ cid: prevCid, selected: false }, { cid: nextCid, selected: false }],
  });
  assert.equal(envNew.hud.getConversationId(), '');
  // Even if an out-of-order snapshot from prevCid arrives, HUD MUST NOT display prevCid's 62%
  envNew.hud.update(prevSnap);
  const hudBarNew = envNew.doc.querySelector('[data-ag-ctx-guard="1"]');
  assert.match(hudBarNew.textContent, /CTX 0%/);
  assert.match(hudBarNew.textContent, /缓存待命/);
  assert.doesNotMatch(hudBarNew.textContent, /62%/);
  envNew.hud.destroy();

  // Case B: New Task page ("/") WITHOUT data-chat-drop-id must STILL ignore unselected sidebar rows
  const envRootNoDrop = createMockHudEnv({
    pathname: '/',
    dropId: '',
    sidebarRows: [{ cid: prevCid, selected: false }],
  });
  assert.equal(envRootNoDrop.hud.getConversationId(), '');
  envRootNoDrop.hud.destroy();

  // Case C: Active conversation -> switch in-place to New Task immediately clears stale CTX
  const envSwitch = createMockHudEnv({
    pathname: `/c/${prevCid}`,
    dropId: prevCid,
    viewCascadeId: prevCid,
    sidebarRows: [{ cid: prevCid, selected: true }, { cid: nextCid, selected: false }],
  });
  assert.equal(envSwitch.hud.getConversationId(), prevCid);
  envSwitch.hud.update(prevSnap);
  assert.match(envSwitch.doc.querySelector('[data-ag-ctx-guard="1"]').textContent, /CTX 62%/);
  // Simulate user clicking New Task in the same window (before daemon's next 2s poll!)
  envSwitch.win.location.pathname = '/';
  envSwitch.mainWrap.setAttribute('data-chat-drop-id', 'new-conversation');
  envSwitch.mainWrap.removeAttribute('data-testid');
  envSwitch.mainWrap.removeAttribute('data-cascade-id');
  envSwitch.sidebarEl.children[0].setAttribute('data-selected', 'false');
  envSwitch.win.dispatchEvent({ type: 'popstate' });
  const barAfterNew = envSwitch.doc.querySelector('[data-ag-ctx-guard="1"]').textContent;
  assert.equal(envSwitch.hud.getConversationId(), '');
  assert.match(barAfterNew, /CTX 0%/);
  assert.match(barAfterNew, /缓存待命/);
  assert.doesNotMatch(barAfterNew, /62%/);
  envSwitch.hud.destroy();

  // Case D: Placeholder conversation-view ("conversation") returns '' & forked URL returns new UUID
  const envPlaceholder = createMockHudEnv({
    pathname: '/',
    dropId: 'conversation',
    viewCascadeId: 'conversation',
    sidebarRows: [{ cid: prevCid, selected: false }],
  });
  assert.equal(envPlaceholder.hud.getConversationId(), '');
  envPlaceholder.hud.destroy();

  const envForked = createMockHudEnv({
    pathname: `/forked/${prevCid}/${nextCid}`,
    dropId: '',
    sidebarRows: [{ cid: prevCid, selected: false }],
  });
  assert.equal(envForked.hud.getConversationId(), nextCid);
  envForked.hud.destroy();

  // Case E: Non-SPA workbench route trusts data-selected="true" row, never unselected bare [data-cascade-id]
  const envWorkbenchSelected = createMockHudEnv({
    pathname: '/workbench.html',
    dropId: '',
    sidebarRows: [{ cid: prevCid, selected: false }, { cid: nextCid, selected: true }],
  });
  assert.equal(envWorkbenchSelected.hud.getConversationId(), nextCid);
  envWorkbenchSelected.hud.destroy();

  const envWorkbenchNone = createMockHudEnv({
    pathname: '/workbench.html',
    dropId: '',
    sidebarRows: [{ cid: prevCid, selected: false }],
  });
  assert.equal(envWorkbenchNone.hud.getConversationId(), '');
  envWorkbenchNone.hud.destroy();
});

test('multi-window, split-pane, streaming scope, non-composer cleanup, and detour host selection', async () => {
  const cidA = '11111111-1111-4111-8111-111111111111';
  const cidB = '22222222-2222-4222-8222-222222222222';
  const cidBg = '33333333-3333-4333-8333-333333333333';

  // 1. Standalone utility popups are excluded from HUD injection while main & new windows remain eligible
  assert.equal(isEligibleAntigravityPage({ type: 'page', title: 'Antigravity', url: 'http://127.0.0.1:14124/', webSocketDebuggerUrl: 'ws://1' }), true);
  assert.equal(isEligibleAntigravityPage({ type: 'page', title: 'Chat - Antigravity', url: `http://127.0.0.1:14124/c/${cidA}`, webSocketDebuggerUrl: 'ws://1' }), true);
  assert.equal(isEligibleAntigravityPage({ type: 'page', title: 'Terminal - Antigravity', url: 'http://127.0.0.1:14124/terminal-standalone', webSocketDebuggerUrl: 'ws://1' }), false);
  assert.equal(isEligibleAntigravityPage({ type: 'page', title: 'Settings - Antigravity', url: 'http://127.0.0.1:14124/settings-standalone', webSocketDebuggerUrl: 'ws://1' }), false);
  assert.equal(isEligibleAntigravityPage({ type: 'page', title: 'Artifact - Antigravity', url: 'http://127.0.0.1:14124/artifact', webSocketDebuggerUrl: 'ws://1' }), false);

  // 2. First-turn streaming on a newly created conversation shows "● 生成中" instead of "缓存待命"
  const vmFirstTurn = computeHudViewModel(
    { hasData: false, conversationId: cidA, isSyncing: false },
    { streaming: true, version: '2.3.2' },
  );
  assert.equal(vmFirstTurn.state, 'streaming');
  assert.equal(vmFirstTurn.ctxLabel, 'CTX 0%');
  assert.equal(vmFirstTurn.ttlText, '● 生成中');

  // 3. Multi-window detour assignment skips New Task / streaming / draft windows & respects cross-window user activity
  const bgItem = {
    conversationId: cidBg,
    title: 'HeavyBg',
    model: 'gemini-4-neon-xhigh',
    totalContextTokens: 360_000,
    contextPct: 70,
    tier: 'heavy',
    epochKey: `${cidBg}:1000`,
    remainingSec: 600,
    detourCompactEligible: true,
    detourKeepAliveEligible: false,
    isMinimizedFg: false,
  };
  const sidebarWithBg = new Set([cidA, cidB, cidBg]);

  // Window 1 is on New Task (cid=''), Window 2 is idle on cidB -> MUST NOT starve Window 2!
  const assign1 = selectDetourAssignmentForPages(
    [
      { wsUrl: 'ws://new-task', cid: '', hidden: false, streaming: false, editorEmpty: true, detourBusy: false, globalIdleSec: 120, sidebarIds: sidebarWithBg, visibleCids: new Set() },
      { wsUrl: 'ws://idle-b', cid: cidB, hidden: false, streaming: false, editorEmpty: true, detourBusy: false, globalIdleSec: 90, sidebarIds: sidebarWithBg, visibleCids: new Set([cidB]) },
    ],
    [bgItem],
    { globalIdleBeforeDetourSec: 60 },
  );
  assert.equal(assign1.targetByWsUrl.has('ws://new-task'), false);
  assert.equal(assign1.targetByWsUrl.get('ws://idle-b')?.conversationId, cidBg);

  // If user is actively working in Window 1 (globalIdleSec=5 < 60), defer detour on Window 2 globally!
  const assignActiveElsewhere = selectDetourAssignmentForPages(
    [
      { wsUrl: 'ws://active-win', cid: cidA, hidden: false, streaming: false, editorEmpty: true, detourBusy: false, globalIdleSec: 5, sidebarIds: sidebarWithBg, visibleCids: new Set([cidA]) },
      { wsUrl: 'ws://idle-win', cid: cidB, hidden: false, streaming: false, editorEmpty: true, detourBusy: false, globalIdleSec: 180, sidebarIds: sidebarWithBg, visibleCids: new Set([cidB]) },
    ],
    [bgItem],
    { globalIdleBeforeDetourSec: 60 },
  );
  assert.equal(assignActiveElsewhere.assignedTarget, null);
  assert.equal(assignActiveElsewhere.targetByWsUrl.size, 0);

  // If target conversation is already open in a visible unfocused split pane, do NOT detour to it
  const assignAlreadyVisiblePane = selectDetourAssignmentForPages(
    [
      { wsUrl: 'ws://split', cid: cidB, hidden: false, streaming: false, editorEmpty: true, detourBusy: false, globalIdleSec: 120, sidebarIds: sidebarWithBg, visibleCids: new Set([cidB, cidBg]) },
    ],
    [bgItem],
    { globalIdleBeforeDetourSec: 60 },
  );
  assert.equal(assignAlreadyVisiblePane.assignedTarget, null);

  // 4. Split-pane DOM test: focused pane wins over unfocused first pane; streaming scoped to focused composer;
  //    navigating to non-composer page (/settings) hides tooltip and cleans up; style textContent not rewritten needlessly.
  class MiniEl {
    constructor(tag) {
      this.tagName = String(tag || 'DIV').toUpperCase();
      this.attrs = new Map();
      this.style = { setProperty: () => {} };
      this.children = [];
      this.parentElement = null;
      this.hidden = false;
      this.offsetParent = {};
      this._text = '';
      this.textWriteCount = 0;
      this.listeners = new Map();
    }
    get isConnected() {
      let c = this;
      while (c.parentElement) c = c.parentElement;
      return c.tagName === 'HTML';
    }
    get className() { return this.attrs.get('class') || ''; }
    set className(v) { this.attrs.set('class', String(v)); }
    get id() { return this.attrs.get('id') || ''; }
    set id(v) { this.attrs.set('id', String(v)); }
    get textContent() { return this.children.length > 0 ? this.children.map((c) => c.textContent).join('') : this._text; }
    set textContent(v) { this.textWriteCount += 1; this.children = []; this._text = String(v ?? ''); }
    get nextSibling() {
      if (!this.parentElement) return null;
      const i = this.parentElement.children.indexOf(this);
      return i >= 0 ? (this.parentElement.children[i + 1] || null) : null;
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    removeAttribute(k) { this.attrs.delete(k); }
    appendChild(ch) {
      if (ch.parentElement) { const i = ch.parentElement.children.indexOf(ch); if (i >= 0) ch.parentElement.children.splice(i, 1); }
      ch.parentElement = this; this.children.push(ch); return ch;
    }
    insertBefore(ch, ref) {
      if (ch.parentElement) { const i = ch.parentElement.children.indexOf(ch); if (i >= 0) ch.parentElement.children.splice(i, 1); }
      ch.parentElement = this;
      const i = ref ? this.children.indexOf(ref) : -1;
      if (i >= 0) this.children.splice(i, 0, ch); else this.children.push(ch);
      return ch;
    }
    remove() {
      if (!this.parentElement) return;
      const i = this.parentElement.children.indexOf(this);
      if (i >= 0) this.parentElement.children.splice(i, 1);
      this.parentElement = null;
    }
    addEventListener(ev, fn) { if (!this.listeners.has(ev)) this.listeners.set(ev, new Set()); this.listeners.get(ev).add(fn); }
    removeEventListener(ev, fn) { this.listeners.get(ev)?.delete(fn); }
    contains(t) { let c = t; while (c) { if (c === this) return true; c = c.parentElement; } return false; }
    matches(sel) {
      return sel.split(',').map((s) => s.trim()).filter(Boolean).some((part) => {
        const am = [...part.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
        if (am.length === 0) return part.startsWith('.') ? this.className.split(/\s+/).includes(part.slice(1)) : false;
        return am.every(([, n, val]) => this.attrs.has(n) && (val === undefined || this.attrs.get(n) === val));
      });
    }
    closest(sel) { let c = this; while (c) { if (c.matches(sel)) return c; c = c.parentElement; } return null; }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => { for (const ch of n.children) if (ch instanceof MiniEl) { if (ch.matches(sel)) out.push(ch); walk(ch); } };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  const htmlEl = new MiniEl('html');
  const headEl = new MiniEl('head');
  const bodyEl = new MiniEl('body');
  htmlEl.appendChild(headEl);
  htmlEl.appendChild(bodyEl);

  // Left pane: UNFOCUSED conversation A, with an active stop button inside it!
  const leftPane = new MiniEl('div');
  leftPane.setAttribute('data-pane-id', 'pane-1');
  leftPane.setAttribute('data-pane-unfocused', '');
  const leftView = new MiniEl('div');
  leftView.setAttribute('data-testid', 'conversation-view');
  leftView.setAttribute('data-cascade-id', cidA);
  leftView.setAttribute('data-chat-drop-id', cidA);
  const leftBox = new MiniEl('div');
  leftBox.setAttribute('data-testid', 'agent-input-box');
  const leftCancel = new MiniEl('button');
  leftCancel.setAttribute('data-testid', 'input-cancel-button');
  leftBox.appendChild(leftCancel);
  leftView.appendChild(leftBox);
  leftPane.appendChild(leftView);

  // Right pane: FOCUSED conversation B, NOT streaming!
  const rightPane = new MiniEl('div');
  rightPane.setAttribute('data-pane-id', 'pane-2');
  const rightView = new MiniEl('div');
  rightView.setAttribute('data-testid', 'conversation-view');
  rightView.setAttribute('data-cascade-id', cidB);
  rightView.setAttribute('data-chat-drop-id', cidB);
  const rightBox = new MiniEl('div');
  rightBox.setAttribute('data-testid', 'agent-input-box');
  const rightEd = new MiniEl('div');
  rightEd.setAttribute('data-lexical-editor', 'true');
  rightBox.appendChild(rightEd);
  rightView.appendChild(rightBox);
  rightPane.appendChild(rightView);

  // Side question panel with its own cancel button (must NOT trigger main streaming!)
  const sidePanel = new MiniEl('div');
  sidePanel.setAttribute('data-testid', 'side-question-panel');
  const sideStop = new MiniEl('button');
  sideStop.setAttribute('data-testid', 'cancel-button');
  sidePanel.appendChild(sideStop);

  bodyEl.appendChild(leftPane);
  bodyEl.appendChild(rightPane);
  bodyEl.appendChild(sidePanel);

  const winListeners = new Map();
  const docListeners = new Map();
  const win = {
    location: { pathname: `/c/${cidB}` },
    localStorage: { _m: new Map(), getItem(k) { return this._m.get(k) ?? null; }, setItem(k, v) { this._m.set(k, String(v)); } },
    setInterval: () => 1, clearInterval: () => {}, setTimeout: () => 1, clearTimeout: () => {},
    addEventListener: (ev, fn) => { if (!winListeners.has(ev)) winListeners.set(ev, new Set()); winListeners.get(ev).add(fn); },
    removeEventListener: (ev, fn) => { winListeners.get(ev)?.delete(fn); },
    dispatchEvent: (ev) => { for (const fn of (winListeners.get(ev.type) || [])) fn(ev); },
  };
  const doc = {
    hidden: false, documentElement: htmlEl, head: headEl, body: bodyEl,
    createElement: (t) => new MiniEl(t),
    createTextNode: (t) => ({ textContent: String(t), parentElement: null }),
    getElementById: (id) => htmlEl.querySelectorAll('[id]').find((e) => e.id === id) || null,
    querySelector: (s) => htmlEl.querySelector(s),
    querySelectorAll: (s) => htmlEl.querySelectorAll(s),
    addEventListener: (ev, fn) => { if (!docListeners.has(ev)) docListeners.set(ev, new Set()); docListeners.get(ev).add(fn); },
    removeEventListener: (ev, fn) => { docListeners.get(ev)?.delete(fn); },
    dispatchEvent: (ev) => { for (const fn of (docListeners.get(ev.type) || [])) fn(ev); },
  };
  win.document = doc;
  win.window = win;

  const src = assembleHudClientSource();
  vm.runInNewContext(src, { globalThis: win, window: win, document: doc, Date, Math, Number, String, Boolean, Array, Object, Set, Map, JSON, RegExp, Error, Promise });

  // Focused right pane (cidB) must be chosen over unfocused left pane (cidA)
  const st1 = win.__agCtxGuardHud.getPageState();
  assert.equal(st1.conversationId, cidB);
  assert.equal(st1.streaming, false); // Left pane's stop button and side panel's cancel button MUST NOT leak!
  assert.deepEqual(new Set(st1.visibleConversationIds), new Set([cidA, cidB]));
  assert.equal(rightView.children[0].getAttribute('data-ag-ctx-guard'), '1');

  // Switch focus to left pane (cidA, which IS streaming)
  leftPane.removeAttribute('data-pane-unfocused');
  rightPane.setAttribute('data-pane-unfocused', '');
  win.dispatchEvent({ type: 'focus' });
  const st2 = win.__agCtxGuardHud.getPageState();
  assert.equal(st2.conversationId, cidA);
  assert.equal(st2.streaming, true);
  assert.equal(leftView.children[0].getAttribute('data-ag-ctx-guard'), '1');

  // Repeated renders MUST NOT rewrite <style>.textContent needlessly
  const styleNode = doc.getElementById('ag-ctx-guard-style');
  const writesBefore = styleNode.textWriteCount;
  win.__agCtxGuardHud.update({ hasData: false, conversationId: cidA });
  win.__agCtxGuardHud.update({ hasData: false, conversationId: cidA });
  assert.equal(styleNode.textWriteCount, writesBefore);

  // Navigating to /settings (no composer) detaches HUD cleanly without leaving stale cid
  leftPane.remove();
  rightPane.remove();
  win.location.pathname = '/settings';
  win.dispatchEvent({ type: 'popstate' });
  assert.equal(win.__agCtxGuardHud.getConversationId(), '');
  assert.equal(doc.querySelector('[data-ag-ctx-guard="1"]'), null);

  win.__agCtxGuardHud.destroy();
});
