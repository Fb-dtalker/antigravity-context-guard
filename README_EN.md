# Antigravity Context Guard (`context-guard`)

[简体中文](README.md) | English

**v2.7.1** · **Zero Dependencies (Node.js ≥ 22)** · **100% Local Loopback** · **MIT License**

**Foreground keep-alive remains available. Inactive-session keep-alive starts off.** Click the rightmost HUD button to cycle directly through three modes: **`AUTO ON`** (default: foreground keep-alive + background auto-compact) → **`AUTOB ON`** (also enables zero-switch inactive-session keep-alive globally) → **`AUTO OFF`** (pauses auto-guard for the current session). The background keep-alive setting persists across windows, and per-cycle skip still applies.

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

![Context Guard HUD](docs/assets/hud-hero.png)

### Additional safeguards

1. **Customization `mtime` Shield + Debounced Adaptive TTL**: Scans `~/.gemini/config` rules/plugins `mtime` so rule edits never tighten TTL. Requires ≥2 early-eviction confirmations within 24h before shrinking, unlocks keep-alive warm hits to relax shrunk profiles back to default without deadlock, and surfaces notices purely via the non-blocking HUD toast instead of cluttering chat history.
2. **Net-Increment Budgets & `PreToolUse` Bloat Protection**: Excludes cache reads and unavoidable turn-0 cold refills to track true net work spend (`400k` soft nudge / `1M` & `60`-step hard circuit breaker). Automatically rewrites `>200KB` file/lockfile reads to `-Tail 120`, caps bare `git log -p` to `-n 10`, and blocks unbounded recursive directory dumps.

---

## HUD & Interactive UI Showcase

### Four Operating States & Direct 3-Mode `AUTO` Switch

![Four HUD Operating States](docs/assets/hud-states.png)

| Mode | Color | Behavior (click rightmost HUD button to cycle) |
| :--- | :--- | :--- |
| **`AUTO ON`** *(default)* | Green | Auto-guard active: foreground `<40%` keep-alive + zero-switch background `≥40% / ≥70%` auto-compact; **inactive-session keep-alive off** |
| **`AUTOB ON`** | Blue highlight | Everything in `AUTO ON` **plus zero-switch inactive-session keep-alive** (persists globally across windows; New Task page toggles `AUTO ↔ AUTOB ON` directly) |
| **`AUTO OFF`** | Muted | Pauses auto-guard for the current session and turns off inactive-session keep-alive |

- **Quiet Hover Discipline**: Hovering the `CTX` progress bar or hit rate never spams popups; **hovering the countdown or `AUTO` button** opens the Top-Layer `popover="hint"` glassmorphic status card (auto-adapts to dark/light themes, dismisses on `Esc`).
- **Post-compaction estimate**: The next normal turn replaces the estimate with measured input.

### Always-Visible 7-Day Savings Pill & One-Click TTL Reset Panel

![7-Day Savings Report and Adaptive TTL Calibration Panel](docs/assets/hud-stats-panel.png)

- The right-hand **`📊 估省 xx`** pill constantly surfaces estimated cold-refill tokens saved over the past 7 days.
- Clicking it (or the countdown) opens the 7-day hit-rate summary, current-turn net spend, and per-model TTL list with one-click reset back to default profiles.

### Background Multi-Session Guard & Focused `/compact ▾` Menu

![Background Multi-Session Guard List and Focused Compact Menu](docs/assets/hud-menus.png)

- The background list displays native action status. Select a row to open it or stop keep-alive for the current cycle.
- **Right — Focused `/compact` Menu**: Left-click `/compact` for instant bare compaction (stops immediately); right-click or click `▾` to pick task-focused, architecture-focused, or custom retention templates.

### CLI 7-Day / All-Time Savings Report

Run `node ~/.gemini/config/plugins/context-guard/scripts/report.mjs` anytime for a local quantitative breakdown (supports `--all`, `--days 30`, `--json`, and `--reset-ttl <profileId|all>`):

Verified native actions are counted separately from historical window switches.

---

## Quick Install (30 Seconds)

### Requirements

- **Google Antigravity** Desktop
- **Node.js ≥ 22.0.0** (uses built-in `fetch`, `WebSocket`, and `node:test`; **zero `node_modules`, zero build step**)

### Windows (PowerShell)

```powershell
# GitHub
git clone https://github.com/Fb-dtalker/antigravity-context-guard.git
# Or Gitee mirror (China)
# git clone https://gitee.com/fb-aiteam/antigravity-context-guard.git

cd antigravity-context-guard
pwsh -File .\install.ps1
```

### macOS / Linux (Bash)

```bash
# GitHub
git clone https://github.com/Fb-dtalker/antigravity-context-guard.git
# Or Gitee mirror (China)
# git clone https://gitee.com/fb-aiteam/antigravity-context-guard.git

cd antigravity-context-guard
chmod +x install.sh uninstall.sh
./install.sh
```

> The installer runs the full unit test suite (`node --test tests/*.test.mjs`) first, deploys to `~/.gemini/config/plugins/context-guard`, and non-destructively initializes `~/.gemini/antigravity/plugin_data/context-guard/config.json`.  
> Enable **Context Guard** in Antigravity's Plugin Manager (or restart Antigravity) to see the HUD above the chat composer.

### Uninstall

```powershell
# Windows (keeps config & telemetry by default; add -PurgeData to remove everything)
pwsh -File .\uninstall.ps1
```

```bash
# macOS / Linux (keeps config & telemetry by default; add --purge-data to remove everything)
./uninstall.sh
```

---

## Configuration & Commands

Persistent config: `~/.gemini/antigravity/plugin_data/context-guard/config.json` (schema `v10`, auto-migrates on upgrades while preserving calibrated TTLs). Migration resets the three transport settings below to false. The HUD only changes keepAliveUnder40.

| Section | Key Parameters | Defaults | Purpose |
| :--- | :--- | :--- | :--- |
| `idleAutoCompact` | `heavyRatio` / `heavyIdleSec` | `0.70` / `300s` (5m) | Heavy context idle auto bare `/compact` |
| `idleAutoCompact` | `moderateRatio` / `moderateIdleSec` | `0.40` / `600s` (10m) | Moderate context idle auto bare `/compact` |
| `backgroundKeeper` | `keepAliveUnder40` | `false` | Maps to **`AUTOB ON`** in the HUD; toggles zero-switch inactive-session keep-alive |
| `idleAutoCompact` | `backgroundDetourEnabled` | `false` | Legacy window switching disabled |
| `backgroundKeeper` | `useAgentApiKeepAlive` | `false` | No CLI fallback |
| `backgroundKeeper` | `rescueHeavyWithOnePing` | `false` | Strictly disables keep-alive pings on `≥40%` sessions |
| `highWaterGuard` | `contextRatioThreshold` / `minContextTokens` | `0.75` / `350000` | 0-token high-watermark reminder during active work |
| `hud` | `maxKeepWarmPings` / `compactInstruction` | `2` / `""` | Max `<40%` keep-alives; empty = bare stop-after-compact |
| `softTokenBudget` | `turnNetTokenBudget` | `400000` | Per-turn net new token soft budget |
| `hardCircuitBreaker` | `maxTurnNetTokens` / `maxInvocationsPerTurn` | `1000000` / `60` | Hard circuit breaker against runaway tool loops |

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
