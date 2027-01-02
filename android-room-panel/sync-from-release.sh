#!/usr/bin/env bash
set -euo pipefail

# 从 GitHub Releases 零密钥、零 Android SDK 拉取云端已正式签名的「包房钟控」APK 并原子发布到 app-downloads/room-panel/。
# 适用于：
#   1) 门店/正式服直接定时拉取（cron / systemd timer，无需开放入站 SSH，也无需在服务器上保存任何签名密钥）；
#   2) 任意本机电脑无需 JDK、Android SDK 或签名密钥口令，一键将云端正式签名包同步到目标目录或远端服务器。
#
# 用法：
#   bash android-room-panel/sync-from-release.sh <app-downloads 本地目录 或 user@host:/path/to/app-downloads>
#   bash android-room-panel/sync-from-release.sh /srv/yuzu/app-downloads --tag room-panel-v2.2.1
#   bash android-room-panel/sync-from-release.sh /srv/yuzu/app-downloads --force
#
# 可选环境变量：
#   GITHUB_REPO          默认 tiebanyinshi/yuzu-2.0
#   GITHUB_TOKEN         可选，提升 GitHub API 配额（公开仓库不填也可匿名拉取）
#   RELEASE_API_URL      可选，覆盖 GitHub Releases API 地址（供本地单测或镜像源使用）
#   OVERWRITE_CONFIG     设为 1 时一并覆盖目标目录的 config.json（默认 0：仅缺失时写入）

usage() {
  echo "用法：bash android-room-panel/sync-from-release.sh <app-downloads目录 或 user@host:/path/to/app-downloads> [--tag room-panel-vX.Y.Z] [--force]" >&2
  exit 1
}

TARGET=""
WANT_TAG=""
FORCE_SYNC="0"

while [ $# -gt 0 ]; do
  case "$1" in
    --tag)
      shift
      [ $# -gt 0 ] || usage
      WANT_TAG="$1"
      ;;
    --force)
      FORCE_SYNC="1"
      ;;
    -h|--help)
      usage
      ;;
    -*)
      echo "未知参数：$1" >&2
      usage
      ;;
    *)
      if [ -z "${TARGET}" ]; then
        TARGET="$1"
      else
        usage
      fi
      ;;
  esac
  shift
done

[ -n "${TARGET}" ] || usage

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
GITHUB_REPO="${GITHUB_REPO:-tiebanyinshi/yuzu-2.0}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

if [ -n "${RELEASE_API_URL:-}" ]; then
  API_URL="${RELEASE_API_URL}"
elif [ -n "${WANT_TAG}" ]; then
  API_URL="https://api.github.com/repos/${GITHUB_REPO}/releases/tags/${WANT_TAG}"
else
  API_URL="https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=30"
fi

fetch_url() {
  local timeout_sec="$1"
  local url="$2"
  local out_file="$3"
  local accept_header="${4:-}"
  if [ -n "${GITHUB_TOKEN:-}" ] && [ -n "${accept_header}" ]; then
    curl -fsSL --max-time "${timeout_sec}" -H "Accept: ${accept_header}" -H "User-Agent: yuzu-room-panel-sync" -H "Authorization: Bearer ${GITHUB_TOKEN}" "${url}" > "${out_file}"
  elif [ -n "${GITHUB_TOKEN:-}" ]; then
    curl -fsSL --max-time "${timeout_sec}" -H "User-Agent: yuzu-room-panel-sync" -H "Authorization: Bearer ${GITHUB_TOKEN}" "${url}" > "${out_file}"
  elif [ -n "${accept_header}" ]; then
    curl -fsSL --max-time "${timeout_sec}" -H "Accept: ${accept_header}" -H "User-Agent: yuzu-room-panel-sync" "${url}" > "${out_file}"
  else
    curl -fsSL --max-time "${timeout_sec}" -H "User-Agent: yuzu-room-panel-sync" "${url}" > "${out_file}"
  fi
}

echo "=== 查询云端正式签名发布（${GITHUB_REPO}${WANT_TAG:+ · ${WANT_TAG}}）==="
RELEASE_JSON="${TMP_DIR}/release.json"
fetch_url 20 "${API_URL}" "${RELEASE_JSON}" "application/vnd.github+json"

ASSET_INFO="$(python3 - "${RELEASE_JSON}" "${WANT_TAG}" <<'PY'
import json, re, sys

raw = json.load(open(sys.argv[1], encoding="utf-8"))
want_tag = sys.argv[2]

def pick_release(obj):
    if isinstance(obj, dict):
        return obj
    if not isinstance(obj, list):
        sys.exit("GitHub Releases 接口返回格式异常")
    cands = []
    for r in obj:
        if r.get("draft") or r.get("prerelease"):
            continue
        tag = str(r.get("tag_name", ""))
        m = re.match(r"^room-panel-v(\d+)\.(\d+)\.(\d+)$", tag)
        if not m:
            continue
        ver_tuple = tuple(int(x) for x in m.groups())
        cands.append((ver_tuple, r))
    if not cands:
        sys.exit("尚未找到已发布的 room-panel-v* GitHub Release，请先触发「包房钟控 APK 自动签名发布」工作流")
    cands.sort(key=lambda item: item[0], reverse=True)
    return cands[0][1]

rel = pick_release(raw)
tag = str(rel.get("tag_name", ""))
if want_tag and tag != want_tag:
    sys.exit(f"Release 标签不匹配：预期={want_tag}，实际={tag}")

