#!/usr/bin/env node
import { computeTelemetryStats } from '../lib/stats.mjs';
import { getPluginDataDir } from '../lib/config.mjs';
import { resetProfileCalibration } from '../lib/adaptive-ttl.mjs';

function fmtTok(n) {
  const v = Number(n) || 0;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${Math.round(v / 1_000)}k`;
  return String(Math.round(v));
}

function fmtMin(sec) {
  const s = Math.max(0, Number(sec) || 0);
  if (!s) return '-';
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const r = Math.round(s % 60);
  return r > 0 ? `${m}m${r}s` : `${m}m`;
}

const args = process.argv.slice(2);
let days = 7;
let asJson = false;
let resetTtlId = '';
let dataDir = getPluginDataDir();

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--days' && args[i + 1]) days = Number(args[++i]) || 7;
  else if (args[i] === '--all') days = 0;
  else if (args[i] === '--json') asJson = true;
  else if (args[i] === '--reset-ttl' && args[i + 1]) resetTtlId = String(args[++i]).trim();
  else if (args[i] === '--data-dir' && args[i + 1]) dataDir = args[++i];
}

if (resetTtlId) {
  const res = resetProfileCalibration(resetTtlId, { dataDir });
  if (asJson) {
    console.log(JSON.stringify(res, null, 2));
  } else if (res.ok) {
    console.log(`已重置实测 TTL 校准为默认档: ${res.resetIds.join(', ')}`);
  } else {
    console.error(`重置失败: ${res.reason}`);
    process.exit(1);
  }
  process.exit(0);
}

const st = computeTelemetryStats({ dataDir, days });

if (asJson) {
  console.log(JSON.stringify(st, null, 2));
  process.exit(0);
}

const winLabel = days > 0 ? `最近 ${days} 天` : '全量累计';
const hitTxt = st.overallCacheHitRate === null ? 'N/A' : `${(st.overallCacheHitRate * 100).toFixed(1)}%`;

console.log(`=== Context Guard 缓存与省钱战报 (${winLabel}) ===`);
console.log(`统计轮次: ${st.turnsCount} 轮 | 综合缓存命中率: ${hitTxt}`);
console.log(
  `累计缓存读: ${fmtTok(st.totalCacheReadTokens)} | 增量工作消耗: ${fmtTok(st.totalWorkNetTokens)} | 冷重灌: ${fmtTok(st.totalColdRefillTokens)}`,
);
console.log('');
console.log('--- 自动与手动守护动作 ---');
console.log(
  `自动压缩: ${st.actions.autoCompactTotal} 次 (前台 ${st.actions.autoCompactFgCount} / 后台闪切 ${st.actions.autoCompactDetourCount}) | ` +
  `手动/聚焦压缩: ${st.actions.manualCompactCount + st.actions.focusCompactCount} 次 (其中聚焦 ${st.actions.focusCompactCount}) | 取消: ${st.actions.compactCancelledCount}`,
);
console.log(
  `轻保活: ${st.actions.keepAliveTotal} 次 (前台 ${st.actions.fgKeepAliveCount} / 后台API ${st.actions.bgKeepAliveCount} / 后台闪切 ${st.actions.bgKeepAliveDetourCount} / 抢救 ${st.actions.bgRescueCount}) | ` +
  `绕道跳过/失败: ${st.actions.detourSkippedCount}/${st.actions.detourFailedCount}`,
);
console.log(
  `保守估算省下冷重灌: ${fmtTok(st.savings.estimatedSavedRefillTokens)} tokens | 保活护航上下文: ${fmtTok(st.savings.keepAliveProtectedTokens)} tokens`,
);
console.log(
  `早冷失校准触发: ${st.actions.earlyEvictionCount} 次 | 短间隔前缀变动过滤: ${st.actions.prefixInvalidationCount} 次`,
);
console.log('');
console.log('--- 各模型实测 TTL 档位 ---');
for (const p of st.modelTtlProfiles) {
  const tag = p.isCalibrated ? '实测校准' : '默认档';
  console.log(
    `• ${p.label} (${p.id}): 失效 ${fmtMin(p.expirySec)} [${tag}, 默认 ${fmtMin(p.defaultExpirySec)}] | ` +
    `压缩线 ${fmtMin(p.compactIdleHeavySec)}/${fmtMin(p.compactIdleModerateSec)} | ` +
    `早失 ${p.earlyEvictionCount} 次 | 最长热命中 ${fmtMin(p.longestWarmHitSec)}`,
  );
}
if (st.modelBreakdown.length > 0) {
  console.log('');
  console.log('--- 各模型消耗明细 ---');
  for (const m of st.modelBreakdown) {
    const h = m.cacheHitRate === null ? 'N/A' : `${(m.cacheHitRate * 100).toFixed(1)}%`;
    console.log(
      `• ${m.model}: ${m.turns} 轮 | 命中 ${h} | 缓存读 ${fmtTok(m.cacheReadTokens)} | 最高上下文 ${fmtTok(m.maxContextTokens)}`,
    );
  }
}
