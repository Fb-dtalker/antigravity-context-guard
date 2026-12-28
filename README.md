# Antigravity Context Guard (`context-guard`)

简体中文 | [English](README_EN.md)

**v2.6.0** · **Zero Dependencies (Node.js ≥ 22)** · **100% 本地回环 · 零外网** · **MIT License**

> **Google Antigravity 无人值守上下文缓存与 Token 预算守卫插件。**  
> 你不用盯着上下文进度条，也不用记得切来切去手动 `/compact`——只要你离开一会儿，**重上下文自动趁热压轻，轻上下文自动静默保活，切走的后台会话同样自动守护。**

![Antigravity Context Guard HUD 实装效果](docs/assets/hud-hero.png)

---

## 一、为什么需要它？先算一笔真实 Token 账

用大模型做长任务开发时，最隐蔽、最肉疼的 Token 账单往往不是你问得多，而是**「缓存过期冷重灌（Cold Refill）」**：

- 大多数模型服务端都对长前缀提供 **Prompt / KV Cache**：缓存热命中时，重读几十万上下文只需要约 **1/10 量级**的极低成本。
- 但服务端缓存存在有限的存活窗口（不同模型实测约 **5 ~ 26 分钟**）。只要你聊到 **300k** 上下文后去倒杯水、开个短会，或者切到另一个会话干活，缓存就会悄悄过期变冷。
- 20 分钟后你回来随便补问一句，**整段 300k 上下文会瞬间触发 100% 全价冷重灌**，而且后面每一轮依然背着 300k 继续滚雪球。

![省 Token 核心原理对比图](docs/assets/token-savings-principle.svg)

| 典型场景：300k 上下文会话，离开 20 分钟后再回来续聊 | ❌ 不用插件（放任过期） | ✅ 装上 Context Guard（趁热裸压） |
| :--- | :--- | :--- |
| **离开第 10 分钟** | 什么都不发生，静待服务端缓存跨过失效线 | 趁缓存 **95%~99% 热命中**自动发送裸 `/compact`（压完即停，零多余回复），瞬间压回 **~30k** |
| **第 20 分钟回来发消息** | 触发 **300k 全量冷重灌（100% 重算）** | 就算已过缓存窗，冷启也仅需重灌 **~30k（单次直省 ~90%）** |
| **后续每轮对话基线** | 继续扛着 300k+ 越滚越重，易撞 512k 强压 | 从 ~30k 轻装继续，推理更快、缓存命中更稳 |

> **为什么把 `40%`（~205k / 512k）划为不可逾越的黄金分界线？**  
> - **`< 40%` 轻上下文**：绝不过早压缩，保住完整逐字代码与讨论细节；仅在临近缓存失效线前以极低热缓存读开销静默保活（最多 2 次）。  
> - **`≥ 40%` 中重上下文**：**绝不硬续命把重上下文越养越肥**，离开几分钟立刻趁热裸压回 ~30k，彻底掐断大额冷重灌。

---

## 二、它能替代什么？

如果你以前靠肉眼盯条、手动清理或自己折腾脚本来省额度，Context Guard 可以直接把下面这些繁琐工作全部接管：

| 以前怎么硬扛（被替代的方案） | 装上 Context Guard 之后 |
| :--- | :--- |
| 肉眼盯着上下文进度条，忙起来总忘了点 `/compact` | **三档无人值守自动压**：`≥70%` 闲 5m、`40~70%` 闲 10m 自动趁热裸压，压完即停 |
| 同时开 4~5 个会话并行开发，切走后重会话全部放冷 | **多会话后台 1 秒闪切压缩**：你离开 ≥60 秒时自动闪切过去压完再切回，零打断 |
| 自己写外部定时脚本发消息保活，结果 300k 重会话被反复续命、还误切到默认模型烧冷重灌 | **严守 40% 红线 + `--model` 强锁 + Orchestrator UI 兜底**，杜绝重会话保活与模型污染 |
| 靠体感盲猜「模型几分钟过期」，或者改完 Rules 导致缓存失效被误判 | **多模型分档 TTL + 实测自适应校准 + 规则/插件 `mtime` 变更免疫** |
| 自己搭建重型本地 LLM 反向代理网关做缓存优化 | **零代理、零第三方依赖（Node.js ≥ 22）**，直接原生嵌入 Antigravity 输入框 |
| Agent 工具死循环或一次性读 500KB 锁文件瞬间撑爆上下文 | **400k 净增软预算 + 1M/60 步硬熔断空气开关 + `PreToolUse` 自动截尾** |

---

## 三、工作原理与 100% 本地零代理架构

