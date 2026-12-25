import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CONFIG_SCHEMA_VERSION = 7;

export const DEFAULT_FOCUS_COMPACT_PRESETS = [
  {
    id: 'bare',
    label: '裸 /compact（压完即停）',
    instruction: '',
  },
  {
    id: 'task-focus',
    label: '聚焦：未完成任务与关键文件',
    instruction: '请压缩上下文并重点保留：当前目标、硬约束、已修改文件路径、已验证与未验证边界、下一步待办；丢弃冗长日志与废弃试错。压缩完成后先停住等我确认，不要自动继续执行。',
  },
  {
    id: 'arch-focus',
    label: '聚焦：架构决策与接口契约',
    instruction: '请压缩上下文并重点保留：最终架构决策、模块边界、关键接口契约与配置路径；压缩全部中间排查过程。压缩完成后先停住等我指示。',
  },
];

export const DEFAULT_CONFIG = {
  version: CONFIG_SCHEMA_VERSION,
  enabled: true,
  coldRefillGuard: {
    enabled: true,
    minContextTokens: 100000,
  },
  highWaterGuard: {
    enabled: true,
    contextRatioThreshold: 0.75,
    minContextTokens: 350000,
  },
  adaptiveTtl: {
    enabled: true,
    minGapSec: 60,
    minContextTokens: 30000,
    earlyMissMaxHitRate: 0.15,
    safetyFactor: 0.92,
    relaxAfterWarmHits: 3,
    autoUpdateConfig: true,
  },
  softTokenBudget: {
    enabled: true,
    // Tracks turn incremental net spend (excludes cache_read & turn-start cold refill)
    turnNetTokenBudget: 400000,
    warnRatio: 0.75,
    criticalRatio: 0.90,
  },
  hardCircuitBreaker: {
    enabled: true,
    maxTurnNetTokens: 1000000,
    maxInvocationsPerTurn: 60,
  },
  logBloatGuard: {
    enabled: true,
    largeFileBytesThreshold: 200 * 1024,
    tailLinesOnLargeGetContent: 120,
    capUnboundedGitLogPatch: true,
    gitLogPatchMaxCommits: 10,
    blockUnboundedRecursiveDumps: true,
  },
  // Core 3-tier automatic idle compaction policy (v2.0.0)
  idleAutoCompact: {
    enabled: true,
    moderateRatio: 0.40,              // >= 40% (~205k / 512k): auto bare `/compact` after moderateIdleSec
    heavyRatio: 0.70,                 // >= 70% (~358k / 512k): auto bare `/compact` after heavyIdleSec
    moderateIdleSec: 600,             // 10m idle when 40~70%
    heavyIdleSec: 300,                // 5m idle when >= 70%
    backgroundDetourEnabled: true,    // Automatically 1s-detour to compact heavy idle background sessions
    globalIdleBeforeDetourSec: 60,    // Only detour when user hasn't touched Antigravity for >= 60s
    detourGraceSeconds: 5,            // 5s cancellable preview banner before detour
    detourFailureCooldownSec: 300,    // 5m cooldown per session after detour nav/submit failure
  },
  hud: {
    enabled: true,
    pollIntervalMs: 2000,
    defaultContextCapTokens: 512000,
    autoCompactContextRatio: 0.40,
    minKeepWarmTokens: 30000,
    maxKeepWarmPings: 2,
    keepWarmPrompt: '[cache-keepalive] 仅回复 ok，不要调用任何工具。',
    // Empty by default so Antigravity runs native Compact-and-Stop (bare `/compact`, zero extra reply turn)
    compactInstruction: '',
    autoCompactGraceSeconds: 10,
    userTypingCooldownSeconds: 30,
    focusCompactPresets: DEFAULT_FOCUS_COMPACT_PRESETS,
  },
  // Background / minimized multi-session keeper via official Sidecar agentapi
  backgroundKeeper: {
    enabled: true,
    scanIntervalMs: 10000,
    maxRecentMinutes: 90,
    keepAliveUnder40: true,
    // Strictly opt-in (default false): >=40% sessions compact instead of keep-alive,
    // avoiding cold-refill pings on heavy background sessions while waiting for detour-compact
    rescueHeavyWithOnePing: false,
    maxActionsPerCycle: 1,
  },
  // Empirically calibrated from 100 local Antigravity sessions + 2 live Neon evictions (~27-28m)
  modelProfiles: [
    {
      id: 'gemini-neon',
      match: 'neon|argon|helium',
      label: 'Gemini Neon',
      contextCapTokens: 512000,
      warnAtSec: 960,                 // 16m warning
      actionAtSec: 1200,              // 20m keep-alive trigger (<40%) / fallback rescue
      expirySec: 1560,                // 26m realistic cliff (empirically evicted at 27m & 28m)
      compactIdleModerateSec: 600,    // 10m idle -> auto bare /compact (40~70%)
      compactIdleHeavySec: 300,       // 5m idle -> auto bare /compact (>=70%)
      autoEnabledByDefault: true,
    },
    {
      id: 'gemini-carbon',
      match: 'carbon',
      label: 'Gemini Carbon',
      contextCapTokens: 512000,
      warnAtSec: 900,                 // 15m
      actionAtSec: 1200,              // 20m
      expirySec: 1800,                // 30m
      compactIdleModerateSec: 600,    // 10m
      compactIdleHeavySec: 300,       // 5m
      autoEnabledByDefault: true,
    },
    {
      id: 'gemini-hydrogen',
      match: 'hydrogen',
      label: 'Gemini Hydrogen',
      contextCapTokens: 512000,
      warnAtSec: 180,                 // 3m
      actionAtSec: 210,               // 3m30s
      expirySec: 360,                 // 6m
      compactIdleModerateSec: 210,    // 3m30s
      compactIdleHeavySec: 150,       // 2m30s
      autoEnabledByDefault: true,
    },
    {
      id: 'claude',
      match: 'claude|sonnet|opus|haiku',
      label: 'Claude',
      contextCapTokens: 512000,
      warnAtSec: 180,                 // 3m
      actionAtSec: 210,               // 3m30s
      expirySec: 300,                 // 5m hard cliff
      compactIdleModerateSec: 210,    // 3m30s
      compactIdleHeavySec: 150,       // 2m30s
      autoEnabledByDefault: true,
    },
  ],
  fallbackProfile: {
    id: 'default',
    label: 'Default Model',
    contextCapTokens: 512000,
    warnAtSec: 900,
    actionAtSec: 1200,
    expirySec: 1800,
    compactIdleModerateSec: 600,
    compactIdleHeavySec: 300,
    autoEnabledByDefault: true,
  },
};

