import crypto from 'node:crypto';
import type { PeriodicReportRecord, TimelineItem } from '../db/sqlite.js';
import type { DailyReport } from '../llm/summarizer.js';

export interface FeishuBotConfig {
  webhookUrl: string;
  webhookSecret?: string;
  webUiUrl: string;
}

function generateSign(timestamp: number, secret: string): string {
  const stringToSign = `${timestamp}\n${secret}`;
  return crypto.createHmac('sha256', stringToSign).digest('base64');
}

async function postFeishuCard(
  botConfig: FeishuBotConfig,
  title: string,
  template: 'blue' | 'green' | 'turquoise' | 'orange' | 'red',
  markdownContent: string,
  buttonText: string,
): Promise<void> {
  const cardBody: Record<string, unknown> = {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: {
        template,
        title: {
          tag: 'plain_text',
          content: title,
        },
      },
      elements: [
        {
          tag: 'markdown',
          content: markdownContent,
        },
        {
          tag: 'action',
          actions: [
            {
              tag: 'button',
              text: { tag: 'plain_text', content: buttonText },
              type: 'primary',
              url: botConfig.webUiUrl,
            },
          ],
        },
      ],
    },
  };

  if (botConfig.webhookSecret) {
    const timestamp = Math.floor(Date.now() / 1000);
    cardBody.timestamp = String(timestamp);
    cardBody.sign = generateSign(timestamp, botConfig.webhookSecret);
  }

  const res = await fetch(botConfig.webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(cardBody),
  });

  const data = (await res.json()) as { code?: number; msg?: string };
  if (!res.ok || (data.code !== undefined && data.code !== 0)) {
    throw new Error(`飞书机器人推送失败: ${data.msg ?? res.statusText}`);
  }
}

export async function sendFeishuBotReminder(
  items: TimelineItem[],
  botConfig: FeishuBotConfig,
): Promise<{ sent: boolean; message: string }> {
  if (!botConfig.webhookUrl) {
    return { sent: false, message: 'FEISHU_WEBHOOK_URL 未配置，已跳过群机器人推送' };
  }

  if (items.length === 0) {
    return { sent: false, message: '没有新的工作时间线，未发送提醒' };
  }

  const lines = items.slice(0, 12).map((item) => {
    const statusTag = item.status === 'reported' ? '✅ 已上报' : '📝 待确认';
    return `- **${item.date} ${item.startTime}-${item.endTime}** | \`${item.project}\` | ${item.title} (${statusTag})`;
  });

  const extra =
    items.length > 12 ? `\n\n> 还有 ${items.length - 12} 条记录，请在 Web UI 中查看。` : '';

  await postFeishuCard(
    botConfig,
    `工作时间线速览（共 ${items.length} 条）`,
    'blue',
    `${lines.join('\n')}${extra}`,
    '打开 Web UI 微调并上报',
  );

  return { sent: true, message: `已推送 ${items.length} 条时间线到飞书群` };
}

