#!/usr/bin/env bash
set -euo pipefail

# 汤崎「包房钟控」APK（小为 / 品为道 7 寸智能面板专用，方案 A 纯原生轻量引擎 + 云端在线自更新）：
#   包名 com.tangqi.roompanel · 零 GeckoView / 零 .so（32/64 位通用）· ~30MB 内存 · 4 节点语音提醒 + 康美/钟房实时联动
#
# 用法：
#   bash android-room-panel/build-apk.sh --check                     # 只跑普通 JVM 单元测试（不需 Android SDK）
#   YUZU_APK_KEY_PASS=… bash android-room-panel/build-apk.sh         # 构建、签名、生成 dist/latest.json 与 config.json
#   RELEASE_NOTES="修复…" YUZU_APK_KEY_PASS=… bash android-room-panel/build-apk.sh
#
# 环境变量：
#   YUZU_APK_KEY_PASS   发布签名密钥口令（必填；绝不写进仓库）
#   YUZU_APK_KEYSTORE   发布签名文件，默认 ~/.android-dev-tools/keys/yuzu-terminal-release.jks（与 v1.0.0 同钥匙以支持覆盖升级）
#   YUZU_APK_KEY_ALIAS  密钥别名，默认 yuzu_terminal
#   RELEASE_NOTES       写入 latest.json 的本版说明（可选）
#   MIN_VERSION_CODE    强制提示升级的最低版本号（可选，默认 0）
#   FORCE_UPDATE_PROMPT 设为 true 时顶栏高优提示立即升级（可选，默认 false）
#   OUT_DIR             输出目录，默认 android-room-panel/dist
#   COPY_TO_DOWNLOADS   设为 1 时顺带复制一份中文命名 APK 到 ~/Downloads/

VERSION_NAME="2.2.0"
VERSION_CODE="202000"

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "${APP_DIR}/.." && pwd)"
AUDIO_SRC_DIR="${REPO_ROOT}/demos/tangqi-room-panel/audio"

find_java() {
  if [ -n "${JAVA_HOME:-}" ] && [ -x "${JAVA_HOME}/bin/javac" ]; then return; fi
  for d in \
    "${HOME}/.android-dev-tools/jdk-17/jdk-17.0.21.1+2/Contents/Home" \
    /usr/lib/jvm/java-17-openjdk-amd64 \
    /usr/lib/jvm/java-21-openjdk-amd64; do
    if [ -x "${d}/bin/javac" ]; then
      JAVA_HOME="${d}"
      return
    fi
  done
  JAVA_HOME="$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")"
}
find_java
export JAVA_HOME
export PATH="${JAVA_HOME}/bin:${PATH}"

run_checks() {
  local out
  out="$(mktemp -d)"
  javac -nowarn -Xlint:-options --release 8 -encoding UTF-8 -d "${out}" \
    "${APP_DIR}/src/com/tangqi/roompanel/PanelLogic.java" \
    "${APP_DIR}/test/PanelLogicCheck.java"
  java -Dstdout.encoding=UTF-8 -Dfile.encoding=UTF-8 -cp "${out}" com.tangqi.roompanel.PanelLogicCheck
  rm -rf "${out}"
}

if [ "${1:-}" = "--check" ]; then
  run_checks
  exit 0
fi

if [ -z "${YUZU_APK_KEY_PASS:-}" ]; then
  echo "请先设置环境变量 YUZU_APK_KEY_PASS（发布签名密钥口令，不写进仓库）" >&2
  exit 1
fi

KEYSTORE="${YUZU_APK_KEYSTORE:-${HOME}/.android-dev-tools/keys/yuzu-terminal-release.jks}"
KEY_ALIAS="${YUZU_APK_KEY_ALIAS:-yuzu_terminal}"
if [ ! -f "${KEYSTORE}" ]; then
  echo "找不到发布签名密钥 ${KEYSTORE}。已安装 v1.0.0 的小为面板只认同一把发布密钥，请使用备份的原密钥文件。" >&2
  exit 1
