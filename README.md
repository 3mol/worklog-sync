# Worklog Sync

从本地 AI 编程助手（**Claude Code**、**Orca**、**Pi**）与本地 **Git 仓库提交**中自动采集工作轨迹，经 LLM 提炼为清晰的工作时间线；提供零构建 Web UI 进行时间分配分析、甘特图微调、每周轻量化复盘，并支持飞书群机器人日报推送与飞书多维表格一键上报。

## 核心能力

- **多源本地采集（零 Token 定时扫描）**
  - 支持 Claude Code、Orca、Pi 会话日志以及多目录递归 Git 提交扫描（自动去重 Git Worktree、支持作者过滤）。
  - 定时扫描默认仅入库原始记录（`CRON_SCAN_ANALYZE=false`），不消耗 LLM Token。
- **LLM 智能提炼与非破坏性版本化重分析**
  - 按项目与会话间隔自动聚合成工作时间块，提炼标题、摘要与分类（功能开发 / Bug修复 / 方案调研 / 重构优化 / 运维配置 / 生产数据修改 / 其他），未配置 API Key 时自动回退本地规则整理。
  - **多天并发分析**：支持配置并发线程数（`ANALYZE_CONCURRENCY`，默认 `2`，范围 `1–10`），多日补齐或重分析更快完成。
  - **版本化重分析**：重新分析不再提前删除已有草稿；分析期间页面继续展示当前版本，完成后自动生成新版本（`v2`、`v3`...）并切换展示最新结果，单日工具栏支持随时切换对比历史版本（已上报飞书的节点始终保留）。
  - **Token 消耗追踪**：自动记录时间线分析、每日日报、周复盘选题与草稿生成全部 LLM 调用的输入/输出/总 Token 数与耗时，可在「设置 → Token 消耗」查看今日 / 近 7 天 / 近 30 天 / 累计统计与最近调用明细。
- **滚动 24 小时日报与昨日晚间自动补齐**
  - 每日定时日报（默认 `18:30`）触发时，自动补齐 `[昨日, 今日]` 尚未覆盖的原始活动并归属到真实自然日，同时按「昨日截止时间后 + 今日全部节点」生成滚动 24 小时日报，避免 18:30–24:00 之间的晚间提交与提问丢失。
- **Web UI 工作台**
  - **顶部统一时间选择器**：独立识别最近有数据的日期作为默认视图，支持按日 / 按周 / 全部切换、仅展示有数据的日期胶囊与自定义日历弹窗。
  - **时间分配大饼图 + 交互式甘特图**：同步联动展示按分类或项目的净工时/累计工时占比，支持点击查看/编辑节点、忽略或标记排除项目、一键上报飞书多维表格。
  - **每周轻量化复盘（复盘 Tab）**：面向低能量期的 5 步微复盘流程（周一问题清单 → 周二方案取舍 → 周三业务量化 → 周四 300 字笔记 / 1 分钟汇报稿 → 周五归档），内置 AI 选题推荐、分步草稿助推、Markdown 导出及工作日专属飞书提醒（周末静默）。
  - **Web UI 热更新配置**：所有扫描路径、排除项目、LLM 参数、并发数、定时任务与飞书凭据均可在「设置」页修改并即时生效，支持一键创建飞书多维表格、初始化字段与权限授予。

## 运行环境要求

- **操作系统**：Linux、macOS、Windows 10/11（启用 Git 扫描时需安装 Git 并加入 `PATH`）
- **Node.js >= 22.5.0**（使用内置 `node:sqlite`，无需原生编译依赖）
- **pnpm**（推荐）或 **npm**

## 快速开始（本地开发）

1. 复制环境变量模板并按需填写（也可启动后直接在 Web UI「设置」页配置）：

```bash
# Linux / macOS / Git Bash
cp .env.example .env

# Windows PowerShell: Copy-Item .env.example .env
# Windows CMD:        copy .env.example .env
```

2. 安装依赖并启动开发服务：

```bash
pnpm install
pnpm run dev
```

打开浏览器访问：`http://localhost:3456`

3. 常用 npm / pnpm 脚本：

```bash
pnpm run dev         # 监听变更并启动服务（tsx watch）
pnpm run build       # 编译 TypeScript 产物至 dist/
pnpm run start:prod  # 直接运行编译产物（node dist/server.js）
pnpm run typecheck   # 执行 tsc --noEmit 类型检查
pnpm test            # 运行核心逻辑单元测试（node:test）
pnpm run scan -- --hours=168  # 命令行单次扫描近 7 天记录
```

## 一键安装与服务托管

### Linux（普通用户登录自启 systemd）

在 Linux 上以**普通用户**身份运行（请勿使用 `sudo`；`install.sh` 仅适用于 Linux systemd 环境），脚本会自动校验 Node.js >= 22.5、安装依赖、编译 `dist/`，并注册 `~/.config/systemd/user/worklog-sync.service`，实现普通用户登录后自动启动：

```bash
./install.sh
```

