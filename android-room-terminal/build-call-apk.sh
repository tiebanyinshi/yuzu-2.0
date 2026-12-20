#!/usr/bin/env bash
set -euo pipefail

# 用法：
#   bash android-room-terminal/build-call-apk.sh
#
# 说明：
# - 方案 B2 配套独立包名轻外壳 APK：包名 com.yuzu.roomcall、应用名「一键呼叫服务」（v1.0.0 / versionCode=100000）；
# - 与主包「柚子包房终端」(com.yuzu.roomterminal v2.1.0) 使用同一发布签名密钥（~/.android-dev-tools/keys/yuzu-terminal-release.jks），
#   使爱尼等电视桌面底栏可将「按摩安排」与「一键呼叫服务」分别绑定到两个独立包名，点击直接呼叫且不进包房终端页、仅底部轻提示「已呼叫服务」。

VERSION_NAME="1.0.0"
VERSION_CODE="100000"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="$SCRIPT_DIR/quick-call-apk"
BUILD_DIR="$SCRIPT_DIR/build/quick-call"

JAVA_HOME="${JAVA_HOME:-$HOME/.android-dev-tools/jdk-17/jdk-17.0.21.1+2/Contents/Home}"
ANDROID_SDK="${ANDROID_SDK:-$HOME/Library/Android/sdk}"
BUILD_TOOLS="$ANDROID_SDK/build-tools/34.0.0"
ANDROID_JAR="$ANDROID_SDK/platforms/android-30/android.jar"

export PATH="$JAVA_HOME/bin:$BUILD_TOOLS:$ANDROID_SDK/platform-tools:$PATH"

rm -rf "$BUILD_DIR"
mkdir -p \
  "$BUILD_DIR/res_flat" \
  "$BUILD_DIR/gen" \
  "$BUILD_DIR/classes" \
  "$BUILD_DIR/dex" \
  "$BUILD_DIR/apk"

echo "=== 正在构建【一键呼叫服务】独立轻外壳 APK v${VERSION_NAME} (code ${VERSION_CODE} · com.yuzu.roomcall) ==="

echo "[1/6] 编译应用资源 (aapt2 compile)..."
aapt2 compile --dir "$APP_DIR/res" -o "$BUILD_DIR/res_flat/app_res.zip"

echo "[2/6] 链接资源与清单 (aapt2 link)..."
aapt2 link \
  -I "$ANDROID_JAR" \
  --manifest "$APP_DIR/AndroidManifest.xml" \
  -R "$BUILD_DIR/res_flat/app_res.zip" \
  --java "$BUILD_DIR/gen" \
  --auto-add-overlay \
  --min-sdk-version 24 \
  --target-sdk-version 30 \
  --version-code "$VERSION_CODE" \
  --version-name "$VERSION_NAME" \
  -o "$BUILD_DIR/apk/app-res.apk"

echo "[3/6] 编译 Java 源码 (javac --release 8)..."
find "$APP_DIR/src" "$BUILD_DIR/gen" -name "*.java" > "$BUILD_DIR/sources.txt"
javac \
  --release 8 \
  -encoding UTF-8 \
  -classpath "$ANDROID_JAR" \
  -d "$BUILD_DIR/classes" \
  @"$BUILD_DIR/sources.txt"

echo "[4/6] 转换为 Dalvik DEX 字节码 (d8 --min-api 24)..."
jar cf "$BUILD_DIR/app-classes.jar" -C "$BUILD_DIR/classes" .
d8 \
  --release \
  --min-api 24 \
  --lib "$ANDROID_JAR" \
  --output "$BUILD_DIR/dex" \
  "$BUILD_DIR/app-classes.jar"

echo "[5/6] 规范化打包 APK（零 POSIX 脏属性 + resources.arsc 未压缩对齐）..."
python3 - "$BUILD_DIR/apk/app-res.apk" "$BUILD_DIR/dex" "$BUILD_DIR/apk/app-unaligned.apk" <<'PY'
import os, sys, zipfile, glob

res_apk, dex_dir, out_apk = sys.argv[1], sys.argv[2], sys.argv[3]

def write_entry(zout, arcname, data, stored=False):
    zi = zipfile.ZipInfo(arcname, date_time=(1980, 1, 1, 0, 0, 0))
    zi.create_system = 0
    zi.external_attr = 0
    zout.writestr(zi, data, compress_type=(zipfile.ZIP_STORED if stored else zipfile.ZIP_DEFLATED))

with zipfile.ZipFile(res_apk, "r") as zin, zipfile.ZipFile(out_apk, "w") as zout:
    for item in zin.infolist():
        data = zin.read(item.filename)
        must_store = item.filename == "resources.arsc" or item.compress_type == zipfile.ZIP_STORED
        write_entry(zout, item.filename, data, stored=must_store)

    for dex_path in sorted(glob.glob(os.path.join(dex_dir, "classes*.dex"))):
        with open(dex_path, "rb") as fd:
            write_entry(zout, os.path.basename(dex_path), fd.read(), stored=False)
PY

echo "[6/6] 4 字节对齐 (zipalign -p 4) 并使用与主包一致的固定发布密钥签名 (apksigner v1+v2+v3)..."
zipalign -f -p 4 "$BUILD_DIR/apk/app-unaligned.apk" "$BUILD_DIR/apk/app-aligned.apk"

KEY_DIR="$HOME/.android-dev-tools/keys"
mkdir -p "$KEY_DIR"
KEYSTORE="$KEY_DIR/yuzu-terminal-release.jks"
if [ ! -f "$KEYSTORE" ]; then
  echo "缺少与主包一致的发布签名密钥: $KEYSTORE（请先运行 build-apk.sh 或就位正式发布密钥）" >&2
  exit 1
fi

OUT_APK="${OUT_APK:-$HOME/Downloads/yuzu-room-call-v${VERSION_NAME}-android11.apk}"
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

echo "=== 三重校验 APK（签名 / 4 字节对齐 / 独立包名与图标） ==="
apksigner verify --verbose --min-sdk-version 21 "$OUT_APK"
zipalign -c -v 4 "$OUT_APK"
aapt2 dump badging "$OUT_APK" | grep -E "^(package:|sdkVersion:|targetSdkVersion:|application-label:|application-icon-|launchable-activity:|densities:)"
ls -lh "$OUT_APK"
