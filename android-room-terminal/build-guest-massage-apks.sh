#!/usr/bin/env bash
set -euo pipefail

# 用法：
#   bash android-room-terminal/build-guest-massage-apks.sh prod          （默认：同时编译正式服「包房按摩」与「休息按摩」两只 APK）
#   bash android-room-terminal/build-guest-massage-apks.sh demo          （同时编译演示服两只 APK）
#   bash android-room-terminal/build-guest-massage-apks.sh prod room     （仅编译正式服「包房按摩」）
#   bash android-room-terminal/build-guest-massage-apks.sh prod lounge   （仅编译正式服「休息按摩」）
#
# 说明：
# - 两只独立包名 APK（com.yuzu.roommassage「包房按摩」/ com.yuzu.loungemassage「休息按摩」）内置 Mozilla GeckoView 128 ESR (arm64-v8a)；
# - 不抢占系统 HOME 默认桌面、不内置呼叫服务员功能、使用各自独立的 androidx-startup authorities，可与「柚子包房终端」同机并存；
# - 与主包使用同一发布签名密钥（~/.android-dev-tools/keys/yuzu-terminal-release.jks，不进入 Git）。

ENV_MODE="${1:-prod}"
TARGET_VARIANT="${2:-all}"
VERSION_NAME="1.0.0"
VERSION_CODE="100100"
GECKOVIEW_VERSION="128.0.20240725162350"

APP_ROOT="$(cd "$(dirname "$0")" && pwd)"
GM_DIR="$APP_ROOT/guest-massage-apk"
REPO_ROOT="$(cd "$APP_ROOT/.." && pwd)"
DEPS_CACHE="${GECKOVIEW_CACHE_DIR:-$HOME/.android-dev-tools/cache/geckoview-128}"
CLOUD_BASELINE_VERSION="$(python3 -c "import json; print(json.load(open('$REPO_ROOT/package.json'))['version'])" 2>/dev/null || echo 'unknown')"

case "$ENV_MODE" in
  prod)
    BASE_ORIGIN="https://sys.yuzusystem.xyz"
    ENV_LABEL="正式服"
    WEBVIEW_DEBUG="false"
    ;;
  demo)
    BASE_ORIGIN="https://demo.yuzusystem.xyz"
    ENV_LABEL="演示服"
    WEBVIEW_DEBUG="true"
    ;;
  *)
    echo "未知环境: $ENV_MODE（请传 prod 或 demo）" >&2
    exit 1
    ;;
esac

case "$TARGET_VARIANT" in
  all)
    VARIANTS=("room" "lounge")
    ;;
  room|lounge)
    VARIANTS=("$TARGET_VARIANT")
    ;;
  *)
    echo "未知目标: $TARGET_VARIANT（请传 all、room 或 lounge）" >&2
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
  exit 1
fi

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