assets = {a.get("name", ""): a.get("browser_download_url", "") for a in (rel.get("assets") or [])}
latest_url = assets.get("latest.json", "")
if not latest_url:
    sys.exit(f"Release {tag} 缺少 latest.json 资产")
config_url = assets.get("config.json", "")

print(f"{tag}\t{latest_url}\t{config_url}")
PY
)"

IFS=$'\t' read -r REL_TAG LATEST_URL CONFIG_URL <<< "${ASSET_INFO}"

DIST_DIR="${TMP_DIR}/dist"
mkdir -p "${DIST_DIR}"

echo "[1/4] 下载并校验发布清单 latest.json（${REL_TAG}）..."
fetch_url 30 "${LATEST_URL}" "${DIST_DIR}/latest.json"

META_INFO="$(python3 - "${RELEASE_JSON}" "${DIST_DIR}/latest.json" "${REL_TAG}" <<'PY'
import json, re, sys

raw = json.load(open(sys.argv[1], encoding="utf-8"))
latest = json.load(open(sys.argv[2], encoding="utf-8"))
rel_tag = sys.argv[3]

if isinstance(raw, list):
    rel = next((r for r in raw if r.get("tag_name") == rel_tag), None)
else:
    rel = raw
if not rel:
    sys.exit(f"找不到 Release 记录：{rel_tag}")

pkg = latest.get("package", "")
apk_file = str(latest.get("file", ""))
ver_name = str(latest.get("versionName", ""))
ver_code = int(latest.get("versionCode", 0))
sha256 = str(latest.get("sha256", "")).lower()

if pkg != "com.tangqi.roompanel":
    sys.exit(f"非法的 package 字段：{pkg}")
if not apk_file or "/" in apk_file or "\\" in apk_file or ".." in apk_file:
    sys.exit(f"非法的安装包文件名：{apk_file}")
if ver_code <= 0 or not ver_name:
    sys.exit(f"非法的版本号：versionName={ver_name} versionCode={ver_code}")
if not re.match(r"^[0-9a-f]{64}$", sha256):
    sys.exit(f"非法的 SHA-256 摘要：{sha256}")

assets = {a.get("name", ""): a.get("browser_download_url", "") for a in (rel.get("assets") or [])}
apk_url = assets.get(apk_file, "")
if not apk_url:
    sys.exit(f"Release {rel_tag} 缺少清单指定的安装包资产：{apk_file}")

print(f"{apk_file}\t{ver_name}\t{ver_code}\t{sha256}\t{apk_url}")
PY
)"

IFS=$'\t' read -r APK_FILE VER_NAME VER_CODE APK_SHA APK_URL <<< "${META_INFO}"

# 仅针对本地目录先做幂等检查（同版本且 SHA-256 一致则秒级跳过，防降级覆盖）
if [[ "${TARGET}" != *:* ]]; then
  EXISTING_LATEST="${TARGET%/}/room-panel/latest.json"
  if [ -f "${EXISTING_LATEST}" ] && [ "${FORCE_SYNC}" != "1" ]; then
    SKIP_REASON="$(python3 - "${EXISTING_LATEST}" "${VER_CODE}" "${APK_SHA}" <<'PY'
import json, sys
try:
    cur = json.load(open(sys.argv[1], encoding="utf-8"))
except Exception:
    print("")
    sys.exit(0)
cur_code = int(cur.get("versionCode", 0))
cur_sha = str(cur.get("sha256", "")).lower()
want_code = int(sys.argv[2])
want_sha = sys.argv[3].lower()
if cur_code == want_code and cur_sha == want_sha:
    print(f"目标已是最新 v{cur.get('versionName')}（versionCode={cur_code}），SHA-256 一致，跳过同步")
elif cur_code > want_code:
    print(f"DOWNGRADE:{cur_code}:{want_code}")
else:
    print("")
PY
)"
    if [[ "${SKIP_REASON}" == DOWNGRADE:* ]]; then
      echo "拒绝自动降级（当前版本高于云端 ${REL_TAG}，如需强制覆盖请追加 --force）：${SKIP_REASON}" >&2
      exit 2
    fi
    if [ -n "${SKIP_REASON}" ]; then
      echo "✓ ${SKIP_REASON}"
      exit 0
    fi
  fi
fi

echo "[2/4] 下载正式签名安装包 ${APK_FILE}（v${VER_NAME} / ${VER_CODE}）..."
fetch_url 120 "${APK_URL}" "${DIST_DIR}/${APK_FILE}"

echo "[3/4] 校验安装包 SHA-256 摘要..."
python3 - "${DIST_DIR}/${APK_FILE}" "${APK_SHA}" <<'PY'
import hashlib, sys
h = hashlib.sha256()
with open(sys.argv[1], "rb") as f:
    for chunk in iter(lambda: f.read(65536), b""):
        h.update(chunk)
got = h.hexdigest()
want = sys.argv[2].lower()
if got != want:
    sys.exit(f"下载的安装包 SHA-256 校验失败：预期={want}，实际={got}")
print(f"✓ SHA-256 校验通过：{got}")
PY

if [ -n "${CONFIG_URL}" ]; then
  fetch_url 30 "${CONFIG_URL}" "${DIST_DIR}/config.json" || true
fi

echo "[4/4] 原子发布至目标目录（先放安装包、最后换清单）..."
DIST_DIR="${DIST_DIR}" OVERWRITE_CONFIG="${OVERWRITE_CONFIG:-0}" bash "${APP_DIR}/publish-ota.sh" "${TARGET}"
