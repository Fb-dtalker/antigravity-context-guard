# Antigravity Context Guard (`context-guard`)

[简体中文](README.md) | English

**v2.6.0** · **Zero Dependencies (Node.js ≥ 22)** · **100% Local Loopback** · **MIT License**

> **Unattended context-cache & token-budget guard plugin for Google Antigravity.**  
> Stop babysitting context meters or switching tabs to manually run `/compact`. Whenever you step away, **heavy sessions compact automatically while the prompt cache is still hot, light sessions stay warm silently, and background sessions are guarded automatically too.**

![Antigravity Context Guard Live HUD](docs/assets/hud-hero.png)

*(Note: The live HUD screenshots show the plugin's native Chinese UI; all policy thresholds, telemetry, and CLI workflows operate identically across locales.)*

---

## 1. Why You Need It: The Hidden "Cold Refill" Tax

During long coding sessions, your biggest token drain usually isn't typing more prompts—it's **expired prompt cache cold refills**:

- Modern LLM backends cache long conversation prefixes in KV memory: a **warm cache hit** typically costs **~1/10th** of normal input compute.
- However, server-side caches expire after a short idle window (empirically **~5 to 26 minutes**, depending on model). Step away for coffee, a meeting, or another conversation at **300k context**, and your cache quietly evicts.
- Send one follow-up 20 minutes later, and the backend must perform a **100% full-price cold refill of all 300k tokens**—and keep carrying 300k on every turn afterward.

![How Context Guard saves up to 90% cold refill tokens](docs/assets/token-savings-principle-en.svg)

| Scenario: 300k-token session, idle for 20 min before resuming | Without Plugin (Unattended Expiry) | With Context Guard (Hot Auto-Compact) |
| :--- | :--- | :--- |
| **At 10 min idle** | Nothing happens; cache quietly crosses expiry cliff | Runs bare `/compact` while cache is **95%–99% hot** (stops immediately, zero extra reply), shrinking context to **~30k** |
| **At 20 min (you return)** | **300k full cold refill (100% recompute)** | Even if expired, reloads only **~30k (saves ~90% in one shot)** |
| **Subsequent turns** | Keeps hauling 300k+ toward the 512k ceiling | Runs light from ~30k with faster turns and higher hit stability |

> **Why `40%` (~205k / 512k) is the hard boundary:**  
> - **`< 40%` Light Context**: Never over-compacts; preserves exact verbatim code details and performs at most 2 low-cost keep-alive pings before expiry.  
> - **`≥ 40%` Medium / Heavy Context**: **Never sends keep-alive pings** (`rescueHeavyWithOnePing: false`). Instead, it compacts hot down to ~30k after brief idle, eliminating massive cold refills permanently.

---

## 2. What It Replaces

| Manual Workaround / Legacy Setup (Replaced) | Handled Automatically by Context Guard |
| :--- | :--- |
| Watching the context bar and forgetting to run `/compact` | **3-tier unattended auto-compact**: idle 5m (`≥70%`) / 10m (`40–70%`) hot bare `/compact` |
| Juggling 4–5 parallel tabs and letting background tabs go cold | **1-second background sidebar detour**: compacts heavy idle tabs after 60s global idle, then jumps right back |
| Cron keep-alive scripts that keep bloating 300k sessions or poison the active model | **Strict 40% rule + `--model` lock + Orchestrator UI detour fallback**, preventing model mismatch cold refills |
| Guessing cache TTLs or suffering false alarms after editing rules/plugins | **Per-model TTL profiles + adaptive early-eviction calibration + `~/.gemini/config` `mtime` shield** |
| Running a heavy external LLM reverse proxy just for cache control | **Zero proxy, zero `node_modules` (Node.js ≥ 22 native)** embedded directly above Antigravity's composer |
| Runaway agent tool loops or reading 500KB lockfiles blowing up context | **400k soft budget + 1M / 60-step hard circuit breaker + `PreToolUse` bloat rewriting** |

---

## 3. Architecture & 100% Local Zero-Proxy Loop

Context Guard never proxies your LLM API requests or transmits anything off your machine. It runs entirely as a native Antigravity plugin (Local Sidecar + Lifecycle Hooks), reading local transcripts and native DOM state over loopback:

![3-Tier Unattended Policy Engine and Local Zero-Proxy Architecture](docs/assets/three-tier-architecture-en.svg)

### 3-Tier Unattended Idle Policy ([lib/domain/policy.mjs](lib/domain/policy.mjs))

| Context Fill (`/ 512k`) | Standard Cache Models (Gemini Neon / Carbon) | Short-TTL Models (Hydrogen / Claude) | Automated Action (Zero Intervention) |
| :--- | :--- | :--- | :--- |
| **≥ 70% (~358k+)** | **Idle 5 min** | Idle 2m30s | **Hot bare `/compact`** (stops cleanly after checkpoint → ~30k) |
| **40% – 70% (~205k – 358k)** | **Idle 10 min** | Idle 3m30s | **Hot bare `/compact`** at 95%+ cache hit rate |
| **< 40% (30k – 205k)** | Near expiry (default 20m) | Near 3m30s | **Preserves verbatim context**; silent keep-alive up to 2x |

### Key Safety Guardrails

1. **Never Fights the User**: Shows a **5-second cancellable banner** before firing; skips if the composer has unsent text, is streaming, or has a pending interaction takeover card; filters synthetic DOM events (`isTrusted`) so only genuine keyboard/mouse activity interrupts background detours, with bounded retry cooldowns (60s after user interrupt, 5m after structural skip).
2. **Auto-Promotes Queued `/compact` & Keep-Alive During Long Background Tasks**: When a session is waiting on a long background render/build task, Antigravity queues newly sent commands in `Queued Messages` until the background task finishes, causing hot cache expiry. Context Guard snapshots pre-existing queued rows before submitting and automatically clicks `Send Now (→)` exclusively on its own newly queued row while `!isSessionStreaming()`—executing immediately on hot cache **without interrupting the running background task or touching user-queued messages**, with duplicate-queue and takeover guards.
3. **Same-Prefix Native UI Background Keep-Alive & Clean Interrupt Rollback**: Background `< 40%` keep-alives disable `agentapi` injection by default (`useAgentApiKeepAlive: false`, eliminating CLI-vs-UI prefix-hash mismatches that cause 0% cold refills) and route exclusively through the **1-second native UI sidebar detour**, preserving the exact UI prefix and model selector (including Orchestrator sub-models). If user activity interrupts a detour mid-typing, any partial command text is cleanly cleared before switching back.
4. **Customization `mtime` Shield + Debounced Adaptive TTL**: Scans `~/.gemini/config` rules/plugins `mtime` so rule edits never tighten TTL. Requires ≥2 early-eviction confirmations within 24h before shrinking, unlocks keep-alive warm hits to relax shrunk profiles back to default without deadlock, and surfaces notices purely via the non-blocking HUD toast instead of cluttering chat history.
5. **Net-Increment Budgets & `PreToolUse` Bloat Protection**: Excludes cache reads and unavoidable turn-0 cold refills to track true net work spend (`400k` soft nudge / `1M` & `60`-step hard circuit breaker). Automatically rewrites `>200KB` file/lockfile reads to `-Tail 120`, caps bare `git log -p` to `-n 10`, and blocks unbounded recursive directory dumps.

---

## 4. HUD & Interactive UI Showcase

### Four Operating States at a Glance

![Four HUD Operating States](docs/assets/hud-states.png)

- **Quiet Hover Discipline**: Hovering the `CTX` progress bar or hit rate never spams popups; **only hovering the expiry countdown** opens the Top-Layer `popover="hint"` glassmorphic status card (auto-adapts to dark/light themes, dismisses on `Esc`).
- **Instant Post-Compact Refresh**: Detects `CHECKPOINT` transcript events to immediately refresh `CTX ~xx%` and reset idle timers.

### Always-Visible 7-Day Savings Pill & One-Click TTL Reset Panel

![7-Day Savings Report and Adaptive TTL Calibration Panel](docs/assets/hud-stats-panel.png)

- The right-hand **`📊 省 xx`** pill constantly surfaces estimated cold-refill tokens saved over the past 7 days.
- Clicking it (or the countdown) opens the 7-day hit-rate summary, current-turn net spend, and per-model TTL list with one-click reset back to default profiles.

### Background Multi-Session Guard & Focused `/compact ▾` Menu

![Background Multi-Session Guard List and Focused Compact Menu](docs/assets/hud-menus.png)

- **Left — Background Guard List**: Tracks fill ratio and countdown across all active tabs, dispatching 1-second sidebar detours only to windows where the target conversation is visible; click any row to jump straight there, or click the inline stop-keepalive button on `<40%` rows (synchronized with the clickable `<40%` keep-alive pill in the foreground HUD — skips remaining pings for the current idle cycle and auto-resumes on the next new message without affecting `≥40%` auto-compact).
- **Right — Focused `/compact` Menu**: Left-click `/compact` for instant bare compaction (stops immediately); right-click or click `▾` to pick task-focused, architecture-focused, or custom retention templates.

### CLI 7-Day / All-Time Savings Report

Run `node ~/.gemini/config/plugins/context-guard/scripts/report.mjs` anytime for a local quantitative breakdown (supports `--all`, `--days 30`, `--json`, and `--reset-ttl <profileId|all>`):

```text
=== Context Guard 缓存与省钱战报 (最近 7 天) ===
统计轮次: 42 轮 | 综合缓存命中率: 96.4%
累计缓存读: 18.42M | 增量工作消耗: 1.94M | 冷重灌: 210k

--- 自动与手动守护动作 ---
自动压缩: 6 次 (前台 4 / 后台闪切 2) | 手动/聚焦压缩: 2 次 (其中聚焦 1) | 取消: 1
轻保活: 5 次 (前台 2 / 后台API 2 / 后台闪切 1 / 抢救 0) | 绕道跳过/失败: 0/0
保守估算省下冷重灌: 1.26M tokens | 保活护航上下文: 640k tokens
```

---

## 5. Quick Install (30 Seconds)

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

## 6. Configuration & Commands

Persistent config: `~/.gemini/antigravity/plugin_data/context-guard/config.json` (schema `v9`, auto-migrates on upgrades while preserving calibrated TTLs).

| Section | Key Parameters | Defaults | Purpose |
| :--- | :--- | :--- | :--- |
| `idleAutoCompact` | `heavyRatio` / `heavyIdleSec` | `0.70` / `300s` (5m) | Heavy context idle auto bare `/compact` |
| `idleAutoCompact` | `moderateRatio` / `moderateIdleSec` | `0.40` / `600s` (10m) | Moderate context idle auto bare `/compact` |
| `idleAutoCompact` | `globalIdleBeforeDetourSec` / `detourFailureCooldownSec` | `60s` / `300s` | Background 1s detour idle gate & retry cooldown |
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

## 7. Privacy & Security

- **100% Local Loopback, Zero External Telemetry**: Communicates solely with Antigravity's local language service and DevTools port on `127.0.0.1`. No prompts, transcripts, or metrics ever leave your machine.
- **No Secrets Stored**: `config.json`, `ttl-calibration.json`, and `telemetry.jsonl` record only model names, timestamps, and numeric token/cache statistics.

---

## License

[MIT License](LICENSE)
