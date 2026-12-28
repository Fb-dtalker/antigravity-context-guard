// Pure default configuration schema, focus-compact presets, and calibrated model profiles.

export const CONFIG_SCHEMA_VERSION = 11;

export const DEFAULT_FOCUS_COMPACT_PRESETS = [
  {
    id: 'bare',
    label: '裸 /compact（压完即停）',
    instruction: '',
  },
  {
    id: 'task-focus',
    label: '聚焦：未完成任务与关键文件',
    instruction:
      '请压缩上下文并重点保留：当前目标、硬约束、已修改文件路径、已验证与未验证边界、下一步待办；丢弃冗长日志与废弃试错。压缩完成后先停住等我确认，不要自动继续执行。',
  },
  {
    id: 'arch-focus',
    label: '聚焦：架构决策与接口契约',
    instruction:
      '请压缩上下文并重点保留：最终架构决策、模块边界、关键接口契约与配置路径；压缩全部中间排查过程。压缩完成后先停住等我指示。',
  },
];

export const DEFAULT_CONFIG = {
  version: CONFIG_SCHEMA_VERSION,
  enabled: true,
  coldRefillGuard: {
    enabled: false,
    minContextTokens: 100000,
  },
  highWaterGuard: {
    enabled: false,
    contextRatioThreshold: 0.75,
    minContextTokens: 350000,
  },
  adaptiveTtl: {
    enabled: true,
    minGapSec: 60,
    minContextTokens: 30000,
    earlyMissMaxHitRate: 0.15,
    safetyFactor: 0.92,
    minEvictionsToShrink: 2,
    relaxAfterWarmHits: 3,
    autoUpdateConfig: true,
    chatNoticeEnabled: false,
  },
  softTokenBudget: {
    enabled: true,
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
  idleAutoCompact: {
    enabled: true,
    moderateRatio: 0.40,
    heavyRatio: 0.70,
    moderateIdleSec: 600,
    heavyIdleSec: 300,
    backgroundDetourEnabled: false,
    globalIdleBeforeDetourSec: 60,
    detourGraceSeconds: 5,
    detourFailureCooldownSec: 300,
  },
  hud: {
    enabled: true,
    pollIntervalMs: 2000,
    defaultContextCapTokens: 512000,
    autoCompactContextRatio: 0.40,
    minKeepWarmTokens: 30000,
    maxKeepWarmPings: 2,
    keepWarmPrompt: '[cache-keepalive] 仅回复 ok，不要调用任何工具。',
    compactInstruction: '',
    autoCompactGraceSeconds: 10,
    userTypingCooldownSeconds: 30,
    focusCompactPresets: DEFAULT_FOCUS_COMPACT_PRESETS,
  },
  backgroundKeeper: {
    enabled: true,
    scanIntervalMs: 10000,
    maxRecentMinutes: 90,
    keepAliveUnder40: false,
    useAgentApiKeepAlive: false,
    rescueHeavyWithOnePing: false,
    maxActionsPerCycle: 1,
  },
  modelProfiles: [
    {
      id: 'gemini-neon',
      match: 'neon|argon|helium',
      label: 'Gemini Neon',
      contextCapTokens: 512000,
      warnAtSec: 960,
      actionAtSec: 1200,
      expirySec: 1560,
      compactIdleModerateSec: 600,
      compactIdleHeavySec: 300,
      autoEnabledByDefault: true,
    },
    {
      id: 'gemini-carbon',
      match: 'carbon',
      label: 'Gemini Carbon',
      contextCapTokens: 512000,
      warnAtSec: 900,
      actionAtSec: 1200,
      expirySec: 1800,
      compactIdleModerateSec: 600,
      compactIdleHeavySec: 300,
      autoEnabledByDefault: true,
    },
    {
      id: 'gemini-hydrogen',
      match: 'hydrogen',
      label: 'Gemini Hydrogen',
      contextCapTokens: 512000,
      warnAtSec: 180,
      actionAtSec: 210,
      expirySec: 360,
      compactIdleModerateSec: 210,
      compactIdleHeavySec: 150,
      autoEnabledByDefault: true,
    },
    {
      id: 'claude',
      match: 'claude|sonnet|opus|haiku',
      label: 'Claude',
      contextCapTokens: 512000,
      warnAtSec: 180,
      actionAtSec: 210,
      expirySec: 300,
      compactIdleModerateSec: 210,
      compactIdleHeavySec: 150,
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

export function getDefaultProfileById(profileId) {
  return DEFAULT_CONFIG.modelProfiles.find((p) => p.id === profileId) || DEFAULT_CONFIG.fallbackProfile;
}
