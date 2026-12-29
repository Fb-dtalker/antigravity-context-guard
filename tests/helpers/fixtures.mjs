// Shared temp-dir, JSONL writer, and HUD snapshot fixtures for unit tests.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT = path.resolve(__dirname, '..', '..');

export function mkTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-guard-test-'));
}

export function writeJsonl(filePath, items) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, items.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8');
}

export function makeNeonSnap(conversationId, overrides = {}) {
  return {
    hasData: true,
    conversationId,
    model: 'gemini-4-neon-xhigh',
    profile: {
      id: 'gemini-neon',
      label: 'Gemini Neon',
      warnAtSec: 576,
      actionAtSec: 720,
      expirySec: 900,
      compactIdleModerateSec: 600,
      compactIdleHeavySec: 300,
      autoEnabledByDefault: true,
    },
    totalContextTokens: 384_000,
    contextCapTokens: 512_000,
    lastPlannerAtMs: Date.now() - 400_000,
    idleSec: 400,
    rollingCacheHitRate: 0.99,
    rollingCacheHitTurns: 5,
    rollingCacheReadTokens: 1_850_000,
    rollingCacheUncachedTokens: 18_500,
    consecutiveKeepAlivePings: 0,
    maxKeepWarmPings: 2,
    minKeepWarmTokens: 30_000,
    autoCompactContextRatio: 0.40,
    heavyCompactContextRatio: 0.70,
    autoCompactGraceSeconds: 1,
    keepAliveSkippedEpochMs: 0,
    ...overrides,
  };
}
