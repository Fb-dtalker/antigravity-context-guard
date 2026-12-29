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
  "$TARGET_ROOT/sidecars/hud-daemon" \
  "$DATA_ROOT"

cp -f "$SOURCE_ROOT/plugin.json" "$TARGET_ROOT/plugin.json"
cp -f "$SOURCE_ROOT/package.json" "$TARGET_ROOT/package.json"
cp -f "$SOURCE_ROOT/hooks.json" "$TARGET_ROOT/hooks.json"
cp -f "$SOURCE_ROOT/README.md" "$TARGET_ROOT/README.md"
if [ -f "$SOURCE_ROOT/rules/AGENTS.md" ]; then
  cp -f "$SOURCE_ROOT/rules/AGENTS.md" "$TARGET_ROOT/rules/AGENTS.md"
else
  rm -f "$TARGET_ROOT/rules/AGENTS.md"
fi

# Clean legacy flat modules before copying layered v2.5.0 trees (in-place safe for active CWD)
rm -f "$TARGET_ROOT"/lib/*.mjs "$TARGET_ROOT/sidecars/hud-daemon/hud-client.js"
rm -rf "$TARGET_ROOT/lib/core" "$TARGET_ROOT/lib/domain" "$TARGET_ROOT/lib/infra" "$TARGET_ROOT/lib/app"
rm -rf "$TARGET_ROOT/sidecars/hud-daemon/client"

cp -R "$SOURCE_ROOT/lib/." "$TARGET_ROOT/lib/"
rm -f "$TARGET_ROOT"/scripts/*.mjs
cp -f "$SOURCE_ROOT"/scripts/*.mjs "$TARGET_ROOT/scripts/"
cp -R "$SOURCE_ROOT/sidecars/hud-daemon/." "$TARGET_ROOT/sidecars/hud-daemon/"

CONTEXT_GUARD_DATA_DIR="$DATA_ROOT" node --input-type=module -e "
import { pathToFileURL } from 'node:url';
const mod = await import(pathToFileURL(process.argv[1]).href);
console.log('Config ready:', mod.ensureConfigSeeded());
" "$TARGET_ROOT/lib/infra/config.mjs"

echo ""
echo "Deployed context-guard plugin to: $TARGET_ROOT"
echo "Persistent config & logs: $DATA_ROOT"
echo "Restart Antigravity (or toggle the plugin in Plugins Manager) to activate the HUD Sidecar."
