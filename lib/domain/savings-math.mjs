// Pure realized-savings timeline reducer (zero fake constants; only counts measured follow-up turns).

const COMPACT_EVENTS = new Set([
  'auto_compact_fg',
  'auto_compact_detour',
  'auto_compact_native',
  'manual_compact',
  'focus_compact',
]);

const KEEPALIVE_EVENTS = new Set([
  'fg_keepalive',
  'bg_keepalive',
  'bg_keepalive_detour',
  'bg_rescue_keepalive',
]);

const DEFAULT_KEEPALIVE_COST_TOKENS = 2_200;
const MAX_KEEPALIVE_REDEEM_WINDOW_MS = 60 * 60_000;

export function computeRealizedSavings(records = []) {
  const pendingCompact = new Map();
  const pendingKeepAlive = new Map();

  let compactsVerifiedCount = 0;
  let verifiedCompactReducedTokens = 0;
  let keepAliveCyclesCount = 0;
  let keepAliveRedeemedCount = 0;
  let keepAliveExpiredCount = 0;
  let keepAliveFailedCount = 0;
  let verifiedKeepAliveSavedTokens = 0;
  let keepAliveCostTokens = 0;

  for (const rec of records) {
    const ev = String(rec?.event || '');
    const cid = String(rec?.conversationId || '').trim();
    const tsMs = rec?.ts ? Date.parse(rec.ts) : 0;

    if (!ev) {
      if (rec?.isPostCompactEstimate || !cid) continue;
      const isKaStop = (Number(rec.consecutiveKeepAlivePings) || 0) > 0;

      if (isKaStop) {
        const pk = pendingKeepAlive.get(cid);
        if (pk) {
          if ((Number(rec.turnColdRefillTokens) || 0) > 0) {
            pk.failed = true;
            keepAliveFailedCount += 1;
          }
          const actualNet = Math.max(0, Number(rec.turnWorkNetTokens) || 0);
          if (actualNet > 0 && pk.usedDefaultCost) {
            pk.cost = Math.max(0, pk.cost - DEFAULT_KEEPALIVE_COST_TOKENS + actualNet);
            pk.usedDefaultCost = false;
          }
        }
        continue;
      }

      const pc = pendingCompact.get(cid);
      if (pc) {
        const dtSec = tsMs && pc.tsMs ? (tsMs - pc.tsMs) / 1000 : 999;
        const isCompactSelfStop = (Number(rec.turnInvocations) || 0) === 0 && dtSec < 90;
        if (!isCompactSelfStop) {
          const afterTok = Math.max(0, Number(rec.totalContextTokens) || 0);
          verifiedCompactReducedTokens += Math.max(0, pc.beforeTok - afterTok);
          compactsVerifiedCount += 1;
          pendingCompact.delete(cid);
        }
      }

      const pk = pendingKeepAlive.get(cid);
      if (pk) {
        const warmHit =
          (Number(rec.turnCacheReadTokens) || 0) > 0 &&
          (Number(rec.turnColdRefillTokens) || 0) === 0 &&
          (rec.rollingCacheHitRate == null || rec.rollingCacheHitRate >= 0.5);
        const withinWindow = !tsMs || !pk.lastTsMs || (tsMs - pk.lastTsMs) <= MAX_KEEPALIVE_REDEEM_WINDOW_MS;
        if (!pk.failed && warmHit && withinWindow) {
          const capCtx = pk.ctx || Math.max(0, Number(rec.totalContextTokens) || 0);
          const protectedCtx = Math.min(capCtx, Math.max(0, Number(rec.turnCacheReadTokens) || 0));
          verifiedKeepAliveSavedTokens += Math.max(0, protectedCtx - pk.cost);
          keepAliveRedeemedCount += 1;
        } else if (!pk.failed) {
          keepAliveExpiredCount += 1;
        }
        keepAliveCostTokens += pk.cost;
        pendingKeepAlive.delete(cid);
      }
      continue;
    }

    if (COMPACT_EVENTS.has(ev)) {
      if (cid) {
        pendingCompact.set(cid, { beforeTok: Math.max(0, Number(rec.totalContextTokens) || 0), tsMs });
        const staleKa = pendingKeepAlive.get(cid);
        if (staleKa) {
          if (!staleKa.failed) keepAliveExpiredCount += 1;
          keepAliveCostTokens += staleKa.cost;
          pendingKeepAlive.delete(cid);
        }
      }
    } else if (KEEPALIVE_EVENTS.has(ev)) {
      if (!cid) continue;
      if (rec.cacheHitRate != null && rec.cacheHitRate < 0.5) {
        keepAliveFailedCount += 1;
        keepAliveCostTokens += Math.max(0, Number(rec.inputTokens) || 0);
        continue;
      }
      const existing = pendingKeepAlive.get(cid);
      const cur = existing || { pings: 0, cost: 0, ctx: 0, lastTsMs: 0, failed: false, usedDefaultCost: false };
      if (!existing) keepAliveCyclesCount += 1;
      const measuredIn = Math.max(0, Number(rec.inputTokens) || 0);
      cur.pings += 1;
      cur.cost += measuredIn > 0 ? measuredIn : DEFAULT_KEEPALIVE_COST_TOKENS;
      cur.usedDefaultCost = measuredIn === 0;
      cur.ctx = Math.max(cur.ctx, Math.max(0, Number(rec.totalContextTokens) || 0));
      cur.lastTsMs = tsMs;
      pendingKeepAlive.set(cid, cur);
    }
  }

  for (const pk of pendingKeepAlive.values()) {
    if (!pk.failed) keepAliveExpiredCount += 1;
    keepAliveCostTokens += pk.cost;
  }

  return {
    compactsVerifiedCount,
    compactsPendingFollowUpCount: pendingCompact.size,
    verifiedCompactReducedTokens,
    keepAliveCyclesCount,
    keepAliveRedeemedCount,
    keepAliveExpiredCount,
    keepAliveFailedCount,
    verifiedKeepAliveSavedTokens,
    keepAliveCostTokens,
    verifiedTotalSavedTokens: verifiedCompactReducedTokens + verifiedKeepAliveSavedTokens,
  };
}