fi

if [ -z "${ANDROID_SDK:-}" ]; then
  for d in "${ANDROID_HOME:-}" "${HOME}/Library/Android/sdk" "${HOME}/.android-dev-tools/sdk" "${HOME}/Android/Sdk"; do
    if [ -n "${d}" ] && [ -d "${d}/build-tools" ]; then
      ANDROID_SDK="${d}"
      break
    fi
  done
fi
if [ -z "${ANDROID_SDK:-}" ]; then
  echo "找不到 Android SDK：请设置 ANDROID_SDK" >&2
  exit 1
fi

BUILD_TOOLS=""
for v in 35.0.1 35.0.0 34.0.0; do
  if [ -x "${ANDROID_SDK}/build-tools/${v}/d8" ]; then
    BUILD_TOOLS="${ANDROID_SDK}/build-tools/${v}"
    break
  fi
done
ANDROID_JAR=""
for p in android-30 android-33 android-34; do
  if [ -f "${ANDROID_SDK}/platforms/${p}/android.jar" ]; then
    ANDROID_JAR="${ANDROID_SDK}/platforms/${p}/android.jar"
    break
  fi
done
if [ -z "${BUILD_TOOLS}" ] || [ -z "${ANDROID_JAR}" ]; then
  echo "Android SDK 缺少 build-tools（34.0.0/35.0.1）或 platforms（android-30 及以上）" >&2
  exit 1
fi
export PATH="${BUILD_TOOLS}:${PATH}"

BUILD_DIR="${APP_DIR}/build"
DIST_DIR="${OUT_DIR:-${APP_DIR}/dist}"
APK_FILENAME="tangqi-room-panel-v${VERSION_NAME}-native-universal.apk"
OUT_APK="${DIST_DIR}/${APK_FILENAME}"
COMMIT="$(git -C "${REPO_ROOT}" rev-parse HEAD 2>/dev/null || echo unknown)"
RELEASE_NOTES="${RELEASE_NOTES:-}"
MIN_VERSION_CODE="${MIN_VERSION_CODE:-0}"
FORCE_UPDATE_PROMPT="${FORCE_UPDATE_PROMPT:-false}"

echo "=== 包房钟控 APK v${VERSION_NAME}（${VERSION_CODE} · 纯原生全架构通用 · $(basename "${BUILD_TOOLS}") · $(basename "$(dirname "${ANDROID_JAR}")")）==="

echo "[1/7] 运行纯 JVM 核心逻辑单元测试 (PanelLogicCheck)..."
run_checks

rm -rf "${BUILD_DIR}"
mkdir -p "${BUILD_DIR}/merged_assets/audio" \
  "${BUILD_DIR}/res_flat" "${BUILD_DIR}/gen" "${BUILD_DIR}/classes" \
  "${BUILD_DIR}/dex" "${BUILD_DIR}/apk" "${DIST_DIR}"

echo "[2/7] 汇总 7 条定制品牌女声资产..."
for clip in rem_5 start_16 start_generic extend_single extend_double finish_normal finish_early; do
  src_clip="${AUDIO_SRC_DIR}/${clip}.m4a"
  if [ ! -f "${src_clip}" ]; then
    echo "缺少语音文件：${src_clip}" >&2
    exit 1
  fi
  cp -f "${src_clip}" "${BUILD_DIR}/merged_assets/audio/${clip}.m4a"
done

echo "[3/7] 编译并链接 Android 资源（aapt2 · minSdk=21 · targetSdk=31）..."
aapt2 compile --dir "${APP_DIR}/res" -o "${BUILD_DIR}/res_flat/compiled.zip"
aapt2 link \
  -I "${ANDROID_JAR}" \
  --manifest "${APP_DIR}/AndroidManifest.xml" \
  --java "${BUILD_DIR}/gen" \
  -A "${BUILD_DIR}/merged_assets" \
  --min-sdk-version 21 \
  --target-sdk-version 31 \
  --version-code "${VERSION_CODE}" \
  --version-name "${VERSION_NAME}" \
  -o "${BUILD_DIR}/apk/app-res.apk" \
  "${BUILD_DIR}/res_flat/compiled.zip"

