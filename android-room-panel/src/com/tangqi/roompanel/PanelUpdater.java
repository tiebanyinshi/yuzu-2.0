package com.tangqi.roompanel;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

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
 * 云端 OTA 在线自更新模块（与 android-store-app/ShellUpdater 同源安全标准）：
 * - 默认每 15 分钟（可在云端 config.json 调整）以及每次回到前台时巡检同源 https://<origin>/apps/room-panel/latest.json；
 * - 严格禁止跨源重定向，核对包名 com.tangqi.roompanel、更高 versionCode、SHA-256 及同发布签名证书后方允许安装；
 * - 每次巡检核对 PanelLogic.keepStagedOta：云端撤回或回退清单时立即丢弃缓存包，绝不安装被撤版本；
 * - Android 12+ 房间空闲（无上钟中钟单）自动免点击静默自升；Android 7–11 顶栏弹出金色「立即升级」横幅一键拉起确认；
 * - 一次预装后，所有后续迭代均通过云端在线更新完成，无需再次向厂商交付安装包。
 */
public final class PanelUpdater {

    public interface Listener {
        void onUpdateStateChanged();
    }

    private static final long MAX_APK_BYTES = 120L * 1024 * 1024;
    private static PanelUpdater sInstance;

    public static volatile Intent pendingConfirmIntent;

    private final Context appContext;
    private final PanelConfig config;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private volatile Listener listener;
    private volatile File stagedApk;
    private volatile int stagedVersionCode = 0;
    private volatile String stagedVersionName = "";
    private volatile String stagedReleaseNotes = "";
    private volatile boolean stagedForcePrompt = false;
    private volatile boolean stagedStillOffered = false;
    private volatile String statusText = "尚未检查云端更新";
    private volatile boolean busy = false;
    private volatile long lastCheckMs = 0L;

    private PanelUpdater(Context ctx) {
        this.appContext = ctx.getApplicationContext();
        this.config = new PanelConfig(appContext);
        cleanupStaleOtaFiles();
    }

    public static synchronized PanelUpdater get(Context ctx) {
        if (sInstance == null) {
            sInstance = new PanelUpdater(ctx);
        }
        return sInstance;
    }

    public static void cleanupOtaDir(Context ctx) {
        if (ctx == null) return;
        try {
            File dir = new File(ctx.getApplicationContext().getFilesDir(), "ota");
            File[] files = dir.listFiles();
            if (files != null) {
                for (File f : files) f.delete();
            }
        } catch (Throwable ignored) {
        }
    }

    public void setListener(Listener l) {
        this.listener = l;
    }

