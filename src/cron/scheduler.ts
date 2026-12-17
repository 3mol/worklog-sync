import cron, { type ScheduledTask } from 'node-cron';
import { getRuntimeConfig } from '../config-store.js';
import type { WorklogDatabase } from '../db/sqlite.js';
import { runPeriodicReport } from '../services/periodic-reports.js';
import {
  cancelPendingRetries,
  runDailyReport,
  runScanAndSummarize,
  runScanOnly,
} from '../services/pipeline.js';
import { sendFeishuReviewReminder } from '../integrations/feishu-bot.js';
import { WEEKLY_STEP_DEFS, getCurrentWeekContext } from '../services/weekly-review.js';
import { parseDailyReportCronList } from '../services/daily-report-window.js';

let scanTask: ScheduledTask | null = null;
let dailyTasks: ScheduledTask[] = [];
let reviewTask: ScheduledTask | null = null;
let weeklyReportTask: ScheduledTask | null = null;
let monthlyReportTask: ScheduledTask | null = null;

export function stopCronScheduler(): void {
  cancelPendingRetries();
  if (scanTask) {
    scanTask.stop();
    scanTask = null;
  }
  for (const task of dailyTasks) {
    task.stop();
  }
  dailyTasks = [];
  if (reviewTask) {
    reviewTask.stop();
    reviewTask = null;
  }
  if (weeklyReportTask) {
    weeklyReportTask.stop();
    weeklyReportTask = null;
  }
  if (monthlyReportTask) {
    monthlyReportTask.stop();
    monthlyReportTask = null;
  }
}

