#!/usr/bin/env bash
set -euo pipefail

# 云端原子发布「包房钟控」OTA 安装包与清单（遵守 docs/STORE_APPS.md 第 6.1 节：先放安装包、最后换清单）。
# 发布后，门店所有已装「包房钟控」v2.0.0+ 的小为智能面板会在 15 分钟内（或点开时）自动发现新版并校验安装，
# 无需再次把 APK 发给面板厂商装机。
#
# 用法：
#   bash android-room-panel/publish-ota.sh /path/to/app-downloads
#   bash android-room-panel/publish-ota.sh user@server:/srv/yuzu/app-downloads
#
# 可选环境变量：
#   DIST_DIR           build-apk.sh 输出目录，默认 android-room-panel/dist
#   OVERWRITE_CONFIG   设为 1 时一并覆盖远端 config.json（默认 0：只在远端缺失 config.json 时写入模板，免得冲掉线上热配置）

if [ $# -lt 1 ]; then
  echo "用法：bash android-room-panel/publish-ota.sh <app-downloads 本地目录 或 user@host:/path/to/app-downloads>" >&2
  exit 1
fi

TARGET="$1"
APP_DIR="$(cd "$(dirname "$0")" && pwd)"
DIST_DIR="${DIST_DIR:-${APP_DIR}/dist}"
LATEST_JSON="${DIST_DIR}/latest.json"
CONFIG_JSON="${DIST_DIR}/config.json"

if [ ! -f "${LATEST_JSON}" ]; then
  echo "找不到 ${LATEST_JSON}，请先运行 YUZU_APK_KEY_PASS=… bash android-room-panel/build-apk.sh" >&2
  exit 1
fi

APK_INFO="$(python3 - "${LATEST_JSON}" "${DIST_DIR}" <<'PY'
import hashlib, json, os, sys

latest_path, dist_dir = sys.argv[1], sys.argv[2]
data = json.load(open(latest_path, encoding="utf-8"))
pkg = data.get("package", "")
apk_file = data.get("file", "")
expected_sha = str(data.get("sha256", "")).lower()
ver_name = data.get("versionName", "")
ver_code = data.get("versionCode", "")

if pkg != "com.tangqi.roompanel" or not apk_file or "/" in apk_file or ".." in apk_file:
    sys.exit("latest.json 字段不合法（package/file）")

apk_path = os.path.join(dist_dir, apk_file)
if not os.path.isfile(apk_path):
    sys.exit(f"缺少安装包：{apk_path}")

h = hashlib.sha256()
with open(apk_path, "rb") as f:
    for chunk in iter(lambda: f.read(65536), b""):
        h.update(chunk)
got = h.hexdigest()
if got != expected_sha:
    sys.exit(f"SHA-256 校验不一致：清单={expected_sha}，文件={got}")

print(f"{apk_file}\t{ver_name}\t{ver_code}\t{got}")
PY
)"

IFS=$'\t' read -r APK_FILE VER_NAME VER_CODE APK_SHA <<< "${APK_INFO}"
APK_PATH="${DIST_DIR}/${APK_FILE}"

echo "=== 准备云端发布包房钟控 v${VER_NAME}（${VER_CODE} · ${APK_FILE}）==="
echo "    SHA-256: ${APK_SHA}"

if [[ "${TARGET}" == *:* ]]; then
  REMOTE_HOST="${TARGET%%:*}"
  REMOTE_ROOT="${TARGET#*:}"
  REMOTE_DIR="${REMOTE_ROOT%/}/room-panel"

  echo "[1/3] 在远端创建目录 ${REMOTE_DIR}..."
  ssh "${REMOTE_HOST}" "mkdir -p '${REMOTE_DIR}'"

  echo "[2/3] 先上传安装包（原子重命名，防半截包被拉取）..."
  scp "${APK_PATH}" "${REMOTE_HOST}:${REMOTE_DIR}/${APK_FILE}.tmp"
  ssh "${REMOTE_HOST}" "mv -f '${REMOTE_DIR}/${APK_FILE}.tmp' '${REMOTE_DIR}/${APK_FILE}'"

  if [ -f "${CONFIG_JSON}" ]; then
    if [ "${OVERWRITE_CONFIG:-0}" = "1" ]; then
      scp "${CONFIG_JSON}" "${REMOTE_HOST}:${REMOTE_DIR}/config.json.tmp"
      ssh "${REMOTE_HOST}" "mv -f '${REMOTE_DIR}/config.json.tmp' '${REMOTE_DIR}/config.json'"
    else
      ssh "${REMOTE_HOST}" "test -f '${REMOTE_DIR}/config.json'" || {
        scp "${CONFIG_JSON}" "${REMOTE_HOST}:${REMOTE_DIR}/config.json.tmp"
        ssh "${REMOTE_HOST}" "mv -f '${REMOTE_DIR}/config.json.tmp' '${REMOTE_DIR}/config.json'"
      }
    fi
  fi

  echo "[3/3] 最后原子替换 latest.json..."
  scp "${LATEST_JSON}" "${REMOTE_HOST}:${REMOTE_DIR}/latest.json.tmp"
  ssh "${REMOTE_HOST}" "mv -f '${REMOTE_DIR}/latest.json.tmp' '${REMOTE_DIR}/latest.json'"
else
  LOCAL_DIR="${TARGET%/}/room-panel"
  mkdir -p "${LOCAL_DIR}"

  echo "[1/2] 先复制安装包到 ${LOCAL_DIR}/${APK_FILE}（原子重命名）..."
  cp -f "${APK_PATH}" "${LOCAL_DIR}/${APK_FILE}.tmp"
  mv -f "${LOCAL_DIR}/${APK_FILE}.tmp" "${LOCAL_DIR}/${APK_FILE}"

  if [ -f "${CONFIG_JSON}" ]; then
    if [ "${OVERWRITE_CONFIG:-0}" = "1" ] || [ ! -f "${LOCAL_DIR}/config.json" ]; then
      cp -f "${CONFIG_JSON}" "${LOCAL_DIR}/config.json.tmp"
      mv -f "${LOCAL_DIR}/config.json.tmp" "${LOCAL_DIR}/config.json"
    fi
  fi

  echo "[2/2] 最后原子替换 latest.json..."
  cp -f "${LATEST_JSON}" "${LOCAL_DIR}/latest.json.tmp"
  mv -f "${LOCAL_DIR}/latest.json.tmp" "${LOCAL_DIR}/latest.json"
fi

echo "✓ 云端发布完成！各包房小为面板将在 15 分钟内（或点开时）自动检测并下载校验 v${VER_NAME}，无需再次找厂商装机。"
