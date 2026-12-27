// Atomic JSON, capped key-value map, JSONL telemetry, and bounded tail-reading primitives.
import fs from 'node:fs';
import path from 'node:path';

export function readJsonSafe(filePath, fallback = null) {
  if (!filePath || !fs.existsSync(filePath)) return fallback;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(filePath, data, { failOpen = false } = {}) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, filePath);
    return true;
  } catch (err) {
    if (failOpen) return false;
    throw err;
  }
}

export function readJsonMap(filePath, { keyFilter = null, valueMapper = null } = {}) {
  const parsed = readJsonSafe(filePath, null);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  if (!keyFilter && !valueMapper) return parsed;
  const out = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (keyFilter && !keyFilter(k)) continue;
    const mapped = valueMapper ? valueMapper(v) : v;
    if (mapped !== undefined) out[k] = mapped;
  }
  return out;
}

export function updateCappedJsonMap(filePath, key, value, { maxEntries = 200, deleteWhenUndefined = true } = {}) {
  const map = readJsonMap(filePath);
  if (deleteWhenUndefined && value === undefined) {
    if (!(key in map)) return false;
    delete map[key];
  } else {
    if (map[key] === value) return false;
    delete map[key];
    map[key] = value;
  }
  const keys = Object.keys(map);
  if (keys.length > maxEntries) {
    for (const oldKey of keys.slice(0, keys.length - maxEntries)) delete map[oldKey];
  }
  writeJsonAtomic(filePath, map);
  return true;
}

export function readJsonlRecords(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  try {
    const out = [];
    for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
      const s = line.trim();
      if (!s) continue;
      try {
        out.push(JSON.parse(s));
      } catch {}
    }
    return out;
  } catch {
    return [];
  }
}

export function appendJsonlCapped(filePath, record, maxLines = 500) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, JSON.stringify(record) + '\n', 'utf8');
    const stat = fs.statSync(filePath);
    if (stat.size > maxLines * 400) {
      const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).filter(Boolean);
      if (lines.length > maxLines) {
        const kept = lines.slice(-maxLines).join('\n') + '\n';
        const tmp = `${filePath}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, kept, 'utf8');
        fs.renameSync(tmp, filePath);
      }
    }
  } catch {
    // Best-effort telemetry only
  }
}

/**
 * Reads up to the last `maxBytes` of a file in O(1) bounded memory.
 */
export function readTailLines(filePath, maxBytes = 256 * 1024) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  const stat = fs.statSync(filePath);
  if (stat.size === 0) return [];

  let text = '';
  if (stat.size <= maxBytes) {
    text = fs.readFileSync(filePath, 'utf8');
  } else {
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.allocUnsafe(maxBytes);
      const bytesRead = fs.readSync(fd, buf, 0, maxBytes, stat.size - maxBytes);
      text = buf.subarray(0, bytesRead).toString('utf8');
      const nl = text.indexOf('\n');
      if (nl >= 0) text = text.slice(nl + 1);
    } finally {
      fs.closeSync(fd);
    }
  }
  return text.split(/\r?\n/).filter((line) => line.trim().length > 0);
}
