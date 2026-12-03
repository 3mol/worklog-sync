import crypto from 'node:crypto';
import type { TimelineItem } from '../db/sqlite.js';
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
  template: 'blue' | 'green' | 'turquoise',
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
    `📅 今日工作日报 · ${report.date}（共 ${report.itemCount} 个节点）`,
    'turquoise',
    sanitizeFeishuMarkdown(report.markdown),
    '打开 Web UI 确认并上报多维表格',
  );

  return { sent: true, message: `已推送 ${report.date} 日报到飞书私人群` };
}