export function getPluginDataDir() {
  if (process.env.CONTEXT_GUARD_DATA_DIR?.trim()) {
    return process.env.CONTEXT_GUARD_DATA_DIR.trim();
  }
  if (process.env.PLUGIN_DATA?.trim()) {
    return process.env.PLUGIN_DATA.trim();
  }
  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'context-guard');
}

export function getConfigPath(dataDir = getPluginDataDir()) {
  return path.join(dataDir, 'config.json');
}

function deepMerge(base, override) {
  if (!override || typeof override !== 'object' || Array.isArray(override)) {
    return structuredClone(base);
  }
  const out = structuredClone(base);
  for (const [key, val] of Object.entries(override)) {
    if (
      val !== null &&
      typeof val === 'object' &&
      !Array.isArray(val) &&
      out[key] !== null &&
      typeof out[key] === 'object' &&
      !Array.isArray(out[key])
    ) {
      out[key] = deepMerge(out[key], val);
    } else if (val !== undefined) {
      out[key] = structuredClone(val);
    }
  }
  return out;
}

function mergeProfileFieldsWithDefaults(existingProfiles, defaultProfiles) {
  if (!Array.isArray(existingProfiles) || existingProfiles.length === 0) {
    return structuredClone(defaultProfiles);
  }
  const byId = new Map(defaultProfiles.map((p) => [p.id, p]));
  return existingProfiles.map((p) => {
    const def = byId.get(p?.id);
    if (!def) return structuredClone(p);
    return {
      ...structuredClone(def),
      ...structuredClone(p),
      // Backfill new v5 idle-compact fields if absent on older configs
      compactIdleModerateSec: p.compactIdleModerateSec ?? def.compactIdleModerateSec,
      compactIdleHeavySec: p.compactIdleHeavySec ?? def.compactIdleHeavySec,
    };
  });
}

