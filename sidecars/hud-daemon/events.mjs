// Processes drained frontend HUD telemetry & control commands (keepalive preferences and TTL reset).
import { isUuid } from '../../lib/core/format.mjs';
import { appendJsonlCapped } from '../../lib/core/fs-store.mjs';
import { getTelemetryPath, setBackgroundKeepAlive, setHudLanguage } from '../../lib/infra/config.mjs';
import { saveAutoPref, saveBgKeepAlivePref, saveLastAutoMode, saveKeepAliveSkip } from '../../lib/infra/brain-store.mjs';
import { resetProfileCalibration } from '../../lib/infra/calibration-store.mjs';
import { logLine } from './runtime.mjs';

export const ALLOWED_HUD_EVENTS = new Set([
  'auto_compact_fg',
  'fg_keepalive',
  'manual_compact',
  'focus_compact',
  'compact_cancelled',
  'reset_ttl_profile',
  'set_keepalive_skip',
  'set_background_keepalive',
  'set_session_auto_mode',
  'set_hud_language',
]);

export function recordHudFrontendEvents(
  events,
  _cfg,
  { dataDir, onStatsDirty, onKeepAliveSkipUpdated },
) {
  if (!Array.isArray(events) || events.length === 0) return;
  let recorded = 0;

  for (const ev of events) {
    const name = String(ev?.event || '');
    if (!ALLOWED_HUD_EVENTS.has(name)) continue;
    const nowMs = Date.now();

    if (name === 'set_session_auto_mode') {
      const mode = String(ev.mode || '');
      if (!['on', 'bg', 'off'].includes(mode)) continue;
      const targetCid = String(ev.conversationId || '').trim();
      if (isUuid(targetCid)) {
        saveAutoPref(dataDir, targetCid, mode !== 'off');
        saveBgKeepAlivePref(dataDir, targetCid, mode === 'bg');
      }
      if (ev.updateDefault === true) saveLastAutoMode(dataDir, mode);
      logLine(`HUD set_session_auto_mode cid=${targetCid ? targetCid.slice(0, 8) : '-'} mode=${mode} default=${ev.updateDefault === true}`, dataDir);
      continue;
    }

    if (name === 'set_hud_language') {
      const lang = String(ev.language || '').trim().toLowerCase();
      if (['auto', 'zh', 'en'].includes(lang)) {
        const saved = setHudLanguage(dataDir, lang);
        logLine(`HUD set_hud_language lang=${lang} saved=${saved}`, dataDir);
      }
      continue;
    }

    if (name === 'set_background_keepalive') {
      if (typeof ev.enabled === 'boolean') {
        const saved = setBackgroundKeepAlive(dataDir, ev.enabled);
        logLine(`HUD set_background_keepalive enabled=${ev.enabled} saved=${saved}`, dataDir);
      }
      continue;
    }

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
  }

  if (recorded > 0) onStatsDirty?.();
}
