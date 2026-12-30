#!/usr/bin/env bash
set -euo pipefail

# 柚子门店 APK（店主 2026-12-20，docs/STORE_APPS.md 第 3 节）：通用的门店安卓外壳，GeckoView 128 ESR + 串口读卡 + 机身打印 + 摄像头。
#
# 用法：
#   YUZU_APK_KEY_PASS=… bash android-store-app/build-apk.sh            # 打包（arm64-v8a）
#   YUZU_APK_KEY_PASS=… ABI=armeabi-v7a bash android-store-app/build-apk.sh
#   bash android-store-app/build-apk.sh --check                         # 只跑不用安卓的核对（读卡报文、打印中继、USB中继规划、光栅与设备服务），不打包
#   bash android-store-app/build-apk.sh --compile-check                 # 跑 --check 并用本机 Android SDK 完整校验 aapt2 + javac + d8 编译（无需签名口令）
#
# 环境变量：
#   YUZU_APK_KEY_PASS  发布密钥的密码（必填；不写进仓库）。
#   YUZU_APK_KEYSTORE  发布密钥文件，默认 ~/.android-dev-tools/keys/yuzu-store-release.jks（不进 Git；丢了就不能覆盖升级，要备份）
#   YUZU_APK_NEW_KEY   密钥文件不存在时，设为 1 才新建一把（只在第一次出正式包时由本机角色做；平时找不到密钥就停，免得悄悄换钥匙）
#   YUZU_STORE_URL     打包时写进去的默认门店系统地址（可不填：第一次打开时现场填，都要核对实例）
#   ABI                arm64-v8a（默认）或 armeabi-v7a
#   REMOTE_DEBUG       true 时开 GeckoView 远程调试（只给开发用）
#   OUT_DIR            输出目录，默认 ~/Downloads/yuzu-store-<版本>
#   ANDROID_SDK / JAVA_HOME  不填时按常见位置找
#
# 输出：yuzu-store-<版本>-<ABI>.apk 与 latest.json。把两个文件放到门店系统服务器的 app-downloads/android/ 下，
# 各台设备 30 分钟内自己下载、没人用时安装（见 docs/STORE_APPS.md 第 3 节）。

VERSION_NAME="1.1.0"
VERSION_CODE="101000"
GECKOVIEW_VERSION="128.0.20240725162350"

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$APP_DIR/.." && pwd)"
ABI="${ABI:-arm64-v8a}"
case "$ABI" in
  arm64-v8a | armeabi-v7a) ;;
  *)
    echo "ABI 只能是 arm64-v8a 或 armeabi-v7a" >&2
    exit 1
    ;;
esac

find_java() {
  if [ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/javac" ]; then return; fi
  for d in "$HOME/.android-dev-tools/jdk-17/jdk-17.0.21.1+2/Contents/Home" /usr/lib/jvm/java-17-openjdk-amd64 /usr/lib/jvm/java-21-openjdk-amd64; do
    if [ -x "$d/bin/javac" ]; then
      JAVA_HOME="$d"
      return
    fi
  done
  JAVA_HOME="$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")"
}
find_java
export JAVA_HOME
export PATH="$JAVA_HOME/bin:$PATH"

