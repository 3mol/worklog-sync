# Phase 1 设计与实施计划：每周轻量化复盘与时间分配洞察

> 对应路线图：[`docs/roadmap.md`](./roadmap.md)

## 1. 背景与目标

`worklog-sync` 目前已打通「本地 AI Agent / Git 日志扫描 → LLM 时间线提炼 → 甘特图微调 → 飞书多维表格上报 & 每日日报推送」闭环，解决了**记录与向上同步**的问题。

在此基础上，本阶段聚焦**个人复盘与时间洞察**两大能力：

1. **每日 / 每周时间分配洞察（大饼图）**
   - 快速回答「今天 / 这周的时间到底花在哪些项目、哪类工作（功能开发 / Bug 修复 / 方案调研 / 重构优化 / 运维配置 / 生产数据修改）上」。
   - 与现有「排除上报项目（`exclude_projects`）」配置联动，支持一键切换是否计入已排除项目。
2. **低能量期每周 20 分钟轻量化复盘系统**
   - 核心原则：**降低单次启动成本**（而非靠意志力硬扛），确保每周沉淀 1 份看得见的个人资产（≤300 字结构化笔记或 1 分钟业务汇报口述稿）。
   - **周一至周五单步聚焦节奏**（每天限时 20 分钟，到点即停）：
     - **周一（定切口 + 抛问题）**：选定 1 个具体小问题，只写 3 个核心问题（背景、痛点、现有方案不足）。
     - **周二（拆解核心取舍）**：写出 2 种备选方案优缺点对比，明确「为什么选 A 不选 B」。
     - **周三（翻译成业务语言）**：补充 2 句量化价值（省了多少成本/时间、兜住了什么业务风险）。
     - **周四（压缩成最终成品）**：将前三天碎片整理成 300 字以内结构化笔记或 1 分钟口述稿。
     - **周五（归档与微复盘）**：归档入个人知识库，并花 5 分钟预埋下周一选题。
     - **周末（完全放空）**：不安排任务、不发提醒，展示「满血复活」保护态。
   - **3 条防掉线机制产品化**：
     - **5 分钟启动底线**：内置计时器带 5 分钟里程碑，写满 3 行或达到 5 分钟即标记为 `min_done`（保底完成，不断签）；20 分钟到点温和提醒收尾。
     - **固定「寄生时间」**：支持配置工作日固定提醒（如早上到工位或午休后），通过飞书机器人推送当日单步卡片直达 Web UI。
     - **允许粗糙 + AI 降阻**：基于本周已有 `timeline_items` 推荐切口选题，并支持一键生成当日草稿骨架，用户只需微调即可完成 60 分产出。

---

## 2. 代码库基线审计

基于当前 `main` 分支（`9c6c534`）实际代码审计结果：

| 模块 | 文件路径 | 当前状态 | 本阶段缺口 / 变更点 |
| --- | --- | --- | --- |
| 数据库层 | `src/db/sqlite.ts` | 使用 `node:sqlite` (`DatabaseSync`)，现有 4 张表：`kv_state`、`timeline_items`、`raw_activities`、`daily_reports`，通过 `init()` 建表与 `ALTER TABLE` 增量迁移。 | 1. 缺少按日期区间查询 `timeline_items` 的方法（当前 `listTimelineItems(date?)` 仅支持单日或最近 1000 条）。<br>2. 缺少每周复盘主表 `weekly_reviews` 与单步记录表 `weekly_review_steps`。 |
| 后端路由 | `src/server.ts` | 基于 Hono + Zod 提供 `/api/timeline`、`/api/raw`、`/api/daily-report(s)`、`/api/config`、`/api/feishu/bitable/*` 等接口，端口 `3456`。 | 缺少 `/api/analytics/time-allocation` 聚合接口与 `/api/reviews/*` 全套复盘 CRUD、AI 助推、归档与导出接口。 |
| LLM 能力 | `src/llm/summarizer.ts` | 使用 OpenAI 兼容客户端（`openai` SDK + `zod` 校验 + 无 Key 时本地降级），现有 2 个函数：`summarizeBlocks`、`generateDailyReport`。 | 缺少面向每周复盘的选题推荐 (`suggestWeeklyTopics`) 与周一至周四单步轻量化起草/压缩函数，需保持「无 API Key 可降级」规范。 |
| 配置与定时任务 | `src/config.ts`<br>`src/config-store.ts`<br>`src/cron/scheduler.ts` | 支持 `.env` 默认值 + SQLite `kv_state.app_settings` 热覆盖；`scheduler.ts` 管理 `scanTask` 与 `dailyTask` 两个 `node-cron` 任务。 | 缺少复盘「寄生时间」提醒配置项（如 `reviewReminderCron`、`reviewReminderEnabled`）及工作日提醒调度器（周末自动跳过）。 |
| 飞书机器人 | `src/integrations/feishu-bot.ts` | 提供 `postFeishuCard`、`sendFeishuBotReminder`、`sendFeishuDailyReport`。 | 缺少每日轻量化复盘提醒卡片发送函数 `sendFeishuReviewReminder`（带直达 `#review` 的 Web UI 链接）。 |
| 前端架构 | `public/index.html`<br>`public/app.js`<br>`public/utils/format.js`<br>`public/components/*` | 零构建 ESM + `preact` + `htm`（通过 `/vendor/*.mjs` 加载），无外部图表库；顶部 4 个 Tab：`甘特图`、`原始记录`、`历史日报`、`设置`；支持明暗主题切换与 `CATEGORY_LEGEND` 7 类配色。 | 1. 顶部导航需扩展 `时间统计`（或整合至统计 Tab）与 `每周复盘` Tab。<br>2. 需新增零依赖纯 SVG 环形/大饼图组件，复用 `CATEGORY_LEGEND` 与 `getProjectDotColor`。<br>3. 需新增复盘工作台、5/20 分钟倒计时器及知识库归档视图。 |

