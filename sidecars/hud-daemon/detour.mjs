// Multi-window host eligibility & detour compact/keepalive assignment.
import { isUuid } from '../../lib/core/format.mjs';
import { selectDetourCompactTarget } from '../../lib/domain/bg-policy.mjs';

export function selectDetourAssignmentForPages(
  pageEntries,
  evaluatedBgItems,
  { cooldownUntilByConv = null, nowMs = Date.now(), globalIdleBeforeDetourSec = 60 } = {},
) {
  const entries = Array.isArray(pageEntries) ? pageEntries : [];
  if (!entries.length || !Array.isArray(evaluatedBgItems) || evaluatedBgItems.length === 0) {
    return { targetByWsUrl: new Map(), assignedTarget: null };
  }

  // Defer detour globally whenever ANY visible Antigravity window had recent user input
  const visibleEntries = entries.filter((p) => !p.hidden);
  const idleValues = visibleEntries
    .map((p) => (typeof p.globalIdleSec === 'number' && Number.isFinite(p.globalIdleSec) ? p.globalIdleSec : null))
    .filter((v) => v !== null);
  if (idleValues.length > 0 && Math.min(...idleValues) < globalIdleBeforeDetourSec) {
    return { targetByWsUrl: new Map(), assignedTarget: null };
  }

  const eligibleHosts = visibleEntries
    .filter((p) => isUuid(p.cid) && !p.streaming && p.editorEmpty && !p.detourBusy)
    .sort((a, b) => (Number(b.globalIdleSec) || 0) - (Number(a.globalIdleSec) || 0));

  for (const host of eligibleHosts) {
    const candidate = selectDetourCompactTarget(evaluatedBgItems, {
      visibleSidebarIds: host.sidebarIds,
      cooldownUntilByConv,
      nowMs,
    });
    if (candidate && candidate.conversationId !== host.cid && !host.visibleCids?.has?.(candidate.conversationId)) {
      return { targetByWsUrl: new Map([[host.wsUrl, candidate]]), assignedTarget: candidate };
    }
  }
  return { targetByWsUrl: new Map(), assignedTarget: null };
}
