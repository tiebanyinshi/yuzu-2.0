#!/usr/bin/env bash
# 柚子 yuzu · Mac 端 TM-T83III PyUSB 自适应切纸小票服务一键安装与开机自启脚本
#
# 功能（目标 Mac 只需执行一次，以后开机自动运行，Chrome / Edge 应用版自动探测直连，免去网页手工配置）：
#   1. 自动挑选已装 pyusb + libusb-package 的 python3（若缺失则自动安装）；
#   2. 自动清理残留的 EPSON TM-T83 CUPS 打印队列（不触碰其他打印机）；
#   3. 从门店系统下载 mac-usb-receipt-printer.py 到 ~/.local/bin/；
#   4. 写入并加载 ~/Library/LaunchAgents/com.yuzu.mac-usb-receipt-printer.plist 开机自启；
#   5. 核对 http://127.0.0.1:17891/health，若已插打印机自动打一张短单验证 80mm 自适应半切。
#
# 用法：
#   curl -fsSL https://sys.yuzusystem.xyz/tools/install-mac-usb-printer.sh -o /tmp/yuzu-mac-print.sh && bash /tmp/yuzu-mac-print.sh
# 可选参数：
#   --origin https://sys.yuzusystem.xyz   下载来源（默认正式服）
#   --port 17891                          本机 HTTP 端口（默认 17891）
#   --serial 58355A460116810000           锁定指定序列号（默认按 VID 0x04B8 自动枚举）
#   --uri usb://EPSON/TM-T83III-S/C?...   从 URI 提取序列号
#   --relay-port 9101                     可选：同时开启 TCP 打印中继（替代 CUPS 给服务器直连）
#   --relay-listen 10.1.1.20              配合 --relay-port 使用的本机固定局域网 IP
#   --allow-ip 10.1.1.10                  配合 --relay-port 使用的允许来源 IP
#   --no-test                             装完不自动打验收短单
#   --uninstall                           停止并卸载开机自启与本地脚本

set -euo pipefail

ORIGIN="https://sys.yuzusystem.xyz"
PORT="17891"
VID="0x04B8"
SERIAL=""
URI=""
RELAY_PORT=""
RELAY_LISTEN=""
ALLOW_IP=""
RUN_TEST="1"
UNINSTALL="0"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --origin) ORIGIN="${2:-}"; shift 2 ;;
    --port) PORT="${2:-17891}"; shift 2 ;;
    --vid) VID="${2:-0x04B8}"; shift 2 ;;
    --serial) SERIAL="${2:-}"; shift 2 ;;
    --uri) URI="${2:-}"; shift 2 ;;
    --relay-port) RELAY_PORT="${2:-}"; shift 2 ;;
    --relay-listen) RELAY_LISTEN="${2:-}"; shift 2 ;;
    --allow-ip) ALLOW_IP="${2:-}"; shift 2 ;;
    --no-test) RUN_TEST="0"; shift ;;
    --uninstall) UNINSTALL="1"; shift ;;
    -h|--help)
      sed -n '2,25p' "$0"
      exit 0
      ;;
    *)
      echo "未知参数：${1}" >&2
      exit 2
      ;;
  esac
done

if [ "$(uname -s)" != "Darwin" ]; then
  echo "本脚本仅用于 macOS（当前系统：$(uname -s)）。" >&2
  exit 1
fi

LABEL="com.yuzu.mac-usb-receipt-printer"
PLIST_PATH="${HOME}/Library/LaunchAgents/${LABEL}.plist"
BIN_DIR="${HOME}/.local/bin"
SCRIPT_PATH="${BIN_DIR}/mac-usb-receipt-printer.py"
UID_NUM="$(id -u)"

stop_agent() {
  launchctl bootout "gui/${UID_NUM}" "${PLIST_PATH}" >/dev/null 2>&1 || true
  launchctl unload "${PLIST_PATH}" >/dev/null 2>&1 || true
}

if [ "${UNINSTALL}" = "1" ]; then
  stop_agent
  rm -f "${PLIST_PATH}" "${SCRIPT_PATH}"
  echo "已卸载柚子 Mac USB 打印自启服务（${PLIST_PATH} 与 ${SCRIPT_PATH}）。"
  exit 0
fi

# 1. 自动寻找已装 pyusb + libusb_package 的 python3；若未装则自动安装
pick_python() {
  local cand
  for cand in \
    "$(command -v python3 2>/dev/null || true)" \
    "/opt/homebrew/bin/python3" \
    "/usr/local/bin/python3" \
    "/Library/Frameworks/Python.framework/Versions/Current/bin/python3" \
    "/usr/bin/python3"; do
    [ -n "${cand}" ] && [ -x "${cand}" ] || continue
    if "${cand}" -c "import usb.core, libusb_package" >/dev/null 2>&1; then
      echo "${cand}"
      return 0
    fi
  done
  for cand in \
    "$(command -v python3 2>/dev/null || true)" \
    "/opt/homebrew/bin/python3" \
    "/usr/local/bin/python3" \
    "/Library/Frameworks/Python.framework/Versions/Current/bin/python3" \
    "/usr/bin/python3"; do
    [ -n "${cand}" ] && [ -x "${cand}" ] || continue
    echo "${cand}"
    return 0
  done
  return 1
}

