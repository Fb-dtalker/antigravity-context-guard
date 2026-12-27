// Shared fail-open JSON stdin/stdout runner for Antigravity lifecycle hook scripts.

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8').trim();
}

export async function runHookCli(hookName, handler, fallbackOutput = {}) {
  try {
    const raw = await readStdin();
    if (!raw) {
      process.stdout.write(JSON.stringify(fallbackOutput) + '\n');
      return;
    }
    const payload = JSON.parse(raw);
    const out = handler(payload);
    process.stdout.write(JSON.stringify(out || fallbackOutput) + '\n');
  } catch (err) {
    console.error(`[context-guard ${hookName}] error:`, err?.message || err);
    process.stdout.write(JSON.stringify(fallbackOutput) + '\n');
  }
}
