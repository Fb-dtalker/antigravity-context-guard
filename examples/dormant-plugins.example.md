## 休眠插件按需唤醒索引（示例模板）

> 如需精简系统提示词前缀，可在 Antigravity 插件管理器中关闭不常用的重型插件（如大量 MCP 工具或技能包），
> 然后将下面的模板按你本机实际安装的插件目录名补充到 `rules/AGENTS.md` 中：

当用户明确涉及以下场景时，按类别按需唤醒：
- **纯技能类插件（禁用状态下仍可直接用 `read_file` 读取 `~/.gemini/config/plugins/<plugin-dir>/skills/` 下对应 `SKILL.md`）**：
  - **示例：Chrome DevTools 性能与无障碍调试** → `chrome-devtools-plugin`（需要完整工具时给出 [chrome-devtools-plugin](customization://chrome-devtools-plugin)）
  - **示例：Python SDK 查阅** → `google-antigravity-sdk`（[google-antigravity-sdk](customization://google-antigravity-sdk)）
- **含 MCP Server / OAuth 鉴权的插件（由用户一键热启用）**：
  - **示例：Google Drive 文档读写** → 回复开头给出 [gdrive](customization://gdrive)
  - **示例：Gemini API 调试** → 回复开头给出 [gemini-api](customization://gemini-api)
