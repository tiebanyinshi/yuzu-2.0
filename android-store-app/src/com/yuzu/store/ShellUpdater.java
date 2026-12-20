package com.yuzu.store;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;
import android.util.Log;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Locale;

/**
 * 外壳自己的自动更新（docs/STORE_APPS.md 第 3.4 节）。页面的更新不靠这里（页面每次从门店系统打开，发版后空闲时自动刷新）。
 *
 * 每 30 分钟看一次门店系统上的 /apps/android/latest.json：有更高版本就下载到本机、核对 SHA-256、包名、版本号和签名与正在用的同一把密钥，
 * 等没人用（10 分钟没碰屏幕或在后台）再装。Android 12 以上、上一版也是自己装的：不用人点；更早的系统或第一次自更新要点一下「安装」。
 * 装好后系统会重开外壳（BootReceiver 收 MY_PACKAGE_REPLACED）。
 */
final class ShellUpdater {
    private static final String TAG = "YuzuUpdater";
    static final long CHECK_EVERY_MS = 30 * 60_000L;
    static final long IDLE_BEFORE_INSTALL_MS = 10 * 60_000L;
    private static final long MAX_APK_BYTES = 400L * 1024 * 1024;
    private static ShellUpdater sInstance;

    private final Context context;
    private final StoreConfig config;
    private volatile File ready;
    private volatile int readyVersion;
    private volatile String status = "还没检查";
    private volatile boolean busy = false;
    private volatile long lastCheck = 0;

    private ShellUpdater(Context context) {
        this.context = context.getApplicationContext();
        this.config = new StoreConfig(this.context);
    }

    static synchronized ShellUpdater get(Context context) {
        if (sInstance == null) sInstance = new ShellUpdater(context);
        return sInstance;
    }

    String status() {
        String err = config.prefs().getString("update_error", "");
        return err.isEmpty() ? status : status + "（上次安装：" + err + "）";
    }

    boolean canInstall() {
        return Build.VERSION.SDK_INT < 26 || context.getPackageManager().canRequestPackageInstalls();
    }

    long installedVersion() {
        try {
            return context.getPackageManager().getPackageInfo(context.getPackageName(), 0).versionCode;
        } catch (PackageManager.NameNotFoundException e) {
            return BuildConfig.VERSION_CODE;
        }
    }

    /** 到时间了就后台检查一次（manual：设置页上点「检查更新」，不管间隔） */
    void checkIfDue(boolean manual) {
        if (busy) return;
        if (!manual && (!config.autoUpdate() || System.currentTimeMillis() - lastCheck < CHECK_EVERY_MS)) return;
        String origin = config.serverOrigin();
        if (origin.isEmpty()) return;
        busy = true;
        lastCheck = System.currentTimeMillis();
        new Thread(() -> {
            try {
                check(origin);
            } catch (Throwable e) {
                status = "检查更新失败：" + e.getMessage();
                Log.w(TAG, "check", e);
            } finally {
                busy = false;
            }
        }, "yuzu-updater").start();
    }

