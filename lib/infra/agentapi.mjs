// Antigravity host adapters: agentapi CLI subprocess & ConversationService HTTP RPC.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { isUuid } from '../core/format.mjs';

function extractLsExeFromBat(batPath) {
  try {
    const raw = fs.readFileSync(batPath, 'utf8');
    const m = raw.match(/"([^"]+language_server\.exe)"\s+agentapi/i);
    if (m?.[1] && fs.existsSync(m[1])) return m[1];
  } catch {}
  return '';
}

/**
 * Resolves `agentapi` directly to `language_server.exe` on Windows to avoid
 * `cmd.exe` mangling UTF-8/Chinese prompts and quotes.
 */
export function resolveAgentApiCommand(env = process.env) {
  const fromEnv = String(env.ANTIGRAVITY_AGENTAPI_EXE || '').trim();
  if (fromEnv && fs.existsSync(fromEnv)) {
    if (process.platform === 'win32' && /\.bat$/i.test(fromEnv)) {
      const lsExe = extractLsExeFromBat(fromEnv);
      if (lsExe) return { exe: lsExe, prefixArgs: ['agentapi'] };
    } else {
      const needsSubcmd = /language_server(?:\.exe)?$/i.test(path.basename(fromEnv));
      return { exe: fromEnv, prefixArgs: needsSubcmd ? ['agentapi'] : [] };
    }
  }

  if (process.platform === 'win32') {
    const batPath = path.join(os.homedir(), '.gemini', 'antigravity', 'bin', 'agentapi.bat');
    if (fs.existsSync(batPath)) {
      const lsExe = extractLsExeFromBat(batPath);
      if (lsExe) return { exe: lsExe, prefixArgs: ['agentapi'] };
    }
    const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const fallbackLs = path.join(localAppData, 'Programs', 'antigravity', 'resources', 'bin', 'language_server.exe');
    if (fs.existsSync(fallbackLs)) return { exe: fallbackLs, prefixArgs: ['agentapi'] };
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
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024, env },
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
  if (!isUuid(conversationId)) return { ok: false, reason: 'invalid-conversation-id' };
  const args = ['send-message', '--as-user'];
  if (model) args.push(`--model=${model}`);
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

async function callConversationRpc(method, body, { env = process.env, timeoutMs = 4000 } = {}) {
  const lsAddr = String(env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrf = String(env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (!lsAddr || !csrf) return { ok: false, reason: 'missing-ls-env', data: null };
  try {
    const res = await fetch(`http://${lsAddr}/product.v1.ConversationService/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrf,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, reason: `http-${res.status}`, data: null };
    return { ok: true, data: await res.json() };
  } catch (err) {
    return { ok: false, reason: String(err?.message || err), data: null };
  }
}

export async function listConversationsViaService({ pageSize = 50, env = process.env } = {}) {
  const r = await callConversationRpc('ListConversations', { pageSize, includeArchived: false }, { env });
  if (!r.ok) return { ok: false, reason: r.reason, conversations: [] };
  return { ok: true, conversations: Array.isArray(r.data?.conversations) ? r.data.conversations : [] };
}

export async function getConversationViaService(conversationId, { env = process.env } = {}) {
  const r = await callConversationRpc('GetConversation', { conversationId }, { env });
  if (!r.ok) return { ok: false, reason: r.reason, conversation: null };
  const data = r.data;
  return { ok: true, conversation: data?.conversation || (data?.id ? data : null) };
}