build_one() {
  local variant="$1"
  local pkg_name app_label app_badge default_url default_out

  if [ "$variant" = "room" ]; then
    pkg_name="com.yuzu.roommassage"
    app_label="包房按摩"
    app_badge="包房"
    default_url="${BASE_ORIGIN}/guest-massage/room"
    default_out="$HOME/Downloads/yuzu-room-massage-${ENV_MODE}-v${VERSION_NAME}-android11-1080p-arm64.apk"
  else
    pkg_name="com.yuzu.loungemassage"
    app_label="休息按摩"
    app_badge="休息"
    default_url="${BASE_ORIGIN}/guest-massage/lounge"
    default_out="$HOME/Downloads/yuzu-lounge-massage-${ENV_MODE}-v${VERSION_NAME}-android11-1080p-arm64.apk"
  fi

  local build_dir="$APP_ROOT/build/guest-massage-${variant}"
  rm -rf "$build_dir"
  mkdir -p \
    "$build_dir/deps_jars" \
    "$build_dir/deps_res_flat" \
    "$build_dir/merged_assets" \
    "$build_dir/merged_jni/arm64-v8a" \
    "$build_dir/gen/com/yuzu/guestmassage" \
    "$build_dir/classes" \
    "$build_dir/dex" \
    "$build_dir/apk"

  # 1. 生成当前变体 AndroidManifest.xml（独立包名与唯一 androidx-startup authorities）
  python3 - "$GM_DIR/AndroidManifest.template.xml" "$build_dir/AndroidManifest.xml" "$pkg_name" "$app_label" "$VERSION_CODE" "$VERSION_NAME" <<'PY'
import sys
src, dst, pkg, label, vcode, vname = sys.argv[1:7]
with open(src, "r", encoding="utf-8") as f:
    txt = f.read()
txt = (
    txt.replace("__PACKAGE_NAME__", pkg)
    .replace("__APP_LABEL__", label)
    .replace("__VERSION_CODE__", vcode)
    .replace("__VERSION_NAME__", vname)
)
with open(dst, "w", encoding="utf-8") as f:
    f.write(txt)
PY

  # 2. 生成 BuildConfig.java
  cat > "$build_dir/gen/com/yuzu/guestmassage/BuildConfig.java" <<EOF
package com.yuzu.guestmassage;

public final class BuildConfig {
    public static final String APP_TITLE = "${app_label}";
    public static final String APP_BADGE = "${app_badge}";
    public static final String MODE_NAME = "${variant}";
    public static final String ENV_NAME = "${ENV_MODE}";
    public static final String ENV_LABEL = "${ENV_LABEL}";
    public static final String DEFAULT_SERVER_URL = "${default_url}";
    public static final String VERSION_NAME = "${VERSION_NAME}";
    public static final int VERSION_CODE = ${VERSION_CODE};
    public static final String CLOUD_BASELINE_VERSION = "${CLOUD_BASELINE_VERSION}";
    public static final boolean WEBVIEW_DEBUG = ${WEBVIEW_DEBUG};
}
EOF

  echo ""
  echo "=== 正在构建【${ENV_LABEL} · ${app_label}】APK v${VERSION_NAME} (code ${VERSION_CODE} · ${pkg_name} · GeckoView 128 ESR arm64-v8a · 基线 v${CLOUD_BASELINE_VERSION}) ==="

  echo "[1/7] 解包 GeckoView 128 ESR 与依赖 AAR/JAR，合并 yuzu-bridge..."
  local extra_packages
  extra_packages="$(python3 - "$DEPS_CACHE" "$build_dir" "$APP_ROOT/assets" "$pkg_name" <<'PY'
import os, sys, zipfile, shutil, re

cache_dir, build_dir, app_assets, own_pkg = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
jars_dir = os.path.join(build_dir, "deps_jars")
res_root = os.path.join(build_dir, "deps_res_unpacked")
assets_dir = os.path.join(build_dir, "merged_assets")
jni_arm64 = os.path.join(build_dir, "merged_jni", "arm64-v8a")
os.makedirs(res_root, exist_ok=True)

if os.path.isdir(app_assets):
    for root, _, files in os.walk(app_assets):
        rel_root = os.path.relpath(root, app_assets)
        dst_dir = assets_dir if rel_root == "." else os.path.join(assets_dir, rel_root)
        os.makedirs(dst_dir, exist_ok=True)
        for f in files:
            shutil.copy2(os.path.join(root, f), os.path.join(dst_dir, f))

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
            if "AndroidManifest.xml" in names:
                m_xml = zf.read("AndroidManifest.xml").decode("utf-8", "replace")
                m_pkg = re.search(r'package\s*=\s*"([^"]+)"', m_xml)
                if m_pkg:
                    pkg_name = m_pkg.group(1)
                    if pkg_name not in seen_pkgs and pkg_name != own_pkg:
                        seen_pkgs.add(pkg_name)
                        extra_pkgs.append(pkg_name)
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
                    if base.startswith("core-") and rel == "values/values.xml":
                        txt = data.decode("utf-8", "replace").replace('<attr name="android:lStar"/>', "")
                        data = txt.encode("utf-8")
                    with open(dst, "wb") as out:
                        out.write(data)

print(":".join(extra_pkgs))
PY
)"

  echo "[2/7] 编译资源 (aapt2 compile)..."
  local flat_zips=()
  for dir in "$build_dir/deps_res_unpacked"/*; do
    [ -d "$dir" ] || continue
    local bname out_zip
    bname="$(basename "$dir")"
    out_zip="$build_dir/deps_res_flat/${bname}.zip"
    aapt2 compile --dir "$dir" -o "$out_zip"
    flat_zips+=("-R" "$out_zip")
  done
  aapt2 compile --dir "$GM_DIR/res-common" -o "$build_dir/deps_res_flat/__app_common.zip"
  flat_zips+=("-R" "$build_dir/deps_res_flat/__app_common.zip")
  aapt2 compile --dir "$GM_DIR/res-${variant}" -o "$build_dir/deps_res_flat/__app_variant.zip"
  flat_zips+=("-R" "$build_dir/deps_res_flat/__app_variant.zip")

  echo "[3/7] 链接清单与资源 (aapt2 link)..."
  aapt2 link \
    -I "$ANDROID_JAR" \
    --manifest "$build_dir/AndroidManifest.xml" \
    -A "$build_dir/merged_assets" \
    "${flat_zips[@]}" \
    --java "$build_dir/gen" \
    --extra-packages "$extra_packages" \
    --auto-add-overlay \
    --min-sdk-version 24 \
    --target-sdk-version 30 \
    --version-code "$VERSION_CODE" \
    --version-name "$VERSION_NAME" \
    -o "$build_dir/apk/app-res.apk"

  echo "[4/7] 编译 Java 源码 (javac --release 8)..."
  local deps_cp
  deps_cp="$(python3 -c "import glob; print(':'.join(sorted(glob.glob('$build_dir/deps_jars/*.jar'))))")"
  find "$GM_DIR/src" "$build_dir/gen" -name "*.java" > "$build_dir/sources.txt"
  javac \
    --release 8 \
    -encoding UTF-8 \
    -classpath "$ANDROID_JAR:$deps_cp" \
    -d "$build_dir/classes" \
    @"$build_dir/sources.txt"

  echo "[5/7] 转换为 Dalvik 多 DEX 字节码 (d8 --min-api 24)..."
  jar cf "$build_dir/app-classes.jar" -C "$build_dir/classes" .
  d8 \
    --release \
    --min-api 24 \
    --lib "$ANDROID_JAR" \
    --output "$build_dir/dex" \
    "$build_dir/app-classes.jar" \
    "$build_dir"/deps_jars/*.jar

  echo "[6/7] 规范化打包 APK（classes*.dex + arm64-v8a .so + omni.ja 无压缩存储）..."
  python3 - "$build_dir/apk/app-res.apk" "$build_dir/dex" "$build_dir/merged_jni/arm64-v8a" "$build_dir/apk/app-unaligned.apk" <<'PY'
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

  echo "[7/7] 4 字节对齐与 v1+v2+v3 签名..."
  zipalign -f -p 4 "$build_dir/apk/app-unaligned.apk" "$build_dir/apk/app-aligned.apk"
  apksigner sign \
    --ks "$KEYSTORE" \
    --ks-key-alias yuzu_terminal \
    --ks-pass pass:yuzu2026 \
    --key-pass pass:yuzu2026 \
    --v1-signing-enabled true \
    --v2-signing-enabled true \
    --v3-signing-enabled true \
    --out "$default_out" \
    "$build_dir/apk/app-aligned.apk"

  echo "=== 校验【${app_label}】APK ==="
  apksigner verify --verbose --min-sdk-version 21 "$default_out"
  zipalign -c -v 4 "$default_out" | tail -n 5
  aapt2 dump badging "$default_out" | grep -E "^(package:|sdkVersion:|targetSdkVersion:|application-label:|application-icon-|launchable-activity:|native-code:|densities:)"
  aapt2 dump xmltree "$default_out" --file AndroidManifest.xml | grep -E "(androidx-startup|HOME|QUICK_CALL)" || true
  ls -lh "$default_out"
}

for v in "${VARIANTS[@]}"; do
  build_one "$v"
done

echo ""
echo "=== 全部对客按摩 APK 构建与校验完成 ==="
