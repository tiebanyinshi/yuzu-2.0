#!/usr/bin/env bash
set -euo pipefail

# 原子发布「柚子门店」APK 安装包与更新清单（遵守 docs/STORE_APPS.md 第 6.1 节：先放安装包、最后换清单）。
# 发布到正式服或测试服的 app-downloads/android/ 目录后，门店已装「柚子门店」的商米 D3 / 安卓平板会在 30 分钟内
# （或重新打开 / 点检查更新时）自动下载并在空闲时升级，也可在 https://<门店系统>/download 扫码直接下载安装。
#
# 用法：
#   bash android-store-app/publish-ota.sh /path/to/app-downloads
#   bash android-store-app/publish-ota.sh user@server:/srv/yuzu/app-downloads
#
# 可选环境变量：
#   OUT_DIR   build-apk.sh 的输出目录，默认 ~/Downloads/yuzu-store-1.1.0

if [ $# -lt 1 ]; then
  echo "用法：bash android-store-app/publish-ota.sh <app-downloads 本地根目录 或 user@host:/path/to/app-downloads>" >&2
  exit 1
fi

TARGET="$1"
APP_DIR="$(cd "$(dirname "$0")" && pwd)"
VERSION_NAME="$(sed -n 's/^VERSION_NAME="\([^"]*\)".*/\1/p' "${APP_DIR}/build-apk.sh" | head -n 1)"
OUT_DIR="${OUT_DIR:-${HOME}/Downloads/yuzu-store-${VERSION_NAME}}"
LATEST_JSON="${OUT_DIR}/latest.json"

if [ ! -f "${LATEST_JSON}" ]; then
  echo "找不到 ${LATEST_JSON}，请先运行 YUZU_APK_KEY_PASS=… bash android-store-app/build-apk.sh" >&2
  exit 1
fi

APK_INFO="$(python3 - "${LATEST_JSON}" "${OUT_DIR}" <<'PY'
import hashlib, json, os, sys

latest_path, out_dir = sys.argv[1], sys.argv[2]
data = json.load(open(latest_path, encoding="utf-8"))
if data.get("package") != "com.yuzu.store":
    sys.exit("latest.json package 字段不合法（应为 com.yuzu.store）")
apks = data.get("apks") or {}
if not apks:
    sys.exit("latest.json 缺少 apks 条目")

ver_name = data.get("versionName", "")
ver_code = data.get("versionCode", "")
rows = []
for abi, meta in sorted(apks.items()):
    apk_file = meta.get("file", "")
    expected_sha = str(meta.get("sha256", "")).lower()
    if not apk_file or "/" in apk_file or ".." in apk_file:
        sys.exit(f"非法文件名：{apk_file}")
    apk_path = os.path.join(out_dir, apk_file)
    if not os.path.isfile(apk_path):
        sys.exit(f"缺少安装包：{apk_path}")
    h = hashlib.sha256()
    with open(apk_path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    got = h.hexdigest()
    if got != expected_sha:
        sys.exit(f"{apk_file} SHA-256 校验不一致：清单={expected_sha}，实际={got}")
    rows.append(f"{abi}\t{apk_file}\t{ver_name}\t{ver_code}\t{got}")

print("\n".join(rows))
PY
)"

echo "=== 准备原子发布柚子门店 APK（先放安装包、最后换 latest.json）==="
while IFS=$'\t' read -r ABI APK_FILE VER_NAME VER_CODE APK_SHA; do
  echo "  [${ABI}] v${VER_NAME} (${VER_CODE}) · ${APK_FILE} · sha256=${APK_SHA}"
done <<< "${APK_INFO}"

if [[ "${TARGET}" == *:* ]]; then
  REMOTE_HOST="${TARGET%%:*}"
  REMOTE_ROOT="${TARGET#*:}"
  REMOTE_DIR="${REMOTE_ROOT%/}/android"
  ssh "${REMOTE_HOST}" "mkdir -p '${REMOTE_DIR}'"
  while IFS=$'\t' read -r _ APK_FILE _ _ _; do
    scp "${OUT_DIR}/${APK_FILE}" "${REMOTE_HOST}:${REMOTE_DIR}/${APK_FILE}.tmp"
    ssh "${REMOTE_HOST}" "chmod 644 '${REMOTE_DIR}/${APK_FILE}.tmp' && mv -f '${REMOTE_DIR}/${APK_FILE}.tmp' '${REMOTE_DIR}/${APK_FILE}'"
  done <<< "${APK_INFO}"
  scp "${LATEST_JSON}" "${REMOTE_HOST}:${REMOTE_DIR}/latest.json.tmp"
  ssh "${REMOTE_HOST}" "chmod 644 '${REMOTE_DIR}/latest.json.tmp' && mv -f '${REMOTE_DIR}/latest.json.tmp' '${REMOTE_DIR}/latest.json'"
  echo "✓ 已原子发布到远端 ${REMOTE_HOST}:${REMOTE_DIR}/"
else
  LOCAL_DIR="${TARGET%/}/android"
  mkdir -p "${LOCAL_DIR}"
  while IFS=$'\t' read -r _ APK_FILE _ _ _; do
    cp -f "${OUT_DIR}/${APK_FILE}" "${LOCAL_DIR}/${APK_FILE}.tmp"
    chmod 644 "${LOCAL_DIR}/${APK_FILE}.tmp"
    mv -f "${LOCAL_DIR}/${APK_FILE}.tmp" "${LOCAL_DIR}/${APK_FILE}"
  done <<< "${APK_INFO}"
  cp -f "${LATEST_JSON}" "${LOCAL_DIR}/latest.json.tmp"
  chmod 644 "${LOCAL_DIR}/latest.json.tmp"
  mv -f "${LOCAL_DIR}/latest.json.tmp" "${LOCAL_DIR}/latest.json"
  echo "✓ 已原子发布到本地 ${LOCAL_DIR}/"
fi
