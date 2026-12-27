// Foreground 3-tier & background detour auto-execution state machine with bounded retry.

function createAutoRunner({ onBanner, onClearBanner, onEmit, onFlash, onDetourBusy, getActivityTs, getTypingTs }) {
  let graceDeadlineMs = 0;
  let graceEpochKey = '';
  let graceActionType = '';
  let graceTargetTitle = '';
  let actionBusy = false;
  let detourBusy = false;
  const completedEpochs = new Set();
  const localRetryAfterMs = new Map();

  function clearGrace() {
    graceDeadlineMs = 0; graceEpochKey = ''; graceActionType = ''; graceTargetTitle = '';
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

  function cancelDetourGraceIfActive() {
    if ((graceActionType === 'bg-detour-compact' || graceActionType === 'bg-detour-keepalive') && graceDeadlineMs > 0) {
      clearGrace();
      return true;
    }
    return false;
  }

  function tick({ snap, vm, nowMs, streaming, autoOn }) {
    if (!vm?.hasData || detourBusy) return;
    if (streaming || hasBlockingTakeover()) { clearGrace(); return; }

    const fgKey = `fg:${snap.conversationId || ''}:${snap.lastPlannerAtMs || 0}`;
    const ed = findMainEditor();
    const editorEmpty = ed ? editorText(ed).length === 0 : false;
    const lastTypingAt = getTypingTs();
    const recentlyTyped = lastTypingAt > 0 && (nowMs - lastTypingAt) < (Number(snap.userTypingCooldownSeconds) || 30) * 1000;
    const globalIdleSec = Math.max(0, (nowMs - getActivityTs()) / 1000);

    let desiredType = '';
    let desiredKey = '';
    let desiredGraceSec = Number(snap.autoCompactGraceSeconds) || 10;
    let detourTarget = null;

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

    const dt = snap.detourCompactTarget;
    const dtKey = dt ? `detour:${dt.epochKey}` : '';
    if (
      !desiredType && dt && snap.backgroundDetourEnabled !== false && !doc.hidden && !actionBusy && editorEmpty &&
      globalIdleSec >= (Number(snap.globalIdleBeforeDetourSec) || 60) &&
      !completedEpochs.has(dtKey) && nowMs >= (localRetryAfterMs.get(dtKey) || 0)
    ) {
      desiredType = dt.detourKind === 'keepalive' ? 'bg-detour-keepalive' : 'bg-detour-compact';
      desiredKey = dtKey;
      desiredGraceSec = Number(snap.detourGraceSeconds) || 5;
      detourTarget = dt;
    }

    if (!desiredType) { clearGrace(); return; }

    if (graceEpochKey !== desiredKey || graceActionType !== desiredType || graceDeadlineMs <= 0) {
      graceEpochKey = desiredKey; graceActionType = desiredType; graceTargetTitle = detourTarget?.title || '';
      graceDeadlineMs = nowMs + desiredGraceSec * 1000;
    }
    const leftGrace = Math.ceil((graceDeadlineMs - nowMs) / 1000);
    if (leftGrace > 0) {
      const label = desiredType === 'fg-compact'
        ? `${leftGrace}s 后自动 /compact`
        : (desiredType === 'fg-keepalive'
          ? `${leftGrace}s 后自动保活 (${vm.curPings + 1}/${vm.maxPings})`
          : (desiredType === 'bg-detour-keepalive'
            ? `${leftGrace}s 后后台保活「${graceTargetTitle.slice(0, 14)}」(${detourTarget?.pingNumber || 1}/${detourTarget?.maxPings || 2})`
            : `${leftGrace}s 后后台压缩「${graceTargetTitle.slice(0, 14)}」(${detourTarget?.contextPct || 0}%)`));
      onBanner(label);
      return;
    }

    completedEpochs.add(desiredKey);
    const runType = desiredType;
    const runTarget = detourTarget;
    clearGrace();

    if ((runType === 'bg-detour-compact' || runType === 'bg-detour-keepalive') && runTarget) {
      const isKa = runType === 'bg-detour-keepalive';
      executeDetourCompact(runTarget, {
        getActivityTs,
        keepWarmPrompt: snap.keepWarmPrompt || '[cache-keepalive] 仅回复 ok，不要调用任何工具。',
        onStateChange: (busy) => { detourBusy = busy; actionBusy = busy; onDetourBusy(busy); },
      }).then((res) => {
        if (res.ok) {
          localRetryAfterMs.delete(desiredKey);
          onEmit(isKa ? 'bg_keepalive_detour' : 'auto_compact_detour', {
            conversationId: runTarget.conversationId, title: runTarget.title, model: runTarget.model || '',
            totalContextTokens: runTarget.totalContextTokens || 0, contextPct: runTarget.contextPct || 0,
            tier: runTarget.tier || '', reason: res.promotedFromQueue ? 'promoted-from-queue' : '',
            epochKey: runTarget.epochKey || '',
          });
          onFlash(isKa ? `✓ 已后台保活「${runTarget.title.slice(0, 16)}」` : `✓ 已后台自动压「${runTarget.title.slice(0, 16)}」`, 6000);
        } else {
          const stuckInQueue = res.reason === 'queued-not-sent' || res.reason === 'queued-streaming';
          if (!stuckInQueue) {
            completedEpochs.delete(desiredKey);
            localRetryAfterMs.set(desiredKey, Date.now() + (res.reason === 'user-interrupted' ? 60_000 : 300_000));
          }
          onEmit('detour_failed', {
            conversationId: runTarget.conversationId, title: runTarget.title, model: runTarget.model || '',
            totalContextTokens: runTarget.totalContextTokens || 0, contextPct: runTarget.contextPct || 0,
            tier: runTarget.tier || '', reason: res.reason || 'unknown', epochKey: runTarget.epochKey || '',
          });
          onFlash(`${isKa ? '后台保活' : '后台压缩'}已跳过 (${res.reason})`, 4000);
        }
      });
      return;
    }

    actionBusy = true;
    const expectedCid = String(snap.conversationId || '').trim();
    const job = runType === 'fg-compact'
      ? submitCompactCommand({ requireEmpty: true, instruction: snap.compactInstruction || '', expectedCid })
      : submitKeepWarmPrompt(snap.keepWarmPrompt || '[cache-keepalive] 仅回复 ok，不要调用任何工具。', { requireEmpty: true, expectedCid });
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
    cancelDetourGraceIfActive,
    isBusy: () => actionBusy,
    isDetourBusy: () => detourBusy,
    setBusy: (v) => { actionBusy = Boolean(v); },
  };
}
