#!/usr/bin/env node
import { formatK, formatDurationCompact } from '../lib/core/format.mjs';
import { getPluginDataDir } from '../lib/infra/config.mjs';
import { resetProfileCalibration } from '../lib/infra/calibration-store.mjs';
import { computeTelemetryStats } from '../lib/app/stats.mjs';

function parseCliArgs(argv) {
  const opts = { days: 7, asJson: false, resetTtlId: '', dataDir: getPluginDataDir() };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--days' && argv[i + 1]) opts.days = Number(argv[++i]) || 7;
    else if (argv[i] === '--all') opts.days = 0;
    else if (argv[i] === '--json') opts.asJson = true;
    else if (argv[i] === '--reset-ttl' && argv[i + 1]) opts.resetTtlId = String(argv[++i]).trim();
    else if (argv[i] === '--data-dir' && argv[i + 1]) opts.dataDir = argv[++i];
  }
  return opts;
}

function printHumanReport(st, days) {
  const winLabel = days > 0 ? `最近 ${days} 天` : '全量累计';
  const hitTxt = st.overallCacheHitRate === null ? 'N/A' : `${(st.overallCacheHitRate * 100).toFixed(1)}%`;

  console.log(`=== Context Guard 缓存与省钱战报 (${winLabel}) ===`);
  console.log(`统计轮次: ${st.turnsCount} 轮 | 综合缓存命中率: ${hitTxt}`);
  console.log(
    `累计缓存读: ${formatK(st.totalCacheReadTokens)} | 增量工作消耗: ${formatK(st.totalWorkNetTokens)} | 冷重灌: ${formatK(st.totalColdRefillTokens)}`,
  );
  console.log('');
  console.log('--- 自动与手动守护动作 ---');
  console.log(
    `自动压缩: ${st.actions.autoCompactTotal} 次 (前台 ${st.actions.autoCompactFgCount} / 后台原生 ${st.actions.autoCompactNativeCount} / 后台闪切 ${st.actions.autoCompactDetourCount}) | ` +
    `手动/聚焦压缩: ${st.actions.manualCompactCount + st.actions.focusCompactCount} 次 (其中聚焦 ${st.actions.focusCompactCount}) | 取消: ${st.actions.compactCancelledCount}`,
  );
  console.log(
    `轻保活: ${st.actions.keepAliveTotal} 次 (前台 ${st.actions.fgKeepAliveCount} / 后台API ${st.actions.bgKeepAliveCount} / 后台闪切 ${st.actions.bgKeepAliveDetourCount} / 抢救 ${st.actions.bgRescueCount}) | ` +
    `绕道跳过/失败: ${st.actions.detourSkippedCount}/${st.actions.detourFailedCount}`,
  );
  console.log(
    `实测省下重灌总计: ${formatK(st.savings.verifiedTotalSavedTokens)} tokens` +
    ` (压缩实测减负 ${formatK(st.savings.verifiedCompactReducedTokens)} [${st.savings.compactsVerifiedCount} 次兑现 / ${st.savings.compactsPendingFollowUpCount} 次待续]` +
    ` + 保活续命实省 ${formatK(st.savings.verifiedKeepAliveSavedTokens)} [${st.savings.keepAliveRedeemedCount}/${st.savings.keepAliveCyclesCount} 周期兑现, 支出约 ${formatK(st.savings.keepAliveCostTokens)}])`,
  );
  console.log(
    `早冷失校准触发: ${st.actions.earlyEvictionCount} 次 | 短间隔前缀变动过滤: ${st.actions.prefixInvalidationCount} 次`,
  );
  console.log('');
  console.log('--- 各模型实测 TTL 档位 ---');
  for (const p of st.modelTtlProfiles) {
    const tag = p.isCalibrated ? '实测校准' : '默认档';
    console.log(
      `• ${p.label} (${p.id}): 失效 ${formatDurationCompact(p.expirySec)} [${tag}, 默认 ${formatDurationCompact(p.defaultExpirySec)}] | ` +
      `压缩线 ${formatDurationCompact(p.compactIdleHeavySec)}/${formatDurationCompact(p.compactIdleModerateSec)} | ` +
      `早失 ${p.earlyEvictionCount} 次 | 最长热命中 ${formatDurationCompact(p.longestWarmHitSec)}`,
    );
  }
  if (st.modelBreakdown.length > 0) {
    console.log('');
    console.log('--- 各模型消耗明细 ---');
    for (const m of st.modelBreakdown) {
      const h = m.cacheHitRate === null ? 'N/A' : `${(m.cacheHitRate * 100).toFixed(1)}%`;
      console.log(`• ${m.model}: ${m.turns} 轮 | 命中 ${h} | 缓存读 ${formatK(m.cacheReadTokens)} | 最高上下文 ${formatK(m.maxContextTokens)}`);
    }
  }
}

const opts = parseCliArgs(process.argv.slice(2));
if (opts.resetTtlId) {
  const res = resetProfileCalibration(opts.resetTtlId, { dataDir: opts.dataDir });
  if (opts.asJson) console.log(JSON.stringify(res, null, 2));
  else if (res.ok) console.log(`已重置实测 TTL 校准为默认档: ${res.resetIds.join(', ')}`);
  else { console.error(`重置失败: ${res.reason}`); process.exit(1); }
  process.exit(0);
}

const st = computeTelemetryStats({ dataDir: opts.dataDir, days: opts.days });
if (opts.asJson) console.log(JSON.stringify(st, null, 2));
else printHumanReport(st, opts.days);
