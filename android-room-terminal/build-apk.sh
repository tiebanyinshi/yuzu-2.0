#!/usr/bin/env bash
set -euo pipefail

# 用法：
#   bash android-room-terminal/build-apk.sh prod   （默认：正式服 https://sys.yuzusystem.xyz/room-terminal）
#   bash android-room-terminal/build-apk.sh demo   （演示服 https://demo.yuzusystem.xyz/room-terminal）
#
# 说明：
# - Shell v2.1.0 内置 Mozilla GeckoView 128 ESR (arm64-v8a)，彻底摆脱国产 Android 11 商显板老旧系统 WebView (Chrome 83) 白屏问题，并支持配套独立包 com.yuzu.roomcall（「一键呼叫服务」）后台静默呼叫；
# - 依赖缓存存放于本机 ~/.android-dev-tools/cache/geckoview-128（不进 Git），缺失时脚本自动断点续传拉取。

ENV_MODE="${1:-prod}"
VERSION_NAME="2.1.0"
VERSION_CODE="900210"
GECKOVIEW_VERSION="128.0.20240725162350"

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$APP_DIR/.." && pwd)"
DEPS_CACHE="${GECKOVIEW_CACHE_DIR:-$HOME/.android-dev-tools/cache/geckoview-128}"

CLOUD_BASELINE_VERSION="$(python3 -c "import json; print(json.load(open('$REPO_ROOT/package.json'))['version'])" 2>/dev/null || echo 'unknown')"

case "$ENV_MODE" in
  prod)
    DEFAULT_URL="https://sys.yuzusystem.xyz/room-terminal"
    ENV_LABEL="正式服"
    WEBVIEW_DEBUG="false"
    DEFAULT_OUT="$HOME/Downloads/yuzu-room-terminal-prod-v${VERSION_NAME}-android11-1080p-arm64.apk"
    ;;
  demo)
    DEFAULT_URL="https://demo.yuzusystem.xyz/room-terminal"
    ENV_LABEL="演示服"
    WEBVIEW_DEBUG="true"
    DEFAULT_OUT="$HOME/Downloads/yuzu-room-terminal-demo-v${VERSION_NAME}-android11-1080p-arm64.apk"
    ;;
  *)
    echo "未知环境: $ENV_MODE（请传 prod 或 demo）" >&2
    exit 1
    ;;
esac

JAVA_HOME="${JAVA_HOME:-$HOME/.android-dev-tools/jdk-17/jdk-17.0.21.1+2/Contents/Home}"
ANDROID_SDK="${ANDROID_SDK:-$HOME/Library/Android/sdk}"
BUILD_TOOLS="$ANDROID_SDK/build-tools/34.0.0"
ANDROID_JAR="$ANDROID_SDK/platforms/android-30/android.jar"

export PATH="$JAVA_HOME/bin:$BUILD_TOOLS:$ANDROID_SDK/platform-tools:$PATH"

if [ ! -f "$DEPS_CACHE/geckoview-arm64-v8a-${GECKOVIEW_VERSION}.aar" ] || [ ! -f "$DEPS_CACHE/kotlin-stdlib-1.9.24.jar" ]; then
  echo "缺少 GeckoView 128 依赖缓存目录: $DEPS_CACHE" >&2
  echo "请先将 geckoview-arm64-v8a-${GECKOVIEW_VERSION}.aar 及传递依赖拉取到 $DEPS_CACHE" >&2
  exit 1
fi

BUILD_DIR="$APP_DIR/build"
rm -rf "$BUILD_DIR"
mkdir -p \
  "$BUILD_DIR/deps_jars" \
  "$BUILD_DIR/deps_res_flat" \
  "$BUILD_DIR/merged_assets" \
  "$BUILD_DIR/merged_jni/arm64-v8a" \
  "$BUILD_DIR/gen/com/yuzu/roomterminal" \
  "$BUILD_DIR/classes" \
  "$BUILD_DIR/dex" \
  "$BUILD_DIR/apk"

