// Foreground three-tier auto-execution state machine with bounded retry.

function createAutoRunner({ onBanner, onClearBanner, onEmit, onFlash, getTypingTs }) {
  let graceDeadlineMs = 0;
  let graceEpochKey = '';
  let graceActionType = '';
  let actionBusy = false;
  const completedEpochs = new Set();
  const localRetryAfterMs = new Map();

  function clearGrace() {
    graceDeadlineMs = 0; graceEpochKey = ''; graceActionType = '';
    onClearBanner();
  }

  function cancelActiveGrace(reasonPrefix = 'user-click') {
    if (graceDeadlineMs <= 0) return false;
    const key = graceEpochKey;
    const type = graceActionType;
    if (key) completedEpochs.add(key);
    clearGrace();
    onEmit('compact_cancelled', { reason: reasonPrefix === 'typing' ? `typing:${type}` : (type || reasonPrefix), epochKey: key });
    return true;
  }

  function tick({ snap, vm, nowMs, streaming, autoOn }) {
    if (!vm?.hasData || snap.nativeActionPending === true || !isForegroundComposer()) { clearGrace(); return; }
    if (streaming || hasBlockingTakeover()) { clearGrace(); return; }

    const fgKey = `fg:${snap.conversationId || ''}:${snap.lastPlannerAtMs || 0}`;
    const ed = findMainEditor();
    const editorEmpty = ed ? editorText(ed).length === 0 : false;
    const lastTypingAt = getTypingTs();
    const recentlyTyped = lastTypingAt > 0 && (nowMs - lastTypingAt) < (Number(snap.userTypingCooldownSeconds) || 30) * 1000;

    let desiredType = '';
    let desiredKey = '';
    const desiredGraceSec = Number(snap.autoCompactGraceSeconds) || 10;

    if (!doc.hidden && autoOn && !actionBusy && editorEmpty && !recentlyTyped && !snap.isPostCompactEstimate) {
      if (!vm.isExpired && !completedEpochs.has(fgKey) && nowMs >= (localRetryAfterMs.get(fgKey) || 0)) {
        if (vm.idleCompactEnabled && vm.tier !== 'light' && vm.idleSec >= vm.compactTriggerSec && !hasQueuedCommand('compact')) {
          desiredType = 'fg-compact'; desiredKey = fgKey;
        } else if (
          vm.tier === 'light' && !vm.keepAliveSkipped && vm.total >= vm.minKeepWarm &&
          vm.idleSec >= vm.actionAtSec && vm.curPings < vm.maxPings &&
          !hasQueuedCommand('keepalive', snap.keepWarmPrompt)
        ) {
          desiredType = 'fg-keepalive'; desiredKey = fgKey;
        }
      }
    }

    if (!desiredType) { clearGrace(); return; }

    if (graceEpochKey !== desiredKey || graceActionType !== desiredType || graceDeadlineMs <= 0) {
      graceEpochKey = desiredKey; graceActionType = desiredType;
      graceDeadlineMs = nowMs + desiredGraceSec * 1000;
    }
    const leftGrace = Math.ceil((graceDeadlineMs - nowMs) / 1000);
    if (leftGrace > 0) {
      const label = desiredType === 'fg-compact'
        ? `${leftGrace}s 后自动 /compact`
        : `${leftGrace}s 后自动保活 (${vm.curPings + 1}/${vm.maxPings})`;
      onBanner(label);
      return;
    }

    completedEpochs.add(desiredKey);
    const runType = desiredType;
    clearGrace();

    actionBusy = true;
    const expectedCid = String(snap.conversationId || '').trim();
    const shouldAbort = () => !isForegroundComposer() || getEffectiveSnap()?.nativeActionPending === true;
    const job = runType === 'fg-compact'
      ? submitCompactCommand({ requireEmpty: true, instruction: snap.compactInstruction || '', expectedCid, shouldAbort })
      : submitKeepWarmPrompt(snap.keepWarmPrompt || '[cache-keepalive] 仅回复 ok，不要调用任何工具。', { requireEmpty: true, expectedCid, shouldAbort });
    job.then((res) => {
      if (res.ok) {
        localRetryAfterMs.delete(desiredKey);
        onEmit(runType === 'fg-compact' ? 'auto_compact_fg' : 'fg_keepalive', {
          totalContextTokens: vm.total, contextPct: vm.pct, tier: vm.tier,
          reason: res.promotedFromQueue ? 'promoted-from-queue' : '', epochKey: desiredKey,
        });
        const okMsg = runType === 'fg-compact'
          ? (res.promotedFromQueue ? '✓ 已立即 /compact（跳过排队）' : '✓ 已自动 /compact')
          : (res.promotedFromQueue ? `✓ 已立即保活 (${vm.curPings + 1}/${vm.maxPings})` : `✓ 已保活 (${vm.curPings + 1}/${vm.maxPings})`);
        onFlash(okMsg, 5000);
      } else {
        const stuckInQueue = res.reason === 'queued-not-sent' || res.reason === 'queued-streaming';
        if (!stuckInQueue) {
          completedEpochs.delete(desiredKey);
          localRetryAfterMs.set(desiredKey, Date.now() + 60_000);
        }
        onFlash(stuckInQueue ? formatCompactSkipReason(res.reason) : `已跳过 (${res.reason})`, 4000);
      }
    }).finally(() => { actionBusy = false; });
  }

  return {
    tick,
    clearGrace,
    cancelActiveGrace,
    isBusy: () => actionBusy,
    setBusy: (v) => { actionBusy = Boolean(v); },
  };
}
