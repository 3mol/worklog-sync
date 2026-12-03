import cron from 'node-cron';
import { config } from '../config.js';
import type { WorklogDatabase } from '../db/sqlite.js';
import { runDailyReport, runScanAndSummarize } from '../services/pipeline.js';

export function startCronScheduler(db: WorklogDatabase): void {
  if (config.cronSchedule) {
    if (!cron.validate(config.cronSchedule)) {
      console.warn(`[cron] 无效的 CRON_SCHEDULE 表达式: "${config.cronSchedule}"`);
    } else {
      console.log(`[cron] 已启动定时扫描任务 (${config.cronSchedule})`);
      cron.schedule(config.cronSchedule, async () => {
        try {
          console.log('[cron] 开始定时扫描与整理...');
          const result = await runScanAndSummarize(db, { notifyBot: true });
          console.log(
            `[cron] 完成: 原始 ${result.rawCount} 条 -> 时间线 ${result.insertedItems.length} 条, 提醒: ${result.botMessage}`,
          );
        } catch (err) {
          console.error('[cron] 定时扫描任务执行失败:', err);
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