---

## 3. 领域模型与 SQLite Schema 设计

### 3.1 时间分配统计（基于 `timeline_items` 实时聚合）

不新增冗余统计表，直接复用 `timeline_items` 表，新增区间查询方法 `listTimelineItemsByDateRange(startDate, endDate)`。

**时长计算与口径规范**：
- 过滤规则：默认剔除 `status = 'ignored'` 的记录；默认按 `exclude_projects` 过滤排除项目（支持参数 `includeExcluded=true` 查看全量）。
- 单条节点时长：`durationMinutes = Math.max(15, timeToMinutes(endTime) - timeToMinutes(startTime))`，与 `GanttView.js` 保持最小 15 分钟一致；若跨午夜（`endMin < startMin`），按 `Math.max(15, 1440 - startMin)` 兜底。
- **双指标防误导**：由于 `summarizeBlocks` 允许同一时间段跨项目拆分节点，多个项目的节点在时间轴上可能重叠：
  - `allocatedMinutes`（分项累计时长）：各切片分钟数之和，大饼图各扇区占比分母采用 `allocatedMinutes`（保证扇区占比之和严格等于 100%）。
  - `activeMinutes`（去重活跃工时）：将所选范围内所有节点的 `[startMin, endMin]` 按天合并重叠区间后的真实净工时，在图中心或副标题展示，避免跨项目并行时出现「一天工作 14 小时」的失真感。

### 3.2 每周复盘数据表（新增于 `src/db/sqlite.ts` `init()`）

```sql
CREATE TABLE IF NOT EXISTS weekly_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  week_key TEXT NOT NULL UNIQUE,           -- ISO 周标识，如 "2026-W50"
  week_start TEXT NOT NULL,                -- 周一日期 YYYY-MM-DD
  week_end TEXT NOT NULL,                  -- 周日日期 YYYY-MM-DD
  topic_title TEXT NOT NULL DEFAULT '',    -- 本周选定的极小切口标题
  topic_source TEXT NOT NULL DEFAULT 'custom', -- worklog_ai | preset_tech | preset_biz | preset_retro | custom
  related_projects TEXT,                   -- JSON string[]，关联工作日志项目
  related_item_ids TEXT,                   -- JSON number[]，关联 timeline_items.id
  final_output_type TEXT NOT NULL DEFAULT 'note_300', -- note_300 | pitch_1min
  final_output_markdown TEXT NOT NULL DEFAULT '',     -- 周四成品（≤300字笔记或1分钟口述稿）
  next_week_topic_seed TEXT NOT NULL DEFAULT '',      -- 周五预埋的下周一选题
  status TEXT NOT NULL DEFAULT 'active',   -- active | archived
  archived_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_weekly_reviews_week_start ON weekly_reviews(week_start DESC);

CREATE TABLE IF NOT EXISTS weekly_review_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  review_id INTEGER NOT NULL,
  weekday INTEGER NOT NULL,                -- 1=周一, 2=周二, 3=周三, 4=周四, 5=周五
  step_key TEXT NOT NULL,                  -- mon_scope | tue_tradeoff | wed_biz_value | thu_compress | fri_archive
  content TEXT NOT NULL DEFAULT '',        -- 用户输入内容（允许粗糙列表/纯文本）
  ai_draft TEXT NOT NULL DEFAULT '',       -- AI 生成的初始草稿（不直接覆盖用户输入）
  duration_seconds INTEGER NOT NULL DEFAULT 0, -- 累计专注计时秒数
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | in_progress | min_done | completed
  completed_at INTEGER,
  updated_at INTEGER NOT NULL,
  UNIQUE(review_id, weekday),
  FOREIGN KEY (review_id) REFERENCES weekly_reviews(id) ON DELETE CASCADE
);
```

