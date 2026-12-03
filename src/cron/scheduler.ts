import cron from 'node-cron';
import { config } from '../config.js';
import type { WorklogDatabase } from '../db/sqlite.js';
import {
  runDailyReport,
  runScanAndSummarize,
  runScanOnly,
} from '../services/pipeline.js';

export function startCronScheduler(db: WorklogDatabase): void {
  const scanCron = config.cronSchedule.trim();
  if (scanCron && scanCron.toLowerCase() !== 'off') {
    if (!cron.validate(scanCron)) {
      console.warn(`[cron] 无效的 CRON_SCHEDULE 表达式: "${scanCron}"`);
    } else {
      console.log(
        `[cron] 已启动定时增量扫描 (${scanCron}, LLM分析=${config.cronScanAnalyze}, 群提醒=${config.cronScanNotify})`,
      );
      cron.schedule(scanCron, async () => {
        try {
          console.log('[cron] 开始定时增量扫描...');
          if (config.cronScanAnalyze) {
            const result = await runScanAndSummarize(db, {
              notifyBot: config.cronScanNotify,
            });
            console.log(
              `[cron] 扫描+整理完成: 原始 ${result.rawCount} 条 -> 新增节点 ${result.insertedItems.length} 条, 提醒: ${result.botMessage}`,
            );
          } else {
            const scanRes = await runScanOnly(db);
            console.log(
              `[cron] 增量扫描完成 (0 Token): 提取 ${scanRes.rawCount} 条, 新增入库 ${scanRes.newRawInserted} 条, 待分析块 ${scanRes.pendingBlocks.length} 个`,
            );
          }
        } catch (err) {
          console.error('[cron] 定时增量扫描失败:', err);
        }
      });
    }
  }

  const dailyCron = config.dailyReportCron.trim();
  if (dailyCron && dailyCron.toLowerCase() !== 'off') {
    if (!cron.validate(dailyCron)) {
      console.warn(`[cron] 无效的 DAILY_REPORT_CRON 表达式: "${dailyCron}"`);
    } else {
      console.log(`[cron] 已启动每日日报汇报任务 (${dailyCron})`);
      cron.schedule(dailyCron, async () => {
        try {
          console.log('[cron] 检查当天工作日志并生成日报...');
          const result = await runDailyReport(db, { notify: true });
          console.log(`[cron] 日报结果: ${result.message}`);
        } catch (err) {
          console.error('[cron] 每日日报任务执行失败:', err);
        }
      });
    }
  }
}
