#!/usr/bin/env bash
# Copyright (c) 2026, youyoutech.
# SPDX-License-Identifier: Apache-2.0
# NTN 终端配置台跨平台本地启动脚本（macOS / Ubuntu / Linux）
# 默认绑定 127.0.0.1:18787，不追加任何浏览器实验开关；端口冲突时直接退出且不误开其他服务页面。

set -eu

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

TARGET_PORT="${PORT:-18787}"
NO_BROWSER=0

usage() {
  cat <<'EOF'
用法: ./start.sh [--port <0-65535>] [--no-browser] [--help]

选项:
  --port <端口号>   指定本地监听端口（默认读取 PORT 环境变量，未设置时为 18787；0 表示系统动态分配）
  --no-browser      仅启动本地 HTTP 服务，不自动调用系统默认浏览器
  -h, --help        显示本帮助信息

说明:
  1. 服务仅绑定本地回环地址 127.0.0.1（Web Serial / Web Bluetooth 安全上下文要求）。
  2. 若端口已被占用，脚本将报错退出，不会自动打开指向其他服务的浏览器标签页。
  3. 更换端口会导致浏览器安全源 (origin) 变化，需在页面中重新授权串口或蓝牙设备。
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --port)
      if [ $# -lt 2 ]; then
        echo "错误: --port 需要提供端口号参数（0-65535）。" >&2
        exit 2
      fi
      TARGET_PORT="$2"
      shift 2
      ;;
    --port=*)
      TARGET_PORT="${1#--port=}"
      shift
      ;;
    --no-browser)
      NO_BROWSER=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "错误: 未知参数 '$1'。请使用 --help 查看用法。" >&2
      exit 2
      ;;
  esac
done

case "$TARGET_PORT" in
  ''|*[!0-9]*)
    echo "错误: 端口号 '$TARGET_PORT' 不是有效整数（允许范围 0-65535）。" >&2
    exit 2
    ;;
esac

if [ "$TARGET_PORT" -lt 0 ] || [ "$TARGET_PORT" -gt 65535 ]; then
  echo "错误: 端口号 '$TARGET_PORT' 超出允许范围（0-65535）。" >&2
  exit 2
fi

if command -v python3 >/dev/null 2>&1; then
  if [ "$NO_BROWSER" -eq 1 ]; then
    exec python3 "$SCRIPT_DIR/start_server.py" --port "$TARGET_PORT" --no-browser
  else
    exec python3 "$SCRIPT_DIR/start_server.py" --port "$TARGET_PORT"
  fi
fi

if command -v node >/dev/null 2>&1; then
  if [ "$NO_BROWSER" -eq 1 ]; then
    exec env PORT="$TARGET_PORT" node "$SCRIPT_DIR/serve.mjs" --port "$TARGET_PORT"
  else
    exec env PORT="$TARGET_PORT" node "$SCRIPT_DIR/serve.mjs" --port "$TARGET_PORT" --open-browser
  fi
fi

echo "错误: 未检测到 python3 或 node 运行环境，无法启动本地配置台服务。" >&2
echo "请安装 Python 3 或 Node.js (>=18)，然后重新执行 ./start.sh。" >&2
exit 1
