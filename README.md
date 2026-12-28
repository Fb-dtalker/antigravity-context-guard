# Antigravity Context Guard (`context-guard`)

简体中文 | [English](README_EN.md)

**v2.8.1** · **Zero Dependencies (Node.js ≥ 22)** · **本地回环 · 无外部遥测** · **MIT License**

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

![Context Guard HUD](docs/assets/hud-hero.png)

### 其他护栏

1. **规则/插件变更指纹免疫 + 防抖实测 TTL 自适应**：自动扫描 `~/.gemini/config` 下规则与插件 `mtime`，规则修改导致的缓存失效自动归类为「前缀变更」而绝不误缩；真实早冷失需 24h 内 ≥2 次确认才收缩（防止单节点偶发驱逐误杀），且修复了保活触发线阻挡放宽恢复的死锁；提醒默认仅走 HUD 18s 非阻断气泡，不污染聊天流。
2. **净增量软硬预算 + 脏输出自动拦截**：自动剔除缓存读与首步冷重灌，只盯住本轮真实新增工作消耗（400k 软收敛 / 1M 或 60 步硬熔断防死循环）；`PreToolUse` 自动把 `>200KB` 大文件/锁文件 `Get-Content` 改写为 `-Tail 120`、给裸 `git log -p` 补 `-n 10`、拦截无界 `dir /s` / `tree /f`。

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

### 2. 常驻 7 天实测战报（单一入口）& 各模型实测 TTL 一键校准管理

![近 7 天缓存战报与校准管理面板](docs/assets/hud-stats-panel.png)

- HUD 右侧 **`📊 实省 xx`**（尚无已兑现数据时显示 `📊 命中 xx%` 或 `📊 战报`）是展开 7 天统计面板的**唯一入口**。
- **透明实测统计口径**（拒绝固定常量虚算）：
  - **压缩实测减负**：只在压缩后**实际继续聊了下一轮**时，按「压前上下文 − 压后下轮实测上下文」计入省量；压完还没续聊记为「待续聊」，不计省量。
  - **保活续命兑现**：只在保活后**实际回归且热命中**时，按「受保护上下文（以回归热读为上限）− 保活净支出」计入省量；未回归或冷失效记为未兑现，不计省量。
- 点击按钮展开完整战报与各模型实测失效时间线，若某模型偶发异常收紧，直接点 **`恢复默认`** 一键复位。

### 3. 多会话后台守护列表 & 聚焦 `/compact ▾` 模板菜单

![多会话后台守护与聚焦压缩菜单](docs/assets/hud-menus.png)

- 后台列表显示原生操作状态。点击会话行可主动打开会话，也可单独停止本轮保活。
- **右图 · 聚焦压缩菜单**：`/compact` 支持**左键一键裸压（压完即停）**，**右键或点 `▾`** 展开「任务聚焦」「架构聚焦」与自定义保留要点输入。

### 4. 命令行 7 天 / 全量量化战报

随时在终端运行 `node ~/.gemini/config/plugins/context-guard/scripts/report.mjs`，查看本地用量、估算和校准记录。

已核验的原生操作与历史闪切记录分开计数。

---

## 30 秒快速安装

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

### 持久化配置参数

配置文件路径：`~/.gemini/antigravity/plugin_data/context-guard/config.json`（schema `v11`，升级保留已校准的 TTL）。按会话的守护档位与新会话默认继承分别保存在同目录的 `auto-prefs.json`、`bg-keepalive-prefs.json` 与 `auto-mode-default.json`。

| 配置节 | 关键参数 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `idleAutoCompact` | `heavyRatio` / `heavyIdleSec` | `0.70` / `300s` (5m) | 重上下文空闲自动趁热裸 `/compact` |
| `idleAutoCompact` | `moderateRatio` / `moderateIdleSec` | `0.40` / `600s` (10m) | 中上下文空闲自动趁热裸 `/compact` |
| `backgroundKeeper` | `keepAliveUnder40` | `false` | 全局兜底开关（默认关闭；推荐直接通过 HUD 按会话切换 **`AUTOB ON`**） |
| `idleAutoCompact` | `backgroundDetourEnabled` | `false` | 已停用旧切窗路径 |
| `backgroundKeeper` | `useAgentApiKeepAlive` | `false` | 不回退至 CLI |
| `backgroundKeeper` | `rescueHeavyWithOnePing` | `false` | 严格关闭 `≥40%` 重会话保活（仅允许压轻） |
| `highWaterGuard` | `enabled` / `contextRatioThreshold` | `false` / `0.75` | 聊天流高水位卡片默认关闭（HUD 红条已实时提示；需弹窗可手动开启） |
| `hud` | `maxKeepWarmPings` / `compactInstruction` | `2` / `""` | `<40%` 最多保活次数；留空 = 压完即停 |
| `softTokenBudget` | `turnNetTokenBudget` | `400000` | 单轮真实新增净消耗软预算（不含缓存读与冷重灌） |
| `hardCircuitBreaker` | `maxTurnNetTokens` / `maxInvocationsPerTurn` | `1000000` / `60` | 防止工具死循环的硬熔断空气开关 |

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