Context Guard 不劫持你的模型 API，也不需要任何云端账号。它通过 Antigravity 原生插件机制（Local Sidecar + Lifecycle Hooks）读取本地会话日志与界面状态，在 100% 本地回环中完成感知、决策与执行：

![三档无人值守决策流与本地闭环架构](docs/assets/three-tier-architecture.svg)

### 三档空闲自动策略（[lib/domain/policy.mjs](lib/domain/policy.mjs) 统一引擎）

| 上下文水位（/ 512k） | 常规长缓存模型（Gemini Neon / Carbon） | 短缓存模型（Hydrogen / Claude） | 自动执行动作（零人工干预） |
| :--- | :--- | :--- | :--- |
| **≥ 70%（~358k+）** | **空闲 5 分钟** | 空闲 2m30s | **自动趁热裸 `/compact`**（压完即停，直接瘦身至 ~30k） |
| **40% ~ 70%（~205k ~ 358k）** | **空闲 10 分钟** | 空闲 3m30s | **自动趁热裸 `/compact`**，吃满 95%+ 热命中完成压缩 |
| **< 40%（30k ~ 205k）** | 临近失效线（默认 20m） | 临近 3m30s | **不乱压缩**，自动静默保活最多 2 次，留住完整细节 |

### 五项关键防呆与防误杀机制

1. **只响应真实人工操作，绝不抢方向盘**：所有自动动作触发前都先出 **5 秒可取消倒计时条**；输入框有草稿、正在生成或存在交互确认弹窗时自动跳过；严格过滤 `isTrusted` 合成事件，后台闪切期间只要你动一下键盘/鼠标立即回切避让，失败后进入冷却（用户打断 60s / 其他 5m）自动重试而非永久拉黑。
2. **等待长后台任务时自动跳过排队趁热执行**：当会话正在等待耗时渲染/编译等后台任务完成而空闲进入冷却期，Antigravity 会把直接发送的 `/compact` 或保活指令放入 `Queued Messages` 等待后台结束导致缓存过期。Context Guard 在发送前记录已有排队行快照，仅识别本插件刚发出的行并在非流式状态下自动点击 `Send Now (→)` 趁热立即执行——**既不中断后台任务，也绝不误触用户自己排队的其他消息**，且具备防重复排队与交互弹窗避让护栏。
3. **全原生 UI 同前缀保活 + 中断草稿自动回滚**：`< 40%` 后台轻保活默认禁用易破坏桌面缓存前缀的 `agentapi` 注入（`useAgentApiKeepAlive: false`），统一走全局空闲 ≥60s 时的 **1 秒原生 UI 闪切保活**，完整复用桌面所选模型与前缀（原生兼容 Orchestrator 混跑模式）；闪切过程中若被用户操作打断，回切前自动清理刚写入的半截命令，绝不残留脏草稿。
4. **规则/插件变更指纹免疫 + 防抖实测 TTL 自适应**：自动扫描 `~/.gemini/config` 下规则与插件 `mtime`，规则修改导致的缓存失效自动归类为「前缀变更」而绝不误缩；真实早冷失需 24h 内 ≥2 次确认才收缩（防止单节点偶发驱逐误杀），且修复了保活触发线阻挡放宽恢复的死锁；提醒默认仅走 HUD 18s 非阻断气泡，不污染聊天流。
5. **净增量软硬预算 + 脏输出自动拦截**：自动剔除缓存读与首步冷重灌，只盯住本轮真实新增工作消耗（400k 软收敛 / 1M 或 60 步硬熔断防死循环）；`PreToolUse` 自动把 `>200KB` 大文件/锁文件 `Get-Content` 改写为 `-Tail 120`、给裸 `git log -p` 补 `-n 10`、拦截无界 `dir /s` / `tree /f`。

---

## 四、界面与交互效果一览

### 1. 四种典型状态条：文案直白清晰，一眼看懂下一步会发生什么

![四种典型运行状态一览](docs/assets/hud-states.png)

- **精准悬停不打扰**：划过 `CTX` 进度条与命中率绝不乱弹浮层；**仅悬停在倒计时上**才弹出深空磨砂玻璃状态卡（基于原生 Top-Layer `popover="hint"`，自适应深浅主题，按 `Esc` 随时收起）。
- **压缩完秒级刷新**：监听 `CHECKPOINT` 事件，`/compact` 落盘瞬间自动更新 `CTX ~xx%` 并重置空闲计时。

### 2. 常驻 7 天省钱战报 & 各模型实测 TTL 一键校准管理

![近 7 天缓存战报与校准管理面板](docs/assets/hud-stats-panel.png)

