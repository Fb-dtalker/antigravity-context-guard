import fs from 'node:fs';
import path from 'node:path';

const COMPOUND_SHELL_RE = /[;|&`><\n\r]/;
const HAS_BOUND_FLAG_RE = /(?:^|\s)-(?:Tail|TotalCount|First|Last|Head|Depth)\b/i;
const HAS_PIPE_LIMIT_RE = /\|\s*(?:Select-Object|Select|Where-Object|Where|\?|Measure-Object|Measure|Format-|Findstr|Select-String|sls|head|tail|wc)\b/i;
const UNBOUNDED_DIR_S_RE = /^\s*(?:cmd(?:\.exe)?\s+\/c\s+)?dir\b[^|;&]*\/s\b/i;
const UNBOUNDED_TREE_F_RE = /^\s*(?:cmd(?:\.exe)?\s+\/c\s+)?tree\b[^|;&]*\/f\b/i;
const UNBOUNDED_GCI_RECURSE_RE = /^\s*(?:Get-ChildItem|gci|ls)\b[^|;&]*-(?:Recurse|r)\b/i;
const SIMPLE_GET_CONTENT_RE = /^\s*(?:Get-Content|gc|cat|type)\s+(?:-Path\s+)?(?:'([^']+)'|"([^"]+)"|([^\s\-'"|;&]+))(?:\s+-Encoding\s+\S+|\s+-Raw)?\s*$/i;
const LOCKFILE_BASENAME_RE = /^(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|cargo\.lock|composer\.lock|poetry\.lock)$/i;
const GIT_LOG_PATCH_RE = /^\s*git\s+log\b/i;
const GIT_HAS_PATCH_RE = /(?:^|\s)(?:-p|--patch)\b/;
const GIT_HAS_LIMIT_RE = /(?:^|\s)(?:-n\s*\d+|-\d+|--max-count(?:=|\s+)\d+|--since\b|--after\b|--stat\b|--name-only\b|--name-status\b)/i;

function resolveTargetPath(rawTarget, cwd) {
  if (!rawTarget) return null;
  const cleaned = rawTarget.trim();
  if (!cleaned || cleaned.includes('*') || cleaned.includes('?') || cleaned.includes('$')) {
    return null;
  }
  return path.isAbsolute(cleaned) ? cleaned : (cwd ? path.resolve(cwd, cleaned) : null);
}

/**
 * Evaluates a `run_command` tool call for catastrophic context-bloating output.
 *
 * Rules are intentionally conservative so valid compound scripts are NEVER broken:
 * 1. Simple single-file `Get-Content` / `cat` / `type` targeting a lockfile or a real file
 *    > threshold without `-Tail` / `-TotalCount` -> rewrites to `Get-Content -LiteralPath '...' -Tail N`.
 * 2. Bare unbounded `git log -p` / `git log --patch` with no `-n` / `--max-count` / `--since`
 *    -> safely rewrites by adding `-n 10` so whole repo history never floods context.
 * 3. Bare unbounded recursive listings (`dir /s`, `tree /f`, `Get-ChildItem -Recurse` with no pipe/depth/filter)
 *    -> denies with a clear hint to bound output (`-Depth`, `-Filter`, or `| Select-Object -First 80`).
 */
export function evaluateCommandForBloat(commandLine, { cwd = '', config = {} } = {}) {
  const cmd = String(commandLine || '').trim();
  if (!cmd || config.enabled === false) {
    return { action: 'allow' };
  }

  const thresholdBytes = Number(config.largeFileBytesThreshold) || 200 * 1024;
  const tailLines = Number(config.tailLinesOnLargeGetContent) || 120;

  // 1. Safe rewrite for simple unbounded Get-Content / cat / type on a lockfile or huge file
  if (!COMPOUND_SHELL_RE.test(cmd) && !HAS_BOUND_FLAG_RE.test(cmd)) {
    const m = cmd.match(SIMPLE_GET_CONTENT_RE);
    if (m) {
      const target = m[1] || m[2] || m[3];
      const absPath = resolveTargetPath(target, cwd);
      const baseName = path.basename(target || '');
      if (absPath) {
        try {
          const st = fs.statSync(absPath);
          if (st.isFile() && (st.size >= thresholdBytes || LOCKFILE_BASENAME_RE.test(baseName))) {
            const escaped = absPath.replace(/'/g, "''");
            const kb = Math.round(st.size / 1024);
            const why = LOCKFILE_BASENAME_RE.test(baseName)
              ? `锁文件 ${baseName} (${kb} KB)`
              : `大文件 (${kb} KB)`;
            return {
              action: 'overwrite',
              newCommandLine: `Get-Content -LiteralPath '${escaped}' -Tail ${tailLines}`,
              reason: `Context Guard: 目标为${why}，已自动改写为仅取末尾 ${tailLines} 行，防止整份内容撑爆上下文。如需精确片段请用 read_file(StartLine/EndLine) 或 Select-String。`,
            };
          }
        } catch {
          // File may not exist yet or be inaccessible -> allow normally
        }
      }
    }
  }

  // 2. Safe rewrite for bare unbounded `git log -p` / `git log --patch`
  if (
    config.capUnboundedGitLogPatch !== false &&
    !COMPOUND_SHELL_RE.test(cmd) &&
    GIT_LOG_PATCH_RE.test(cmd) &&
    GIT_HAS_PATCH_RE.test(cmd) &&
    !GIT_HAS_LIMIT_RE.test(cmd)
  ) {
    const maxCommits = Math.max(1, Number(config.gitLogPatchMaxCommits) || 10);
    return {
      action: 'overwrite',
      newCommandLine: cmd.replace(GIT_LOG_PATCH_RE, `git log -n ${maxCommits}`),
      reason: `Context Guard: 检测到无上限 \`git log -p\`，已自动追加 \`-n ${maxCommits}\` 防止整仓提交补丁灌爆上下文。`,
    };
  }

  // 3. Deny bare unbounded recursive dumps (only when unpiped and unconstrained)
  if (config.blockUnboundedRecursiveDumps !== false) {
    const hasPipeline = cmd.includes('|');
    if (!hasPipeline || !HAS_PIPE_LIMIT_RE.test(cmd)) {
      if (UNBOUNDED_DIR_S_RE.test(cmd) || UNBOUNDED_TREE_F_RE.test(cmd)) {
        return {
          action: 'deny',
          reason: 'Context Guard: 检测到无上限递归列目录命令（dir /s 或 tree /f），极易把数万行无关路径灌进上下文。请改用带 -Depth / -Filter 或 `| Select-Object -First 80` 的有界查询。',
        };
      }
      if (
        UNBOUNDED_GCI_RECURSE_RE.test(cmd) &&
        !HAS_BOUND_FLAG_RE.test(cmd) &&
        !/-Filter\b|-Include\b|-File\b/i.test(cmd) &&
        !COMPOUND_SHELL_RE.test(cmd)
      ) {
        return {
          action: 'deny',
          reason: 'Context Guard: 检测到无过滤无上限的 `Get-ChildItem -Recurse`，容易撑爆上下文。请补充 `-Depth 2`、`-Filter` 或 `| Select-Object -First 80`。',
        };
      }
    }
  }

  return { action: 'allow' };
}