**内置 5 步元数据常量**（前后端共享定义）：

| `weekday` | `step_key` | 主题 | 默认限时 | 当日产出物 |
| --- | --- | --- | --- | --- |
| 1 | `mon_scope` | 定切口 + 抛问题 | 20 分钟 | 3 个核心问题清单（背景、痛点、现有方案不足） |
| 2 | `tue_tradeoff` | 拆解核心取舍 | 20 分钟 | 2 种备选方案优缺点对比（明确选 A 不选 B） |
| 3 | `wed_biz_value` | 翻译成业务语言 | 20 分钟 | 2 句量化价值总结（省成本/时间 + 兜底业务风险） |
| 4 | `thu_compress` | 压缩成最终成品 | 20 分钟 | 1 份可复用标准产出（≤300 字结构化笔记 / 1 分钟口述稿） |
| 5 | `fri_archive` | 归档与微复盘 | 20 分钟 | 知识库新增 1 条资产 + 下周一选题种子 |

**状态流转规则（防掉线设计）**：
- `pending` → 打开输入或启动计时器后变为 `in_progress`。
- 当非空有效行数 ≥ 3 行，或累计 `duration_seconds >= 300`（5 分钟启动底线）时，系统自动提示并允许一键标记为 `min_done`（保底完成，计入连续周打卡）。
- 用户点击「完成当日步骤」后变为 `completed`。

---

## 4. API 契约与校验规则

所有请求体使用 `zod` 校验，沿用 `src/server.ts` 现有错误格式（`{ error: string }`，400/404/500）。

### 4.1 时间分配统计接口

#### `GET /api/analytics/time-allocation`
- **Query 参数**：
  - `mode`: `'day' | 'week'`（默认 `'day'`）
  - `date`: `YYYY-MM-DD`（默认本地今天；`mode=week` 时自动计算该日期所在自然周的周一至周日）
  - `groupBy`: `'project' | 'category' | 'source'`（默认 `'project'`）
  - `includeExcluded`: `'true' | 'false'`（默认 `'false'`）
- **响应示例**：
```json
{
  "mode": "week",
  "startDate": "2026-12-07",
  "endDate": "2026-12-13",
  "weekKey": "2026-W50",
  "groupBy": "category",
  "includeExcluded": false,
  "itemCount": 28,
  "allocatedMinutes": 1620,
  "activeMinutes": 1440,
  "slices": [
    {
      "key": "功能开发",
      "label": "功能开发",
      "minutes": 720,
      "ratio": 0.4444,
      "itemCount": 12
    }
  ],
  "dailyBreakdown": [
    {
      "date": "2026-12-07",
      "weekday": 1,
      "allocatedMinutes": 360,
      "activeMinutes": 330,
      "topKey": "功能开发"
    }
  ]
}
```

### 4.2 每周轻量化复盘接口