export function ensureConfigSeeded(dataDir = getPluginDataDir(), { upgradeIfOlderVersion = true } = {}) {
  const cfgPath = getConfigPath(dataDir);
  if (!fs.existsSync(cfgPath)) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${cfgPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(DEFAULT_CONFIG, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, cfgPath);
    return cfgPath;
  }

  if (upgradeIfOlderVersion) {
    try {
      const existing = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      const oldVer = Number(existing?.version) || 0;
      if (oldVer < CONFIG_SCHEMA_VERSION) {
        const merged = deepMerge(DEFAULT_CONFIG, existing);
        merged.version = CONFIG_SCHEMA_VERSION;
        if (oldVer < 2) {
          merged.modelProfiles = structuredClone(DEFAULT_CONFIG.modelProfiles);
          merged.fallbackProfile = structuredClone(DEFAULT_CONFIG.fallbackProfile);
        } else {
          merged.modelProfiles = mergeProfileFieldsWithDefaults(existing.modelProfiles, DEFAULT_CONFIG.modelProfiles);
          merged.fallbackProfile = {
            ...structuredClone(DEFAULT_CONFIG.fallbackProfile),
            ...(existing.fallbackProfile || {}),
          };
        }
        // v4 -> v5 migration: reset compactInstruction to bare `/compact` (Compact-and-Stop)
        // if it still held v1.3.0's default follow-up string (which triggers an unwanted extra reply turn)
        if (
          oldVer < 5 &&
          merged.hud?.compactInstruction === '保留当前目标、硬约束、已修改文件路径与验证状态、下一步待办；丢弃冗长日志与已废弃试错。'
        ) {
          merged.hud.compactInstruction = '';
        }
        // v5 -> v6 migration: tighten high-water early-warning from 80%/380k -> 75%/350k
        // only if user hadn't customized away from the old default
        if (oldVer < 6 && merged.highWaterGuard) {
          if (merged.highWaterGuard.contextRatioThreshold === 0.8) {
            merged.highWaterGuard.contextRatioThreshold = DEFAULT_CONFIG.highWaterGuard.contextRatioThreshold;
          }
          if (merged.highWaterGuard.minContextTokens === 380000) {
            merged.highWaterGuard.minContextTokens = DEFAULT_CONFIG.highWaterGuard.minContextTokens;
          }
        }
        // v6 -> v7 migration: disable >=40% background rescue keep-alive by default so heavy/moderate
        // sessions strictly wait for detour /compact instead of sending keep-alive pings
        if (oldVer < 7 && merged.backgroundKeeper && merged.backgroundKeeper.rescueHeavyWithOnePing === true) {
          merged.backgroundKeeper.rescueHeavyWithOnePing = false;
        }
        const tmp = `${cfgPath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(merged, null, 2) + '\n', 'utf8');
        fs.renameSync(tmp, cfgPath);
      }
    } catch {}
  }

  return cfgPath;
}

export function loadConfig(dataDir = getPluginDataDir()) {
  const cfgPath = ensureConfigSeeded(dataDir);
  try {
    const raw = fs.readFileSync(cfgPath, 'utf8');
    const parsed = JSON.parse(raw);
    const merged = deepMerge(DEFAULT_CONFIG, parsed);
    merged.modelProfiles = mergeProfileFieldsWithDefaults(parsed.modelProfiles, DEFAULT_CONFIG.modelProfiles);
    return merged;
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}

export function resolveModelProfile(modelName, config = DEFAULT_CONFIG) {
  const raw = String(modelName || '').toLowerCase();
  const profiles = Array.isArray(config?.modelProfiles) ? config.modelProfiles : DEFAULT_CONFIG.modelProfiles;
  for (const profile of profiles) {
    if (!profile?.match) continue;
    try {
      const re = new RegExp(profile.match, 'i');
      if (re.test(raw)) return profile;
    } catch {
      // Ignore malformed user regex
    }
  }
  return config?.fallbackProfile || DEFAULT_CONFIG.fallbackProfile;
}
