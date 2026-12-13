#!/usr/bin/env bash
set -euo pipefail

SERVICE_NAME="worklog-sync"
UNIT_FILENAME="${SERVICE_NAME}.service"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
REPO_DIR="${SCRIPT_DIR}"
SYSTEMD_USER_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT_PATH="${SYSTEMD_USER_DIR}/${UNIT_FILENAME}"

SKIP_INSTALL=false
SKIP_BUILD=false
SKIP_NODE_CHECK=false
NO_START=false
UNINSTALL=false
ENABLE_LINGER=false

log() {
  printf '\033[1;34m[install]\033[0m %s\n' "$*"
}

warn() {
  printf '\033[1;33m[warn]\033[0m %s\n' "$*" >&2
}

err() {
  printf '\033[1;31m[error]\033[0m %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<EOF
用法: ./install.sh [选项]

一键安装依赖、编译项目，并注册 systemd 用户级服务（普通用户登录后自动启动）。
重复运行可用于拉取最新代码后的自动重新构建与服务重启。

选项:
  --skip-install      跳过依赖安装（仅重新构建并更新/重启服务）
  --skip-build        跳过 TypeScript 编译步骤
  --no-start          仅安装与启用开机/登录自启，不立即启动服务
  --linger            同时执行 loginctl enable-linger（允许未登录时开机启动、退出登录后保持后台运行）
  --skip-node-check   跳过 Node.js >= 22.5 版本校验
  --uninstall         停止并卸载 systemd 用户服务（保留 data/ 与 .env 数据）
  -h, --help          显示此帮助信息
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-install)
      SKIP_INSTALL=true
      shift
      ;;
    --skip-build)
      SKIP_BUILD=true
      shift
      ;;
    --no-start)
      NO_START=true
      shift
      ;;
    --linger)
      ENABLE_LINGER=true
      shift
      ;;
    --skip-node-check)
      SKIP_NODE_CHECK=true
      shift
      ;;
    --uninstall)
      UNINSTALL=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      err "未知参数: $1（使用 --help 查看帮助）"
      ;;
  esac
done

if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
  err "请勿使用 root 或 sudo 运行此脚本；请以普通用户身份直接执行 ./install.sh，以便注册到当前用户的 systemd --user。"
fi

ensure_systemctl_user() {
  command -v systemctl >/dev/null 2>&1 || err "未找到 systemctl，当前系统可能未使用 systemd。"
  if ! systemctl --user show-environment >/dev/null 2>&1; then
    err "无法连接到当前用户的 systemd user 实例（systemctl --user）。请确保通过正常登录会话（而非 su 切换）运行，且 XDG_RUNTIME_DIR 已正确设置。"
  fi
}

do_uninstall() {
  log "正在卸载 ${UNIT_FILENAME}..."
  if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
    systemctl --user disable --now "${UNIT_FILENAME}" >/dev/null 2>&1 || true
    rm -f "${UNIT_PATH}"
    systemctl --user daemon-reload
    systemctl --user reset-failed "${UNIT_FILENAME}" >/dev/null 2>&1 || true
  else
    rm -f "${UNIT_PATH}"
  fi
  log "已卸载 ${UNIT_FILENAME}（本地数据库 data/ 与 .env 配置已保留）。"
}

if [[ "${UNINSTALL}" == "true" ]]; then
  do_uninstall
  exit 0
fi

# 1. Check Node.js runtime
NODE_BIN="$(command -v node || true)"
[[ -n "${NODE_BIN}" ]] || err "未找到 node，请先安装 Node.js >= 22.5（node:sqlite 依赖此版本）。"

NODE_VERSION_RAW="$("${NODE_BIN}" -p 'process.versions.node')"
NODE_MAJOR="${NODE_VERSION_RAW%%.*}"
NODE_REST="${NODE_VERSION_RAW#*.}"
NODE_MINOR="${NODE_REST%%.*}"

if [[ "${SKIP_NODE_CHECK}" != "true" ]]; then
  if (( NODE_MAJOR < 22 || (NODE_MAJOR == 22 && NODE_MINOR < 5) )); then
    err "检测到 Node.js v${NODE_VERSION_RAW}，本项目使用内置 node:sqlite，需要 Node.js >= 22.5.0（可使用 nvm / fnm / mise 升级后再运行）。"
  fi
fi
log "使用 Node.js v${NODE_VERSION_RAW} (${NODE_BIN})"