| 方法与路径 | 说明 | 请求 / 响应要点 |
| --- | --- | --- |
| `GET /api/reviews/current` | 获取当前自然周复盘记录与 5 步详情 | 返回 `isWeekend`、`todayWeekday`、`review`（未创建时返回 `null` + 上周预埋的 `inheritedSeed`）、内置 3 个示范选题 `presetTopics`。 |
| `GET /api/reviews` | 查询历史复盘与知识库归档列表 | 支持 `?status=archived\|active`、`?q=关键词`，按 `week_start DESC` 排序。 |
| `GET /api/reviews/:weekKey` | 获取指定周的完整复盘详情（含 5 步） | 校验 `weekKey` 格式 `/^\d{4}-W\d{2}$/`。 |
| `POST /api/reviews/suggest-topics` | 基于本周/近 7 天工作日志推荐 3 个极小切口选题 | Body: `{ weekKey?, date? }`。聚合近 7 天 `timeline_items`，LLM 提炼 3 个聚焦「技术根因 / 业务影响 / 需求取舍」的微选题；无 LLM 时降级为按项目/Bug 频次生成的规则候选 + 3 个内置示范选题。 |
| `POST /api/reviews` | 创建或初始化某周复盘 | Body: `{ weekKey, topicTitle, topicSource?, relatedProjects?, relatedItemIds?, finalOutputType? }`，自动初始化 Mon–Fri 5 条 `weekly_review_steps`。 |
| `PATCH /api/reviews/:weekKey` | 更新本周主题、成品类型、成品文本或下周选题种子 | 字段均可选，Zod 校验长度与枚举值。 |
| `PUT /api/reviews/:weekKey/steps/:weekday` | 保存某一天复盘草稿、计时秒数与状态 | Body: `{ content?, durationSeconds?, status? }`；后端自动根据 3 行 / 300 秒规则计算 `meetsMinBaseline`。 |
| `POST /api/reviews/:weekKey/steps/:weekday/assist` | 低能量 AI 助推起草 | 结合本周 `timeline_items` 与前序步骤草稿，生成当日 `ai_draft`（不覆盖用户已有 `content`，由前端一键采纳或追加）：<br>- 周一：提炼 3 个核心问题<br>- 周二：列出 2 个方案对比骨架<br>- 周三：提炼 2 句业务量化价值<br>- 周四：压缩为 ≤300 字结构化笔记或 1 分钟口述稿（约 220–280 字） |
| `POST /api/reviews/:weekKey/archive` | 周五归档为知识库资产 | Body: `{ finalOutputMarkdown?, nextWeekTopicSeed?, notifyFeishu? }`。置 `status = 'archived'`、`archived_at = now`、周五步骤置 `completed`。 |
| `GET /api/reviews/:weekKey/export.md` | 导出单周复盘 Markdown 文件 | 返回 `Content-Type: text/markdown; charset=utf-8` 与 `Content-Disposition: attachment`。 |

---

## 5. 配置、定时任务与前端集成触点

### 5.1 配置与定时提醒（寄生时间）

在 `src/config.ts`、`src/config-store.ts`、`.env.example` 与 `public/components/SettingsView.js` 中新增：
- `reviewReminderCron`（环境变量 `REVIEW_REMINDER_CRON`，默认 `off` 或推荐预设如 `10 9 * * 1-5` / `30 13 * * 1-5`）
- `reviewReminderEnabled`（布尔值，默认 `false`，避免未配置用户被意外打扰）

在 `src/cron/scheduler.ts` 中新增 `reviewTask`：
- 触发时校验当前本地星期几，若为周六/周日直接跳过（落实「周末完全放空」）。
- 查询 `weekly_reviews` 当周当日步骤状态：若已完成（`completed` 或 `min_done`）则静默跳过，避免重复打扰；否则调用 `sendFeishuReviewReminder` 推送极简卡片（含当日主题、5 分钟底线提示、直达 `${webUiUrl}/#review` 按钮）。

### 5.2 前端视图与组件设计（零构建 Preact + HTM）

1. **顶部导航栏 (`public/app.js`)**：
   - 现有：`甘特图` | `原始记录` | `历史日报` | `设置`
   - 调整为：`甘特图` | `时间统计` | `每周复盘` | `原始记录` | `历史日报` | `设置`
   - 支持 URL Hash（如 `#review`、`#analytics`）初始化 `activeTab`，方便飞书卡片按钮一键跳转。
2. **时间统计视图 (`public/components/AnalyticsView.js` + `public/components/DonutChart.js`)**：
   - **顶部控制条**：日/周切换（`按天` / `按周`）、日期/周切换器（上一天/下一天、上周/下周、回到本周）、分组维度切换（`按项目` / `按分类` / `按来源`）、是否包含已排除项目开关。
   - **纯 SVG 环形大饼图 (`DonutChart.js`)**：
     - 零第三方依赖，基于 SVG `stroke-dasharray` / `<path>` 绘制，适配深浅色主题变量。
     - 中心展示「净活跃工时（如 `6.5h`）」与「分项累计（如有重叠时提示）」。
     - 支持悬停高亮切片 + Tooltip（分钟数、小时数、占比、节点数）；右侧展示排序图例与进度条列表，点击图例可筛选或跳转对应日期甘特图。
   - **周视图附加柱状分布**：展示周一至周日每日工时柱状条与当日主攻项目/分类，点击某一天可直接切入该日大饼图。
