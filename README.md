# Antigravity Context Guard (`context-guard`)

简体中文 | [English](README_EN.md)

**v2.9.1** · **Zero Dependencies (Node.js ≥ 22)** · **中英双语 HUD** · **本地回环 · 无外部遥测** · **MIT License**

**Antigravity 无人值守上下文缓存守卫**：在输入框上方常驻轻量 HUD，实时显示上下文水位、缓存失效倒计时与本会话近 5 回合纯输入命中率，支持按会话独立的 `AUTO ON / AUTOB ON / AUTO OFF` 三档自动压缩与零切屏后台原生保活，并附带实测省量战报与自适应 TTL 校准。

![Context Guard HUD](docs/assets/hud-hero.png)

## 快速安装

需要 **Google Antigravity 桌面端**与 **Node.js ≥ 22**。直接把下面这段 Prompt 发给 Antigravity 即可自动克隆、跑单测并完成安装：

```text
帮我安装 Context Guard 插件：克隆 https://github.com/Fb-dtalker/antigravity-context-guard.git（国内可用 https://gitee.com/fb-aiteam/antigravity-context-guard.git），按当前系统运行仓库中的 install.ps1（Windows）或 ./install.sh（macOS/Linux），确认单元测试通过并安装完成后告诉我怎么启用。
```

> 安装完成后，在 Antigravity 插件管理器中启用 **Context Guard**（或重启客户端）即可在输入框上方看到 HUD。如需卸载，直接让 Antigravity 运行仓库里的 `uninstall.ps1` / `./uninstall.sh`（默认保留配置与统计数据）。

---

## 核心策略与工作机制

**按会话独立三档守护 + 新会话自动继承上次选择。** 直接点击 HUD 最右侧按钮即可为**当前会话**循环切换：**`AUTO ON`（默认，仅前台保活 + 前后台压缩）→ `AUTOB ON`（同步开启本会话的非激活后台零切屏保活）→ `AUTO OFF`（暂停当前会话自动守护）**。
- **新会话继承**：新开对话自动继承你上一次点击选择的状态类型并固定到该会话（新建空白页也可直接预设）。
- **已设会话隔离**：已在某个会话中固定或改过的状态，后续在其他会话切换按钮不会覆盖或干扰它；本轮「停保活」胶囊依然独立生效。

后台压缩独立运行。开启 AUTO 且满足模型、空闲时间与水位要求时，插件通过宿主原生回环 HTTP 发送结构化 `/compact`，不会点击侧边栏或切换窗口。保活和压缩都可能产生模型用量。

| 水位 | Gemini Neon / Carbon 默认空闲时间 | 短缓存模型默认时间 | 自动操作 |
|---|---|---|---|
| ≥70% | 5 分钟 | 2 分 30 秒 | 压缩，核对检查点和空闲终态 |
| 40% 至不足 70% | 10 分钟 | 3 分 30 秒 | 压缩，不发保活消息 |
| <40% 且至少 30k | 临近失效时 | 依模型策略 | 每轮最多保活两次，非激活会话需另行开启 |

### 原生通道如何确认结果

- 只连接回环地址，沿用宿主鉴权，拒绝重定向。从目标自身最新桌面执行读取配置、模型与代理规格。准备完成后复查会话、窗口、AUTO 和末步，无法确认时跳过。
- 发送前持久记录本轮操作和新消息 ID。超时只按 ID 对账，结果未知时停止。不会改用 `agentapi` 或自动切窗补发。
- 保活命中为零、模型漂移或结果无法核实时，暂停对应宿主版本和配置的保活通道。异常样本不参与自适应 TTL 校准。压缩动态查找系统命令，只接受完成且带摘要的检查点。
- HUD 将压缩调用的缓存读与普通生成分开记录。压后占用是估算值，下次正常生成后按实际输入刷新。后台原生压缩只统计已核验次数，不按固定压后大小折算节省量。

一次工具输出占主导的独立桌面实测中，压前与压后普通轮的总输入（未缓存输入 + 缓存读）由 117,159 降至 26,039，减少 77.77%。续聊首轮缓存读为零。另一份以长用户输入为主的样本只减少 0.21%。实际变化取决于历史内容，不能据此推算账单。

### 其他护栏

1. **规则/插件变更指纹免疫 + 防抖实测 TTL 自适应**：自动扫描 `~/.gemini/config` 下规则与插件 `mtime`，规则修改导致的缓存失效自动归类为「前缀变更」而绝不误缩；真实早冷失需 24h 内 ≥2 次确认才收缩（防止单节点偶发驱逐误杀），且修复了保活触发线阻挡放宽恢复的死锁；提醒默认仅走 HUD 18s 非阻断气泡，不污染聊天流。
2. **零打扰运行**：仅挂载静默 `Stop` 钩子做遥测与自适应 TTL 校准，不拦截工具调用、不向模型注入提示词。

---

## 界面与交互效果一览