    private void notifyStateChanged() {
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                Listener l = listener;
                if (l != null) {
                    l.onUpdateStateChanged();
                }
            }
        });
    }

    public String getStatusText() {
        String err = config.prefs().getString("ota_last_error", "");
        return err.isEmpty() ? statusText : (statusText + "（上次：" + err + "）");
    }

    public boolean hasStagedUpdate() {
        File f = stagedApk;
        return f != null && f.isFile() && stagedStillOffered && stagedVersionCode > installedVersionCode();
    }

    public String getStagedVersionName() {
        return stagedVersionName;
    }

    public int getStagedVersionCode() {
        return stagedVersionCode;
    }

    public String getStagedReleaseNotes() {
        return stagedReleaseNotes;
    }

    public boolean isStagedForcePrompt() {
        return stagedForcePrompt;
    }

    public boolean isBusy() {
        return busy;
    }

    public boolean canRequestInstall() {
        return Build.VERSION.SDK_INT < 26 || appContext.getPackageManager().canRequestPackageInstalls();
    }

    public long installedVersionCode() {
        try {
            PackageInfo pi = appContext.getPackageManager().getPackageInfo(appContext.getPackageName(), 0);
            return pi.versionCode;
        } catch (Throwable ignored) {
            return PanelConfig.APP_VERSION_CODE;
        }
    }

    public void checkIfDue(final boolean manual) {
        if (busy) return;
        if (!manual) {
            if (!config.isAutoUpdateEnabled() || !config.isCloudOtaEnabled()) {
                return;
            }
            if ((System.currentTimeMillis() - lastCheckMs) < config.getOtaCheckIntervalMs()) {
                return;
            }
        }
        final String origin = config.getServerOrigin();
        if (!PanelLogic.isHttpsOrigin(origin)) {
            statusText = "仅在 HTTPS 正式源启用云端在线自更新";
            notifyStateChanged();
            return;
        }
        busy = true;
        lastCheckMs = System.currentTimeMillis();
        notifyStateChanged();
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    runCheck(origin);
                } catch (Throwable e) {
                    stagedStillOffered = false;
                    statusText = "检查云端更新失败：" + (e.getMessage() != null ? e.getMessage() : "网络异常");
                } finally {
                    busy = false;
                    notifyStateChanged();
                }
            }
        }, "tangqi-ota-check").start();
    }

    private void runCheck(String origin) throws Exception {
        RoomApiClient client = new RoomApiClient(config);
        RoomApiClient.ApiResponse res = client.fetchOtaManifest();
        if (!res.isOk() || res.json == null) {
            // 断网或云端撤下清单时：暂停自动安装已缓存包，避免装入已撤回版本
            stagedStillOffered = false;
            statusText = res.status == 404
                    ? ("已是最新外壳 v" + PanelConfig.APP_VERSION_NAME + "（云端暂无新版）")
                    : "未读到云端更新清单，稍后重试";
            return;
        }
        JSONObject manifest = res.json;
        String pkg = manifest.optString("package", "");
        int verCode = manifest.optInt("versionCode", 0);
        String verName = manifest.optString("versionName", String.valueOf(verCode));
        String notes = manifest.optString("notes", "").trim();
        int minVer = manifest.optInt("minVersionCode", 0);
        boolean forcePrompt = PanelLogic.isForceUpdatePrompt(
                installedVersionCode(), minVer, manifest.optBoolean("forceUpdatePrompt", false));

        String file = manifest.optString("file", "");
        String sha = manifest.optString("sha256", "").toLowerCase(Locale.US);
        if (file.isEmpty()) {
            JSONObject apks = manifest.optJSONObject("apks");
            if (apks != null) {
                JSONObject uni = apks.optJSONObject("universal");
                if (uni == null) uni = apks.optJSONObject("arm64-v8a");
                if (uni != null) {
                    file = uni.optString("file", "");
                    sha = uni.optString("sha256", "").toLowerCase(Locale.US);
                }
            }
        }

        String reject = PanelLogic.otaRejectReason(
                appContext.getPackageName(), pkg, verCode, installedVersionCode(), file, sha);

        // 先核对已有缓存包是否仍与云端当前发布版本一致（防撤回后误装）
        if (stagedApk != null && !PanelLogic.keepStagedOta(stagedVersionCode, verCode, reject)) {
            discardStaged();
        }

        if ("latest".equals(reject)) {
            discardStaged();
            statusText = "已是最新外壳 v" + PanelConfig.APP_VERSION_NAME;
            return;
        }
        if (reject != null) {
            discardStaged();
            statusText = "跳过更新：" + reject;
            return;
        }
        if (stagedApk != null && stagedVersionCode == verCode && stagedApk.isFile()) {
            stagedVersionName = verName;
            stagedReleaseNotes = notes;
            stagedForcePrompt = forcePrompt;
            stagedStillOffered = true;
            statusText = "云端新版 v" + verName + " 已就绪（空闲自动升级或点顶栏立即升级）";
            return;
        }

        File dir = new File(appContext.getFilesDir(), "ota");
        if (!dir.isDirectory() && !dir.mkdirs()) {
            throw new IOException("无法创建更新目录");
        }
        // 本地缓存文件名只使用已校验的整数 versionCode，彻底隔离远端清单字符串与本机文件路径
        String localName = "panel-" + verCode + ".apk";
        File target = new File(dir, localName);
        if (!target.isFile() || !sha.equals(sha256File(target))) {
            statusText = "正在后台下载云端新版 v" + verName + "…";
            notifyStateChanged();
            File[] olds = dir.listFiles();
            if (olds != null) for (File f : olds) f.delete();
            File part = new File(dir, localName + ".part");
            String gotSha = downloadFile(origin + "/apps/room-panel/" + file, part);
            if (!sha.equals(gotSha)) {
                part.delete();
                statusText = "新版校验不通过（SHA-256），已自动丢弃";
                return;
            }
            if (!part.renameTo(target)) {
                throw new IOException("写入更新文件失败");
            }
        }
        String verifyErr = verifyArchive(target, verCode);
        if (verifyErr != null) {
            target.delete();
            statusText = "拒绝安装新版：" + verifyErr;
            return;
        }
        stagedApk = target;
        stagedVersionCode = verCode;
        stagedVersionName = verName;
        stagedReleaseNotes = notes;
        stagedForcePrompt = forcePrompt;
        stagedStillOffered = true;
        statusText = "云端新版 v" + verName + " 已下载校验完成，可立即升级";
    }

    public void maybeInstall(boolean inBackground) {
        File apk = stagedApk;
        if (apk == null || !apk.isFile() || !stagedStillOffered || busy
                || !config.isAutoUpdateEnabled() || !config.isCloudOtaEnabled()) {
            return;
        }
        if (!canRequestInstall()) {
            statusText = "新版 v" + stagedVersionName + " 已就绪，请先开启「允许安装更新」权限";
            return;
        }
        SharedPreferences p = config.prefs();
        if (!PanelLogic.mayAutoInstallOta(stagedVersionCode, p.getLong("ota_failed_ver", -1L), p.getInt("ota_failed_cnt", 0))) {
            return;
        }
        // Android 12+ 后台可直接静默安装；更早系统留到回到前台再由用户一键确认，不打扰小为原厂桌面
        if (inBackground && Build.VERSION.SDK_INT < 31) {
            return;
        }
        installApk(apk, stagedVersionCode);
    }

    /** 管理员或用户手动点击「立即升级」；若尚未授权安装未知应用返回 false 供界面直达授权页 */
    public boolean installNow() {
        File apk = stagedApk;
        if (apk == null || !apk.isFile() || !stagedStillOffered || busy) return false;
        if (!canRequestInstall()) {
            return false;
        }
        config.prefs().edit().remove("ota_failed_ver").remove("ota_failed_cnt").apply();
        installApk(apk, stagedVersionCode);
        return true;
    }

    void recordInstallSuccess() {
        discardStaged();
        config.prefs().edit().remove("ota_last_error").remove("ota_failed_ver").remove("ota_failed_cnt").apply();
        statusText = "云端更新已安装完成";
        notifyStateChanged();
    }

    void recordInstallFailure(String reason) {
        SharedPreferences p = config.prefs();
        long ver = p.getLong("ota_installing_ver", -1L);
        long prevVer = p.getLong("ota_failed_ver", -1L);
        int cnt = PanelLogic.failuresAfterOta(ver, prevVer, p.getInt("ota_failed_cnt", 0));
        p.edit()
                .putLong("ota_failed_ver", ver)
                .putInt("ota_failed_cnt", cnt)
                .putString("ota_last_error", reason == null ? "安装未完成" : reason)
                .apply();
        statusText = "新版安装未完成（第 " + cnt + " 次），旧版照常运行";
        notifyStateChanged();
    }

    private void installApk(final File apk, final int versionCode) {
        busy = true;
        notifyStateChanged();
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    PackageInstaller installer = appContext.getPackageManager().getPackageInstaller();
                    PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(
                            PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                    params.setAppPackageName(appContext.getPackageName());
                    if (Build.VERSION.SDK_INT >= 31) {
                        try {
                            Method m = PackageInstaller.SessionParams.class.getMethod("setRequireUserAction", int.class);
                            m.invoke(params, 2); // USER_ACTION_NOT_REQUIRED
                        } catch (Throwable ignored) {
                        }
                    }
                    int sessionId = installer.createSession(params);
                    try (PackageInstaller.Session session = installer.openSession(sessionId)) {
                        try (InputStream in = new FileInputStream(apk);
                             OutputStream out = session.openWrite("base.apk", 0, apk.length())) {
                            byte[] buf = new byte[65536];
                            int n;
                            while ((n = in.read(buf)) >= 0) {
                                out.write(buf, 0, n);
                            }
                            session.fsync(out);
                        }
                        Intent cb = new Intent(appContext, UpdateReceiver.class).setPackage(appContext.getPackageName());
                        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                        if (Build.VERSION.SDK_INT >= 31) flags |= 1 << 25; // FLAG_MUTABLE
                        PendingIntent pi = PendingIntent.getBroadcast(appContext, sessionId, cb, flags);
                        config.prefs().edit()
                                .putString("ota_last_error", "")
                                .putLong("ota_installing_ver", versionCode)
                                .apply();
                        statusText = "正在拉起系统升级新版 v" + stagedVersionName + "…";
                        session.commit(pi.getIntentSender());
                    }
                } catch (Throwable e) {
                    statusText = "升级拉起失败：" + (e.getMessage() != null ? e.getMessage() : "未知错误");
                } finally {
                    busy = false;
                    notifyStateChanged();
                }
            }
        }, "tangqi-ota-install").start();
    }

    private void cleanupStaleOtaFiles() {
        try {
            File dir = new File(appContext.getFilesDir(), "ota");
            File[] files = dir.listFiles();
            if (files == null) return;
            long cur = installedVersionCode();
            PackageManager pm = appContext.getPackageManager();
            for (File f : files) {
                if (!f.isFile()) continue;
                if (f.getName().endsWith(".part")) {
                    f.delete();
                    continue;
                }
                PackageInfo pi = pm.getPackageArchiveInfo(f.getAbsolutePath(), 0);
                if (pi == null || !appContext.getPackageName().equals(pi.packageName) || pi.versionCode <= cur) {
                    f.delete();
                }
            }
        } catch (Throwable ignored) {
        }
    }

    private void discardStaged() {
        stagedApk = null;
        stagedVersionCode = 0;
        stagedVersionName = "";
        stagedReleaseNotes = "";
        stagedForcePrompt = false;
        stagedStillOffered = false;
        cleanupOtaDir(appContext);
    }

    @SuppressWarnings("deprecation")
    private String verifyArchive(File apk, int expectedVersionCode) {
        PackageManager pm = appContext.getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? 0x08000000 : PackageManager.GET_SIGNATURES;
        PackageInfo arch = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
        if (arch == null) return "安装包损坏无法解析";
        if (!appContext.getPackageName().equals(arch.packageName)) return "包名不一致";
        if (arch.versionCode != expectedVersionCode) return "版本号与清单不一致";
        try {
            PackageInfo self = pm.getPackageInfo(appContext.getPackageName(), flags);
            Signature[] a = extractSigners(arch);
            Signature[] b = extractSigners(self);
            if (a != null && b != null && !Arrays.equals(a, b)) {
                return "发布签名证书与当前应用不一致";
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    @SuppressWarnings("deprecation")
    private static Signature[] extractSigners(PackageInfo info) throws Exception {
        if (Build.VERSION.SDK_INT >= 28) {
            Object signingInfo = PackageInfo.class.getField("signingInfo").get(info);
            if (signingInfo == null) return null;
            return (Signature[]) signingInfo.getClass().getMethod("getApkContentsSigners").invoke(signingInfo);
        }
        return info.signatures;
    }

    private static String downloadFile(String urlStr, File dest) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setInstanceFollowRedirects(false);
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(30000);
        conn.setUseCaches(false);
        try {
            int code = conn.getResponseCode();
            if (code != 200) throw new IOException("HTTP " + code);
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            long total = 0L;
            try (InputStream in = conn.getInputStream(); OutputStream out = new FileOutputStream(dest)) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) >= 0) {
                    total += n;
                    if (total > MAX_APK_BYTES) throw new IOException("安装包体积超限");
                    md.update(buf, 0, n);
                    out.write(buf, 0, n);
                }
            }
            return toHex(md.digest());
        } finally {
            conn.disconnect();
        }
    }

    private static String sha256File(File f) {
        try (InputStream in = new FileInputStream(f)) {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) >= 0) md.update(buf, 0, n);
            return toHex(md.digest());
        } catch (Throwable ignored) {
            return "";
        }
    }

    private static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format(Locale.US, "%02x", b & 0xff));
        return sb.toString();
    }
}
