#!/usr/bin/env bash
set -euo pipefail

# Deploys the context-guard Antigravity plugin into ~/.gemini/config/plugins/context-guard
# and non-destructively initializes ~/.gemini/antigravity/plugin_data/context-guard/config.json.

SOURCE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_ROOT="${1:-$HOME/.gemini/config/plugins/context-guard}"
DATA_ROOT="${2:-$HOME/.gemini/antigravity/plugin_data/context-guard}"

echo "Running unit tests before deployment..."
(cd "$SOURCE_ROOT" && node --test tests/*.test.mjs)

mkdir -p \
  "$TARGET_ROOT/lib" \
  "$TARGET_ROOT/rules" \
  "$TARGET_ROOT/scripts" \
  "$TARGET_ROOT/sidecars/hud-daemon/client" \
  "$DATA_ROOT"

cp -f "$SOURCE_ROOT/plugin.json" "$TARGET_ROOT/plugin.json"
cp -f "$SOURCE_ROOT/package.json" "$TARGET_ROOT/package.json"
cp -f "$SOURCE_ROOT/hooks.json" "$TARGET_ROOT/hooks.json"
cp -f "$SOURCE_ROOT/README.md" "$TARGET_ROOT/README.md"
cp -f "$SOURCE_ROOT/rules/AGENTS.md" "$TARGET_ROOT/rules/AGENTS.md"
cp -f "$SOURCE_ROOT"/lib/*.mjs "$TARGET_ROOT/lib/"
cp -f "$SOURCE_ROOT"/scripts/*.mjs "$TARGET_ROOT/scripts/"
cp -f "$SOURCE_ROOT/sidecars/hud-daemon/sidecar.json" "$TARGET_ROOT/sidecars/hud-daemon/sidecar.json"
cp -f "$SOURCE_ROOT/sidecars/hud-daemon/main.mjs" "$TARGET_ROOT/sidecars/hud-daemon/main.mjs"
cp -f "$SOURCE_ROOT"/sidecars/hud-daemon/client/* "$TARGET_ROOT/sidecars/hud-daemon/client/"
rm -f "$TARGET_ROOT/sidecars/hud-daemon/hud-client.js"

CONTEXT_GUARD_DATA_DIR="$DATA_ROOT" node --input-type=module -e "
import { pathToFileURL } from 'node:url';
const mod = await import(pathToFileURL(process.argv[1]).href);
console.log('Config ready:', mod.ensureConfigSeeded());
" "$TARGET_ROOT/lib/config.mjs"

echo ""
echo "Deployed context-guard plugin to: $TARGET_ROOT"
echo "Persistent config & logs: $DATA_ROOT"
echo "Restart Antigravity (or toggle the plugin in Plugins Manager) to activate the HUD Sidecar."
