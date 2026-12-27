// Bounded shallow mtime scanner for Antigravity rules & plugins (prefix-invalidation shield).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function scanMarkdownDir(dirPath, touch) {
  try {
    if (!fs.existsSync(dirPath)) return;
    for (const ent of fs.readdirSync(dirPath, { withFileTypes: true })) {
      if (ent.isFile() && /\.md$/i.test(ent.name)) touch(path.join(dirPath, ent.name));
    }
  } catch {}
}

function scanPluginDir(pluginRoot, touch) {
  touch(path.join(pluginRoot, 'plugin.json'));
  touch(path.join(pluginRoot, 'hooks.json'));
  scanMarkdownDir(path.join(pluginRoot, 'rules'), touch);
  const skillsDir = path.join(pluginRoot, 'skills');
  try {
    if (!fs.existsSync(skillsDir)) return;
    for (const ent of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (ent.isDirectory()) touch(path.join(skillsDir, ent.name, 'SKILL.md'));
    }
  } catch {}
}

/**
 * Returns the latest mtimeMs across global rules and installed plugin manifests/skills.
 * If customizations changed between two turns, a cold cache miss reflects prefix hash
 * invalidation rather than genuine TTL eviction.
 */
export function getLatestCustomizationMtimeMs({
  geminiConfigDir = path.join(os.homedir(), '.gemini', 'config'),
} = {}) {
  if (!geminiConfigDir || !fs.existsSync(geminiConfigDir)) return 0;
  let latest = 0;
  const touch = (p) => {
    try {
      const st = fs.statSync(p);
      if (st.mtimeMs > latest) latest = st.mtimeMs;
    } catch {}
  };

  touch(path.join(geminiConfigDir, 'config.json'));
  touch(path.join(geminiConfigDir, 'AGENTS.md'));
  touch(path.join(geminiConfigDir, 'GEMINI.md'));
  scanMarkdownDir(path.join(geminiConfigDir, 'rules'), touch);

  const pluginsDir = path.join(geminiConfigDir, 'plugins');
  try {
    if (fs.existsSync(pluginsDir)) {
      for (const ent of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
        if (ent.isDirectory()) scanPluginDir(path.join(pluginsDir, ent.name), touch);
      }
    }
  } catch {}

  return latest;
}