- HUD 右侧常驻 **`📊 省 xx`** 按钮，一眼看到近 7 天估算省下的冷重灌量。
- 点击按钮（或点击倒计时）展开完整战报与各模型实测失效时间线，若某模型偶发异常收紧，直接点 **`恢复默认`** 一键复位。

### 3. 多会话后台守护列表 & 聚焦 `/compact ▾` 模板菜单

![多会话后台守护与聚焦压缩菜单](docs/assets/hud-menus.png)

- **左图 · 后台守护列表**：切走的会话在后台继续实时追踪水位与倒计时，全局空闲 ≥60s 自动排队 1 秒闪切压缩；点击任意行可一键直达该会话（多窗口自动校验侧边栏可见性），`<40%` 会话行右侧还支持一键 **`停保活`**（不跳窗当场停续费，且与前台 HUD 的 `保活 0/2` 胶囊同步；新发消息后自动恢复，不影响 `≥40%` 自动压缩）。
- **右图 · 聚焦压缩菜单**：`/compact` 支持**左键一键裸压（压完即停）**，**右键或点 `▾`** 展开「任务聚焦」「架构聚焦」与自定义保留要点输入。

### 4. 命令行 7 天 / 全量量化战报

随时在终端运行 `node ~/.gemini/config/plugins/context-guard/scripts/report.mjs`，本地量化核对省下的每一笔 Token：

```text
=== Context Guard 缓存与省钱战报 (最近 7 天) ===
统计轮次: 42 轮 | 综合缓存命中率: 96.4%
累计缓存读: 18.42M | 增量工作消耗: 1.94M | 冷重灌: 210k

--- 自动与手动守护动作 ---
自动压缩: 6 次 (前台 4 / 后台闪切 2) | 手动/聚焦压缩: 2 次 (其中聚焦 1) | 取消: 1
轻保活: 5 次 (前台 2 / 后台API 2 / 后台闪切 1 / 抢救 0) | 绕道跳过/失败: 0/0
保守估算省下冷重灌: 1.26M tokens | 保活护航上下文: 640k tokens
早冷失校准触发: 2 次 | 短间隔前缀变动过滤: 1 次

--- 各模型实测 TTL 档位 ---
• Gemini Neon (gemini-neon): 失效 15m [实测校准, 默认 26m] | 压缩线 5m/10m | 早失 4 次 | 最长热命中 14m02s
• Gemini Carbon (gemini-carbon): 失效 26m [默认档, 默认 26m] | 压缩线 5m/10m | 早失 0 次 | 最长热命中 21m18s
• Gemini Hydrogen (gemini-hydrogen): 失效 6m [默认档, 默认 6m] | 压缩线 2m30s/3m30s | 早失 0 次 | 最长热命中 5m10s
• Claude Sonnet / Opus (claude): 失效 5m [默认档, 默认 5m] | 压缩线 2m30s/3m30s | 早失 0 次 | 最长热命中 4m45s
```

---

## 五、30 秒快速安装

### 环境要求

- **Google Antigravity** 桌面端
- **Node.js ≥ 22.0.0**（使用原生 `fetch`、`WebSocket`、`node:test`，**零 `node_modules`、零构建步骤**）

### Windows (PowerShell)

```powershell
# GitHub
git clone https://github.com/Fb-dtalker/antigravity-context-guard.git
# 或 Gitee 国内镜像
# git clone https://gitee.com/fb-aiteam/antigravity-context-guard.git

cd antigravity-context-guard
pwsh -File .\install.ps1
```

### macOS / Linux (Bash)

```bash
# GitHub
git clone https://github.com/Fb-dtalker/antigravity-context-guard.git
# 或 Gitee 国内镜像
# git clone https://gitee.com/fb-aiteam/antigravity-context-guard.git

cd antigravity-context-guard
chmod +x install.sh uninstall.sh
./install.sh
```

> 安装脚本会先自动执行全套单元测试（`node --test tests/*.test.mjs`），全部通过后再部署至 `~/.gemini/config/plugins/context-guard`，并无损初始化持久化配置 `~/.gemini/antigravity/plugin_data/context-guard/config.json`。  
> 安装完成后，在 Antigravity 插件管理器中启用 **Context Guard**（或重启 Antigravity），即可在输入框上方看到 HUD。

### 卸载

```powershell
# Windows（默认保留配置与统计数据，加 -PurgeData 一并清理）
pwsh -File .\uninstall.ps1
```

```bash
# macOS / Linux（默认保留配置与统计数据，加 --purge-data 一并清理）
./uninstall.sh
```

---

