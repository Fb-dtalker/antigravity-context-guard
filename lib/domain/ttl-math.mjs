// Pure adaptive TTL calibration bounds, shrink math, and warm-hit relaxation math.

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

export function computeRelaxedProfile({ profileId, effectiveExpiry, defaultProfile, gapSec, consecutiveWarmHits, relaxAfter = 3 }) {
  const { maxRelaxExpiry } = getProfileBounds(profileId);
  const relaxCapExpiry = Math.max(Number(defaultProfile?.expirySec) || 1800, maxRelaxExpiry);
  const defaultAction = Math.max(Number(defaultProfile?.actionAtSec) || 1200, Math.round(relaxCapExpiry * 0.78));
  const defaultWarn = Math.max(Number(defaultProfile?.warnAtSec) || 960, Math.round(defaultAction * 0.80));

  if (effectiveExpiry >= relaxCapExpiry || gapSec < effectiveExpiry * 0.85) {
    return { relaxed: false, nextConsecutiveWarm: consecutiveWarmHits };
  }

  const nextCount = (Number(consecutiveWarmHits) || 0) + 1;
  if (nextCount < Math.max(2, Number(relaxAfter) || 3)) {
    return { relaxed: false, nextConsecutiveWarm: nextCount };
  }

  const expirySec = Math.min(relaxCapExpiry, Math.round(effectiveExpiry * 1.15));
  const actionAtSec = Math.min(defaultAction, Math.round(expirySec * 0.80));
  const warnAtSec = Math.min(defaultWarn, Math.round(actionAtSec * 0.80));
  return { relaxed: true, nextConsecutiveWarm: 0, patch: { expirySec, actionAtSec, warnAtSec } };
}
