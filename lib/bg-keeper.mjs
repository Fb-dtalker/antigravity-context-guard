import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { resolveModelProfile } from './config.mjs';
import { evaluateIdleAction } from './policy.mjs';

const UUID_RE = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

/**
 * Resolves the underlying executable for `agentapi` so Windows calls never go
 * through `cmd.exe` (which mangles UTF-8 / Chinese prompts and quotes) and
 * `language_server.exe` always receives the `agentapi` subcommand as argv[1].
 */
export function resolveAgentApiCommand(env = process.env) {
  const fromEnv = String(env.ANTIGRAVITY_AGENTAPI_EXE || '').trim();
  if (fromEnv && fs.existsSync(fromEnv)) {
    if (process.platform === 'win32' && /\.bat$/i.test(fromEnv)) {
      try {
        const raw = fs.readFileSync(fromEnv, 'utf8');
        const m = raw.match(/"([^"]+language_server\.exe)"\s+agentapi/i);
        if (m?.[1] && fs.existsSync(m[1])) {
          return { exe: m[1], prefixArgs: ['agentapi'] };
        }
      } catch {}
    } else {
      const needsSubcmd = /language_server(?:\.exe)?$/i.test(path.basename(fromEnv));
      return { exe: fromEnv, prefixArgs: needsSubcmd ? ['agentapi'] : [] };
    }
  }

  if (process.platform === 'win32') {
    const batPath = path.join(os.homedir(), '.gemini', 'antigravity', 'bin', 'agentapi.bat');
    if (fs.existsSync(batPath)) {
      try {
        const raw = fs.readFileSync(batPath, 'utf8');
        const m = raw.match(/"([^"]+language_server\.exe)"\s+agentapi/i);
        if (m?.[1] && fs.existsSync(m[1])) {
          return { exe: m[1], prefixArgs: ['agentapi'] };
        }
      } catch {}
    }
    const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const fallbackLs = path.join(localAppData, 'Programs', 'antigravity', 'resources', 'bin', 'language_server.exe');
    if (fs.existsSync(fallbackLs)) {
      return { exe: fallbackLs, prefixArgs: ['agentapi'] };
    }
    return { exe: 'agentapi.bat', prefixArgs: [] };
  }
  return { exe: 'agentapi', prefixArgs: [] };
}

export function execAgentApi(args, { timeoutMs = 20000, env = process.env } = {}) {
  const { exe, prefixArgs } = resolveAgentApiCommand(env);
  return new Promise((resolve) => {
    execFile(
      exe,
      [...prefixArgs, ...args],
      {
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
        env,
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
          stdout: String(stdout || '').trim(),
          stderr: String(stderr || '').trim(),
          error: err ? String(err.message || err) : '',
        });
      },
    );
  });
}

export async function sendMessageAsUser(conversationId, content, { model = '', timeoutMs = 20000, env = process.env } = {}) {
  if (!conversationId || !UUID_RE.test(conversationId)) {
    return { ok: false, reason: 'invalid-conversation-id' };
  }
  const args = ['send-message', '--as-user'];
  if (model) {
    args.push(`--model=${model}`);
  }
  args.push(conversationId, content);
  const r = await execAgentApi(args, { timeoutMs, env });
  let parsed = null;
  try { parsed = JSON.parse(r.stdout); } catch {}
  if (!r.ok || parsed?.error) {
    return {
      ok: false,
      code: r.code,
      reason: parsed?.error || r.stderr || r.error || r.stdout || 'agentapi-failed',
      raw: r,
    };
  }
  return { ok: true, response: parsed?.response || r.stdout };
}