# ── 只核对，不打包 ──
run_checks() {
  local out
  out="$(mktemp -d)"
  javac -nowarn -Xlint:-options -encoding UTF-8 --release 8 -d "$out" \
    "$APP_DIR/src/com/yuzu/store/StoreConfig.java" 2>/dev/null || true
  rm -rf "$out"
  out="$(mktemp -d)"
  cat > "$out/StoreConfigStub.java" <<'EOF'
package com.yuzu.store;
final class StoreConfig { static final int DEFAULT_RELAY_PORT = 9100; }
EOF
  javac -nowarn -Xlint:-options -encoding UTF-8 --release 8 -d "$out" \
    "$out/StoreConfigStub.java" \
    "$APP_DIR/src/com/yuzu/store/CardFrameParser.java" \
    "$APP_DIR/src/com/yuzu/store/PrintRelay.java" \
    "$APP_DIR/src/com/yuzu/store/UsbRelayPlanner.java" \
    "$APP_DIR/src/com/yuzu/store/EscPosRaster.java" \
    "$APP_DIR/src/com/yuzu/store/BridgeServer.java" \
    "$APP_DIR/src/com/yuzu/store/InstanceGate.java" \
    "$APP_DIR/src/com/yuzu/store/UpdatePolicy.java" \
    "$APP_DIR"/test/*.java
  java -Dstdout.encoding=UTF-8 -Dfile.encoding=UTF-8 -cp "$out" com.yuzu.store.CardFrameCheck "$REPO_ROOT/tests/fixtures/card-frames.txt"
  java -Dstdout.encoding=UTF-8 -Dfile.encoding=UTF-8 -cp "$out" com.yuzu.store.PrintRelayCheck
  java -Dstdout.encoding=UTF-8 -Dfile.encoding=UTF-8 -cp "$out" com.yuzu.store.UsbRelayPlanCheck
  java -Dstdout.encoding=UTF-8 -Dfile.encoding=UTF-8 -cp "$out" com.yuzu.store.BridgeCheck "$@"
  java -Dstdout.encoding=UTF-8 -Dfile.encoding=UTF-8 -cp "$out" com.yuzu.store.GateCheck
  rm -rf "$out"
}
COMPILE_ONLY=0
if [ "${1:-}" = "--check" ]; then
  shift
  run_checks "$@"
  exit 0
elif [ "${1:-}" = "--compile-check" ]; then
  shift
  COMPILE_ONLY=1
fi

if [ "$COMPILE_ONLY" -ne 1 ]; then
  if [ -z "${YUZU_APK_KEY_PASS:-}" ]; then
    echo "要设 YUZU_APK_KEY_PASS（发布密钥的密码，不写进仓库）" >&2
    exit 1
  fi
  KEYSTORE="${YUZU_APK_KEYSTORE:-$HOME/.android-dev-tools/keys/yuzu-store-release.jks}"
  if [ ! -f "$KEYSTORE" ] && [ "${YUZU_APK_NEW_KEY:-}" != "1" ]; then
    echo "找不到发布密钥 ${KEYSTORE}。第一次出正式包才新建（YUZU_APK_NEW_KEY=1）；装过的设备只认原来那把，换钥匙要卸载重装。" >&2
    exit 1
  fi
fi

if [ -z "${ANDROID_SDK:-}" ]; then
  for d in "${ANDROID_HOME:-}" "$HOME/Library/Android/sdk" "$HOME/.android-dev-tools/sdk" "$HOME/Android/Sdk"; do
    if [ -n "$d" ] && [ -d "$d/build-tools" ]; then
      ANDROID_SDK="$d"
      break
    fi
  done
fi
if [ -z "${ANDROID_SDK:-}" ]; then
  echo "找不到 Android SDK：设 ANDROID_SDK" >&2
  exit 1
fi
# build-tools 34.0.0 的 d8 编 JDK 21 编出的类会空指针，优先 35.0.1
BUILD_TOOLS=""
for v in 35.0.1 35.0.0 34.0.0; do
  if [ -x "$ANDROID_SDK/build-tools/$v/d8" ]; then
    BUILD_TOOLS="$ANDROID_SDK/build-tools/$v"
    break
  fi
done
# 要装 platforms/android-34：androidx.core:core:1.13.1 的资源引用 android:attr/lStar，只有 android-30 时 aapt2 报缺这个属性
#（2026-12-20 本机首次出正式包实测）。下面仍按 34 → 33 → 30 的顺序找，找到的版本印在开头那行里
ANDROID_JAR=""
for p in android-34 android-33 android-30; do
  if [ -f "$ANDROID_SDK/platforms/$p/android.jar" ]; then
    ANDROID_JAR="$ANDROID_SDK/platforms/$p/android.jar"
    break
  fi
done
if [ -z "$BUILD_TOOLS" ] || [ -z "$ANDROID_JAR" ]; then
  echo "Android SDK 里缺 build-tools（35.0.1 或 34.0.0）或 platforms（要 android-34：androidx.core 1.13.1 用到 android:attr/lStar）" >&2
  exit 1
fi
export PATH="$BUILD_TOOLS:$PATH"

DEPS_CACHE="${YUZU_STORE_DEPS_DIR:-$HOME/.android-dev-tools/cache/yuzu-store}"
BUILD_DIR="$APP_DIR/build"
OUT_DIR="${OUT_DIR:-$HOME/Downloads/yuzu-store-$VERSION_NAME}"
APK_NAME="yuzu-store-$VERSION_NAME-$ABI.apk"
DEFAULT_URL="${YUZU_STORE_URL:-}"
REMOTE_DEBUG="${REMOTE_DEBUG:-false}"
COMMIT="$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"

echo "=== 柚子门店 APK ${VERSION_NAME}（$VERSION_CODE · $ABI · GeckoView $GECKOVIEW_VERSION · $(basename "$BUILD_TOOLS") · $(basename "$(dirname "$ANDROID_JAR")")）==="

echo "[0/8] 核对读卡报文、打印中继与设备服务（普通 JVM）..."
run_checks >/dev/null

echo "[1/8] 下载并核对依赖（deps.lock，SHA-256 不对就停）..."
mkdir -p "$DEPS_CACHE"
python3 - "$APP_DIR/deps.lock" "$DEPS_CACHE" "$ABI" "$GECKOVIEW_VERSION" <<'PY'
import hashlib, os, sys, urllib.request

lock, cache, abi, gv = sys.argv[1:5]
REPOS = {
    "org.mozilla.": "https://maven.mozilla.org/maven2",
    "androidx.": "https://dl.google.com/dl/android/maven2",
    "com.google.android.": "https://dl.google.com/dl/android/maven2",
    "com.github.": "https://jitpack.io",
}

def repo(group):
    for prefix, url in REPOS.items():
        if group.startswith(prefix):
            return url
    return "https://repo1.maven.org/maven2"

def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()

entries = []
for line in open(lock, encoding="utf-8"):
    line = line.strip()
    if not line or line.startswith("#"):
        continue
    coord, kind, digest = line.split()
    g, a, v = coord.split(":")
    if a.startswith("geckoview-") and a != "geckoview-exoplayer2":
        # 锁文件里写的是 arm64-v8a；打 armeabi-v7a 时换成对应的包（第一次会提示把它的 SHA-256 记进锁文件）
        if abi != "arm64-v8a":
            a = "geckoview-" + abi
            digest = None
    entries.append((g, a, v, kind, digest))

for g, a, v, kind, digest in entries:
    name = f"{a}-{v}.{kind}"
    path = os.path.join(cache, name)
    if not (os.path.exists(path) and (digest is None or sha256(path) == digest)):
        url = f"{repo(g)}/{g.replace('.', '/')}/{a}/{v}/{name}"
        print(f"  下载 {name}", flush=True)
        tmp = path + ".part"
        with urllib.request.urlopen(url, timeout=120) as r, open(tmp, "wb") as out:
            while True:
                chunk = r.read(1 << 20)
                if not chunk:
                    break
                out.write(chunk)
        os.replace(tmp, path)
    got = sha256(path)
    if digest is None:
        print(f"  {name} 的 SHA-256 是 {got}：确认后记进 deps.lock 的 {abi} 一行", flush=True)
    elif got != digest:
        os.remove(path)
        sys.exit(f"{name} 的 SHA-256 对不上（{got}），已删除，不打包")
PY

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR/deps_jars" "$BUILD_DIR/deps_res_flat" "$BUILD_DIR/merged_assets" "$BUILD_DIR/merged_jni/$ABI" \
  "$BUILD_DIR/gen/com/yuzu/store" "$BUILD_DIR/classes" "$BUILD_DIR/dex" "$BUILD_DIR/apk"

cat > "$BUILD_DIR/gen/com/yuzu/store/BuildConfig.java" <<EOF
package com.yuzu.store;

public final class BuildConfig {
    public static final String VERSION_NAME = "$VERSION_NAME";
    public static final int VERSION_CODE = $VERSION_CODE;
    public static final String ABI = "$ABI";
    public static final String GECKOVIEW_VERSION = "$GECKOVIEW_VERSION";
    public static final String DEFAULT_SERVER_URL = "$DEFAULT_URL";
    public static final boolean REMOTE_DEBUG = $REMOTE_DEBUG;
    public static final String COMMIT = "$COMMIT";
}
EOF

echo "[2/8] 解包 AAR（classes.jar、资源、assets、$ABI 的 .so）..."
EXTRA_PACKAGES="$(python3 - "$APP_DIR/deps.lock" "$DEPS_CACHE" "$BUILD_DIR" "$ABI" <<'PY'
import os, re, shutil, sys, zipfile

lock, cache, build, abi = sys.argv[1:5]
jars = os.path.join(build, "deps_jars")
res_root = os.path.join(build, "deps_res_unpacked")
assets = os.path.join(build, "merged_assets")
jni = os.path.join(build, "merged_jni", abi)
os.makedirs(res_root, exist_ok=True)
pkgs = []
for line in open(lock, encoding="utf-8"):
    line = line.strip()
    if not line or line.startswith("#"):
        continue
    coord, kind, _ = line.split()
    g, a, v = coord.split(":")
    if a.startswith("geckoview-") and a != "geckoview-exoplayer2" and abi != "arm64-v8a":
        a = "geckoview-" + abi
    path = os.path.join(cache, f"{a}-{v}.{kind}")
    base = f"{a}-{v}"
    if kind == "jar":
        shutil.copy2(path, os.path.join(jars, base + ".jar"))
        continue
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        if "AndroidManifest.xml" in names:
            m = re.search(r'package\s*=\s*"([^"]+)"', z.read("AndroidManifest.xml").decode("utf-8", "replace"))
            if m and m.group(1) not in pkgs and m.group(1) != "com.yuzu.store":
                pkgs.append(m.group(1))
        if "classes.jar" in names:
            with open(os.path.join(jars, base + ".jar"), "wb") as o:
                o.write(z.read("classes.jar"))
        for n in names:
            if n.endswith("/"):
                continue
            if n.startswith("libs/") and n.endswith(".jar"):
                with open(os.path.join(jars, base + "__" + os.path.basename(n)), "wb") as o:
                    o.write(z.read(n))
            elif n.startswith("assets/"):
                dst = os.path.join(assets, n[len("assets/"):])
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                with open(dst, "wb") as o:
                    o.write(z.read(n))
            elif n.startswith(f"jni/{abi}/") and n.endswith(".so"):
                with open(os.path.join(jni, os.path.basename(n)), "wb") as o:
                    o.write(z.read(n))
            elif n.startswith("res/"):
                dst = os.path.join(res_root, base, n[len("res/"):])
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                with open(dst, "wb") as o:
                    o.write(z.read(n))
print(":".join(pkgs))
PY
)"

echo "[3/8] 编译资源（aapt2 compile）..."
FLAT=()
for dir in "$BUILD_DIR/deps_res_unpacked"/*; do
  [ -d "$dir" ] || continue
  zip_out="$BUILD_DIR/deps_res_flat/$(basename "$dir").zip"
  aapt2 compile --dir "$dir" -o "$zip_out"
  FLAT+=("-R" "$zip_out")
done
aapt2 compile --dir "$APP_DIR/res" -o "$BUILD_DIR/deps_res_flat/__app.zip"
FLAT+=("-R" "$BUILD_DIR/deps_res_flat/__app.zip")

echo "[4/8] 链接资源与清单（aapt2 link）..."
aapt2 link \
  -I "$ANDROID_JAR" \
  --manifest "$APP_DIR/AndroidManifest.xml" \
  -A "$BUILD_DIR/merged_assets" \
  "${FLAT[@]}" \
  --java "$BUILD_DIR/gen" \
  --extra-packages "$EXTRA_PACKAGES" \
  --auto-add-overlay \
  --min-sdk-version 24 \
  --target-sdk-version 34 \
  --version-code "$VERSION_CODE" \
  --version-name "$VERSION_NAME" \
  -o "$BUILD_DIR/apk/res.apk"

echo "[5/8] 编译 Java（javac --release 8）..."
CP="$(python3 -c "import glob; print(':'.join(sorted(glob.glob('$BUILD_DIR/deps_jars/*.jar'))))")"
find "$APP_DIR/src" "$BUILD_DIR/gen" -name "*.java" > "$BUILD_DIR/sources.txt"
javac -nowarn -Xlint:-options --release 8 -encoding UTF-8 -classpath "$ANDROID_JAR:$CP" -d "$BUILD_DIR/classes" @"$BUILD_DIR/sources.txt"

echo "[6/8] 转成 DEX（d8 --min-api 24）..."
jar cf "$BUILD_DIR/app.jar" -C "$BUILD_DIR/classes" .
d8 --release --min-api 24 --lib "$ANDROID_JAR" --output "$BUILD_DIR/dex" "$BUILD_DIR/app.jar" "$BUILD_DIR"/deps_jars/*.jar

echo "[7/8] 打包（resources.arsc 与 omni.ja 不压缩）、对齐..."
python3 - "$BUILD_DIR/apk/res.apk" "$BUILD_DIR/dex" "$BUILD_DIR/merged_jni/$ABI" "$ABI" "$BUILD_DIR/apk/unaligned.apk" <<'PY'
import glob, os, sys, zipfile

res, dex, jni, abi, out = sys.argv[1:6]

def put(z, name, data, stored):
    zi = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
    zi.create_system = 0
    zi.external_attr = 0
    z.writestr(zi, data, compress_type=zipfile.ZIP_STORED if stored else zipfile.ZIP_DEFLATED)

with zipfile.ZipFile(res) as zin, zipfile.ZipFile(out, "w") as zout:
    for item in zin.infolist():
        stored = item.filename == "resources.arsc" or item.filename.endswith("omni.ja") or item.compress_type == zipfile.ZIP_STORED
        put(zout, item.filename, zin.read(item.filename), stored)
    for p in sorted(glob.glob(os.path.join(dex, "classes*.dex"))):
        put(zout, os.path.basename(p), open(p, "rb").read(), False)
    for p in sorted(glob.glob(os.path.join(jni, "*.so"))):
        put(zout, f"lib/{abi}/{os.path.basename(p)}", open(p, "rb").read(), False)
PY
zipalign -f -p 4 "$BUILD_DIR/apk/unaligned.apk" "$BUILD_DIR/apk/aligned.apk"

if [ "$COMPILE_ONLY" -eq 1 ]; then
  zipalign -c -p 4 "$BUILD_DIR/apk/aligned.apk"
  echo "=== Android SDK 编译与 DEX 打包核对通过（--compile-check，未签名） ==="
  rm -rf "$BUILD_DIR"
  exit 0
fi

echo "[8/8] 签名（apksigner v1+v2+v3），写 latest.json..."
if [ ! -f "$KEYSTORE" ]; then
  mkdir -p "$(dirname "$KEYSTORE")"
  echo "  新建发布密钥 ${KEYSTORE}（备份好：丢了以后的版本就不能覆盖安装）"
  keytool -genkeypair -keystore "$KEYSTORE" -alias yuzu_store -keyalg RSA -keysize 3072 -validity 10000 \
    -storepass:env YUZU_APK_KEY_PASS -keypass:env YUZU_APK_KEY_PASS \
    -dname "CN=Yuzu Store App, OU=Operations, O=Yuzu, C=CN" >/dev/null
fi
mkdir -p "$OUT_DIR"
apksigner sign --ks "$KEYSTORE" --ks-key-alias yuzu_store --ks-pass env:YUZU_APK_KEY_PASS --key-pass env:YUZU_APK_KEY_PASS \
  --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true \
  --out "$OUT_DIR/$APK_NAME" "$BUILD_DIR/apk/aligned.apk"
rm -f "$OUT_DIR/$APK_NAME.idsig"

python3 - "$OUT_DIR" "$APK_NAME" "$ABI" "$VERSION_NAME" "$VERSION_CODE" "$COMMIT" <<'PY'
import hashlib, json, os, sys

out, name, abi, vname, vcode, commit = sys.argv[1:7]
path = os.path.join(out, name)
digest = hashlib.sha256(open(path, "rb").read()).hexdigest()
latest_path = os.path.join(out, "latest.json")
latest = {}
if os.path.exists(latest_path):
    try:
        latest = json.load(open(latest_path, encoding="utf-8"))
    except Exception:
        latest = {}
if latest.get("versionCode") != int(vcode):
    latest = {}
latest.update({"package": "com.yuzu.store", "versionCode": int(vcode), "versionName": vname, "commit": commit})
latest.setdefault("apks", {})[abi] = {"file": name, "sha256": digest, "size": os.path.getsize(path)}
json.dump(latest, open(latest_path, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
print(f"  {name} sha256 {digest}")
PY

echo "=== 核对 APK ==="
apksigner verify --min-sdk-version 24 "$OUT_DIR/$APK_NAME"
zipalign -c -p 4 "$OUT_DIR/$APK_NAME"
aapt2 dump badging "$OUT_DIR/$APK_NAME" | grep -E "^(package:|minSdkVersion:|targetSdkVersion:|application-label:|launchable-activity:|native-code:|uses-permission:)" || true
ls -lh "$OUT_DIR/$APK_NAME" "$OUT_DIR/latest.json"