echo "[4/7] 编译纯原生 Java 源码（javac --release 8，零第三方依赖，零 .so）..."
find "${APP_DIR}/src" "${BUILD_DIR}/gen" -name "*.java" > "${BUILD_DIR}/sources.txt"
javac \
  -nowarn -Xlint:-options \
  --release 8 \
  -encoding UTF-8 \
  -cp "${ANDROID_JAR}" \
  -d "${BUILD_DIR}/classes" \
  @"${BUILD_DIR}/sources.txt"

echo "[5/7] 转换为 Dalvik DEX 字节码（d8 --release --min-api 21）..."
jar cf "${BUILD_DIR}/app-classes.jar" -C "${BUILD_DIR}/classes" .
d8 \
  --release \
  --min-api 21 \
  --lib "${ANDROID_JAR}" \
  --output "${BUILD_DIR}/dex" \
  "${BUILD_DIR}/app-classes.jar"

echo "[6/7] 规范化打包 APK（resources.arsc 与 7 条品牌女声 .m4a 未压缩存储）..."
python3 - "${BUILD_DIR}/apk/app-res.apk" "${BUILD_DIR}/dex" "${BUILD_DIR}/apk/app-unaligned.apk" <<'PY'
import glob, os, sys, zipfile

res_apk, dex_dir, out_apk = sys.argv[1], sys.argv[2], sys.argv[3]

def write_entry(zout, arcname, data, stored=False):
    zi = zipfile.ZipInfo(arcname, date_time=(1980, 1, 1, 0, 0, 0))
    zi.create_system = 0
    zi.external_attr = 0
    zout.writestr(zi, data, compress_type=(zipfile.ZIP_STORED if stored else zipfile.ZIP_DEFLATED))

with zipfile.ZipFile(res_apk, "r") as zin, zipfile.ZipFile(out_apk, "w") as zout:
    for item in zin.infolist():
        data = zin.read(item.filename)
        must_store = (
            item.filename == "resources.arsc"
            or item.filename.endswith(".m4a")
            or item.compress_type == zipfile.ZIP_STORED
        )
        write_entry(zout, item.filename, data, stored=must_store)

    for dex_path in sorted(glob.glob(os.path.join(dex_dir, "classes*.dex"))):
        with open(dex_path, "rb") as fd:
            write_entry(zout, os.path.basename(dex_path), fd.read(), stored=False)
PY

echo "[7/7] 4 字节对齐并使用同发布密钥签名（apksigner v1+v2+v3），生成云端 OTA 清单..."
zipalign -f -p 4 "${BUILD_DIR}/apk/app-unaligned.apk" "${BUILD_DIR}/apk/app-aligned.apk"
apksigner sign \
  --ks "${KEYSTORE}" \
  --ks-key-alias "${KEY_ALIAS}" \
  --ks-pass env:YUZU_APK_KEY_PASS \
  --key-pass env:YUZU_APK_KEY_PASS \
  --v1-signing-enabled true \
  --v2-signing-enabled true \
  --v3-signing-enabled true \
  --out "${OUT_APK}" \
  "${BUILD_DIR}/apk/app-aligned.apk"
rm -f "${OUT_APK}.idsig"

if [ "${COPY_TO_DOWNLOADS:-0}" = "1" ]; then
  mkdir -p "${HOME}/Downloads"
  cp -f "${OUT_APK}" "${HOME}/Downloads/包房钟控-v${VERSION_NAME}-小为面板通用云端联动版.apk"
fi

python3 - "${OUT_APK}" "${DIST_DIR}" "${VERSION_NAME}" "${VERSION_CODE}" "${APK_FILENAME}" "${COMMIT}" "${RELEASE_NOTES}" "${MIN_VERSION_CODE}" "${FORCE_UPDATE_PROMPT}" <<'PY'
import hashlib, json, os, sys