    private void check(String origin) throws Exception {
        String base = origin + "/apps/android/";
        JSONObject latest;
        try {
            latest = Engine.getJson(base + "latest.json");
        } catch (IOException e) {
            status = "门店系统上没有放安卓更新（" + e.getMessage() + "）";
            return;
        }
        if (!context.getPackageName().equals(latest.optString("package"))) {
            status = "更新说明的包名不对，不装";
            return;
        }
        int version = latest.optInt("versionCode", 0);
        String versionName = latest.optString("versionName", String.valueOf(version));
        if (version <= installedVersion()) {
            status = "已是最新（" + BuildConfig.VERSION_NAME + "，" + time() + " 检查）";
            return;
        }
        if (ready != null && readyVersion == version && ready.isFile()) {
            status = "新版 " + versionName + " 已下载，等没人用时安装";
            return;
        }
        JSONObject apks = latest.optJSONObject("apks");
        JSONObject apk = apks == null ? null : apks.optJSONObject(BuildConfig.ABI);
        if (apk == null) {
            status = "新版 " + versionName + " 没有 " + BuildConfig.ABI + " 的安装包";
            return;
        }
        String file = apk.optString("file");
        String sha = apk.optString("sha256").toLowerCase(Locale.ROOT);
        if (!file.matches("[A-Za-z0-9._-]+\\.apk") || !sha.matches("[0-9a-f]{64}")) {
            status = "更新说明里的文件名或校验值不对，不装";
            return;
        }
        status = "正在下载新版 " + versionName;
        File dir = new File(context.getFilesDir(), "update");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("没法建下载目录");
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) f.delete();
        File part = new File(dir, file + ".part");
        String got = download(base + file, part);
        if (!got.equals(sha)) {
            part.delete();
            status = "新版 " + versionName + " 下载后校验不对（SHA-256），已丢掉";
            return;
        }
        File apkFile = new File(dir, file);
        if (!part.renameTo(apkFile)) throw new IOException("改名失败");
        String why = verifyPackage(apkFile, version);
        if (why != null) {
            apkFile.delete();
            status = "新版 " + versionName + " 不装：" + why;
            return;
        }
        ready = apkFile;
        readyVersion = version;
        status = "新版 " + versionName + " 已下载，等没人用时安装";
    }

    private static String time() {
        return new java.text.SimpleDateFormat("HH:mm", Locale.ROOT).format(new java.util.Date());
    }

    private static String download(String url, File to) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        c.setUseCaches(false);
        try {
            if (c.getResponseCode() != 200) throw new IOException("下载新版 HTTP " + c.getResponseCode());
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            long total = 0;
            try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(to)) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) >= 0) {
                    total += n;
                    if (total > MAX_APK_BYTES) throw new IOException("安装包太大");
                    md.update(buf, 0, n);
                    out.write(buf, 0, n);
                }
            }
            StringBuilder sb = new StringBuilder();
            for (byte b : md.digest()) sb.append(String.format(Locale.ROOT, "%02x", b & 0xff));
            return sb.toString();
        } finally {
            c.disconnect();
        }
    }

    /** 包名、版本号与说明一致，签名与正在用的一样；对不上返回原因 */
    @SuppressWarnings("deprecation")
    private String verifyPackage(File apk, int version) {
        PackageManager pm = context.getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? 0x08000000 /* GET_SIGNING_CERTIFICATES */ : PackageManager.GET_SIGNATURES;
        PackageInfo archive = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
        if (archive == null) return "安装包读不出来";
        if (!context.getPackageName().equals(archive.packageName)) return "包名不对";
        if (archive.versionCode != version) return "版本号与说明不符";
        try {
            PackageInfo self = pm.getPackageInfo(context.getPackageName(), flags);
            Signature[] a = signers(archive);
            Signature[] b = signers(self);
            if (a != null && b != null && !Arrays.equals(a, b)) return "签名和正在用的不是同一把密钥";
        } catch (Throwable e) {
            Log.w(TAG, "signature", e);
            // 读不出签名时交给系统：签名不同系统会拒绝覆盖安装
        }
        return null;
    }

    @SuppressWarnings("deprecation")
    private static Signature[] signers(PackageInfo info) throws Exception {
        if (Build.VERSION.SDK_INT >= 28) {
            Object signingInfo = PackageInfo.class.getField("signingInfo").get(info);
            if (signingInfo == null) return null;
            return (Signature[]) signingInfo.getClass().getMethod("getApkContentsSigners").invoke(signingInfo);
        }
        return info.signatures;
    }

    /** 每分钟 MainActivity 调一次：下载好了、开着自动更新、没人用（或外壳在后台）就装 */
    void maybeInstall(long idleMs, boolean foreground) {
        File apk = ready;
        if (apk == null || !apk.isFile() || !config.autoUpdate() || busy) return;
        if (foreground && idleMs < IDLE_BEFORE_INSTALL_MS) return;
        if (!canInstall()) {
            status = "新版已下载，要先在设置里允许「柚子门店」安装应用";
            return;
        }
        install(apk);
    }

    void installNow() {
        File apk = ready;
        if (apk != null && apk.isFile()) install(apk);
    }

    private void install(File apk) {
        ready = null;
        busy = true;
        new Thread(() -> {
            try {
                PackageInstaller installer = context.getPackageManager().getPackageInstaller();
                PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                params.setAppPackageName(context.getPackageName());
                if (Build.VERSION.SDK_INT >= 31) {
                    try {
                        // USER_ACTION_NOT_REQUIRED = 2：自己更新自己时不弹确认（Android 12+）
                        Method m = PackageInstaller.SessionParams.class.getMethod("setRequireUserAction", int.class);
                        m.invoke(params, 2);
                    } catch (Throwable ignored) {
                    }
                }
                int id = installer.createSession(params);
                try (PackageInstaller.Session session = installer.openSession(id)) {
                    try (InputStream in = new FileInputStream(apk); OutputStream out = session.openWrite("base.apk", 0, apk.length())) {
                        byte[] buf = new byte[65536];
                        int n;
                        while ((n = in.read(buf)) >= 0) out.write(buf, 0, n);
                        session.fsync(out);
                    }
                    Intent intent = new Intent(context, UpdateReceiver.class).setPackage(context.getPackageName());
                    int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                    if (Build.VERSION.SDK_INT >= 31) flags |= 1 << 25; /* FLAG_MUTABLE：系统要往里填安装结果 */
                    PendingIntent pi = PendingIntent.getBroadcast(context, id, intent, flags);
                    config.edit().putString("update_error", "").apply();
                    status = "正在安装新版";
                    session.commit(pi.getIntentSender());
                }
            } catch (Throwable e) {
                status = "安装失败：" + e.getMessage();
                ready = apk;
                Log.w(TAG, "install", e);
            } finally {
                busy = false;
            }
        }, "yuzu-installer").start();
    }
}