## 六、常用命令与配置速查

### 命令行工具

```bash
# 查看近 7 天缓存与省钱战报
node ~/.gemini/config/plugins/context-guard/scripts/report.mjs

# 查看全量累计 / 30 天 JSON / 一键重置某模型（或全部）实测 TTL 校准
node ~/.gemini/config/plugins/context-guard/scripts/report.mjs --all
node ~/.gemini/config/plugins/context-guard/scripts/report.mjs --days 30 --json
node ~/.gemini/config/plugins/context-guard/scripts/report.mjs --reset-ttl gemini-neon
node ~/.gemini/config/plugins/context-guard/scripts/report.mjs --reset-ttl all

# 运行项目单元测试（含策略引擎、纯 ViewModel 状态机、单文件行数护栏）
npm test
```

### 持久化配置参数

配置文件路径：`~/.gemini/antigravity/plugin_data/context-guard/config.json`（schema `v9`，版本升级时自动无损迁移并完整保留已校准的实测 TTL）。

| 配置节 | 关键参数 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `idleAutoCompact` | `heavyRatio` / `heavyIdleSec` | `0.70` / `300s` (5m) | 重上下文空闲自动趁热裸 `/compact` |
| `idleAutoCompact` | `moderateRatio` / `moderateIdleSec` | `0.40` / `600s` (10m) | 中上下文空闲自动趁热裸 `/compact` |
| `idleAutoCompact` | `globalIdleBeforeDetourSec` / `detourFailureCooldownSec` | `60s` / `300s` | 后台 1s 闪切全局静默门槛与失败冷却 |
| `backgroundKeeper` | `rescueHeavyWithOnePing` | `false` | 严格关闭 `≥40%` 重会话保活（仅允许压轻） |
| `highWaterGuard` | `contextRatioThreshold` / `minContextTokens` | `0.75` / `350000` | 持续高频干活高水位 0-token 提醒 |
| `hud` | `maxKeepWarmPings` / `compactInstruction` | `2` / `""` | `<40%` 最多保活次数；留空 = 压完即停 |
| `softTokenBudget` | `turnNetTokenBudget` | `400000` | 单轮真实新增净消耗软预算（不含缓存读与冷重灌） |
| `hardCircuitBreaker` | `maxTurnNetTokens` / `maxInvocationsPerTurn` | `1000000` / `60` | 防止工具死循环的硬熔断空气开关 |

> **可选进阶 · 降前缀提速**：如果你装了较多不常用的重型 MCP/技能插件，可将其保持休眠以显著压缩每轮固定系统前缀，再参考 [examples/dormant-plugins.example.md](examples/dormant-plugins.example.md) 在 `rules/AGENTS.md` 中添加「按需唤醒索引」。

---

## 七、模块架构与隐私安全声明

### 六层单向依赖零依赖架构
- **后端分层**（`lib/`）：严格按单向依赖拆分为 `lib/core/`（纯格式化、原子文件/JSONL 存储、Hook CLI 公共入口）→ `lib/domain/`（纯策略引擎 `policy.mjs`、后台策略 `bg-policy.mjs`、Transcript 解析、命令守卫、TTL 数学与默认配置）→ `lib/infra/`（配置迁移、`agentapi` / `ConversationService` 适配、本地 brain 扫描、校准与 mtime 盾）→ `lib/app/`（自适应 TTL 编排、统计聚合与生命周期 Hook 入口）。
- **Sidecar 与前端 HUD**（`sidecars/hud-daemon/`）：服务端拆分为 `main.mjs`、`bundler.mjs`、`cdp.mjs`、`detour.mjs`、`snapshot.mjs`、`events.mjs`、`bg-runner.mjs`、`runtime.mjs` 8 个模块；浏览器端 `client/` 拆分为声明式 `dom.js`、纯状态与 ViewModel（`state.js` / `viewmodel.js`）、队列提权（`queue-promoter.js`）、输入与闪切（`composer.js`）、浮层与面板控制器等 13 个单职责 JS + `hud.css`，启动时内存拼装，单测内置 **`≤ 260` 行单文件上限与跨层单向依赖架构守卫**。

### 隐私与安全声明
- **100% 本地运行、零外网遥测**：插件仅通过本机回环接口与 Antigravity 本地语言服务及 DevTools 端口通信，绝不向任何外部服务器发送对话内容、日志或统计数据。
- **零密钥落盘**：配置与本地遥测文件（`config.json`、`ttl-calibration.json`、`telemetry.jsonl`）仅记录模型名、时间戳与纯数字 Token/缓存统计。

---

## 许可证

[MIT License](LICENSE)