export function reloadCronScheduler(db: WorklogDatabase): void {
  stopCronScheduler();

  const cfg = getRuntimeConfig(db);

  const scanCron = cfg.cronSchedule.trim();
  if (scanCron && scanCron.toLowerCase() !== 'off') {
    if (!cron.validate(scanCron)) {
      console.warn(`[cron] 无效的 CRON_SCHEDULE 表达式: "${scanCron}"`);
    } else {
      console.log(
        `[cron] 已启动定时增量扫描 (${scanCron}, LLM分析=${cfg.cronScanAnalyze}, 群提醒=${cfg.cronScanNotify})`,
      );
      scanTask = cron.schedule(scanCron, async () => {
        const liveCfg = getRuntimeConfig(db);
        try {
          console.log('[cron] 开始定时增量扫描...');
          if (liveCfg.cronScanAnalyze) {
            const result = await runScanAndSummarize(db, {
              notifyBot: liveCfg.cronScanNotify,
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
  } else {
    console.log('[cron] 定时增量扫描已关闭');
  }

  const dailyCronList = parseDailyReportCronList(cfg.dailyReportCron);
  if (dailyCronList.length > 0) {
    for (const expr of dailyCronList) {
      if (!cron.validate(expr)) {
        console.warn(`[cron] 无效的 DAILY_REPORT_CRON 表达式: "${expr}"`);
        continue;
      }
      console.log(`[cron] 已启动每日日报汇报任务 (${expr})`);
      const task = cron.schedule(expr, async () => {
        try {
          const now = new Date();
          const triggerHHMM = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
          console.log(`[cron] 触发定时日报 (${expr} @ ${triggerHHMM})：开始扫描、分析与汇报...`);
          const result = await runDailyReport(db, {
            notify: true,
            scheduledTriggerHHMM: triggerHHMM,
          });
          console.log(`[cron] 日报结果 (${triggerHHMM}): ${result.message}`);
        } catch (err) {
          console.error(`[cron] 每日日报任务执行失败 (${expr}):`, err);
        }
      });
      dailyTasks.push(task);
    }
  } else {
    console.log('[cron] 每日日报定时任务已关闭');
  }

  const reviewCron = cfg.reviewReminderCron.trim();
  if (cfg.reviewReminderEnabled && reviewCron && reviewCron.toLowerCase() !== 'off') {
    if (!cron.validate(reviewCron)) {
      console.warn(`[cron] 无效的 REVIEW_REMINDER_CRON 表达式: "${reviewCron}"`);
    } else {
      console.log(`[cron] 已启动每周复盘寄生时间提醒 (${reviewCron}，周末自动静默)`);
      reviewTask = cron.schedule(reviewCron, async () => {
        try {
          const ctx = getCurrentWeekContext();
          if (ctx.isWeekend) {
            console.log('[cron] 周末放空模式，跳过复盘提醒');
            return;
          }
          const review = db.getWeeklyReview(ctx.weekKey);
          const todayStep = review?.steps.find((s) => s.weekday === ctx.todayWeekday);
          if (todayStep && (todayStep.status === 'completed' || todayStep.status === 'min_done')) {
            console.log(`[cron] 今日复盘步骤已达标 (${todayStep.status})，跳过提醒`);
            return;
          }
          const stepDef = WEEKLY_STEP_DEFS.find((d) => d.weekday === ctx.todayWeekday);
          if (!stepDef) return;
          const liveCfg = getRuntimeConfig(db);
          const res = await sendFeishuReviewReminder(
            {
              weekKey: ctx.weekKey,
              dayLabel: stepDef.dayLabel,
              stepTitle: stepDef.title,
              actionHint: stepDef.actionHint,
              topicTitle: review?.topicTitle,
              inheritedSeed: review ? undefined : db.getPreviousWeekSeed(ctx.weekStart),
            },
            {
              webhookUrl: liveCfg.feishuWebhookUrl,
              webhookSecret: liveCfg.feishuWebhookSecret,
              webUiUrl: liveCfg.webUiUrl,
            },
          );
          console.log(`[cron] 复盘提醒结果: ${res.message}`);
        } catch (err) {
          console.error('[cron] 每周复盘提醒执行失败:', err);
        }
      });
    }
  } else {
    console.log('[cron] 每周复盘寄生时间提醒未开启');
  }

  const weeklyCron = cfg.weeklyReportCron.trim();
  if (weeklyCron && weeklyCron.toLowerCase() !== 'off') {
    if (!cron.validate(weeklyCron)) {
      console.warn(`[cron] 无效的 WEEKLY_REPORT_CRON 表达式: "${weeklyCron}"`);
    } else {
      console.log(`[cron] 已启动每周周报任务 (${weeklyCron})`);
      weeklyReportTask = cron.schedule(weeklyCron, async () => {
        try {
          console.log('[cron] 开始生成并推送本周周报...');
          const result = await runPeriodicReport(db, { periodType: 'week', notify: true });
          console.log(`[cron] 周报结果: ${result.message}`);
        } catch (err) {
          console.error('[cron] 每周周报任务执行失败:', err);
        }
      });
    }
  } else {
    console.log('[cron] 每周周报定时任务已关闭');
  }

  const monthlyCron = cfg.monthlyReportCron.trim();
  if (monthlyCron && monthlyCron.toLowerCase() !== 'off') {
    if (!cron.validate(monthlyCron)) {
      console.warn(`[cron] 无效的 MONTHLY_REPORT_CRON 表达式: "${monthlyCron}"`);
    } else {
      console.log(`[cron] 已启动每月月报任务 (${monthlyCron})`);
      const domField = monthlyCron.split(/\s+/)[2] ?? '*';
      const checksLastDay = domField === '28-31';
      monthlyReportTask = cron.schedule(monthlyCron, async () => {
        try {
          if (checksLastDay) {
            const now = new Date();
            const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
            if (now.getDate() !== lastDay) return;
          }
          console.log('[cron] 开始生成并推送本月月报...');
          const result = await runPeriodicReport(db, { periodType: 'month', notify: true });
          console.log(`[cron] 月报结果: ${result.message}`);
        } catch (err) {
          console.error('[cron] 每月月报任务执行失败:', err);
        }
      });
    }
  } else {
    console.log('[cron] 每月月报定时任务已关闭');
  }
}

export function startCronScheduler(db: WorklogDatabase): void {
  reloadCronScheduler(db);
}
