# Antigravity Context Guard (`context-guard`)

[简体中文](README.md) | English

**v2.9.1** · **Zero Dependencies (Node.js ≥ 22)** · **Bilingual EN / 中文 HUD** · **100% Local Loopback** · **MIT License**

**Unattended context cache guard for Antigravity**: mounts a compact HUD above the composer showing live context usage, cache TTL countdown, and unified 5-turn pure-input hit rate, with per-session `AUTO ON / AUTOB ON / AUTO OFF` auto-compaction, zero-switch native background keep-alive, verified realized savings, and adaptive TTL calibration.

![Context Guard HUD](docs/assets/hud-hero.png)

## Quick Install

Requires **Google Antigravity Desktop** and **Node.js ≥ 22**. Send this prompt directly to Antigravity to clone, run tests, and install automatically:

```text
Please install the Context Guard plugin for me: clone https://github.com/Fb-dtalker/antigravity-context-guard.git, run install.ps1 (Windows) or ./install.sh (macOS/Linux) from the repo root, verify unit tests pass, and tell me how to enable it.
```

> After installation, enable **Context Guard** in Antigravity's Plugin Manager (or restart the app) to see the HUD above the composer. To uninstall later, ask Antigravity to run `uninstall.ps1` / `./uninstall.sh` (keeps config & telemetry by default).

---

## Guard Policy & Verification

**Per-session 3-mode guard with new-session inheritance.** Click the rightmost HUD button to cycle the **current session** through three modes: **`AUTO ON`** (default: foreground keep-alive + background auto-compact) → **`AUTOB ON`** (also enables zero-switch background keep-alive for this session) → **`AUTO OFF`** (pauses auto-guard for this session).
- **New-session inheritance**: Newly opened conversations automatically inherit your last chosen mode and pin it to their own conversation ID (you can also preset it on the New Task page).
- **Per-session isolation**: Once a session has its own pinned or manually changed mode, subsequent clicks in other conversations never overwrite it; per-cycle skip still applies independently.

Background compaction runs independently. With AUTO enabled, eligible idle sessions receive a structured `/compact` through the host's loopback HTTP service. No sidebar clicks or window switches are needed. Both actions can consume model tokens.

| Context fill | Gemini Neon / Carbon | Short-cache profiles | Action |
|---|---|---|---|
| ≥70% | 5 min idle | 2 min 30 s idle | Compact and verify the checkpoint and idle state |
| 40% to below 70% | 10 min idle | 3 min 30 s idle | Compact without a keep-alive ping |
| Below 40%, at least 30k tokens | Near expiry | Per model | Up to two pings per cycle, opt-in for inactive sessions |

### How delivery is verified

- Only loopback endpoints receive host authentication. Redirects are rejected. The adapter uses the target's latest desktop execution settings and agent spec, then checks the window, AUTO setting and last step again.
- Each action reserves the current step on disk before sending a fresh message ID. A timeout triggers read-only reconciliation by ID. Uncertain results stop there. The plugin never retries through the CLI or a visible window switch.
- A cold keep-alive, model drift or unverified result suspends keep-alive for that host version and configuration. Adaptive TTL excludes these observations. Compaction requires a dynamically resolved system command and a completed checkpoint with a summary.
- The HUD separates checkpoint cache reads from ordinary turns. Post-compaction size remains an estimate until the next regular generation. Verified native compactions count as actions without a fixed savings assumption.

In one tool-heavy desktop test, total input (uncached input plus cache reads) fell from 117,159 to 26,039 tokens, a 77.77% reduction. The first resumed turn had zero cache reads. A separate sample dominated by long user messages shrank by only 0.21%. Neither result predicts billing.

### Additional safeguards

1. **Customization `mtime` Shield + Debounced Adaptive TTL**: Scans `~/.gemini/config` rules/plugins `mtime` so rule edits never tighten TTL. Requires ≥2 early-eviction confirmations within 24h before shrinking, unlocks keep-alive warm hits to relax shrunk profiles back to default without deadlock, and surfaces notices purely via the non-blocking HUD toast instead of cluttering chat history.
2. **Zero-Interference Operation**: Attaches only a silent `Stop` hook for telemetry and adaptive TTL calibration—never intercepts tool calls or injects prompts into the model.

---

## HUD & Interactive UI Showcase

### Four Operating States & Direct 3-Mode `AUTO` Switch

![Four HUD Operating States](docs/assets/hud-states.png)