### 1. 四种典型状态条 & 右侧 `AUTO` 三档一键开关

![四种典型运行状态一览](docs/assets/hud-states.png)

| 按钮档位 | 外观 | 实际行为（点击最右侧按钮按会话循环切换） |
| :--- | :--- | :--- |
| **`AUTO ON`** *(默认)* | 绿色 | 本会话自动守护开启：前台 `<40%` 保活 + 前后台 `≥40% / ≥70%` 零切屏自动压缩；**切到后台后不保活** |
| **`AUTOB ON`** | 亮蓝高亮 | 在 `AUTO ON` 基础上**同时开启本会话切到后台后的零切屏原生保活**（仅对设为 `AUTOB ON` 的会话生效，不误改其他历史会话） |
| **`AUTO OFF`** | 灰暗 | 暂停本会话全部自动守护（不影响其他已设会话） |

- **新会话继承 & 会话间隔离**：每次点击都会记录为「新会话默认档位」；新开的会话会自动继承该档位并立刻绑定到自身 ID，此后在别的会话再做切换，不会覆盖已经绑定的会话。
- **精准悬停不打扰**：划过 `CTX` 进度条与命中率绝不乱弹浮层；**悬停在倒计时或 `AUTO` 按钮上**弹出深空磨砂玻璃状态卡（基于原生 Top-Layer `popover="hint"`，自适应深浅主题，按 `Esc` 随时收起）。左侧倒计时仅作悬停提示，不重复弹出战报面板。
- **压后估算**：下一次正常生成后，HUD 按实测输入刷新占用。

### 2. 近 7 天全会话额度与实省战报（单一入口）& 中英双语 / TTL 校准

![近 7 天缓存战报与校准管理面板](docs/assets/hud-stats-panel.png)

- **左侧 HUD 与悬停卡专注当前会话**：显示本会话水位、失效倒计时与**近 5 回合纯输入缓存命中率**（直接基于本地 `transcript.jsonl` 中官方返回的 `cache_read_tokens` 与 `input_tokens` 按 `Σcache_read / Σ(cache_read + input_tokens)` 计算，不含 `output_tokens`；按用户提问切分回合，单回合多步合并、`<4096` 步过滤、`/compact` 后自动清窗重算）。
- **右侧 `📊 实省 xx` 面板专注近 7 天全部会话用量与省量**：点开可直观查看**近 7 天全部会话汇总**（会话总数、总轮数、总输入、**缓存命中 / 新增输入 / 失效重算**、以及**各模型近 7 天用量**），不与左侧单会话指标重复。
- **透明实测省量口径**（拒绝固定常量虚算）：
  - **压缩生效**：只在压缩后**实际继续聊了下一轮**时，按「压前上下文 − 压后下轮实测上下文」计入「实测已省」；压完还没续聊记为「待下轮」，不计省量。
  - **保活生效**：只在保活后**实际回归且热命中**时，按「受保护上下文（以回归热读为上限）− 保活净支出」计入「实测已省」；未回归或冷失效不计省量。
- **中英双语 & TTL 一键复位**：面板右上角支持一键切换 **`EN / 中`**（默认按客户端语言自动识别），下方支持将异常收紧的模型 TTL 一键 **`恢复默认`**。

### 3. 多会话后台守护列表 & 聚焦 `/compact ▾` 模板菜单

![多会话后台守护与聚焦压缩菜单](docs/assets/hud-menus.png)

- 后台列表显示原生操作状态。点击会话行可主动打开会话，也可单独停止本轮保活。
- **右图 · 聚焦压缩菜单**：`/compact` 支持**左键一键裸压（压完即停）**，**右键或点 `▾`** 展开「任务聚焦」「架构聚焦」与自定义保留要点输入。

### 4. 命令行 7 天 / 全量量化战报

随时在终端运行 `node ~/.gemini/config/plugins/context-guard/scripts/report.mjs`，查看本地用量、估算和校准记录。

已核验的原生操作与历史闪切记录分开计数。

---

## 常用命令与配置速查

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

### 持久化配置参数与数据目录说明

主配置文件路径：`~/.gemini/antigravity/plugin_data/context-guard/config.json`（schema `v14`，升级自动迁移并保留已校准 TTL；可通过环境变量 `CONTEXT_GUARD_DATA_DIR` 自定义目录；修改保存后守护进程按轮询自动读取生效）。

