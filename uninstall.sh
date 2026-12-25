#!/usr/bin/env bash
set -euo pipefail

TARGET_ROOT="$HOME/.gemini/config/plugins/context-guard"
DATA_ROOT="$HOME/.gemini/antigravity/plugin_data/context-guard"
PURGE_DATA=0

for arg in "$@"; do
  case "$arg" in
    --purge-data) PURGE_DATA=1 ;;
    *) ;;
  esac
done

PID_FILE="$DATA_ROOT/hud-daemon.pid"
if [[ -f "$PID_FILE" ]]; then
  DAEMON_PID="$(tr -d '[:space:]' < "$PID_FILE")"
  if [[ "$DAEMON_PID" =~ ^[0-9]+$ ]]; then
    kill "$DAEMON_PID" 2>/dev/null || true
    echo "Stopped hud-daemon process (PID=$DAEMON_PID)."
  fi
fi

if [[ -d "$TARGET_ROOT" ]]; then
  rm -rf "$TARGET_ROOT"
  echo "Removed plugin directory: $TARGET_ROOT"
else
  echo "Plugin directory not found (already uninstalled): $TARGET_ROOT"
fi

if [[ "$PURGE_DATA" -eq 1 ]]; then
  if [[ -d "$DATA_ROOT" ]]; then
    rm -rf "$DATA_ROOT"
    echo "Purged persistent plugin data: $DATA_ROOT"
  fi
else
  echo "Preserved config & telemetry at: $DATA_ROOT (pass --purge-data to remove)"
fi