# 生成编译期环境配置 BuildConfig.java
cat > "$BUILD_DIR/gen/com/yuzu/roomterminal/BuildConfig.java" <<EOF
package com.yuzu.roomterminal;

public final class BuildConfig {
    public static final String ENV_NAME = "${ENV_MODE}";
    public static final String ENV_LABEL = "${ENV_LABEL}";
    public static final String DEFAULT_SERVER_URL = "${DEFAULT_URL}";
    public static final String VERSION_NAME = "${VERSION_NAME}";
    public static final int VERSION_CODE = ${VERSION_CODE};
    public static final String CLOUD_BASELINE_VERSION = "${CLOUD_BASELINE_VERSION}";
    public static final boolean WEBVIEW_DEBUG = ${WEBVIEW_DEBUG};
}
EOF

echo "=== 正在构建【${ENV_LABEL}】独立内核 APK v${VERSION_NAME} (code ${VERSION_CODE} · GeckoView 128 ESR arm64-v8a · 基线 v${CLOUD_BASELINE_VERSION}) ==="

echo "[1/7] 解包 GeckoView 128 ESR 与依赖 AAR/JAR（自动去重 KMP 占位包并合并 omni.ja / arm64-v8a .so）..."
EXTRA_PACKAGES="$(python3 - "$DEPS_CACHE" "$BUILD_DIR" "$APP_DIR/assets" <<'PY'
import os, sys, zipfile, shutil, xml.etree.ElementTree as ET, re

cache_dir, build_dir, app_assets = sys.argv[1], sys.argv[2], sys.argv[3]
jars_dir = os.path.join(build_dir, "deps_jars")
res_root = os.path.join(build_dir, "deps_res_unpacked")
assets_dir = os.path.join(build_dir, "merged_assets")
jni_arm64 = os.path.join(build_dir, "merged_jni", "arm64-v8a")
os.makedirs(res_root, exist_ok=True)

# 拷贝本应用 assets（含 yuzu-bridge WebExtension）
if os.path.isdir(app_assets):
    for root, _, files in os.walk(app_assets):
        rel_root = os.path.relpath(root, app_assets)
        dst_dir = assets_dir if rel_root == "." else os.path.join(assets_dir, rel_root)
        os.makedirs(dst_dir, exist_ok=True)
        for f in files:
            shutil.copy2(os.path.join(root, f), os.path.join(dst_dir, f))

# KMP 占位空包 / 旧版重复包：保留对应的 -jvm 真实字节码包，避免 d8 报类重复
SKIP_FILES = {
    "annotation-1.8.0.jar",
    "collection-1.4.0.jar",
    "kotlinx-coroutines-core-1.7.3.jar",
    "kotlin-stdlib-common-1.8.20.jar",
}

extra_pkgs = []
seen_pkgs = set()

