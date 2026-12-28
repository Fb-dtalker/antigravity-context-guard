// Pure adaptive TTL calibration bounds, eviction debounce, shrink math, and warm-hit relaxation.

const DEFAULT_EVICTION_WINDOW_MS = 24 * 3600 * 1000;

export function getProfileBounds(profileId) {
  if (profileId === 'claude' || profileId === 'gemini-hydrogen') {
    return { minGapForEarlyEviction: 90, floorExpiry: 180, maxRelaxExpiry: profileId === 'claude' ? 300 : 360 };
  }
  if (profileId === 'gemini-neon') {
    // Cold misses under 8m on Neon are typically prefix edits (rules/skills/MCP) rather than TTL expiry.
    return { minGapForEarlyEviction: 480, floorExpiry: 900, maxRelaxExpiry: 3600 };
  }
  if (profileId === 'gemini-carbon') {
    return { minGapForEarlyEviction: 360, floorExpiry: 600, maxRelaxExpiry: 1800 };
  }
  return { minGapForEarlyEviction: 300, floorExpiry: 600, maxRelaxExpiry: 1800 };
}

export function evaluateEvictionDebounce({
  recentMissesMs = [],
  nowMs = Date.now(),
  windowMs = DEFAULT_EVICTION_WINDOW_MS,
  minEvictionsToShrink = 2,
}) {
  const threshold = Math.max(1, Number(minEvictionsToShrink) || 1);
  const cutoff = nowMs - Math.max(60_000, Number(windowMs) || DEFAULT_EVICTION_WINDOW_MS);
  const pruned = (Array.isArray(recentMissesMs) ? recentMissesMs : [])
    .map((x) => Number(x))
    .filter((x) => Number.isFinite(x) && x >= cutoff && x <= nowMs + 60_000);
  pruned.push(nowMs);
  const capped = pruned.slice(-10);
  return {
    confirmed: capped.length >= threshold,
    count: capped.length,
    threshold,
    recentMissesMs: capped.length >= threshold ? [] : capped,
  };
}

export function computeShrunkProfile({ profile, gapSec, safetyFactor = 0.92 }) {
  const { floorExpiry } = getProfileBounds(profile.id);
  const oldExpiry = Math.max(floorExpiry, Number(profile.expirySec) || 1800);
  const oldAction = Math.max(90, Number(profile.actionAtSec || profile.warnAtSec) || Math.round(oldExpiry * 0.75));
  const oldWarn = Math.max(60, Number(profile.warnAtSec) || Math.round(oldAction * 0.8));

  const targetExpiry = Math.round(gapSec * safetyFactor);
  const newExpirySec = Math.max(floorExpiry, Math.min(oldExpiry - 30, targetExpiry));
  const actionFloor = Math.max(120, Math.round(floorExpiry * 0.70));
  const newActionAtSec = Math.max(actionFloor, Math.min(oldAction, Math.round(newExpirySec * 0.80)));
  const newWarnAtSec = Math.max(60, Math.min(oldWarn, Math.round(newActionAtSec * 0.80)));

  return {
    oldExpirySec: oldExpiry,
    oldActionAtSec: oldAction,
    oldWarnAtSec: oldWarn,
    newExpirySec,
    newActionAtSec,
    newWarnAtSec,
    changed: newExpirySec < oldExpiry || newActionAtSec < oldAction,
  };
}

export function computeRelaxedProfile({
  profileId,
  effectiveExpiry,
  effectiveActionAtSec = null,
  defaultProfile,
  gapSec,
  consecutiveWarmHits,
  relaxAfter = 3,
  isKeepAlive = false,
}) {
  const { maxRelaxExpiry } = getProfileBounds(profileId);
  const defaultExpiry = Number(defaultProfile?.expirySec) || 1800;
  const belowDefault = effectiveExpiry < defaultExpiry;
  const relaxCapExpiry = (isKeepAlive || belowDefault) ? defaultExpiry : Math.max(defaultExpiry, maxRelaxExpiry);
  const defaultAction = Number(defaultProfile?.actionAtSec) || Math.round(defaultExpiry * 0.78);
  const defaultWarn = Number(defaultProfile?.warnAtSec) || Math.round(defaultAction * 0.80);

  // When shrunk below default, accept warm hits reaching actionAtSec (e.g. 80%) so keep-alive never deadlocks recovery.
  const actionLine = Number(effectiveActionAtSec) > 0 ? Number(effectiveActionAtSec) : Math.round(effectiveExpiry * 0.80);
  const minWarmGap = belowDefault
    ? Math.min(Math.round(effectiveExpiry * 0.85), Math.max(120, Math.round(actionLine - 15)))
    : Math.round(effectiveExpiry * 0.85);

  if (effectiveExpiry >= relaxCapExpiry || gapSec < minWarmGap) {
    return { relaxed: false, nextConsecutiveWarm: consecutiveWarmHits };
  }

  const nextCount = (Number(consecutiveWarmHits) || 0) + 1;
  if (nextCount < Math.max(2, Number(relaxAfter) || 3)) {
    return { relaxed: false, nextConsecutiveWarm: nextCount };
  }

  const expirySec = Math.min(relaxCapExpiry, Math.round(effectiveExpiry * 1.15));
  const actionCap = expirySec <= defaultExpiry ? defaultAction : Math.round(expirySec * 0.80);
  const warnCap = expirySec <= defaultExpiry ? defaultWarn : Math.round(actionCap * 0.80);
  const actionAtSec = Math.min(actionCap, Math.round(expirySec * 0.80));
  const warnAtSec = Math.min(warnCap, Math.round(actionAtSec * 0.80));
  return { relaxed: true, nextConsecutiveWarm: 0, patch: { expirySec, actionAtSec, warnAtSec } };
}