apk_path, dist_dir, ver_name, ver_code, apk_file, commit, notes, min_ver, force_prompt = (
    sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]), sys.argv[5], sys.argv[6], sys.argv[7], int(sys.argv[8]), sys.argv[9].lower() == "true"
)
h = hashlib.sha256()
with open(apk_path, "rb") as f:
    for chunk in iter(lambda: f.read(65536), b""):
        h.update(chunk)
sha256 = h.hexdigest()
size = os.path.getsize(apk_path)

latest = {
    "package": "com.tangqi.roompanel",
    "versionCode": ver_code,
    "versionName": ver_name,
    "commit": commit,
    "file": apk_file,
    "sha256": sha256,
    "size": size,
    "apks": {
        "universal": {
            "file": apk_file,
            "sha256": sha256,
            "size": size,
        }
    },
}
if notes:
    latest["notes"] = notes
if min_ver > 0:
    latest["minVersionCode"] = min_ver
if force_prompt:
    latest["forceUpdatePrompt"] = True

with open(os.path.join(dist_dir, "latest.json"), "w", encoding="utf-8") as f:
    json.dump(latest, f, ensure_ascii=False, indent=2)
    f.write("\n")

cfg = {
    "configVersion": "2026-12-31.1",
    "renderMode": "cloud_web",
    "cloudWebUrl": "/room-panel/index.html",
    "voiceEnabled": True,
    "remindMinutes": 5,
    "voiceUseTts": False,
    "callButtonLabel": "一键呼叫服务",
    "otaEnabled": True,
    "otaCheckIntervalMinutes": 15,
    "voiceTemplates": {
        "start": "",
        "extend": "",
        "rem5": "",
        "finish": ""
    }
}
with open(os.path.join(dist_dir, "config.json"), "w", encoding="utf-8") as f:
    json.dump(cfg, f, ensure_ascii=False, indent=2)
    f.write("\n")

print(f"已生成云端更新清单 latest.json（sha256={sha256}，size={size} 字节）与热配置模板 config.json")
PY

echo ""
echo "=== 四重校验 APK（签名 / 4 字节对齐 / 元信息 / 无 .so 全架构通用 + 未压缩音频） ==="
apksigner verify --verbose --print-certs --min-sdk-version 21 "${OUT_APK}"
zipalign -c -p 4 "${OUT_APK}"
aapt2 dump badging "${OUT_APK}" | grep -E "^(package:|sdkVersion:|targetSdkVersion:|application-label:|launchable-activity:|native-code:)" || true
aapt2 dump permissions "${OUT_APK}" | grep -q "android.permission.UPDATE_PACKAGES_WITHOUT_USER_ACTION" || {
  echo "缺少权限声明：android.permission.UPDATE_PACKAGES_WITHOUT_USER_ACTION" >&2
  exit 1
}
python3 - "${OUT_APK}" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "r") as z:
    sos = [i.filename for i in z.infolist() if i.filename.endswith(".so")]
    assert len(sos) == 0, f"Expected universal zero-.so APK, found: {sos}"
    m4as = [i for i in z.infolist() if i.filename.endswith(".m4a")]
    assert len(m4as) == 7, f"Expected 7 m4a clips, got {len(m4as)}"
    for i in m4as:
        assert i.compress_type == zipfile.ZIP_STORED, f"{i.filename} must be ZIP_STORED"
    arsc = z.getinfo("resources.arsc")
    assert arsc.compress_type == zipfile.ZIP_STORED, "resources.arsc must be ZIP_STORED"
    print(f"校验通过：0 个 .so（32/64 位通用）、resources.arsc=STORED、{len(m4as)} 条语音 .m4a=STORED")
PY
ls -lh "${OUT_APK}" "${DIST_DIR}/latest.json" "${DIST_DIR}/config.json"
