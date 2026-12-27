// Persistence store for empirical TTL calibration (`ttl-calibration.json`) and config patching.
import path from 'node:path';
import { readJsonSafe, writeJsonAtomic, appendJsonlCapped } from '../core/fs-store.mjs';
import { DEFAULT_CONFIG, getDefaultProfileById } from '../domain/defaults.mjs';
import { getConfigPath, getPluginDataDir, getTelemetryPath } from './config.mjs';

const CALIBRATION_FILE = 'ttl-calibration.json';

export function getCalibrationPath(dataDir = getPluginDataDir()) {
  return path.join(dataDir, CALIBRATION_FILE);
}

export function readCalibrationStore(dataDir = getPluginDataDir()) {
  const empty = { version: 1, profiles: {}, processedEventKeys: [], history: [], latestNoticeByConversation: {} };
  const raw = readJsonSafe(getCalibrationPath(dataDir), null);
  if (!raw || typeof raw !== 'object') return empty;
  return {
    version: 1,
    profiles: raw.profiles && typeof raw.profiles === 'object' ? raw.profiles : {},
    processedEventKeys: Array.isArray(raw.processedEventKeys) ? raw.processedEventKeys : [],
    history: Array.isArray(raw.history) ? raw.history : [],
    latestNoticeByConversation:
      raw.latestNoticeByConversation && typeof raw.latestNoticeByConversation === 'object'
        ? raw.latestNoticeByConversation
        : {},
  };
}

export function writeCalibrationStore(dataDir, store) {
  writeJsonAtomic(getCalibrationPath(dataDir), store);
}

export function persistCalibratedProfileToConfig(dataDir, profileId, patch) {
  const cfgPath = getConfigPath(dataDir);
  const raw = readJsonSafe(cfgPath, null);
  if (!raw) return false;

  let updated = false;
  if (Array.isArray(raw.modelProfiles)) {
    for (const p of raw.modelProfiles) {
      if (p?.id === profileId) {
        p.warnAtSec = patch.warnAtSec;
        p.actionAtSec = patch.actionAtSec;
        p.expirySec = patch.expirySec;
        updated = true;
        break;
      }
    }
  }
  if (!updated && raw.fallbackProfile && profileId === (raw.fallbackProfile.id || 'default')) {
    raw.fallbackProfile.warnAtSec = patch.warnAtSec;
    raw.fallbackProfile.actionAtSec = patch.actionAtSec;
    raw.fallbackProfile.expirySec = patch.expirySec;
    updated = true;
  }
  if (!updated) return false;
  return writeJsonAtomic(cfgPath, raw, { failOpen: true });
}

export function resetProfileCalibration(profileId, { dataDir = getPluginDataDir(), nowMs = Date.now() } = {}) {
  const id = String(profileId || '').trim();
  if (!id) return { ok: false, reason: 'missing-profile-id', resetIds: [] };

  const targetProfiles = id === 'all'
    ? [...DEFAULT_CONFIG.modelProfiles, DEFAULT_CONFIG.fallbackProfile]
    : [getDefaultProfileById(id)].filter((p) => p && (p.id === id || (id === 'default' && p.id === 'default')));
  if (targetProfiles.length === 0) return { ok: false, reason: 'unknown-profile-id', resetIds: [] };

  const store = readCalibrationStore(dataDir);
  const resetIds = [];
  for (const def of targetProfiles) {
    delete store.profiles[def.id];
    for (const [cid, notice] of Object.entries(store.latestNoticeByConversation || {})) {
      if (notice?.profileId === def.id) delete store.latestNoticeByConversation[cid];
    }
    persistCalibratedProfileToConfig(dataDir, def.id, {
      warnAtSec: def.warnAtSec,
      actionAtSec: def.actionAtSec,
      expirySec: def.expirySec,
    });
    resetIds.push(def.id);
  }
  writeCalibrationStore(dataDir, store);
  appendJsonlCapped(getTelemetryPath(dataDir), {
    event: 'ttl_calibration_reset',
    ts: new Date(nowMs).toISOString(),
    profileId: id,
    resetIds,
  });
  return { ok: true, resetIds };
}
