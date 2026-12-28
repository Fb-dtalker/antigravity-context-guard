// Antigravity Connect JSON. Never forward credentials through DNS, redirects or arbitrary RPC paths.
import { randomUUID } from 'node:crypto';
import { isUuid } from '../core/format.mjs';

const LS = 'exa.language_server_pb.LanguageServerService';
const CONVERSATIONS = 'product.v1.ConversationService';
const LIMIT = 16 * 1024 * 1024;

export function loopbackOrigin(address) {
  const match = /^(localhost|127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})$/.exec(String(address || ''));
  if (!match || Number(match[2]) > 65535) throw Error('invalid-loopback-address');
  return 'http://' + (match[1] === '[::1]' ? '[::1]' : '127.0.0.1') + ':' + match[2];
}

async function jsonBody(response, framed) {
  const reader = response.body.getReader();
  const parts = [];
  let size = 0, expected = null;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      size += value.length;
      if (size > LIMIT) throw Error('oversized-response');
      if (framed && expected === null && size >= 5) {
        const header = Buffer.concat(parts, 5);
        expected = 5 + header.readUInt32BE(1);
        if (header[0] !== 0 || expected > LIMIT) throw Error('invalid-connect-frame');
      }
      if (framed && expected !== null && size >= expected) break;
    }
    if (framed && (!expected || size < expected)) throw Error('short-connect-frame');
    const bytes = Buffer.concat(parts, expected ?? size);
    return JSON.parse(bytes.toString('utf8', framed ? 5 : 0));
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function post(env, service, method, data, timeoutMs, framed = false) {
  const origin = loopbackOrigin(env.ANTIGRAVITY_LS_ADDRESS);
  const token = env.ANTIGRAVITY_CSRF_TOKEN?.trim();
  if (!token) throw Error('missing-ls-auth');
  let body = Buffer.from(JSON.stringify(data));
  if (framed) {
    const header = Buffer.alloc(5);
    header.writeUInt32BE(body.length, 1);
    body = Buffer.concat([header, body]);
  }
  const res = await fetch(origin + '/' + service + '/' + method, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs), body,
    headers: {
      'content-type': framed ? 'application/connect+json' : 'application/json',
      'connect-protocol-version': '1', 'x-antigravity-csrf-token': token,
    },
  });
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {});
    throw Error('rpc-http-' + res.status);
  }
  return jsonBody(res, framed);
}

export function conversationRpc(method, body, env, timeoutMs) {
  if (!['GetConversation', 'ListConversations'].includes(method)) throw Error('invalid-method');
  return post(env, CONVERSATIONS, method, body, timeoutMs);
}

export function createNativeRpc(conversationId, env = process.env) {
  if (!isUuid(conversationId)) throw Error('invalid-conversation-id');
  const { ANTIGRAVITY_LS_ADDRESS, ANTIGRAVITY_CSRF_TOKEN, ANTIGRAVITY_LS_VERSION } = env;
  const host = { ANTIGRAVITY_LS_ADDRESS, ANTIGRAVITY_CSRF_TOKEN };
  loopbackOrigin(ANTIGRAVITY_LS_ADDRESS);
  if (!ANTIGRAVITY_LS_VERSION?.trim() || !ANTIGRAVITY_CSRF_TOKEN?.trim()) throw Error('missing-host');
  const call = (method, data) => post(host, LS, method, { ...data, cascadeId: conversationId }, 8000);
  return {
    version: ANTIGRAVITY_LS_VERSION,
    async state() {
      const result = await post(host, LS, 'StreamAgentStateUpdates', {
        conversationId, subscriberId: randomUUID(), initialStepsPageBounds: { startIndex: -2 },
        initialGeneratorMetadatasPageBounds: { startIndex: 0, endIndexExclusive: 0 },
        initialExecutorMetadatasPageBounds: { startIndex: 0, endIndexExclusive: 0 },
      }, 5000, true);
      if (result.update?.conversationId !== conversationId) throw Error('wrong-target');
      return result.update;
    },
    commands: config => call('GetSlashCommands', config),
    send: body => call('SendUserCascadeMessage', body),
  };
}