for fn in sorted(os.listdir(cache_dir)):
    if fn in SKIP_FILES:
        continue
    full = os.path.join(cache_dir, fn)
    if fn.endswith(".jar"):
        shutil.copy2(full, os.path.join(jars_dir, fn))
    elif fn.endswith(".aar"):
        base = fn[:-4]
        with zipfile.ZipFile(full, "r") as zf:
            names = zf.namelist()
            # 提取 package 名供 aapt2 --extra-packages 生成库 R 类
            if "AndroidManifest.xml" in names:
                m_xml = zf.read("AndroidManifest.xml").decode("utf-8", "replace")
                m_pkg = re.search(r'package\s*=\s*"([^"]+)"', m_xml)
                if m_pkg:
                    pkg_name = m_pkg.group(1)
                    if pkg_name not in seen_pkgs and pkg_name != "com.yuzu.roomterminal":
                        seen_pkgs.add(pkg_name)
                        extra_pkgs.append(pkg_name)
            # 提取 classes.jar 及 libs/*.jar
            if "classes.jar" in names:
                with open(os.path.join(jars_dir, base + ".jar"), "wb") as out:
                    out.write(zf.read("classes.jar"))
            for n in names:
                if n.startswith("libs/") and n.endswith(".jar"):
                    out_name = base + "__" + os.path.basename(n)
                    with open(os.path.join(jars_dir, out_name), "wb") as out:
                        out.write(zf.read(n))
                elif n.startswith("assets/") and not n.endswith("/"):
                    rel = n[len("assets/"):]
                    dst = os.path.join(assets_dir, rel)
                    os.makedirs(os.path.dirname(dst), exist_ok=True)
                    with open(dst, "wb") as out:
                        out.write(zf.read(n))
                elif n.startswith("jni/arm64-v8a/") and n.endswith(".so"):
                    dst = os.path.join(jni_arm64, os.path.basename(n))
                    with open(dst, "wb") as out:
                        out.write(zf.read(n))
                elif n.startswith("res/") and not n.endswith("/"):
                    rel = n[len("res/"):]
                    dst = os.path.join(res_root, base, rel)
                    os.makedirs(os.path.dirname(dst), exist_ok=True)
                    data = zf.read(n)
                    # 兼容 android-30 compileSdk：移除 androidx.core values.xml 中仅 API 31+ 才存在的 android:lStar 属性声明
                    if base.startswith("core-") and rel == "values/values.xml":
                        txt = data.decode("utf-8", "replace").replace('<attr name="android:lStar"/>', "")
                        data = txt.encode("utf-8")
                    with open(dst, "wb") as out:
                        out.write(data)

print(":".join(extra_pkgs))
PY
)"

