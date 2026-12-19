#!/usr/bin/env bash
# Copyright (c) 2026, youyoutech.
# SPDX-License-Identifier: Apache-2.0
# NTN 终端跨平台串口与浏览器环境只读诊断脚本（Ubuntu / Linux / macOS）
# 严格只读：仅读取当前用户、设备节点属组/ACL、进程占用、后台服务状态与浏览器分发形态，绝不修改系统配置或权限。

set -u

OS_NAME="$(uname -s 2>/dev/null || echo Unknown)"
OS_REL="$(uname -r 2>/dev/null || echo Unknown)"
OS_ARCH="$(uname -m 2>/dev/null || echo Unknown)"

echo "============================================================"
echo "NTN 终端配置台 · 跨平台串口与浏览器环境只读诊断"
echo "系统: ${OS_NAME} ${OS_REL} (${OS_ARCH})"
echo "时间: $(date '+%Y-%m-%d %H:%M:%S %z' 2>/dev/null || echo Unknown)"
echo "模式: 纯只读检查（不执行任何提权、权限修改或服务启停操作）"
echo "============================================================"

echo ""
echo "[1/6] 当前登录用户与用户组"
id 2>/dev/null || echo "  无法读取当前用户身份 (id)"
if [ "$OS_NAME" = "Linux" ]; then
  USER_GROUPS="$(id -Gn 2>/dev/null || echo "")"
  case " $USER_GROUPS " in
    *" dialout "*|*" uucp "*)
      echo "  [信息] 当前用户已包含常见串口属组 (dialout / uucp)，仍请以下方具体设备节点读写位与 ACL 为准。"
      ;;
    *)
      echo "  [提示] 当前用户组未见 dialout / uucp；若下方串口节点无读写权限，请由管理员将当前用户加入对应设备属组并重新登录。"
      ;;
  esac
fi

echo ""
echo "[2/6] 串口设备节点与当前用户读写可达性"
FOUND_PORTS=""
check_port_nodes() {
  for node in "$@"; do
    [ -e "$node" ] || continue
    FOUND_PORTS="${FOUND_PORTS} ${node}"
    ls -l "$node" 2>/dev/null || true
    if [ -r "$node" ] && [ -w "$node" ]; then
      echo "    -> 当前用户读写检查: 可读可写 (OK)"
    else
      echo "    -> 当前用户读写检查: 缺少读或写权限（浏览器打开串口时将触发 NetworkError / Permission denied）"
    fi
    if command -v getfacl >/dev/null 2>&1; then
      ACL_SUMMARY="$(getfacl -cp "$node" 2>/dev/null | grep -E '^(user:|group:|mask:)' | tr '\n' ' ' || true)"
      if [ -n "$ACL_SUMMARY" ]; then
        echo "    -> ACL 摘要: ${ACL_SUMMARY}"
      fi
    fi
  done
}

if [ "$OS_NAME" = "Darwin" ]; then
  echo "  macOS 呼叫设备 (/dev/cu.*，推荐在浏览器选择器中优先选用 cu.* 而非 tty.*):"
  check_port_nodes /dev/cu.*
  echo "  macOS 终端设备 (/dev/tty.*，仅作对照):"
  for tnode in /dev/tty.usb* /dev/tty.SLAB* /dev/tty.wch*; do
    [ -e "$tnode" ] && ls -l "$tnode" 2>/dev/null || true
  done
else
  check_port_nodes /dev/ttyUSB* /dev/ttyACM*
  if [ -d /dev/serial/by-id ]; then
    echo "  按硬件标识符号链接 (/dev/serial/by-id):"
    ls -l /dev/serial/by-id 2>/dev/null || true
  fi
fi

if [ -z "$FOUND_PORTS" ]; then
  echo "  [提示] 当前未发现活动的 USB 串口设备节点。请对比插拔 USB 转 RS232 线缆前后的输出变化，并确认驱动已加载。"
fi

echo ""
echo "[3/6] 已发现串口节点的进程占用检查（只读）"
if [ -z "$FOUND_PORTS" ]; then
  echo "  无待检查的串口设备节点。"
elif command -v lsof >/dev/null 2>&1; then
  OCCUPIED=0
  for node in $FOUND_PORTS; do
    OUT="$(lsof "$node" 2>/dev/null || true)"
    if [ -n "$OUT" ]; then
      OCCUPIED=1
      echo "  [发现占用] ${node}:"
      echo "$OUT"
    fi
  done
  if [ "$OCCUPIED" -eq 0 ]; then
    echo "  当前用户视角下 lsof 未发现进程占用上述串口节点。"
  fi
elif command -v fuser >/dev/null 2>&1; then
  for node in $FOUND_PORTS; do
    fuser -v "$node" 2>&1 || true
  done
else
  echo "  未安装 lsof 或 fuser，跳过进程占用枚举。"
fi