| Mode | Color | Behavior (click rightmost HUD button to cycle for this session) |
| :--- | :--- | :--- |
| **`AUTO ON`** *(default)* | Green | Auto-guard active for this session: foreground `<40%` keep-alive + zero-switch background `≥40% / ≥70%` auto-compact; **no background keep-alive when inactive** |
| **`AUTOB ON`** | Blue highlight | Everything in `AUTO ON` **plus zero-switch background keep-alive when this session goes inactive** (scoped per session without toggling existing background sessions) |
| **`AUTO OFF`** | Muted | Pauses auto-guard for this session without affecting other pinned conversations |

- **New-Session Inheritance & Isolation**: Every click updates the default for newly opened sessions; once a conversation pins or changes its mode, later clicks in other sessions never alter it.
- **Quiet Hover Discipline**: Hovering the `CTX` progress bar or hit rate never spams popups; **hovering the countdown or `AUTO` button** opens the Top-Layer `popover="hint"` glassmorphic status card (auto-adapts to dark/light themes, dismisses on `Esc`). The countdown is hover-only and no longer duplicates the stats panel trigger.
- **Post-compaction estimate**: The next normal turn replaces the estimate with measured input.

### 7-Day All-Session Usage & Realized-Savings Panel (Single Entry) + Bilingual HUD

![7-Day Savings Report and Adaptive TTL Calibration Panel](docs/assets/hud-stats-panel.png)

- **Left HUD Bar & Hovercard (Current Chat)**: Shows live context fill, TTL countdown, and the **current session's recent 5-turn pure-input hit rate** — computed directly from official usage fields in local `transcript.jsonl` (`Σcache_read / Σ(cache_read + input_tokens)`, excluding `output_tokens`; multi-step turns merge as 1 turn; steps `<4,096` tokens skipped; resets after `/compact`).
- **Right `📊 Saved` Panel (7-Day Usage & Savings)**: Click to view **7-day totals across all chats** (total chats & turns, total input, **Cache Hit / New Input / Cache Miss**, and **Usage by Model (7d)**), without repeating single-chat metrics already shown on the bar.
- **Honest Verified-Realized Savings Accounting** (zero guessed constants):
  - **Compacts**: Counted in Verified Saved only when a normal follow-up turn actually runs (`beforeTok - afterTok`); unresumed compactions stay pending and add `0`.
  - **Keep-Alive**: Counted in Verified Saved only when a chat resumes with a warm hit (`min(protectedCtx, resumedCacheRead) - keepAliveCost`); unused or cold-miss cycles add `0`.
- **Automatic EN / 中文 UI & One-Click TTL Reset**: Automatically matches Antigravity's interface language, with a one-click **`EN / 中`** toggle in the panel header (or `hud.language` in `config.json`) and one-click TTL reset for any tightened model profile.

### Background Multi-Session Guard & Focused `/compact ▾` Menu

![Background Multi-Session Guard List and Focused Compact Menu](docs/assets/hud-menus.png)

- The background list displays native action status. Select a row to open it or stop keep-alive for the current cycle.
- **Right — Focused `/compact` Menu**: Left-click `/compact` for instant bare compaction (stops immediately); right-click or click `▾` to pick task-focused, architecture-focused, or custom retention templates.

### CLI 7-Day / All-Time Savings Report

Run `node ~/.gemini/config/plugins/context-guard/scripts/report.mjs` anytime for a local quantitative breakdown (supports `--all`, `--days 30`, `--json`, and `--reset-ttl <profileId|all>`):

Verified native actions are counted separately from historical window switches.

---

## Configuration & Commands

