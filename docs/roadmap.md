# Worklog Sync Roadmap

本路线图追踪 `worklog-sync` 的阶段演进目标、技术设计文档与可拆分的实施步骤。

## 阶段总览

| 阶段 | 主题 | 状态 | 设计与执行文档 |
| --- | --- | --- | --- |
| Phase 0 | 本地日志扫描、LLM 时间线整理、甘特图微调、飞书多维表上报与群机器人日报 | 已完成 | `README.md` |
| Phase 1 | 每日/每周时间分配大饼图洞察 + 低能量期每周 20 分钟轻量化复盘与知识沉淀 | 规划中 | [`docs/weekly-review-and-time-analytics.md`](./weekly-review-and-time-analytics.md) |

## Phase 1 核心目标

1. **时间分配可视化（日/周大饼图）**：基于已有 `timeline_items` 提供按天、按周的时间分布环形图/大饼图，支持按「项目 / 工作分类 / 工具来源」切换维度，并自动区分「分项累计时长」与「去重活跃工时」。
2. **每周 20 分钟轻量化复盘工作流**：将「周一选切口 → 周二拆取舍 → 周三译业务价值 → 周四压成品 → 周五归档预埋 → 周末放空」的防掉线机制原生融入工作日志，结合每周真实工作记录由 AI 生成初稿，把单次启动成本压到最低。
3. **寄生时间提醒与资产沉淀**：新增工作日固定时段飞书提醒（周末自动静默），每周沉淀一条 300 字结构化笔记或 1 分钟口述稿至本地知识库，支持一键复制与导出 Markdown。

## 文档索引

- [Phase 1 技术设计与分步实施计划：每周轻量化复盘与时间分配洞察](./weekly-review-and-time-analytics.md)

## 最近变更

- `2026-12-13`：新增 `docs/roadmap.md` 与 Phase 1 设计规划文档 [`docs/weekly-review-and-time-analytics.md`](./weekly-review-and-time-analytics.md)，规划每日/每周时间分配大饼图与每周 20 分钟轻量化复盘工作流。