| 配置节 | 关键参数 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| 顶层 | `enabled` | `true` | 插件总开关；设为 `false` 时停止 HUD/后台守护与 `Stop` 遥测 |
| `idleAutoCompact` | `enabled` | `true` | 空闲自动 `/compact` 总开关 |
| `idleAutoCompact` | `moderateRatio` / `heavyRatio` | `0.40` / `0.70` | 中/重上下文触发水位（占模型上限比例） |
| `idleAutoCompact` | `moderateIdleSec` / `heavyIdleSec` | `600` / `300` | 默认中/重上下文空闲触发时间（秒；单模型 `modelProfiles` 可独立覆盖） |
| `hud` | `enabled` / `language` / `pollIntervalMs` | `true` / `"auto"` / `2000` | HUD 注入开关、界面语言（`"auto"` 自动跟随客户端，或强制 `"zh"` / `"en"`）与轮询间隔（毫秒） |
| `hud` | `defaultContextCapTokens` | `512000` | 未匹配模型 profile 时的默认上下文容量上限 |
| `hud` | `autoCompactContextRatio` | `0.40` | HUD 进度条橙色警戒刻度与保活/压缩分界线 |
| `hud` | `minKeepWarmTokens` / `maxKeepWarmPings` | `30000` / `2` | `<40%` 轻上下文触发保活的最小体积与单轮最多保活次数 |
| `hud` | `keepWarmPrompt` | `"[cache-keepalive] 仅回复 ok，不要调用任何工具。"` | 保活发送文本（需保留 `[cache-keepalive]` 前缀供日志识别） |
| `hud` | `compactInstruction` | `""` | 自动压缩与左键 `/compact` 的附加指令；**留空 = 裸压完即停** |
| `hud` | `autoCompactGraceSeconds` / `userTypingCooldownSeconds` | `10` / `30` | 前台自动动作可取消宽限期（秒）与输入后防打扰冷却（秒） |
| `hud` | `focusCompactPresets` | 3 组内置预设 | `/compact ▾` 下拉菜单模板数组（每项 `{ id, label, instruction }`） |
| `backgroundKeeper` | `enabled` / `scanIntervalMs` / `maxRecentMinutes` | `true` / `10000` / `90` | 后台原生守卫开关、扫描间隔（毫秒）与仅扫描最近 N 分钟活跃会话 |
| `backgroundKeeper` | `keepAliveUnder40` | `false` | 非激活会话 `<40%` 保活的**全局兜底开关**（默认关闭；推荐直接在 HUD 按会话切 **`AUTOB ON`**） |
| `backgroundKeeper` | `maxActionsPerCycle` | `1` | 单次扫描周期最多执行的后台原生操作数 |
| `adaptiveTtl` | `enabled` / `autoUpdateConfig` | `true` / `true` | 实测早失自适应校准开关与是否自动回写 `config.json` |
| `adaptiveTtl` | `minGapSec` / `minContextTokens` / `earlyMissMaxHitRate` | `60` / `30000` / `0.15` | 参与早失观测的最小间隔（秒）、最小上下文与冷失效命中率上限 |
| `adaptiveTtl` | `safetyFactor` / `minEvictionsToShrink` / `relaxAfterWarmHits` | `0.92` / `2` / `3` | 收缩安全系数、24h 内确认早失次数防抖阈值与连续热命中放宽次数 |
| `modelProfiles` | `id` / `match` / `expirySec` / `actionAtSec` / `warnAtSec` / `compactIdle*Sec` | 内置 4 组 + `fallbackProfile` | 按正则匹配模型独立设置 TTL、保活线与压线（内置 `gemini-neon` 26m、`gemini-carbon` 30m、`gemini-hydrogen` 6m、`claude` 5m） |

**数据目录同级文件说明**（`~/.gemini/antigravity/plugin_data/context-guard/`）：
- `auto-prefs.json` / `bg-keepalive-prefs.json` / `auto-mode-default.json`：按会话的 `AUTO ON / AUTOB ON / AUTO OFF` 档位与新会话默认继承。
- `keepalive-skips.json`：各会话当前空闲周期手动「停保活」记录（发新消息自动恢复）。
- `calibration.json` / `telemetry.jsonl` / `hud-daemon.log`：实测 TTL 校准记录、本地遥测明细与守护进程日志。
- 旧兼容字段（`idleAutoCompact.backgroundDetourEnabled`、`backgroundKeeper.useAgentApiKeepAlive`、`backgroundKeeper.rescueHeavyWithOnePing`）均已停用并保持 `false`。

> **可选进阶 · 降前缀提速**：如果你装了较多不常用的重型 MCP/技能插件，可将其保持休眠以显著压缩每轮固定系统前缀，再参考 [examples/dormant-plugins.example.md](examples/dormant-plugins.example.md) 在 `rules/AGENTS.md` 中添加「按需唤醒索引」。

---

## 模块架构与隐私安全声明

### 六层单向依赖零依赖架构
依赖方向为 `core → domain → infra → app → sidecars/scripts`。原生通道集中在 `lib/infra/native-*.mjs`。
架构测试限制每个源码 JS 模块最多 260 行，HUD CSS 最多 280 行。

### 隐私与安全声明
插件仅使用本机回环接口，无外部统计服务。模型请求仍由宿主按所选服务商处理。
本机记录设置、会话与操作标识、模型、时间、用量及熔断指纹。原生去重记录不保存提示词或鉴权令牌。

---

## 许可证

[MIT License](LICENSE)
