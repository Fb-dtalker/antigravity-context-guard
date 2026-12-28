// Daemon rotating logger and single-instance PID lock.
import fs from 'node:fs';
import path from 'node:path';
import { getPluginDataDir } from '../../lib/infra/config.mjs';

export function logLine(msg, dataDir = getPluginDataDir()) {
  const line = `[${new Date().toISOString()}] [context-guard-hud] ${msg}\n`;
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const logPath = path.join(dataDir, 'hud-daemon.log');
    fs.appendFileSync(logPath, line, 'utf8');
    const st = fs.statSync(logPath);
    if (st.size > 512 * 1024) {
      const tail = fs.readFileSync(logPath, 'utf8').slice(-256 * 1024);
      fs.writeFileSync(logPath, tail, 'utf8');
    }
  } catch {}
}

export function acquireSingleInstanceLock(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const pidPath = path.join(dataDir, 'hud-daemon.pid');
  try {
    if (fs.existsSync(pidPath)) {
      const oldPid = Number(fs.readFileSync(pidPath, 'utf8').trim());
      if (Number.isInteger(oldPid) && oldPid > 0 && oldPid !== process.pid) {
        try {
          process.kill(oldPid, 0);
          return { acquired: false, existingPid: oldPid, pidPath };
        } catch {}
      }
    }
  } catch {}
  fs.writeFileSync(pidPath, String(process.pid), 'utf8');
  return { acquired: true, pidPath };
}

export function readInstalledPluginVersion(pluginRoot) {
  try {
    const raw = fs.readFileSync(path.join(pluginRoot, 'plugin.json'), 'utf8');
    return String(JSON.parse(raw)?.version || '').trim();
  } catch {
    return '';
  }
}

export function registerPidCleanup(lock) {
  const cleanup = () => {
    try {
      if (lock?.pidPath && fs.existsSync(lock.pidPath)) {
        const cur = Number(fs.readFileSync(lock.pidPath, 'utf8').trim());
        if (cur === process.pid) fs.unlinkSync(lock.pidPath);
      }
    } catch {}
  };
  process.on('exit', cleanup);
  process.on('SIGINT', () => { cleanup(); process.exit(0); });
  process.on('SIGTERM', () => { cleanup(); process.exit(0); });
}