echo ""
echo "[4/6] 可能抢占串口的后台服务状态（只读）"
if [ "$OS_NAME" = "Linux" ]; then
  for svc in ModemManager brltty; do
    SVC_STATE="unknown"
    if command -v systemctl >/dev/null 2>&1; then
      SVC_STATE="$(systemctl is-active "$svc" 2>/dev/null || true)"
    fi
    if [ "$SVC_STATE" = "active" ]; then
      echo "  [提示] 服务 ${svc} 当前处于 active 状态；若插上 USB 转串口后节点短暂消失或打开报忙，可结合系统日志核查该服务是否在探测或接管设备。"
    elif command -v pgrep >/dev/null 2>&1 && pgrep -x "$svc" >/dev/null 2>&1; then
      echo "  [提示] 检测到进程 ${svc} 正在运行；若串口打开报忙或设备被抢占，请核查该服务规则。"
    else
      echo "  服务 ${svc}: 未处于活动状态 (${SVC_STATE:-inactive})"
    fi
  done
else
  echo "  macOS 无需检查 Linux ModemManager / brltty；若无法识别转接线，请在「系统信息 -> USB」核对芯片厂商驱动状态。"
fi

echo ""
echo "[5/6] 内核/系统 USB 串口近期日志线索（非特权只读）"
if [ "$OS_NAME" = "Linux" ]; then
  if command -v dmesg >/dev/null 2>&1; then
    DMESG_OUT="$(dmesg 2>/dev/null | grep -iE 'ttyUSB|ttyACM|usb.*serial|ch34|cp210|ftdi|pl2303|brltty' | tail -n 12 || true)"
    if [ -n "$DMESG_OUT" ]; then
      echo "$DMESG_OUT"
    else
      echo "  非特权 dmesg 未读取到匹配记录（可能系统启用了 kernel.dmesg_restrict=1，或本次开机尚未插入 USB 转串口设备）。"
    fi
  else
    echo "  未找到 dmesg 命令。"
  fi
elif [ "$OS_NAME" = "Darwin" ]; then
  if command -v ioreg >/dev/null 2>&1; then
    IOREG_OUT="$(ioreg -p IOUSB -l -w 0 2>/dev/null | grep -E '"USB Product Name"|"USB Vendor Name"|"idVendor"|"idProduct"' | tail -n 16 || true)"
    if [ -n "$IOREG_OUT" ]; then
      echo "$IOREG_OUT"
    else
      echo "  ioreg 未读取到匹配的 IOUSB 条目。"
    fi
  fi
fi

echo ""
echo "[6/6] 桌面浏览器安装来源与沙箱限制检查（只读）"
if [ "$OS_NAME" = "Linux" ]; then
  FOUND_BROWSER=0
  for bin in google-chrome google-chrome-stable chromium chromium-browser microsoft-edge; do
    BIN_PATH="$(command -v "$bin" 2>/dev/null || true)"
    if [ -n "$BIN_PATH" ]; then
      FOUND_BROWSER=1
      REAL_PATH="$(readlink -f "$BIN_PATH" 2>/dev/null || echo "$BIN_PATH")"
      echo "  检测到 ${bin}: ${BIN_PATH} -> ${REAL_PATH}"
      case "$BIN_PATH $REAL_PATH" in
        */snap/*)
          echo "    -> [注意] 该浏览器为 Snap 沙箱分发版，默认可能无法枚举宿主机 /dev/ttyUSB* 或蓝牙串口；建议使用官方 .deb 原生版 Google Chrome，或由管理员核查 snap connections 接口授权。"
          if command -v snap >/dev/null 2>&1; then
            snap connections chromium 2>/dev/null | grep -E 'serial-port|raw-usb|bluez' || true
          fi
          ;;
      esac
    fi
  done
  if command -v flatpak >/dev/null 2>&1; then
    FP_LIST="$(flatpak list --app 2>/dev/null | grep -iE 'chrome|chromium|edge' || true)"
    if [ -n "$FP_LIST" ]; then
      FOUND_BROWSER=1
      echo "  检测到 Flatpak 浏览器应用（注意沙箱设备隔离可能拦截串口/蓝牙访问）:"
      echo "  $FP_LIST"
    fi
  fi
  if [ "$FOUND_BROWSER" -eq 0 ]; then
    echo "  未在 PATH 中发现 Chrome / Chromium / Edge，请安装官方稳定版桌面 Chrome。"
  fi
elif [ "$OS_NAME" = "Darwin" ]; then
  for app in "/Applications/Google Chrome.app" "/Applications/Microsoft Edge.app"; do
    if [ -d "$app" ]; then
      echo "  检测到浏览器: ${app}"
    fi
  done
  echo "  [提示] 若 macOS 经典蓝牙选择器为空，请确认：① 已在「系统设置 -> 蓝牙」完成终端配对；② 已在「系统设置 -> 隐私与安全性 -> 蓝牙」允许 Google Chrome 访问蓝牙。"
fi

echo ""
echo "诊断结束（未对系统做任何更改）。"
