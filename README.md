# Antigravity Context Guard (`context-guard`)

> 零第三方依赖（Node.js >= 22 原生运行）的 **Google Antigravity** 无人值守上下文缓存与 Token 预算守卫插件。  
> **核心理念**：你不用盯着上下文条、也不用记得手动 `/compact`——只要你没在立刻跟进，重上下文自动趁热压轻，轻上下文自动静默保活，切走的后台会话同样自动守护。

---

## 核心特性

1. **三档无人值守空闲策略**（[lib/policy.mjs](lib/policy.mjs) 统一引擎）
   - **重上下文（≥ 70%，约 358k+ / 512k）**：空闲 **5 分钟**（短缓存模型 2m30s）自动趁热执行原生裸 `/compact`（压完即停，零多余回复轮），直接压回 ~30k。
   - **中上下文（40% ~ 70%）**：空闲 **10 分钟**（短缓存模型 3m30s）自动趁热执行裸 `/compact`，远早于服务端缓存断崖，吃满 95%+ 缓存命中率完成压缩。
   - **轻上下文（< 40%，30k ~ 205k）**：保留完整逐字细节不乱压缩，临近失效线时自动静默保活（最多 2 次）。
2. **多会话后台守护 + 1 秒自动闪切压缩 / Orchestrator 保活兜底**
   - 当全局空闲 ≥ 60 秒（未在操作 Antigravity）且当前/目标会话均无草稿时，HUD 显示 5 秒可取消预览，原生侧边栏 1 秒闪切到重上下文后台会话发送裸 `/compact` 后立刻切回。
   - 具备**多窗口侧边栏可见性校验**（只向确实包含该会话的可见窗口派发）与**智能失败冷却**（真实人工打断 60 秒后重试、其余 5 分钟冷却，且忽略脚本自身合成事件防误中断）。严格遵守 40% 分界线：`≥ 40%` 会话默认绝不发 `[cache-keepalive]`（`rescueHeavyWithOnePing: false`）；`< 40%` 后台保活强制锁定原会话 `--model`，遇到 Orchestrator 内部子模型（如 `gemini-helium-xhigh`，不在 `agentapi --model` 白名单内）时自动降级为 1 秒原生 UI 闪切保活，杜绝误切默认模型触发冷重灌。
3. **规则/插件变更指纹免疫 + 提前失效自适应校准**
   - 自动扫描全局规则与插件 `mtime`，若两次交互之间发生规则或插件修改，自动归类为「前缀变更」而绝不误缩倒计时；同时保留短间隔前缀变动过滤。
   - 发生真提前失效时，非阻断悬浮气泡提示并动态收紧该模型倒计时；连续 3 次接近上限命中则缓步放宽。HUD 倒计时旁自动亮起 `实测` 徽标，并支持在战报面板或 CLI 一键恢复默认。
4. **深空磨砂玻璃 HUD + 常驻 7 天节省战报 + 聚焦 `/compact` 快捷菜单**
   - 前端采用零依赖声明式 `h()` + 单一 ViewModel 模块化架构（`sidecars/hud-daemon/client/` 下 7 个小文件，Sidecar 启动自动内存拼装，无 `node_modules` 与构建步骤）。
   - 基于原生 `popover="hint"` Top-Layer 渲染结构化磨砂玻璃悬浮卡（自适应深浅主题，支持 `Esc` 关闭），仅在悬停**失效倒计时**时精准弹出（划过进度条与命中率不误弹），首行直白显示「缓存状态（失效倒计时中 / 即将失效 / 已失效）」、「下一步自动动作」与「本轮净耗」；重上下文已失效时 `/compact` 自动亮琥珀边框提示。
   - 右侧显眼 **`📊 省 xx`** 按钮常驻展示近 7 天估算省下的冷重灌量，点击（或点击倒计时）即可展开 7 天缓存战报与各模型实测 TTL 管理面板，支持一键「恢复默认」校准重置。
   - 压缩完成（`CHECKPOINT` 落盘）秒级刷新 `CTX ~xx%` 与空闲计时；`/compact` 支持**左键一键裸压（压完即停）**，**右键或点旁边 `▾`** 弹出聚焦压缩模板。