PY="$(pick_python || true)"
if [ -z "${PY}" ]; then
  echo "未找到 python3，请先安装 Python 3 后重试。" >&2
  exit 1
fi
echo "[1/5] 使用 Python：${PY}"

if ! "${PY}" -c "import usb.core, libusb_package" >/dev/null 2>&1; then
  echo "      正在安装 pyusb 与 libusb-package..."
  if ! "${PY}" -m pip install --user pyusb libusb-package >/dev/null 2>&1; then
    "${PY}" -m pip install --user --break-system-packages pyusb libusb-package
  fi
fi

# 2. 自动清理残留的 EPSON TM-T83 CUPS 队列（只删 TM-T83 / 04B8，不碰其他打印机）
echo "[2/5] 检查并清理残留的 TM-T83III CUPS 队列..."
if command -v lpstat >/dev/null 2>&1 && command -v lpadmin >/dev/null 2>&1; then
  CUPS_LINES="$(lpstat -v 2>/dev/null || true)"
  if [ -n "${CUPS_LINES}" ]; then
    while IFS= read -r line; do
      case "${line}" in
        *TM-T83*|*T83III*|*04B8*|*04b8*)
          # 兼容英文（device for NAME: URI）与中文（NAME 的设备：URI）输出
          QNAME="$(printf '%s\n' "${line}" | sed -E 's/^device for ([^:]+):.*$/\1/; s/^([^[:space:]]+)[[:space:]]+的设备[:：].*$/\1/')"
          if [ -n "${QNAME}" ] && [ "${QNAME}" != "${line}" ]; then
            echo "      移除残留 CUPS 队列：${QNAME}"
            lpadmin -x "${QNAME}" 2>/dev/null || true
          fi
          ;;
      esac
    done <<< "${CUPS_LINES}"
  fi
fi

# 3. 下载最新脚本
ORIGIN="${ORIGIN%/}"
mkdir -p "${BIN_DIR}" "${HOME}/Library/Logs"
echo "[3/5] 下载打印脚本：${ORIGIN}/tools/mac-usb-receipt-printer.py"
curl -fsSL "${ORIGIN}/tools/mac-usb-receipt-printer.py" -o "${SCRIPT_PATH}"
chmod +x "${SCRIPT_PATH}"

# 4. 写入并加载 LaunchAgent 开机自启（内置已放行 *.yuzusystem.xyz、localhost 与门店局域网）
echo "[4/5] 写入并启动开机自启服务（127.0.0.1:${PORT}）..."
INSTALL_ARGS=(--install-launchagent --port "${PORT}" --vid "${VID}")
if [ -n "${SERIAL}" ]; then
  INSTALL_ARGS+=(--serial "${SERIAL}")
fi
if [ -n "${URI}" ]; then
  INSTALL_ARGS+=(--uri "${URI}")
fi
if [ -n "${RELAY_PORT}" ]; then
  INSTALL_ARGS+=(--relay-port "${RELAY_PORT}")
  if [ -n "${RELAY_LISTEN}" ]; then
    INSTALL_ARGS+=(--relay-listen "${RELAY_LISTEN}")
  fi
  if [ -n "${ALLOW_IP}" ]; then
    INSTALL_ARGS+=(--allow-ip "${ALLOW_IP}")
  fi
fi

stop_agent
"${PY}" "${SCRIPT_PATH}" "${INSTALL_ARGS[@]}" >/dev/null
if ! launchctl bootstrap "gui/${UID_NUM}" "${PLIST_PATH}" >/dev/null 2>&1; then
  launchctl load -w "${PLIST_PATH}"
fi

# 5. 等待本机服务就绪并验机
echo "[5/5] 核对本机打印服务与 TM-T83III 连接..."
HEALTH=""
for _ in 1 2 3 4 5 6 7 8 9 10; do
  HEALTH="$(curl -fsS --max-time 1 "http://127.0.0.1:${PORT}/health" 2>/dev/null || true)"
  if [ -n "${HEALTH}" ]; then
    break
  fi
  sleep 0.5
done

if [ -z "${HEALTH}" ]; then
  echo "服务未能启动，请查看日志：${HOME}/Library/Logs/${LABEL}.log" >&2
  exit 1
fi

echo "      服务状态：${HEALTH}"

if [ "${RUN_TEST}" = "1" ] && printf '%s' "${HEALTH}" | grep -q '"connected":[[:space:]]*true'; then
  echo "      已检测到打印机，正在打印 1 张 80mm 自适应半切短单验收..."
  curl -fsS -X POST "http://127.0.0.1:${PORT}/print/test" \
    -H "Content-Type: application/json" \
    -d '{"kind":"short"}' >/dev/null && echo "      ✓ 验收短单已发出，请确认 80mm 满宽并自动半切！"
fi

echo ""
echo "✓ 安装完成！开机自启已就位（以后重启 Mac 自动运行，无需再次操作）。"
echo "  请使用 Chrome / Edge 安装的「柚子」应用版（不要用 Safari 添加到程序坞）；"
echo "  打开 80mm 小票打印时会自动识别并自适应半切，无需在网页里手工配置。"
