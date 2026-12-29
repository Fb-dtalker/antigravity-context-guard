// Zero-dependency browser IIFE assembler for modular HUD client sources.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const HUD_VERSION = '2.8.4';

export const HUD_CLIENT_PARTS = [
  'dom.js',
  'state.js',
  'viewmodel.js',
  'session.js',
  'queue-promoter.js',
  'composer.js',
  'popover.js',
  'tips.js',
  'panels.js',
  'panel-controller.js',
  'auto.js',
  'view.js',
  'index.js',
];

export function assembleHudClientSource({
  version = HUD_VERSION,
  clientDir = path.join(__dirname, 'client'),
} = {}) {
  const css = fs.readFileSync(path.join(clientDir, 'hud.css'), 'utf8');
  const body = HUD_CLIENT_PARTS.map((name) => {
    const raw = fs.readFileSync(path.join(clientDir, name), 'utf8');
    // Strip ES module import/export syntax used by Node unit tests during IIFE bundling
    const stripped = raw
      .replace(/^import\s+[\s\S]*?;\s*$/gm, '')
      .replace(/^export\s+/gm, '');
    return `// --- ${name} ---\n${stripped}`;
  }).join('\n\n');

  return [
    '(function (root) {',
    "  'use strict';",
    `  const HUD_VERSION = ${JSON.stringify(version)};`,
    '  const G = root || (typeof globalThis !== "undefined" ? globalThis : window);',
    '  if (!G || !G.document) return;',
    '  const doc = G.document;',
    '  const win = G.window || G;',
    '  if (G.__agCtxGuardHud && typeof G.__agCtxGuardHud.destroy === "function") {',
    '    if (G.__agCtxGuardVersion === HUD_VERSION && doc.querySelector(\'[data-ag-ctx-guard="1"]\')) return;',
    '    try { G.__agCtxGuardHud.destroy(); } catch {}',
    '  }',
    `  const CSS = ${JSON.stringify(css)};`,
    body,
    '})(typeof globalThis !== "undefined" ? globalThis : window);',
  ].join('\n');
}
