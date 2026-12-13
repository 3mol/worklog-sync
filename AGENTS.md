# AGENTS.md

本文件是 **Worklog Sync (`3mol/worklog-sync`)** 仓库面向所有 AI Coding Agent（Claude Code、Gemini CLI、Google Antigravity、Codex、Cursor 等）的唯一权威项目规范与工程指南。

> 同步入口：`CLAUDE.md`、`GEMINI.md` 与 `.agents/rules/project-guidelines.md` 均指向本文件，修改项目协作规范时请只更新 `AGENTS.md`。

## 1. 项目概览与技术栈

- **后端**：Node.js（**>= 22.5.0**，使用内置 `node:sqlite` 的 `DatabaseSync`）、TypeScript（ESM `NodeNext`）、Hono（`@hono/node-server`）、Zod、`node-cron`、OpenAI SDK、`@larksuiteoapi/node-sdk`。
- **前端**：零构建原生 ESM（**Preact + HTM**），直接由 `src/server.ts` 托管 `public/` 目录并通过 `/vendor/*` 映射 `node_modules` 中的 Preact/HTM；无 Webpack/Vite 打包步骤。
- **包管理**：仓库使用 **`pnpm-lock.yaml`**；开发依赖包含 `tsx` 与 `typescript`。**切勿提交 `package-lock.json`**。

## 2. 目录结构与关键模块

| 路径 | 职责 |
| --- | --- |
| `src/server.ts` | Hono HTTP 入口、全部 `/api/*` 路由、静态文件托管（`Cache-Control: no-cache`） |
| `src/config.ts` / `src/config-store.ts` | 环境变量默认值、`kv_state` 动态配置合并、敏感字段脱敏与参数校验 |
| `src/db/sqlite.ts` | SQLite 建表、向前兼容 `ALTER TABLE` 迁移、时间线版本查询、Token 消耗统计、日报与周复盘 CRUD |
| `src/services/pipeline.ts` | 增量/强制扫描、按天并发分析、非破坏性版本化写入、滚动 24 小时日报主流程 |
| `src/services/daily-report-window.ts` | 零 SQLite 依赖纯函数：cron 截止时间解析、日期偏移、跨截止点去重、滚动 24 小时窗口筛选 |
| `src/services/concurrency.ts` | 零 SQLite 依赖纯函数：有界并发执行器 `runWithConcurrency` 与并发数归一化 |
| `src/services/analytics.ts` | 日/周维度按项目与分类的净工时/累计工时分配计算 |
| `src/services/weekly-review.ts` | 每周 5 步轻量化复盘状态机、预设切口与 Markdown 导出 |
| `src/llm/summarizer.ts` | 时间块提炼（JSON Schema 校验 + 本地兜底）与日报生成，统一通过 `extractTokenUsage` 返回 Token 消耗 |
| `src/llm/review-assistant.ts` | 周复盘选题推荐与单步草稿助推（含 Token 消耗返回与本地兜底） |
| `src/scanners/*.ts` | Claude Code、Orca、Pi、Git 本地日志采集器与时间块聚类 |
| `src/integrations/*.ts` | 飞书群机器人卡片推送与飞书多维表格创建/字段初始化/授权/上报 |
| `public/` | `app.js`、`styles.css`、`favicon.svg` 及 `components/*.js`、`utils/*.js` |
| `install.sh` / `tsconfig.build.json` | 生产编译（`dist/`）与普通用户 `systemd --user` 登录自启安装脚本 |

## 3. 常用命令与验证要求

提交任何改动前，必须实测并观察以下命令通过：

```bash
# 1. TypeScript 严格类型检查
pnpm run typecheck        # 等价于 npm run typecheck (tsc --noEmit)

# 2. 生产构建检查（确保 dist/server.js 可正常编译产出）
pnpm run build            # rm -rf dist && tsc -p tsconfig.build.json

# 3. 核心逻辑单元测试（GitHub Actions CI 自动执行）
pnpm test                 # tsx --test test/*.test.ts

# 3. 前端修改时，校验所有变更的浏览器端 JS 语法
node --check public/app.js
node --check public/components/<ModifiedComponent>.js

# 4. 修改 shell 脚本时，校验语法
bash -n install.sh
```

> **Node 版本测试提示**：`src/db/sqlite.ts` 依赖 Node.js >= 22.5 内置的 `node:sqlite`。编写可独立单测的纯业务逻辑时，优先抽离到零 `node:sqlite` 依赖的模块（如 `src/services/daily-report-window.ts`、`src/services/concurrency.ts`），并在 `import type` 仅引用类型，确保在任意环境均可通过 `npx tsx` 直接运行单元测试。

## 4. 核心架构不变量（修改代码时务必遵守）

1. **数据库向前兼容迁移**：
   - 新增列或表必须在 `WorklogDatabase.init()` 中通过 `CREATE TABLE IF NOT EXISTS` 或 `try { ALTER TABLE ... } catch {}` 安全迁移，不得破坏用户已有 `data/worklog.db`。
2. **非破坏性版本化重分析**：
   - `timeline_items` 带有 `version` 列（默认 `1`）。
   - `POST /api/analyze` 在 `force: true` 时**严禁提前删除旧草稿**；应通过 `ignoreDraftCoverage: true` 收集待分析时间块，待每天分析完成后写入 `version + 1` 新版本。
   - 默认查询（`listTimelineItems`、`listTimelineItemsByDateRange`、`listSelectedDraftItems`、`hasTimelineCoverage`）必须仅返回各日期最新版本，同时始终保留 `status = 'reported'` 节点。
3. **滚动 24 小时日报窗口**：
   - `runDailyReport` 生成今日日报时，自动补齐 `[昨日, 今日]` 未覆盖活动并分别归属到真实自然日，再汇总「昨日 `endTime > cutoffHHMM` + 今日全部非 `ignored` 节点」；重跑历史单日时保持严格单日统计。
4. **LLM 调用规范**：
   - 所有新增的 `client.chat.completions.create` 调用都必须：
     - 未配置 `apiKey` 或调用/解析失败时提供可用的本地降级兜底；
     - 使用 `extractTokenUsage` 提取消耗并在调用方通过 `db.recordTokenUsage(...)` 落库。
5. **配置变更同步**：
   - 新增运行时配置项时，需同步更新 `src/config.ts`、`src/config-store.ts`（读取、归一化、校验）、`.env.example`、`public/components/SettingsView.js` 与 `README.md`。
6. **前端零构建约束**：
   - `public/` 下所有文件直接由浏览器执行，只能使用原生 ESM、Preact、HTM 与项目内工具模块；禁止引入需要打包器编译的 JSX/TS 语法或裸第三方包名（除 `index.html` importmap 中已映射的模块）。

## 5. Git 与 PR 协作约定

- 优先在独立的 `git worktree` 与特性分支（`feat/*`、`fix/*`、`docs/*`、`chore/*`）上开发，不直接在 `main` 提交。
- 使用 Conventional Commits 风格提交信息（如 `feat(pipeline): ...`、`fix(ui): ...`、`docs: ...`）。
- 切勿提交 `.env`、`data/`、`dist/`、`node_modules/` 或 `package-lock.json`。
- 推送分支后使用 `gh pr create --base main` 发起 Pull Request，PR 描述需包含变更要点与实测验证结果。
