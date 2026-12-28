// Local Antigravity brain transcript scanner & per-conversation preference/state stores.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isUuid } from '../core/format.mjs';
import { readJsonSafe, writeJsonAtomic, readJsonMap, updateCappedJsonMap } from '../core/fs-store.mjs';

const DEFAULT_BRAIN_ROOT = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');

export function getTranscriptPath(conversationId, brainRoot = DEFAULT_BRAIN_ROOT) {
  return path.join(brainRoot, conversationId, '.system_generated', 'logs', 'transcript.jsonl');
}

export function scanRecentBrainConversations({
  brainRoot = DEFAULT_BRAIN_ROOT,
  maxAgeMs = 90 * 60 * 1000,
  nowMs = Date.now(),
} = {}) {
  if (!fs.existsSync(brainRoot)) return [];
  let entries = [];
  try {
    entries = fs.readdirSync(brainRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const ent of entries) {
    if (!ent.isDirectory() || !isUuid(ent.name)) continue;
    const tp = getTranscriptPath(ent.name, brainRoot);
    try {
      const st = fs.statSync(tp);
      if (nowMs - st.mtimeMs <= maxAgeMs) {
        out.push({ id: ent.name, title: ent.name.slice(0, 8), runState: 'UNKNOWN', mtimeMs: st.mtimeMs, transcriptPath: tp });
      }
    } catch {}
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export function loadAutoPrefs(dataDir) {
  return readJsonMap(path.join(dataDir, 'auto-prefs.json'));
}

export function saveAutoPref(dataDir, conversationId, enabled) {
  if (!isUuid(conversationId)) return;
  updateCappedJsonMap(path.join(dataDir, 'auto-prefs.json'), conversationId, Boolean(enabled), {
    maxEntries: 200,
    deleteWhenUndefined: false,
  });
}

export function loadBgKeepAlivePrefs(dataDir) {
  return readJsonMap(path.join(dataDir, 'bg-keepalive-prefs.json'), {
    keyFilter: isUuid,
    valueMapper: (v) => (typeof v === 'boolean' ? v : undefined),
  });
}

export function saveBgKeepAlivePref(dataDir, conversationId, enabled) {
  if (!isUuid(conversationId)) return;
  updateCappedJsonMap(path.join(dataDir, 'bg-keepalive-prefs.json'), conversationId, Boolean(enabled), {
    maxEntries: 200,
    deleteWhenUndefined: false,
  });
}

const VALID_AUTO_MODES = new Set(['on', 'bg', 'off']);

export function loadLastAutoMode(dataDir) {
  const parsed = readJsonSafe(path.join(dataDir, 'auto-mode-default.json'), null);
  return VALID_AUTO_MODES.has(parsed?.mode) ? parsed.mode : 'on';
}

export function saveLastAutoMode(dataDir, mode) {
  if (!VALID_AUTO_MODES.has(mode)) return false;
  return writeJsonAtomic(path.join(dataDir, 'auto-mode-default.json'), { mode }, { failOpen: true });
}

export function loadKeepAliveSkips(dataDir) {
  return readJsonMap(path.join(dataDir, 'keepalive-skips.json'), {
    keyFilter: isUuid,
    valueMapper: (v) => {
      const epoch = Math.floor(Number(v) || 0);
      return epoch > 0 ? epoch : undefined;
    },
  });
}

export function saveKeepAliveSkip(dataDir, conversationId, skipEpochMs) {
  if (!isUuid(conversationId)) return;
  const epoch = Math.floor(Number(skipEpochMs) || 0);
  updateCappedJsonMap(path.join(dataDir, 'keepalive-skips.json'), conversationId, epoch > 0 ? epoch : undefined, {
    maxEntries: 200,
    deleteWhenUndefined: true,
  });
}

export function getHookStatePath(artifactDirectoryPath, fallbackDir) {
  const base = artifactDirectoryPath?.trim() ? path.join(artifactDirectoryPath.trim(), 'scratch') : fallbackDir;
  return path.join(base, '.context_guard_state.json');
}

export function readHookState(statePath) {
  const parsed = readJsonSafe(statePath, null);
  return parsed && typeof parsed === 'object' ? parsed : {};
}

export function writeHookState(statePath, state) {
  writeJsonAtomic(statePath, state, { failOpen: true });
}