3. **每周复盘工作台 (`public/components/WeeklyReviewView.js`)**：
   - **周末放空保护态**：周六/周日打开时，顶部展示温和的「周末放空 · 满血复活」状态卡，不催促打卡，仅提供查看历史知识库资产或浏览本周归档成品。
   - **周一选题引导卡**：未定主题时，展示「AI 基于本周工作日志推荐的 3 个极小切口」+「3 个内置示范选题（技术向 / 业务向 / 复盘向）」+「上周五预埋选题」+ 自定义输入，一键开启本周复盘。
   - **Mon–Fri 5 步横向步骤条**：清晰标注每天状态（待开始 / 进行中 / 5 分钟保底 / 已完成），默认高亮当天步骤，支持切换回看前几天草稿。
   - **5/20 分钟防掉线计时器**：
     - 醒目但不焦虑的极简倒计时（默认 20:00），进度条 25%（5:00）处标注「启动底线」。
     - 超过 5 分钟或输入 ≥ 3 行时自动点亮「已达启动底线，现在停下也算不断签」提示；20 分钟归零时温和提示保存收尾。
   - **AI 助推与单步编辑区**：
     - 左侧/主区为极简文本框（支持自动防抖保存），右侧可展开「本周关联工作日志参考」与「AI 助推草稿（点击一键填入/追加）」。
     - 周四步骤内置字数统计（300 字红线提示）及「结构化笔记 / 1 分钟口述稿」一键切换与复制。
   - **知识库资产归档区**：
     - 展示按周沉淀的历史归档卡片，支持关键词搜索、一键复制 Markdown、导出 `.md` 文件。

---

## 6. 分阶段实施计划（按依赖排序）

每个 Step 均设计为可独立建 Issue、独立提 PR、独立验证的最小闭环：

### Step 1：时间分配聚合引擎与 `/api/analytics/time-allocation` 接口（P0）
- **改动范围**：`src/db/sqlite.ts`、`src/services/analytics.ts`（新建）、`src/server.ts`
- **关键任务**：
  1. 在 `WorklogDatabase` 新增 `listTimelineItemsByDateRange(startDate, endDate)`。
  2. 新建 `src/services/analytics.ts`，实现自然周区间计算（周一至周日）、单节点时长计算、重叠区间合并算法（`activeMinutes`）及按 `project | category | source` 分组聚合。
  3. 在 `src/server.ts` 注册 `GET /api/analytics/time-allocation` 并使用 Zod 校验参数。
- **验证方式**：`npm run typecheck` 通过；对包含重叠节点与排除项目的测试数据验证 `allocatedMinutes`、`activeMinutes` 与切片占比之和为 100%。

### Step 2：前端每日 / 每周时间分配大饼图视图（P0）
- **改动范围**：`public/components/DonutChart.js`（新建）、`public/components/AnalyticsView.js`（新建）、`public/utils/icons.js`、`public/app.js`、`public/styles.css`
- **关键任务**：
  1. 实现零依赖纯 SVG `DonutChart` 组件，支持悬停高亮、动态 Tooltip 与暗黑/明亮双主题配色（复用 `CATEGORY_LEGEND` 与 `getProjectDotColor`）。
  2. 实现 `AnalyticsView`，支持日/周切换、上一期/下一期导航、按项目/分类/来源维度切换、排除项目开关及周视图每日工时分布条。
  3. 接入 `public/app.js` 顶部导航与 `#analytics` 路由。
- **验证方式**：在 Web UI 分别切换日/周与 3 个分组维度，确认空数据态、单切片 100% 态、多切片态及明暗主题显示正常。

### Step 3：每周复盘 SQLite Schema 与基础 CRUD API（P0）
- **改动范围**：`src/db/sqlite.ts`、`src/services/weekly-review.ts`（新建）、`src/server.ts`
- **关键任务**：
  1. 在 `src/db/sqlite.ts` 的 `init()` 中安全创建 `weekly_reviews`、`weekly_review_steps` 表及索引。
  2. 实现 ISO 周计算工具、内置 3 个示范选题与 Mon–Fri 5 步常量定义、防掉线状态判定（≥3 行或 ≥300 秒）。
  3. 实现 `GET /api/reviews/current`、`GET /api/reviews`、`GET /api/reviews/:weekKey`、`POST /api/reviews`、`PATCH /api/reviews/:weekKey`、`PUT /api/reviews/:weekKey/steps/:weekday`、`POST /api/reviews/:weekKey/archive`、`GET /api/reviews/:weekKey/export.md`。
