// Durable write-ahead reservation. One action per target + baseline, even across processes.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readJsonSafe, writeJsonAtomic } from '../core/fs-store.mjs';

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)).digest('hex');
}

export function channelKey(version, action, config) {
  return digest([version, action, config]);
}

const journal = (dir, cid, step) => path.join(dir, 'native-actions', digest([cid, step]) + '.json');
const breaker = (dir, channel) => path.join(dir, 'native-circuits', channel + '.json');

export function excludeNativeSample(dir, cid, step) {
  if (!dir || !Number.isInteger(step)) return false;
  const file = journal(dir, cid, step);
  return fs.existsSync(file) && readJsonSafe(file)?.status !== 'verified';
}

export function nativeReservation({ dataDir, conversationId, lastPlannerStepIndex, action }) {
  const file = journal(dataDir, conversationId, lastPlannerStepIndex);
  return {
    exists: () => fs.existsSync(file),
    blocked: channel => fs.existsSync(breaker(dataDir, channel)),
    claim(channel, clientMessageId) {
      const row = { action, channel, clientMessageId, step: lastPlannerStepIndex, status: 'pending', ts: Date.now() };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        fs.writeFileSync(file, JSON.stringify(row), { flag: 'wx', flush: true, mode: 0o600 });
      } catch (err) {
        if (err.code === 'EEXIST') return null;
        throw err;
      }
      return (result, trip) => {
        if (trip) writeJsonAtomic(breaker(dataDir, channel), { ts: Date.now(), reason: result.reason });
        writeJsonAtomic(file, { ...row, ...result });
        return result;
      };
    },
  };
}