function sanitizeFeishuMarkdown(md: string): string {
  return md
    .replace(/^#{1,6}\s+(.+)$/gm, '**$1**')
    .replace(/^[-*_]{3,}\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function sendFeishuDailyReport(
  report: DailyReport,
  botConfig: FeishuBotConfig,
): Promise<{ sent: boolean; message: string }> {
  if (!botConfig.webhookUrl) {
    return { sent: false, message: 'FEISHU_WEBHOOK_URL 未配置，已跳过日报推送' };
  }

  if (report.itemCount === 0 || !report.markdown) {
    return { sent: false, message: `${report.date} 无工作日志，跳过日报推送` };
  }

  await postFeishuCard(
    botConfig,
    `📅 今日工作日报 · ${report.date}（${report.windowLabel ? `${report.windowLabel} · ` : ''}共 ${report.itemCount} 个节点）`,
    'turquoise',
    sanitizeFeishuMarkdown(report.markdown),
    '打开 Web UI 确认并上报多维表格',
  );

  return { sent: true, message: `已推送 ${report.date} 日报到飞书私人群` };
}

export async function sendFeishuReviewReminder(
  params: {
    weekKey: string;
    dayLabel: string;
    stepTitle: string;
    actionHint: string;
    topicTitle?: string;
    inheritedSeed?: string;
  },
  botConfig: FeishuBotConfig,
): Promise<{ sent: boolean; message: string }> {
  if (!botConfig.webhookUrl) {
    return { sent: false, message: 'FEISHU_WEBHOOK_URL 未配置，已跳过复盘提醒推送' };
  }

  const baseUrl = botConfig.webUiUrl.replace(/\/+$/, '');
  const reviewUrl = `${baseUrl}/#review`;
  const lines: string[] = [
    `**今日节奏**：${params.dayLabel} · ${params.stepTitle}（限时 20 分钟，到点即停）`,
    params.topicTitle
      ? `**本周切口**：${params.topicTitle}`
      : params.inheritedSeed
        ? `**本周切口**：尚未选定（上周预埋：${params.inheritedSeed}）`
        : '**本周切口**：尚未选定（点击下方按钮可一键让 AI 从本周日志推荐）',
    `**具体动作**：${params.actionHint}`,
    '',
    '> 防掉线底线：实在累就只打开写 **3 行字 / 5 分钟**，写完立刻关掉也不算断签。',
  ];

  await postFeishuCard(
    { ...botConfig, webUiUrl: reviewUrl },
    `🧩 每周 20 分钟轻量化复盘 · ${params.dayLabel} (${params.weekKey})`,
    'green',
    lines.join('\n'),
    '打开复盘工作台（5 分钟启动）',
  );

  return { sent: true, message: `已推送 ${params.dayLabel} 复盘提醒到飞书群` };
}

export async function sendFeishuFailureNotice(
  params: {
    date: string;
    stage: 'analyze' | 'daily_report';
    reason: string;
    retryAtLabel?: string | null;
    isDelayedRetry?: boolean;
  },
  botConfig: FeishuBotConfig,
): Promise<{ sent: boolean; message: string }> {
  if (!botConfig.webhookUrl) {
    return { sent: false, message: 'FEISHU_WEBHOOK_URL 未配置，已跳过失败告警推送' };
  }

  const stageLabel = params.stage === 'analyze' ? '时间线 AI 分析' : '每日日报 AI 汇总';
  const cleanReason = String(params.reason || 'LLM 调用失败').slice(0, 240);
  const lines: string[] = [
    `**状态**：${params.date} 的${stageLabel}未执行成功，已跳过不可读的兜底摘要推送，也不会写入异常时间线。`,
    `**失败原因**：\`${cleanReason}\``,
  ];

  if (params.retryAtLabel) {
    lines.push(
      `**自动重试**：已安排在 **${params.retryAtLabel}**（5 小时后）自动重新触发完整分析与日报生成。`,
    );
  } else if (params.isDelayedRetry) {
    lines.push('**自动重试**：本次为 5 小时延迟重试且仍未成功，不再继续自动重试，请检查模型额度或配置。');
  }

  lines.push('', '> 额度恢复后，也可随时打开 Web UI 手动点击「分析」补齐当天时间线。');

  await postFeishuCard(
    botConfig,
    `⚠️ 今日工作日志暂未完成分析 · ${params.date}`,
    'orange',
    lines.join('\n'),
    '打开 Web UI 查看与手动分析',
  );

  return {
    sent: true,
    message: `已推送 ${params.date} 分析失败提示到飞书群${params.retryAtLabel ? `（已安排 ${params.retryAtLabel} 自动重试）` : ''}`,
  };
}

export async function sendFeishuPeriodicReport(
  report: PeriodicReportRecord,
  botConfig: FeishuBotConfig,
): Promise<{ sent: boolean; message: string }> {
  if (!botConfig.webhookUrl) {
    return { sent: false, message: 'FEISHU_WEBHOOK_URL 未配置，已跳过群机器人推送' };
  }

  if (report.itemCount === 0 || !report.reportMarkdown) {
    return { sent: false, message: `${report.periodKey} 无工作日志，跳过推送` };
  }

  const isWeek = report.periodType === 'week';
  const title = isWeek
    ? `📊 本周工作周报与亮点 · ${report.periodKey} (${report.startDate} ~ ${report.endDate})`
    : `🏆 月度工作总结与亮点 · ${report.periodKey} (${report.startDate} ~ ${report.endDate})`;

  const sections: string[] = [];
  if (report.highlights.length > 0) {
    const hlLines = report.highlights.slice(0, 3).map((hl, idx) => {
      const badge = hl.impactLevel === 'high' ? '🔥' : '✨';
      return `${idx + 1}. ${badge} **${hl.title}**（\`${hl.project}\`）\n   - 技术：${hl.techValue}\n   - 业务：${hl.bizValue}`;
    });
    sections.push(`**精选工作亮点**\n${hlLines.join('\n')}`);
  }

  sections.push(sanitizeFeishuMarkdown(report.reportMarkdown));
  let fullMd = sections.join('\n\n');
  if (fullMd.length > 3200) {
    fullMd = `${fullMd.slice(0, 3150)}\n\n> 内容较长，请点击下方按钮在 Web UI 查看完整报告。`;
  }

  await postFeishuCard(
    botConfig,
    title,
    isWeek ? 'blue' : 'green',
    fullMd,
    '打开 Web UI 报告中心查看详情',
  );

  return {
    sent: true,
    message: `已推送 ${report.periodKey} ${isWeek ? '周报' : '月报'}到飞书群`,
  };
}
