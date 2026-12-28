// Read-only ConversationService compatibility exports. Background writes live in native-action.
import { conversationRpc } from './native-rpc.mjs';

async function callConversationRpc(method, body, { env = process.env, timeoutMs = 4000 } = {}) {
  try {
    return { ok: true, data: await conversationRpc(method, body, env, timeoutMs) };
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