5. **高水位预警、净增量预算、空气开关与脏输出拦截**
   - **≥ 75% / 350k** 持续干活高水位 0-token 提醒；单轮净增量软预算（400k 75%/90% 温和收敛，自动剔除首步不可避免的冷重灌）与硬空气开关（1M 净消耗 / 60 步防死循环）。
   - `PreToolUse` 自动把大文件（>200KB）/锁文件 `Get-Content` 改写为 `-Tail 120`、给裸 `git log -p` 补 `-n 10`、拦截无界递归列目录。
6. **全动作遥测 & 7 天省钱战报**
   - 前后台自动压缩、手动/聚焦压缩、保活、取消、早冷失样本全部落盘本地 `telemetry.jsonl`，随时命令行查看 7 天/全量缓存命中率与省下的冷重灌估算。

---

## 环境要求

- **Google Antigravity** 桌面端
- **Node.js >= 22.0.0**（使用原生 `fetch`、`WebSocket`、`node:test`，零第三方依赖）

---

## 快速安装

### Windows (PowerShell)

```powershell
git clone https://gitee.com/fb-aiteam/antigravity-context-guard.git
cd antigravity-context-guard
pwsh -File .\install.ps1
```

### macOS / Linux (Bash)

```bash
git clone https://gitee.com/fb-aiteam/antigravity-context-guard.git
cd antigravity-context-guard
chmod +x install.sh uninstall.sh
./install.sh
```

> 安装脚本会自动先运行全部单元测试（`node --test tests/*.test.mjs`），通过后部署至 `~/.gemini/config/plugins/context-guard`，并无损初始化持久化配置 `~/.gemini/antigravity/plugin_data/context-guard/config.json`。  
> 随后在 Antigravity 插件管理器中启用 **Context Guard**（或重启 Antigravity）即可在输入框上方看到 HUD。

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

## 常用命令与配置

### 查看 7 天 / 全量缓存与省钱战报

```bash
# 最近 7 天
node ~/.gemini/config/plugins/context-guard/scripts/report.mjs

# 全量累计 / JSON 输出 / 重置某模型实测校准
node ~/.gemini/config/plugins/context-guard/scripts/report.mjs --all
node ~/.gemini/config/plugins/context-guard/scripts/report.mjs --days 30 --json
node ~/.gemini/config/plugins/context-guard/scripts/report.mjs --reset-ttl gemini-neon
```

### 运行单元测试

```bash
npm test
```

### 持久化配置文件

路径：`~/.gemini/antigravity/plugin_data/context-guard/config.json`（schema `v7`，升级时自动无损迁移并保留你的已校准 TTL）。

| 配置节 | 关键参数 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `idleAutoCompact` | `heavyRatio` / `heavyIdleSec` | `0.70` / `300s` (5m) | 重上下文空闲自动裸 `/compact` |
| `idleAutoCompact` | `moderateRatio` / `moderateIdleSec` | `0.40` / `600s` (10m) | 中上下文空闲自动裸 `/compact` |
| `idleAutoCompact` | `globalIdleBeforeDetourSec` / `detourFailureCooldownSec` | `60s` / `300s` | 后台闪切静默门槛与失败冷却 |
| `highWaterGuard` | `contextRatioThreshold` / `minContextTokens` | `0.75` / `350000` | 持续高频干活高水位 0-token 提醒 |
| `hud` | `maxKeepWarmPings` / `compactInstruction` | `2` / `""` | `<40%` 最多保活次数；留空=原生压完即停 |
| `softTokenBudget` | `turnNetTokenBudget` | `400000` | 单轮新增净消耗软预算（不含缓存读与冷重灌） |
| `hardCircuitBreaker` | `maxTurnNetTokens` / `maxInvocationsPerTurn` | `1000000` / `60` | 防止工具调用死循环的硬熔断阈值 |

> 可选进阶：如需对本机不常用的重型插件做「禁用降前缀 + 按需唤醒索引」，可参考 [examples/dormant-plugins.example.md](examples/dormant-plugins.example.md) 追加到你的 `rules/AGENTS.md`。

---

## 隐私与安全声明

- **100% 本地运行、零外网遥测**：插件仅通过本机回环接口与 Antigravity 本地语言服务及 DevTools 端口通信，不向任何外部服务器发送对话内容、日志或统计数据。
- **不存储密钥**：配置与本地遥测文件（`config.json`、`ttl-calibration.json`、`telemetry.jsonl`）仅记录模型名、时间戳与纯数字 Token/缓存统计。

---

## 许可证

[MIT License](LICENSE)