# 2. Detect package manager & install dependencies
cd "${REPO_DIR}"
if command -v pnpm >/dev/null 2>&1; then
  PKG_MGR="pnpm"
elif command -v npm >/dev/null 2>&1; then
  PKG_MGR="npm"
else
  err "未找到 pnpm 或 npm，请先安装其中之一。"
fi

if [[ "${SKIP_INSTALL}" != "true" ]]; then
  log "正在使用 ${PKG_MGR} 安装依赖..."
  if [[ "${PKG_MGR}" == "pnpm" ]]; then
    pnpm install --frozen-lockfile || pnpm install
  else
    npm install
  fi
else
  log "已跳过依赖安装（--skip-install）"
fi

# 3. Build TypeScript -> dist/
if [[ "${SKIP_BUILD}" != "true" ]]; then
  log "正在执行自动构建（${PKG_MGR} run build）..."
  "${PKG_MGR}" run build
else
  log "已跳过构建步骤（--skip-build）"
fi

ENTRY_JS="${REPO_DIR}/dist/server.js"
[[ -f "${ENTRY_JS}" ]] || err "未找到构建产物 ${ENTRY_JS}，请确认构建成功。"

# 4. Initialize .env if missing
if [[ ! -f "${REPO_DIR}/.env" && -f "${REPO_DIR}/.env.example" ]]; then
  cp "${REPO_DIR}/.env.example" "${REPO_DIR}/.env"
  log "已从 .env.example 生成默认 .env（可在 Web UI「设置」页或 .env 文件中修改配置）。"
fi

# 5. Write systemd user service unit
ensure_systemctl_user
mkdir -p "${SYSTEMD_USER_DIR}"

NODE_DIR="$(dirname "${NODE_BIN}")"
SERVICE_PATH="${NODE_DIR}:/usr/local/bin:/usr/bin:/bin"
if [[ -d "$HOME/.local/bin" ]]; then
  SERVICE_PATH="${NODE_DIR}:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
fi

cat > "${UNIT_PATH}" <<EOF
[Unit]
Description=Worklog Sync (Local AI Agent Worklog Timeline & Feishu Sync)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${REPO_DIR}
Environment=NODE_ENV=production
Environment=PATH=${SERVICE_PATH}
EnvironmentFile=-${REPO_DIR}/.env
ExecStart=${NODE_BIN} ${ENTRY_JS}
Restart=on-failure
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=default.target
EOF

log "已写入 systemd 用户服务文件：${UNIT_PATH}"

# 6. Reload, enable for user login auto-start, and start/restart
systemctl --user daemon-reload
systemctl --user enable "${UNIT_FILENAME}"

if [[ "${NO_START}" != "true" ]]; then
  systemctl --user restart "${UNIT_FILENAME}"
  log "已启用并启动 ${UNIT_FILENAME}（普通用户登录后将自动启动）。"
else
  log "已启用 ${UNIT_FILENAME}（--no-start，未立即启动）。"
fi

if [[ "${ENABLE_LINGER}" == "true" ]]; then
  if command -v loginctl >/dev/null 2>&1; then
    if loginctl enable-linger "${USER}" >/dev/null 2>&1; then
      log "已为当前用户 (${USER}) 启用 linger，退出登录后服务仍会在后台保持运行。"
    else
      warn "启用 linger 失败（可能需要管理员权限），可手动执行：sudo loginctl enable-linger ${USER}"
    fi
  else
    warn "未找到 loginctl，跳过 --linger。"
  fi
fi

PORT_VAL="3456"
if [[ -f "${REPO_DIR}/.env" ]]; then
  ENV_PORT="$(grep -E '^PORT=' "${REPO_DIR}/.env" | tail -n 1 | cut -d'=' -f2- | tr -d '[:space:]"' || true)"
  if [[ -n "${ENV_PORT}" ]]; then
    PORT_VAL="${ENV_PORT}"
  fi
fi

cat <<EOF

✅ 安装完成！
   Web UI:   http://localhost:${PORT_VAL}
   服务文件: ${UNIT_PATH}

常用管理命令：
   查看状态: systemctl --user status ${SERVICE_NAME}
   实时日志: journalctl --user -u ${SERVICE_NAME} -f
   重启服务: systemctl --user restart ${SERVICE_NAME}
   停止服务: systemctl --user stop ${SERVICE_NAME}
   卸载服务: ./install.sh --uninstall

提示：当前服务会在你以普通用户登录时自动启动；若希望退出登录后继续常驻后台，可执行：
   loginctl enable-linger ${USER}
EOF