echo "[2/7] 编译应用与依赖资源 (aapt2 compile)..."
FLAT_ZIPS=()
for dir in "$BUILD_DIR/deps_res_unpacked"/*; do
  [ -d "$dir" ] || continue
  bname="$(basename "$dir")"
  out_zip="$BUILD_DIR/deps_res_flat/${bname}.zip"
  aapt2 compile --dir "$dir" -o "$out_zip"
  FLAT_ZIPS+=("-R" "$out_zip")
done
aapt2 compile --dir "$APP_DIR/res" -o "$BUILD_DIR/deps_res_flat/__app_res.zip"
FLAT_ZIPS+=("-R" "$BUILD_DIR/deps_res_flat/__app_res.zip")

echo "[3/7] 链接资源与清单 (aapt2 link，生成 GeckoView 与 AndroidX 库 R 类)..."
aapt2 link \
  -I "$ANDROID_JAR" \
  --manifest "$APP_DIR/AndroidManifest.xml" \
  -A "$BUILD_DIR/merged_assets" \
  "${FLAT_ZIPS[@]}" \
  --java "$BUILD_DIR/gen" \
  --extra-packages "$EXTRA_PACKAGES" \
  --auto-add-overlay \
  --min-sdk-version 24 \
  --target-sdk-version 30 \
  --version-code "$VERSION_CODE" \
  --version-name "$VERSION_NAME" \
  -o "$BUILD_DIR/apk/app-res.apk"

echo "[4/7] 编译 Java 源码 (javac --release 8)..."
DEPS_CP="$(python3 -c "import glob, os; print(':'.join(sorted(glob.glob('$BUILD_DIR/deps_jars/*.jar'))))")"
find "$APP_DIR/src" "$BUILD_DIR/gen" -name "*.java" > "$BUILD_DIR/sources.txt"
javac \
  --release 8 \
  -encoding UTF-8 \
  -classpath "$ANDROID_JAR:$DEPS_CP" \
  -d "$BUILD_DIR/classes" \
  @"$BUILD_DIR/sources.txt"

echo "[5/7] 转换为 Dalvik 多 DEX 字节码 (d8 --min-api 24)..."
jar cf "$BUILD_DIR/app-classes.jar" -C "$BUILD_DIR/classes" .
d8 \
  --release \
  --min-api 24 \
  --lib "$ANDROID_JAR" \
  --output "$BUILD_DIR/dex" \
  "$BUILD_DIR/app-classes.jar" \
  "$BUILD_DIR"/deps_jars/*.jar

echo "[6/7] 规范化打包 APK（classes*.dex + arm64-v8a .so + omni.ja 无压缩对齐 + 零 POSIX 脏属性）..."
python3 - "$BUILD_DIR/apk/app-res.apk" "$BUILD_DIR/dex" "$BUILD_DIR/merged_jni/arm64-v8a" "$BUILD_DIR/apk/app-unaligned.apk" <<'PY'
import os, sys, zipfile, glob

res_apk, dex_dir, jni_dir, out_apk = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]

def write_entry(zout, arcname, data, stored=False):
    zi = zipfile.ZipInfo(arcname, date_time=(1980, 1, 1, 0, 0, 0))
    zi.create_system = 0
    zi.external_attr = 0
    zout.writestr(zi, data, compress_type=(zipfile.ZIP_STORED if stored else zipfile.ZIP_DEFLATED))

with zipfile.ZipFile(res_apk, "r") as zin, zipfile.ZipFile(out_apk, "w") as zout:
    for item in zin.infolist():
        data = zin.read(item.filename)
        # resources.arsc 与 GeckoView 的 omni.ja 必须未压缩存储（供 Android 11 与 Gecko mmap 直接读取）
        must_store = (
            item.filename == "resources.arsc"
            or item.filename.endswith("omni.ja")
            or item.compress_type == zipfile.ZIP_STORED
        )
        write_entry(zout, item.filename, data, stored=must_store)

    for dex_path in sorted(glob.glob(os.path.join(dex_dir, "classes*.dex"))):
        with open(dex_path, "rb") as fd:
            write_entry(zout, os.path.basename(dex_path), fd.read(), stored=False)

    for so_path in sorted(glob.glob(os.path.join(jni_dir, "*.so"))):
        with open(so_path, "rb") as fd:
            write_entry(zout, "lib/arm64-v8a/" + os.path.basename(so_path), fd.read(), stored=False)
PY

echo "[7/7] 4 字节对齐 (zipalign -p 4) 并使用固定发布密钥签名 (apksigner v1+v2+v3)..."
zipalign -f -p 4 "$BUILD_DIR/apk/app-unaligned.apk" "$BUILD_DIR/apk/app-aligned.apk"

KEY_DIR="$HOME/.android-dev-tools/keys"
mkdir -p "$KEY_DIR"
KEYSTORE="$KEY_DIR/yuzu-terminal-release.jks"
if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair \
    -v \
    -keystore "$KEYSTORE" \
    -alias yuzu_terminal \
    -keyalg RSA \
    -keysize 2048 \
    -validity 10000 \
    -storepass yuzu2026 \
    -keypass yuzu2026 \
    -dname "CN=Yuzu Room Terminal, OU=Operations, O=Yuzu, L=Hangzhou, ST=Zhejiang, C=CN"
fi

OUT_APK="${OUT_APK:-$DEFAULT_OUT}"
apksigner sign \
  --ks "$KEYSTORE" \
  --ks-key-alias yuzu_terminal \
  --ks-pass pass:yuzu2026 \
  --key-pass pass:yuzu2026 \
  --v1-signing-enabled true \
  --v2-signing-enabled true \
  --v3-signing-enabled true \
  --out "$OUT_APK" \
  "$BUILD_DIR/apk/app-aligned.apk"

echo "=== 三重校验 APK（签名 / 4 字节对齐 / 元信息与 PNG 图标） ==="
apksigner verify --verbose --min-sdk-version 21 "$OUT_APK"
zipalign -c -v 4 "$OUT_APK" | tail -n 20
aapt2 dump badging "$OUT_APK" | grep -E "^(package:|sdkVersion:|targetSdkVersion:|application-label:|application-icon-|launchable-activity:|native-code:|densities:)"
ls -lh "$OUT_APK"
