#!/usr/bin/env node
import { handlePreToolUse } from '../lib/hooks-core.mjs';

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8').trim();
}

async function main() {
  try {
    const raw = await readStdin();
    if (!raw) {
      process.stdout.write('{}\n');
      return;
    }
    const payload = JSON.parse(raw);
    const out = handlePreToolUse(payload);
    process.stdout.write(JSON.stringify(out || { decision: 'allow' }) + '\n');
  } catch (err) {
    console.error('[context-guard PreToolUse] error:', err?.message || err);
    process.stdout.write('{"decision":"allow"}\n');
  }
}

main();
