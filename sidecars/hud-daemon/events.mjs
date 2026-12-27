// Processes drained frontend HUD telemetry & control commands (skip keepalive, reset TTL, cooldowns).
import { isUuid } from '../../lib/core/format.mjs';
import { appendJsonlCapped } from '../../lib/core/fs-store.mjs';
import { getTelemetryPath } from '../../lib/infra/config.mjs';
import { saveKeepAliveSkip } from '../../lib/infra/brain-store.mjs';
import { resetProfileCalibration } from '../../lib/infra/calibration-store.mjs';
import { logLine } from './runtime.mjs';

export const ALLOWED_HUD_EVENTS = new Set([
  'auto_compact_fg',
  'auto_compact_detour',
  'fg_keepalive',
  'bg_keepalive_detour',
  'manual_compact',
  'focus_compact',
  'compact_cancelled',
  'detour_failed',
  'detour_skipped',
  'reset_ttl_profile',
  'set_keepalive_skip',
]);

export function recordHudFrontendEvents(
  events,
  cfg,
  { dataDir, detourCooldownUntil, onStatsDirty, onKeepAliveSkipUpdated },
) {
  if (!Array.isArray(events) || events.length === 0) return;
  const cooldownSec = Math.max(30, Number(cfg?.idleAutoCompact?.detourFailureCooldownSec) || 300);
  let recorded = 0;

  for (const ev of events) {
    const name = String(ev?.event || '');
    if (!ALLOWED_HUD_EVENTS.has(name)) continue;
    const nowMs = Date.now();

    if (name === 'reset_ttl_profile') {
      const pid = String(ev.profileId || '').trim();
      if (pid) {
        const r = resetProfileCalibration(pid, { dataDir, nowMs });
        logLine(`HUD reset_ttl_profile profileId=${pid} ok=${r.ok} resetIds=${(r.resetIds || []).join(',')}`, dataDir);
        recorded += 1;
      }
      continue;
    }

    if (name === 'set_keepalive_skip') {
      const targetCid = String(ev.conversationId || '').trim();
      const skipEpochMs = Math.max(0, Math.floor(Number(ev.skipEpochMs) || 0));
      if (isUuid(targetCid)) {
        saveKeepAliveSkip(dataDir, targetCid, skipEpochMs);
        logLine(`HUD set_keepalive_skip cid=${targetCid.slice(0, 8)} skipEpochMs=${skipEpochMs}`, dataDir);
        onKeepAliveSkipUpdated?.(targetCid, skipEpochMs);
      }
      continue;
    }

    const cid = String(ev.conversationId || '');
    const row = {
      ts: ev.ts || new Date(nowMs).toISOString(),
      event: name,
      conversationId: cid,
      title: String(ev.title || '').slice(0, 60),
      model: String(ev.model || ''),
      totalContextTokens: Math.max(0, Number(ev.totalContextTokens) || 0),
      contextPct: Math.max(0, Number(ev.contextPct) || 0),
      tier: String(ev.tier || ''),
      reason: String(ev.reason || ''),
      presetId: String(ev.presetId || ''),
      focused: Boolean(ev.focused),
      epochKey: String(ev.epochKey || ''),
    };
    appendJsonlCapped(getTelemetryPath(dataDir), row);
    recorded += 1;

    logLine(
      `HUD event ${name} cid=${cid ? cid.slice(0, 8) : '-'} ctx=${row.contextPct}% (${row.totalContextTokens} tok)` +
      (row.reason ? ` reason=${row.reason}` : '') +
      (row.presetId ? ` preset=${row.presetId}` : ''),
      dataDir,
    );

    if ((name === 'detour_failed' || name === 'detour_skipped') && cid) {
      const effCd = row.reason === 'user-interrupted' ? Math.min(60, cooldownSec) : cooldownSec;
      detourCooldownUntil.set(cid, nowMs + effCd * 1000);
      if (row.epochKey) detourCooldownUntil.set(row.epochKey, nowMs + effCd * 1000);
    } else if ((name === 'auto_compact_detour' || name === 'bg_keepalive_detour') && cid) {
      detourCooldownUntil.delete(cid);
    }
  }

  if (recorded > 0) onStatsDirty?.();
}