- 拉取最新代码后直接重新运行 `./install.sh`（或 `./install.sh --skip-install`）即可自动重新构建并重启服务。
- 若希望退出登录后服务仍保持后台常驻，可加 `--linger` 参数或手动执行 `loginctl enable-linger $USER`。
- 常用管理命令：
  - 查看状态：`systemctl --user status worklog-sync`
  - 实时日志：`journalctl --user -u worklog-sync -f`
  - 重启服务：`systemctl --user restart worklog-sync`
  - 卸载服务：`./install.sh --uninstall`（保留 `data/` 数据库与 `.env` 配置）

### Windows 运行与开机自启

Windows 请直接在 PowerShell 或 CMD 中运行构建与启动命令：

```powershell
pnpm install
pnpm run build
pnpm run start:prod   # 或直接开发模式运行：pnpm run start
```

如需后台常驻与开机自启，可使用 Windows **任务计划程序**（触发器选“登录时”，执行 `node dist/server.js`，起始于仓库目录），或借助 `pm2` / `nssm` 托管。

## 核心配置说明

完整环境变量见 `.env.example`，所有运行时配置均可在 Web UI「设置」页动态覆盖并持久化到 SQLite（`kv_state`）：

- **服务监听**：
  - `HOST`：默认绑定 `127.0.0.1`（仅本机可访问）；如需局域网访问可显式设为 `0.0.0.0`（Web UI 无内置登录鉴权，切勿直接暴露至公网）。
  - `PORT`：默认 `3456`。
- **数据采集**：
  - `CLAUDE_HISTORY_PATH` / `CLAUDE_PROJECTS_DIR` / `ORCA_CONFIG_DIR` / `PI_SESSIONS_DIR`：默认留空时按当前操作系统（Linux / macOS / Windows）自动探测常见安装目录（含 `CLAUDE_CONFIG_DIR`、`XDG_CONFIG_HOME`、`PI_CODING_AGENT_DIR`、Windows `APPDATA` / `LOCALAPPDATA` 等），无需手动配置；如需指定非默认路径，也可在 `.env` 或 Web UI「设置 → 数据采集」输入框中手动覆盖（留空或点「自动」即可恢复自动检测）。
  - `GIT_SCAN_DIRS`：逗号分隔的代码根目录（如 `~/IdeaProjects,~/orca/workspaces` 或 Windows 路径 `C:\Users\alice\Projects,~/Projects`），自动递归发现 Git 仓库并去重 Worktree。
  - `GIT_AUTHORS`：逗号分隔的 Git 用户名或邮箱过滤列表，留空匹配全部作者。
  - `BLOCK_GAP_MINUTES`：同一项目会话聚合间隔（分钟，默认 `30`）。
- **LLM 与并发**：
  - `OPENAI_API_KEY` / `OPENAI_BASE_URL` / `OPENAI_MODEL`（兼容任意 OpenAI 格式接口，留空 API Key 时降级到本地规则整理）。
  - `ANALYZE_CONCURRENCY`：多天分析/重分析并发数（`1–10`，默认 `2`）。
- **飞书集成**：
  - **群机器人**：填写 `FEISHU_WEBHOOK_URL`（及可选签名密钥 `FEISHU_WEBHOOK_SECRET`），用于工作提醒、每日日报与周复盘提醒推送。
  - **多维表格**：填写 `FEISHU_APP_ID`、`FEISHU_APP_SECRET`、`FEISHU_BITABLE_APP_TOKEN`、`FEISHU_BITABLE_TABLE_ID`（也可在设置页通过「自动创建多维表格」一键生成并初始化 7 个标准字段：`日期`、`时间段`、`项目`、`工作内容`、`详细说明`、`分类`、`来源工具`）。
- **定时任务**（设为 `off` 可关闭对应任务）：
  - `CRON_SCHEDULE`：定时增量扫描（默认 `*/30 * * * *`），搭配 `CRON_SCAN_ANALYZE` / `CRON_SCAN_NOTIFY`。
  - `DAILY_REPORT_CRON`：每日滚动 24 小时日报（默认 `30 18 * * *`）。
  - `REVIEW_REMINDER_ENABLED` / `REVIEW_REMINDER_CRON`：工作日复盘提醒（默认 `20 9 * * 1-5`，周末自动静默）。

## 项目结构

```text
src/
├── server.ts                    # Hono HTTP 服务、API 路由与静态资源托管
├── config.ts / config-store.ts  # 环境变量默认值、SQLite 动态配置覆盖与校验
├── cli-scan.ts                  # CLI 单次扫描入口
├── cron/scheduler.ts            # node-cron 定时扫描、日报与复盘提醒调度
├── db/sqlite.ts                 # node:sqlite 表结构、自动迁移与全量 CRUD
├── scanners/                    # Claude Code / Orca / Pi / Git 采集器与时间块聚类
├── llm/                         # 时间线提炼、日报生成与周复盘 AI 助手（含 Token 采集）
├── integrations/                # 飞书群机器人卡片与多维表格同步
└── services/                    # 采集分析流水线、滚动日报窗口、并发调度、工时分析与周复盘领域逻辑
public/                          # 零构建 Preact + HTM + 原生 ESM 前端工作台
docs/                            # 路线图与功能设计文档
install.sh                       # 一键安装、构建与 systemd --user 自启脚本
```
