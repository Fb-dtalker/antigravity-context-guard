// Configuration persistence, schema migration, path resolution, and profile matching.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJsonSafe, writeJsonAtomic } from '../core/fs-store.mjs';
import { CONFIG_SCHEMA_VERSION, DEFAULT_CONFIG, DEFAULT_FOCUS_COMPACT_PRESETS } from '../domain/defaults.mjs';
import { resolveModelProfilePure } from '../domain/bg-policy.mjs';

export { CONFIG_SCHEMA_VERSION, DEFAULT_CONFIG, DEFAULT_FOCUS_COMPACT_PRESETS };

const LEGACY_V4_COMPACT_INSTRUCTION =
  '保留当前目标、硬约束、已修改文件路径与验证状态、下一步待办；丢弃冗长日志与已废弃试错。';

export function getPluginDataDir() {
  if (process.env.CONTEXT_GUARD_DATA_DIR?.trim()) return process.env.CONTEXT_GUARD_DATA_DIR.trim();
  if (process.env.PLUGIN_DATA?.trim()) return process.env.PLUGIN_DATA.trim();
  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'context-guard');
}

export function getConfigPath(dataDir = getPluginDataDir()) {
  return path.join(dataDir, 'config.json');
}

export function getTelemetryPath(dataDir = getPluginDataDir()) {
  return path.join(dataDir, 'telemetry.jsonl');
}

function deepMerge(base, override) {
  if (!override || typeof override !== 'object' || Array.isArray(override)) {
    return structuredClone(base);
  }
  const out = structuredClone(base);
  for (const [key, val] of Object.entries(override)) {
    const bothObj =
      val !== null && typeof val === 'object' && !Array.isArray(val) &&
      out[key] !== null && typeof out[key] === 'object' && !Array.isArray(out[key]);
    if (bothObj) out[key] = deepMerge(out[key], val);
    else if (val !== undefined) out[key] = structuredClone(val);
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
      compactIdleModerateSec: p.compactIdleModerateSec ?? def.compactIdleModerateSec,
      compactIdleHeavySec: p.compactIdleHeavySec ?? def.compactIdleHeavySec,
    };
  });
}

function migrateConfigObject(existing) {
  const oldVer = Number(existing?.version) || 0;
  const merged = deepMerge(DEFAULT_CONFIG, existing);
  merged.version = CONFIG_SCHEMA_VERSION;

  if (oldVer < 2) {
    merged.modelProfiles = structuredClone(DEFAULT_CONFIG.modelProfiles);
    merged.fallbackProfile = structuredClone(DEFAULT_CONFIG.fallbackProfile);
  } else {
    merged.modelProfiles = mergeProfileFieldsWithDefaults(existing.modelProfiles, DEFAULT_CONFIG.modelProfiles);
    merged.fallbackProfile = { ...structuredClone(DEFAULT_CONFIG.fallbackProfile), ...(existing.fallbackProfile || {}) };
  }

  if (oldVer < 5 && merged.hud?.compactInstruction === LEGACY_V4_COMPACT_INSTRUCTION) {
    merged.hud.compactInstruction = '';
  }
  if (oldVer < 7 && merged.backgroundKeeper?.rescueHeavyWithOnePing === true) {
    merged.backgroundKeeper.rescueHeavyWithOnePing = false;
  }
  if (oldVer < 9 && merged.backgroundKeeper) {
    merged.backgroundKeeper.useAgentApiKeepAlive = false;
  }
  if (oldVer < 10) {
    merged.backgroundKeeper = { ...merged.backgroundKeeper, keepAliveUnder40: false, useAgentApiKeepAlive: false };
    merged.idleAutoCompact = { ...merged.idleAutoCompact, backgroundDetourEnabled: false };
  }
  if (oldVer < 13) {
    delete merged.softTokenBudget;
    delete merged.hardCircuitBreaker;
    delete merged.coldRefillGuard;
    delete merged.highWaterGuard;
    if (merged.adaptiveTtl) delete merged.adaptiveTtl.chatNoticeEnabled;
  }
  if (oldVer < 14) {
    delete merged.logBloatGuard;
  }
  return merged;
}

export function ensureConfigSeeded(dataDir = getPluginDataDir(), { upgradeIfOlderVersion = true } = {}) {
  const cfgPath = getConfigPath(dataDir);
  if (!fs.existsSync(cfgPath)) {
    writeJsonAtomic(cfgPath, DEFAULT_CONFIG);
    return cfgPath;
  }
  if (upgradeIfOlderVersion) {
    const existing = readJsonSafe(cfgPath, null);
    if (existing && (Number(existing.version) || 0) < CONFIG_SCHEMA_VERSION) {
      writeJsonAtomic(cfgPath, migrateConfigObject(existing), { failOpen: true });
    }
  }
  return cfgPath;
}

export function loadConfig(dataDir = getPluginDataDir()) {
  const cfgPath = ensureConfigSeeded(dataDir);
  const parsed = readJsonSafe(cfgPath, null);
  if (!parsed) return structuredClone(DEFAULT_CONFIG);
  const merged = deepMerge(DEFAULT_CONFIG, parsed);
  merged.modelProfiles = mergeProfileFieldsWithDefaults(parsed.modelProfiles, DEFAULT_CONFIG.modelProfiles);
  return merged;
}

export function setBackgroundKeepAlive(dataDir, enabled) {
  if (typeof enabled !== 'boolean') return false;
  const cfgPath = ensureConfigSeeded(dataDir);
  const cfg = readJsonSafe(cfgPath, null);
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return false;
  cfg.backgroundKeeper = { ...cfg.backgroundKeeper, keepAliveUnder40: enabled };
  return writeJsonAtomic(cfgPath, cfg, { failOpen: true });
}

export function setHudLanguage(dataDir, language) {
  const lang = String(language || '').trim().toLowerCase();
  if (!['auto', 'zh', 'en'].includes(lang)) return false;
  const cfgPath = ensureConfigSeeded(dataDir);
  const cfg = readJsonSafe(cfgPath, null);
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return false;
  cfg.hud = { ...cfg.hud, language: lang };
  return writeJsonAtomic(cfgPath, cfg, { failOpen: true });
}

export function resolveModelProfile(modelName, config = DEFAULT_CONFIG) {
  return resolveModelProfilePure(modelName, config);
}
