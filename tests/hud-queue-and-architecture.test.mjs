import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { assembleHudClientSource } from '../sidecars/hud-daemon/bundler.mjs';
import { MockEl, createMockDocument } from './helpers/mock-dom.mjs';
import { ROOT, makeNeonSnap } from './helpers/fixtures.mjs';

function createQueuedComposerEnv({ cid, queueMode = 'promote-after-busy', collapsed = false, preUserQueued = true, takeoverVisible = false } = {}) {
  const env = createMockDocument({ pathname: `/c/${cid}`, realTimers: true });
  const view = new MockEl('div');
  view.setAttribute('data-testid', 'conversation-view');
  view.setAttribute('data-cascade-id', cid);
  view.setAttribute('data-chat-drop-id', cid);

  if (takeoverVisible) {
    const takeover = new MockEl('div');
    takeover.setAttribute('data-testid', 'interaction-takeover-card');
    view.appendChild(takeover);
  }

  const box = new MockEl('div');
  box.setAttribute('data-testid', 'agent-input-box');
  const qCard = new MockEl('div');
  qCard.setAttribute('data-testid', 'queued-messages-card');
  const expandBtn = new MockEl('button');
  expandBtn.setAttribute('data-testid', 'queued-messages-expand-button');
  expandBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  let expandClicks = 0;
  expandBtn.addEventListener('click', () => {
    expandClicks += 1;
    expandBtn.setAttribute('aria-expanded', expandBtn.getAttribute('aria-expanded') === 'true' ? 'false' : 'true');
  });
  const qList = new MockEl('div');
  qList.setAttribute('data-testid', 'queued-messages-list');
  qCard.appendChild(expandBtn);
  qCard.appendChild(qList);
  box.appendChild(qCard);

  const sendNowLog = [];
  const addQueuedRow = (msgId, labelText, { disabled = false, ariaDisabled = false, indexNum = null, useTextClip = false } = {}) => {
    const row = new MockEl('div');
    row.setAttribute('data-queued-msg-id', msgId);
    const bodyWrap = new MockEl('div');
    if (indexNum !== null) {
      const idxEl = new MockEl('span');
      idxEl.textContent = String(indexNum);
      bodyWrap.appendChild(idxEl);
    }
    const txtSpan = new MockEl('div');
    if (useTextClip) txtSpan.setAttribute('data-queued-text-clip', '');
    txtSpan.textContent = labelText;
    bodyWrap.appendChild(txtSpan);

    const decWrap = new MockEl('div');
    decWrap.setAttribute('data-no-drag', '');
    const dec = new MockEl('div');
    dec.setAttribute('data-testid', 'queued-decorators');
    const sendNowBtn = new MockEl('button');
    sendNowBtn.setAttribute('data-queued-action', 'send-now');
    sendNowBtn.disabled = disabled;
    if (ariaDisabled) sendNowBtn.setAttribute('aria-disabled', 'true');
    sendNowBtn.addEventListener('click', () => {
      if (sendNowBtn.getAttribute('aria-disabled') === 'true') return;
      sendNowLog.push({ msgId: row.getAttribute('data-queued-msg-id'), labelText });
      row.remove();
    });
    dec.appendChild(sendNowBtn);
    decWrap.appendChild(dec);
    row.appendChild(bodyWrap);
    row.appendChild(decWrap);
    qList.appendChild(row);
    return { row, sendNowBtn };
  };

  if (preUserQueued) addQueuedRow('user-queued-0', '等渲染完把字幕放大一点', { indexNum: 1, useTextClip: true });

  const ed = new MockEl('div');
  ed.setAttribute('data-lexical-editor', 'true');
  box.appendChild(ed);

  let sendClicks = 0;
  const sendBtn = new MockEl('button');
  sendBtn.setAttribute('data-testid', 'send-button');
  sendBtn.addEventListener('click', () => {
    sendClicks += 1;
    const text = ed.textContent.trim();
    ed.textContent = '';
    if (queueMode === 'immediate') return;

    const label = /^\/?compact/i.test(text) ? text.replace(/^\//, '') : text;
    if (queueMode === 'promote-after-busy') {
      qList.setAttribute('aria-busy', 'true');
      const nextIdx = qList.children.length + 1;
      const { row, sendNowBtn } = addQueuedRow(`opt-${sendClicks}`, label, { ariaDisabled: true, indexNum: nextIdx, useTextClip: nextIdx === 2 });
      setTimeout(() => {
        row.setAttribute('data-queued-msg-id', `srv-${sendClicks}`);
        qList.removeAttribute('aria-busy');
        sendNowBtn.removeAttribute('aria-disabled');
      }, 70);
    } else if (queueMode === 'streaming-before-promote') {
      addQueuedRow(`srv-${sendClicks}`, label);
      const stopBtn = new MockEl('button');
      stopBtn.setAttribute('data-testid', 'input-cancel-button');
      box.appendChild(stopBtn);
    } else if (queueMode === 'disabled-send-now') {
      addQueuedRow(`srv-${sendClicks}`, label, { disabled: true, ariaDisabled: true });
    }
  });
  box.appendChild(sendBtn);
  view.appendChild(box);
  env.bodyEl.appendChild(view);

  const hud = env.mountHud();
  return { ...env, box, qList, hud, addQueuedRow, sendNowLog, getSendClicks: () => sendClicks, getExpandClicks: () => expandClicks };
}

test('queued /compact & keepalive auto-promote via Send Now with streaming, takeover, and duplicate guards', async () => {
  const cid = 'dddddddd-4444-4444-8444-444444444444';

  // 1. Collapsed queue + pre-existing user message + opt->srv swap + numbered reorder row
  const env1 = createQueuedComposerEnv({ cid, queueMode: 'promote-after-busy', collapsed: true, preUserQueued: true });
  try {
    env1.hud.update(makeNeonSnap(cid, { lastPlannerAtMs: Date.now() - 60_000, idleSec: 60 }));
    env1.doc.querySelector('.cg-cmp-btn').click();
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(env1.getSendClicks(), 1);
    assert.equal(env1.getExpandClicks(), 1);
    assert.equal(env1.sendNowLog.length, 1);
    assert.equal(env1.sendNowLog[0].msgId, 'srv-1');
    assert.ok(env1.qList.querySelector('[data-queued-msg-id="user-queued-0"]'));
    assert.match(env1.doc.querySelector('.cg-hit').textContent, /跳过排队/);
  } finally { env1.cleanup(); }

  // 2. Foreground light keepalive (<40%) auto-promotes via Send Now
  const env2 = createQueuedComposerEnv({ cid, queueMode: 'promote-after-busy', preUserQueued: false });
  try {
    const snap2 = makeNeonSnap(cid, { totalContextTokens: 120_000, lastPlannerAtMs: Date.now() - 750_000, idleSec: 750 });
    env2.hud.update(snap2);
    await new Promise((r) => setTimeout(r, 1100));
    env2.hud.update(snap2);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(env2.sendNowLog.length, 1);
    assert.equal(env2.hud.drainEvents()[0].reason, 'promoted-from-queue');
  } finally { env2.cleanup(); }

  // 3. Actively streaming before promotion -> never clicks Send Now
  const env3 = createQueuedComposerEnv({ cid, queueMode: 'streaming-before-promote', preUserQueued: false });
  try {
    env3.hud.update(makeNeonSnap(cid, { lastPlannerAtMs: Date.now() - 60_000, idleSec: 60 }));
    env3.doc.querySelector('.cg-cmp-btn').click();
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal(env3.sendNowLog.length, 0);
    assert.equal(env3.hud.drainEvents().length, 0);
  } finally { env3.cleanup(); }

  // 4. Disabled send-now -> honest status & no duplicate stacking
  const env4 = createQueuedComposerEnv({ cid, queueMode: 'disabled-send-now', preUserQueued: false });
  try {
    const snap4 = makeNeonSnap(cid);
    env4.hud.update(snap4);
    await new Promise((r) => setTimeout(r, 1100));
    env4.hud.update(snap4);
    await new Promise((r) => setTimeout(r, 3400));
    assert.equal(env4.getSendClicks(), 1);
    assert.equal(env4.hud.drainEvents().length, 0);
    assert.match(env4.doc.querySelector('.cg-hit').textContent, /排队/);
  } finally { env4.cleanup(); }

  // 5. Interaction takeover card blocks auto & manual compact
  const env5 = createQueuedComposerEnv({ cid, queueMode: 'immediate', takeoverVisible: true, preUserQueued: false });
  try {
    env5.hud.update(makeNeonSnap(cid));
    assert.equal(env5.doc.querySelector('.cg-banner').hidden, true);
    env5.doc.querySelector('.cg-cmp-btn').click();
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(env5.getSendClicks(), 0);
    assert.match(env5.doc.querySelector('.cg-hit').textContent, /等待确认\/问答/);
  } finally { env5.cleanup(); }

  // 6. Pre-existing queued /compact prevents duplicate auto-compact
  const env6 = createQueuedComposerEnv({ cid, queueMode: 'immediate', preUserQueued: false });
  try {
    env6.addQueuedRow('existing-cmp', 'compact');
    env6.hud.update(makeNeonSnap(cid));
    assert.equal(env6.doc.querySelector('.cg-banner').hidden, true);
    assert.equal(env6.getSendClicks(), 0);
  } finally { env6.cleanup(); }

  // 7. Detour /compact interrupted by user activity clears half-typed /compact draft before jumping back
  const origCid = 'aaaaaaaa-1111-4111-8111-111111111111';
  const targetCid = 'bbbbbbbb-2222-4222-8222-222222222222';
  const env7 = createMockDocument({ pathname: `/c/${origCid}`, realTimers: true });
  try {
    const view = new MockEl('div');
    view.setAttribute('data-testid', 'conversation-view');
    view.setAttribute('data-cascade-id', origCid);
    const box = new MockEl('div');
    box.setAttribute('data-testid', 'agent-input-box');
    const ed = new MockEl('div');
    ed.setAttribute('data-lexical-editor', 'true');
    box.appendChild(ed);
    view.appendChild(box);
    env7.bodyEl.appendChild(view);

    // Sidebar rows swap active view & keep separate per-session draft text
    const drafts = new Map([[origCid, ''], [targetCid, '']]);
    const makeRow = (id) => {
      const row = new MockEl('div');
      row.setAttribute('data-testid', 'conversation-row-sidebar');
      row.setAttribute('data-cascade-id', id);
      row.addEventListener('click', () => {
        const prev = view.getAttribute('data-cascade-id');
        drafts.set(prev, ed.textContent);
        view.setAttribute('data-cascade-id', id);
        env7.win.location.pathname = `/c/${id}`;
        ed.textContent = drafts.get(id) || '';
      });
      env7.bodyEl.appendChild(row);
    };
    makeRow(origCid);
    makeRow(targetCid);

    const hud7 = env7.mountHud();
    const snap7 = makeNeonSnap(origCid, {
      totalContextTokens: 80_000, lastPlannerAtMs: Date.now() - 60_000, idleSec: 60,
      globalIdleBeforeDetourSec: 0.01, detourGraceSeconds: 0.05,
      detourCompactTarget: {
        detourKind: 'compact', conversationId: targetCid, title: 'Target',
        model: 'gemini-4-neon-xhigh', totalContextTokens: 380_000, contextPct: 74,
        tier: 'heavy', epochKey: `${targetCid}:1`, remainingSec: 400,
      },
    });
    await new Promise((r) => setTimeout(r, 30));
    hud7.update(snap7);
    await new Promise((r) => setTimeout(r, 120));
    hud7.update(snap7);
    // Interrupt right after detour lands on targetCid & inserts '/compact'
    const waitDeadline = Date.now() + 1500;
    while (Date.now() < waitDeadline && !(view.getAttribute('data-cascade-id') === targetCid && ed.textContent.includes('/compact'))) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(view.getAttribute('data-cascade-id'), targetCid);
    assert.equal(ed.textContent.trim(), '/compact');
    env7.doc.dispatchEvent({ type: 'pointerdown', isTrusted: true, target: env7.bodyEl });
    await new Promise((r) => setTimeout(r, 350));
    assert.equal(view.getAttribute('data-cascade-id'), origCid);
    assert.equal(drafts.get(targetCid), '');
    assert.equal(hud7.drainEvents().find((e) => e.event === 'detour_failed')?.reason, 'user-interrupted');
  } finally { env7.cleanup(); }
});

test('architecture guardrails: strict file size ceiling, unidirectional layers, and clean IIFE assembly', () => {
  const walkFiles = (dir, out = []) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walkFiles(p, out);
      else if (/\.(?:mjs|js|css)$/.test(ent.name)) out.push(p);
    }
    return out;
  };

  // 1. Every source module under lib/, sidecars/hud-daemon/, scripts/ stays compact & LLM-readable
  for (const sub of ['lib', path.join('sidecars', 'hud-daemon'), 'scripts']) {
    for (const filePath of walkFiles(path.join(ROOT, sub))) {
      const rel = path.relative(ROOT, filePath).replace(/\\/g, '/');
      const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).length;
      const limit = filePath.endsWith('.css') ? 280 : 260;
      assert.ok(lines <= limit, `Source file ${rel} exceeded ${limit}-line guardrail (${lines} lines)`);
    }
  }

  // 2. Enforce unidirectional dependency rules between layers: core -> domain -> infra -> app
  const extractImports = (filePath) => {
    const raw = fs.readFileSync(filePath, 'utf8');
    return [...raw.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
  };
  for (const f of walkFiles(path.join(ROOT, 'lib', 'core'))) {
    for (const imp of extractImports(f)) {
      assert.ok(imp.startsWith('node:') || imp.startsWith('./'), `lib/core must not depend on upper layers: ${f} -> ${imp}`);
    }
  }
  for (const f of walkFiles(path.join(ROOT, 'lib', 'domain'))) {
    for (const imp of extractImports(f)) {
      assert.ok(!/\/(?:infra|app|sidecars)\//.test(imp), `lib/domain must stay pure (no infra/app): ${f} -> ${imp}`);
    }
  }
  for (const f of walkFiles(path.join(ROOT, 'lib', 'infra'))) {
    for (const imp of extractImports(f)) {
      assert.ok(!/\/(?:app|sidecars)\//.test(imp), `lib/infra must not depend on app/sidecars: ${f} -> ${imp}`);
    }
  }

  // 3. Assembled HUD browser IIFE parses cleanly and satisfies WCAG / UI invariants
  const src = assembleHudClientSource();
  assert.doesNotThrow(() => new vm.Script(src, { filename: 'hud-client-assembled.js' }));
  assert.doesNotMatch(src, /\.\s*title\s*=/);
  assert.match(src, /popover', 'hint'/);
  assert.match(src, /promoteNewlyQueuedCommand/);
  assert.match(src, /executeDetourCompact/);
});
