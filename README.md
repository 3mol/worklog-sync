# Worklog Sync

从本地 AI Agent（目前已支持 Claude Code）对话日志中提取工作时间线，经 LLM 提炼后，在 Web UI 微调并一键上报到飞书多维表格，同时支持定时通过飞书群机器人发送提醒。

## 快速开始

1. 复制环境变量模板并按需填写：

```bash
cp .env.example .env
```

2. 启动 Web UI 与定时服务：

```bash
npm run dev
```

打开浏览器访问：`http://localhost:3456`

3. 命令行单次扫描测试：

```bash
npm run scan -- --hours=168
```

## 飞书配置说明

- **群机器人提醒**：在飞书群中添加「自定义机器人」，将 Webhook URL（及可选的签名密钥）填入 `FEISHU_WEBHOOK_URL` / `FEISHU_WEBHOOK_SECRET`。
- **多维表格上报**：创建飞书自建应用并开通 `bitable:app` 权限，填写 `FEISHU_APP_ID`、`FEISHU_APP_SECRET`、`FEISHU_BITABLE_APP_TOKEN`、`FEISHU_BITABLE_TABLE_ID`。
  多维表格建议包含以下文本字段名：`日期`、`时间段`、`项目`、`工作内容`、`详细说明`、`分类`、`来源工具`。

## Git 提交扫描配置

- `GIT_SCAN_DIRS`：逗号分隔的代码目录（如 `~/IdeaProjects,~/orca/workspaces`），会自动递归发现其中的 Git 仓库（自动去重 Worktree）。
- `GIT_AUTHORS`：逗号分隔的 Git 用户名或邮箱列表（如 `huyujing,3mol`），仅收集匹配用户的提交记录与 commit message。

## 一键安装与开机/登录自启（systemd 用户服务）

以普通用户身份运行（请勿使用 `sudo`），脚本会自动安装依赖、执行 TypeScript 构建（`dist/`），并注册 `~/.config/systemd/user/worklog-sync.service`，在普通用户登录后自动启动：

```bash
./install.sh
```

- 代码更新后重新运行 `./install.sh`（或 `./install.sh --skip-install`）会自动重新构建并重启服务。
- 若希望退出登录后仍保持后台常驻，可加 `--linger` 参数或手动执行 `loginctl enable-linger $USER`。
- 常用管理命令：
  - 查看状态：`systemctl --user status worklog-sync`
  - 查看日志：`journalctl --user -u worklog-sync -f`
  - 卸载服务：`./install.sh --uninstall`（保留 `data/` 与 `.env`）
