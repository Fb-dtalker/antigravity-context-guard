import fs from 'node:fs';
import path from 'node:path';

export function getHookStatePath(artifactDirectoryPath, fallbackDir) {
  const base = artifactDirectoryPath?.trim()
    ? path.join(artifactDirectoryPath.trim(), 'scratch')
    : fallbackDir;
  return path.join(base, '.context_guard_state.json');
}

export function readHookState(statePath) {
  try {
    if (!fs.existsSync(statePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function writeHookState(statePath, state) {
  try {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    const tmp = `${statePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, statePath);
  } catch {
    // Fail open: never break the agent loop on state persistence errors
  }
}

export function appendJsonlCapped(filePath, record, maxLines = 500) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, JSON.stringify(record) + '\n', 'utf8');
    // Trim occasionally if file grows beyond maxLines * 1.5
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