Persistent config: `~/.gemini/antigravity/plugin_data/context-guard/config.json` (schema `v14`, auto-migrates on upgrades while preserving calibrated TTLs; override the directory via `CONTEXT_GUARD_DATA_DIR`; edits take effect automatically on the daemon's next poll tick).

| Section | Parameters | Defaults | Purpose |
| :--- | :--- | :--- | :--- |
| Top-level | `enabled` | `true` | Global plugin toggle; set `false` to disable HUD/background guard and `Stop` telemetry |
| `idleAutoCompact` | `enabled` | `true` | Global toggle for idle auto `/compact` |
| `idleAutoCompact` | `moderateRatio` / `heavyRatio` | `0.40` / `0.70` | Moderate / heavy context fill thresholds |
| `idleAutoCompact` | `moderateIdleSec` / `heavyIdleSec` | `600` / `300` | Default idle seconds before compacting (overridable per profile in `modelProfiles`) |
| `hud` | `enabled` / `language` / `pollIntervalMs` | `true` / `"auto"` / `2000` | HUD toggle, UI language (`"auto"`, `"zh"`, or `"en"`), and poll interval (ms) |
| `hud` | `defaultContextCapTokens` | `512000` | Fallback context window cap when no profile specifies one |
| `hud` | `autoCompactContextRatio` | `0.40` | HUD amber notch & keep-alive vs. auto-compact boundary |
| `hud` | `minKeepWarmTokens` / `maxKeepWarmPings` | `30000` / `2` | Minimum context size for keep-alive and max pings per idle cycle (<40%) |
| `hud` | `keepWarmPrompt` | `"[cache-keepalive] 仅回复 ok，不要调用任何工具。"` | Keep-alive prompt (must retain the `[cache-keepalive]` prefix for detection) |
| `hud` | `compactInstruction` | `""` | Extra instruction for auto/left-click `/compact`; **empty = bare stop-after-compact** |
| `hud` | `autoCompactGraceSeconds` / `userTypingCooldownSeconds` | `10` / `30` | Foreground cancellable grace window (s) and post-typing cooldown (s) |
| `hud` | `focusCompactPresets` | 3 built-in presets | Custom templates for the `/compact ▾` dropdown (`{ id, label, instruction }`) |
| `backgroundKeeper` | `enabled` / `scanIntervalMs` / `maxRecentMinutes` | `true` / `10000` / `90` | Native background keeper toggle, scan interval (ms), and active-session lookback window |
| `backgroundKeeper` | `keepAliveUnder40` | `false` | Global fallback flag for inactive `<40%` keep-alive (default off; prefer per-session **`AUTOB ON`** on HUD) |
| `backgroundKeeper` | `maxActionsPerCycle` | `1` | Maximum native background actions dispatched per scan cycle |
| `adaptiveTtl` | `enabled` / `autoUpdateConfig` | `true` / `true` | Adaptive early-eviction TTL calibration toggle and auto-persistence to `config.json` |
| `adaptiveTtl` | `minGapSec` / `minContextTokens` / `earlyMissMaxHitRate` | `60` / `30000` / `0.15` | Minimum gap (s), minimum context, and max hit-rate threshold to classify a cold miss |
| `adaptiveTtl` | `safetyFactor` / `minEvictionsToShrink` / `relaxAfterWarmHits` | `0.92` / `2` / `3` | Shrink multiplier, 24h debounce count before tightening, and warm hits needed to relax |
| `modelProfiles` | `id` / `match` / `expirySec` / `actionAtSec` / `warnAtSec` / `compactIdle*Sec` | 4 built-in + `fallbackProfile` | Regex-matched per-model TTL, keep-alive, and compact thresholds (`gemini-neon` 26m, `gemini-carbon` 30m, `gemini-hydrogen` 6m, `claude` 5m) |

**Companion files in the plugin data directory** (`~/.gemini/antigravity/plugin_data/context-guard/`):
- `auto-prefs.json`, `bg-keepalive-prefs.json`, and `auto-mode-default.json`: per-session `AUTO ON / AUTOB ON / AUTO OFF` pins and new-session inheritance default.
- `keepalive-skips.json`: per-session one-cycle keep-alive opt-outs (auto-cleared on the next user message).
- `calibration.json`, `telemetry.jsonl`, and `hud-daemon.log`: adaptive TTL history, local telemetry log, and sidecar daemon log.
- Deprecated legacy flags (`idleAutoCompact.backgroundDetourEnabled`, `backgroundKeeper.useAgentApiKeepAlive`, `backgroundKeeper.rescueHeavyWithOnePing`) remain permanently disabled (`false`).

```bash
# Run full unit tests (policy engine, pure ViewModel, queue auto-promote, <=260-line & layered architecture guardrails)
npm test
```

> **Optional Prefix Slimming**: Keep heavy, rarely-used MCP plugins dormant and surface them via an on-demand wake index in `rules/AGENTS.md`—see [examples/dormant-plugins.example.md](examples/dormant-plugins.example.md).

---

## Privacy & Security

The plugin uses local loopback and has no external analytics service. Model requests still use the host’s configured provider.
Local state includes settings, conversation and action IDs, model names, timestamps, usage, and circuit fingerprints. Native reservations contain no prompts or authentication tokens.

---

## License

[MIT License](LICENSE)