export async function listConversationsViaService({ pageSize = 50, env = process.env } = {}) {
  const lsAddr = String(env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrf = String(env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (!lsAddr || !csrf) {
    return { ok: false, reason: 'missing-ls-env', conversations: [] };
  }
  try {
    const res = await fetch(`http://${lsAddr}/product.v1.ConversationService/ListConversations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrf,
      },
      body: JSON.stringify({ pageSize, includeArchived: false }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      return { ok: false, reason: `http-${res.status}`, conversations: [] };
    }
    const data = await res.json();
    const convs = Array.isArray(data?.conversations) ? data.conversations : [];
    return { ok: true, conversations: convs };
  } catch (err) {
    return { ok: false, reason: String(err?.message || err), conversations: [] };
  }
}

export async function getConversationViaService(conversationId, { env = process.env } = {}) {
  const lsAddr = String(env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrf = String(env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (!lsAddr || !csrf) {
    return { ok: false, reason: 'missing-ls-env', conversation: null };
  }
  try {
    const res = await fetch(`http://${lsAddr}/product.v1.ConversationService/GetConversation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrf,
      },
      body: JSON.stringify({ conversationId }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      return { ok: false, reason: `http-${res.status}`, conversation: null };
    }
    const data = await res.json();
    return { ok: true, conversation: data?.conversation || null };
  } catch (err) {
    return { ok: false, reason: String(err?.message || err), conversation: null };
  }
}

export function getTranscriptPath(conversationId, brainRoot = path.join(os.homedir(), '.gemini', 'antigravity', 'brain')) {
  return path.join(brainRoot, conversationId, '.system_generated', 'logs', 'transcript.jsonl');
}

export function loadAutoPrefs(dataDir) {
  const p = path.join(dataDir, 'auto-prefs.json');
  try {
    if (!fs.existsSync(p)) return {};
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function saveAutoPref(dataDir, conversationId, enabled) {
  if (!conversationId || !UUID_RE.test(conversationId)) return;
  const prefs = loadAutoPrefs(dataDir);
  if (prefs[conversationId] === enabled) return;
  prefs[conversationId] = Boolean(enabled);
  const keys = Object.keys(prefs);
  if (keys.length > 200) {
    for (const k of keys.slice(0, keys.length - 200)) delete prefs[k];
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const p = path.join(dataDir, 'auto-prefs.json');
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(prefs, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, p);
}

export function scanRecentBrainConversations({
  brainRoot = path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
  maxAgeMs = 90 * 60 * 1000,
  nowMs = Date.now(),
} = {}) {
  const out = [];
  if (!fs.existsSync(brainRoot)) return out;
  let entries = [];
  try {
    entries = fs.readdirSync(brainRoot, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (!ent.isDirectory() || !UUID_RE.test(ent.name)) continue;
    const tp = getTranscriptPath(ent.name, brainRoot);
    try {
      const st = fs.statSync(tp);
      if (nowMs - st.mtimeMs <= maxAgeMs) {
        out.push({
          id: ent.name,
          title: ent.name.slice(0, 8),
          runState: 'UNKNOWN',
          mtimeMs: st.mtimeMs,
          transcriptPath: tp,
        });
      }
    } catch {}
  }
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out;
}

/**
 * Evaluates a background (switched-away) or minimized conversation using the
 * unified v2.0.0 3-tier idle policy (`evaluateIdleAction`):
 *   - Light (<40%) near TTL -> `keepalive` via silent `agentapi --as-user` (max 2)
 *   - Moderate (40~70% @ 10m) or Heavy (>=70% @ 5m) -> `detour-compact` (auto 1s UI detour when Antigravity is idle)
 *   - Fallback rescue: if a detour-compact session approaches `actionAtSec` while user is still busy
 *     typing in another tab (blocking detour), `needsRescueKeepAlive: true` fires 1 warm ping to protect cache.
 */
export function evaluateBackgroundConversation({
  conversation,
  stats,
  config,
  nowMs = Date.now(),
  fgVisibleIds = new Set(),
  fgHiddenIds = new Set(),
  autoPrefs = {},
}) {
  const cid = conversation?.id;
  if (!cid || fgVisibleIds.has(cid)) return null;
  if (!stats?.exists || stats.lastPlannerStepIndex < 0) return null;

  if (conversation?.parentConversationId) return null;
  if (conversation?.archived) return null;
  if (conversation?.runState === 'RUN_STATE_RUNNING' || conversation?.runState === 'RUN_STATE_CANCELLING') {
    return null;
  }

  if (autoPrefs && autoPrefs[cid] === false) return null;

  const profile = resolveModelProfile(stats.model, config);
  if (profile.autoEnabledByDefault === false && autoPrefs?.[cid] !== true) return null;

  const cap = Number(profile.contextCapTokens) || Number(config.hud?.defaultContextCapTokens) || 512_000;
  const idleSec = stats.lastPlannerAtMs ? Math.max(0, (nowMs - stats.lastPlannerAtMs) / 1000) : stats.idleSec;
  if (idleSec === null || idleSec === undefined) return null;

  const policy = evaluateIdleAction({
    totalContextTokens: stats.totalContextTokens,
    contextCapTokens: cap,
    idleSec,
    profile,
    config,
    consecutiveKeepAlivePings: stats.consecutiveKeepAlivePings,
    isPostCompactEstimate: Boolean(stats.isPostCompactEstimate),
  });

  if (policy.reason === 'already-expired' || policy.reason === 'below-min-keepwarm-tokens' || policy.reason === 'just-compacted') {
    return null;
  }

  const remainingSec = Math.max(0, policy.expirySec - idleSec);
  const title = String(conversation.title || cid.slice(0, 8));
  const isMinimizedFg = fgHiddenIds.has(cid);
  const bgCfg = config.backgroundKeeper || {};
  const detourEnabled = config.idleAutoCompact?.backgroundDetourEnabled !== false;

  let action = 'monitor';
  let detourCompactEligible = false;
  let needsRescueKeepAlive = false;

  if (policy.action === 'keepalive' && bgCfg.keepAliveUnder40 !== false) {
    action = 'keepalive';
  } else if (policy.action === 'compact') {
    if (detourEnabled && !isMinimizedFg) {
      action = 'detour-compact';
      detourCompactEligible = true;
    } else {
      action = 'alert-compact';
    }
    // If nearing actual TTL while detour hasn't fired yet (e.g. user busy typing in another tab or window minimized),
    // rescue once with a lightweight keep-alive so cache stays warm until detour executes
    if (
      bgCfg.rescueHeavyWithOnePing !== false &&
      idleSec >= policy.actionAtSec &&
      stats.consecutiveKeepAlivePings < 1
    ) {
      needsRescueKeepAlive = true;
    }
  }

  return {
    conversationId: cid,
    title,
    model: stats.model,
    profileLabel: profile.label,
    tier: policy.tier,
    totalContextTokens: stats.totalContextTokens,
    contextCapTokens: cap,
    contextPct: Math.round(policy.ratio * 100),
    idleSec: Math.round(idleSec),
    remainingSec: Math.round(remainingSec),
    compactTriggerSec: policy.compactTriggerSec,
    consecutiveKeepAlivePings: stats.consecutiveKeepAlivePings,
    maxKeepWarmPings: policy.maxKeepWarmPings,
    epochKey: `${cid}:${stats.lastPlannerAtMs || 0}`,
    action,
    detourCompactEligible,
    needsRescueKeepAlive,
    isMinimizedFg,
    needsCompact: policy.action === 'compact',
  };
}

export function selectDetourCompactTarget(
  evaluatedItems,
  { visibleSidebarIds = null, cooldownUntilByConv = null, nowMs = Date.now() } = {},
) {
  const hasSidebarFilter = visibleSidebarIds instanceof Set && visibleSidebarIds.size > 0;
  const candidates = (evaluatedItems || [])
    .filter((x) => {
      if (!x.detourCompactEligible || x.isMinimizedFg) return false;
      if (cooldownUntilByConv instanceof Map) {
        const until = cooldownUntilByConv.get(x.conversationId) || cooldownUntilByConv.get(x.epochKey) || 0;
        if (until > nowMs) return false;
      }
      if (hasSidebarFilter && !visibleSidebarIds.has(x.conversationId)) {
        return false;
      }
      return true;
    })
    .sort((a, b) => b.contextPct - a.contextPct || a.remainingSec - b.remainingSec);
  if (candidates.length === 0) return null;
  const top = candidates[0];
  return {
    conversationId: top.conversationId,
    title: top.title.slice(0, 32),
    model: top.model || '',
    totalContextTokens: top.totalContextTokens || 0,
    contextPct: top.contextPct,
    tier: top.tier,
    epochKey: top.epochKey,
    remainingSec: top.remainingSec,
  };
}

export function buildBgSummary(
  evaluatedItems,
  { allVisibleSidebarIds = null, cooldownUntilByConv = null, nowMs = Date.now() } = {},
) {
  const hasSidebarSet = allVisibleSidebarIds instanceof Set && allVisibleSidebarIds.size > 0;
  const items = (evaluatedItems || []).filter((x) => !x.isMinimizedFg);
  const needsCompactItems = items.filter((x) => x.needsCompact);
  const keptAliveItems = items.filter((x) => x.consecutiveKeepAlivePings > 0);
  return {
    monitoredCount: items.length,
    needsCompactCount: needsCompactItems.length,
    keptAliveCount: keptAliveItems.length,
    items: items
      .sort((a, b) => Number(b.needsCompact) - Number(a.needsCompact) || b.contextPct - a.contextPct || a.remainingSec - b.remainingSec)
      .slice(0, 6)
      .map((x) => {
        const inSidebar = !hasSidebarSet || allVisibleSidebarIds.has(x.conversationId);
        const cdUntil = cooldownUntilByConv instanceof Map
          ? Math.max(cooldownUntilByConv.get(x.conversationId) || 0, cooldownUntilByConv.get(x.epochKey) || 0)
          : 0;
        const inCooldown = cdUntil > nowMs;
        let detourState = 'ready';
        if (!x.detourCompactEligible) detourState = 'disabled';
        else if (inCooldown) detourState = 'cooldown';
        else if (!inSidebar) detourState = 'not-in-sidebar';
        return {
          conversationId: x.conversationId,
          title: x.title.slice(0, 32),
          contextPct: x.contextPct,
          remainingSec: x.remainingSec,
          tier: x.tier,
          pings: x.consecutiveKeepAlivePings,
          maxPings: x.maxKeepWarmPings,
          needsCompact: x.needsCompact,
          detourCompactEligible: x.detourCompactEligible && inSidebar && !inCooldown,
          detourState,
        };
      }),
  };
}