- **验证方式**：`npm run typecheck` 通过；通过 `curl` 验证建周、更新步骤草稿与计时、归档及导出 `.md` 全流程。

### Step 4：LLM 低能量选题推荐与单步助推起草（P1）
- **改动范围**：`src/llm/review-assistant.ts`（新建）、`src/server.ts`
- **关键任务**：
  1. 实现 `suggestWeeklyTopics(items, llmConfig)`：读取近 7 天 `timeline_items`，生成 3 个小切口选题；无 LLM 时自动降级为基于项目/Bug 频次的规则推荐 + 内置模板。
  2. 实现 `generateStepDraft(review, weekday, items, llmConfig)`：针对周一（3 问题）、周二（2 方案对比）、周三（2 句业务量化价值）、周四（≤300 字结构化笔记 / 1 分钟口述稿）分别设计低噪音 Prompt 与本地降级模板。
  3. 注册 `POST /api/reviews/suggest-topics` 与 `POST /api/reviews/:weekKey/steps/:weekday/assist`。
- **验证方式**：分别在配置 `OPENAI_API_KEY` 与空 Key 两种场景下验证接口返回结构稳定、不报错。

### Step 5：前端「每周复盘」工作台、5/20 分钟计时器与知识库归档（P1）
- **改动范围**：`public/components/WeeklyReviewView.js`（新建）、`public/components/ReviewTimer.js`（新建）、`public/app.js`、`public/styles.css`
- **关键任务**：
  1. 实现 `ReviewTimer`（20 分钟倒计时 + 5 分钟启动底线标记 + 自动累计计时秒数）。
  2. 实现 `WeeklyReviewView`：周末放空保护态、周一选题引导（AI 推荐 / 内置示范 / 上周种子 / 自定义）、Mon–Fri 步骤条、单步聚焦编辑区（带 AI 助推抽屉与字数统计）、周五归档与历史知识库检索/导出列表。
  3. 接入 `public/app.js` 顶部导航与 `#review` 路由。
- **验证方式**：完整演练周一选题 → 周二至周四起草与压缩 → 周五归档与导出 `.md` → 周末放空态展示。

### Step 6：寄生时间定时提醒与飞书机器人集成（P2）
- **改动范围**：`src/config.ts`、`src/config-store.ts`、`src/cron/scheduler.ts`、`src/integrations/feishu-bot.ts`、`public/components/SettingsView.js`、`.env.example`
- **关键任务**：
  1. 扩展运行时配置 `reviewReminderCron`、`reviewReminderEnabled` 及设置页表单（提供常见寄生时间快捷预设：如工作日 `09:10` / `13:30`）。
  2. 在 `feishu-bot.ts` 新增 `sendFeishuReviewReminder`，推送当日单步任务卡片并附带 `#review` 直达按钮。
  3. 在 `scheduler.ts` 接入 `reviewTask`，严格执行「周末静默 + 当日已保底/已完成则不重复提醒」。
- **验证方式**：配置测试 Cron 与手动触发验证卡片内容正确、周末与已完成状态跳过推送。

---

## 7. 验收标准 (Exit Criteria)

1. **类型与启动检查**：`npm run typecheck` 零错误，服务 `npm run start` 正常启动，现有 `timeline_items` / `raw_activities` / `daily_reports` 数据无损兼容。
2. **时间分配大饼图**：
   - 支持日视图与周视图无缝切换，支持按项目、工作分类、来源工具 3 种维度聚合。
   - 饼图占比之和严格为 100%，同时准确展示去重后的净活跃工时。
   - 与「排除上报项目」规则联动，明暗双主题视觉清晰。
3. **每周轻量化复盘闭环**：
   - 完整覆盖周一至周五 5 步流转与周末放空保护态。
   - 支持 5 分钟启动底线 / 3 行保底标记与 20 分钟倒计时。
   - 支持基于本周日志的 AI 选题推荐与单步草稿生成，且在无 LLM Key 时具备可用本地降级。
   - 周五可归档为知识库资产并导出 `.md` 文件；工作日寄生时间飞书提醒可配置且周末静默。
