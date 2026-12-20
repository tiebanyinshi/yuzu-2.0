package com.yuzu.guestmassage;

import android.content.Context;
import android.content.SharedPreferences;

/**
 * 对客按摩双 APK（包房按摩 / 休息按摩）外壳持久化配置（Shell v1.0.0）
 * - 内置 Mozilla GeckoView 128 ESR 独立现代内核，脱离 Android 11 老旧系统 WebView 限制；
 * - 支持正式服（prod）与演示服（demo）渠道自动切换；
 * - 记录云端已同步的 version / commit / client，空闲时自动清 HTTP 缓存热同步（完整保留登录态、房号绑定与待确认记录）。
 */
public final class GuestMassageConfig {
    public static final String APP_TITLE = BuildConfig.APP_TITLE;
    public static final String APP_BADGE = BuildConfig.APP_BADGE;
    public static final String MODE_NAME = BuildConfig.MODE_NAME;
    public static final String SHELL_VERSION_NAME = BuildConfig.VERSION_NAME;
    public static final int SHELL_VERSION_CODE = BuildConfig.VERSION_CODE;
    public static final String DEFAULT_SERVER_URL = BuildConfig.DEFAULT_SERVER_URL;
    public static final String ENV_NAME = BuildConfig.ENV_NAME;
    public static final String ENV_LABEL = BuildConfig.ENV_LABEL;
    public static final String CLOUD_BASELINE_VERSION = BuildConfig.CLOUD_BASELINE_VERSION;
    public static final String ENGINE_LABEL = "GeckoView 128 ESR (独立现代内核)";

    private static final String PREF_NAME = "yuzu_guest_massage_shell";
    private static final String KEY_SERVER_URL = "server_url";
    private static final String KEY_CUSTOM_URL_SET = "custom_url_set";
    private static final String KEY_LAST_ENV = "last_build_env";
    private static final String KEY_TEXT_ZOOM = "text_zoom";
    private static final String KEY_AUTO_SYNC_CLOUD = "auto_sync_cloud";
    private static final String KEY_CLOUD_VERSION = "cloud_version";
    private static final String KEY_CLOUD_COMMIT = "cloud_commit";
    private static final String KEY_CLOUD_CLIENT = "cloud_client";

    private final SharedPreferences prefs;

    public GuestMassageConfig(Context context) {
        this.prefs = context.getApplicationContext().getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
        String lastEnv = prefs.getString(KEY_LAST_ENV, "");
        if (!ENV_NAME.equals(lastEnv)) {
            prefs.edit()
                    .putString(KEY_LAST_ENV, ENV_NAME)
                    .putString(KEY_SERVER_URL, DEFAULT_SERVER_URL)
                    .putBoolean(KEY_CUSTOM_URL_SET, false)
                    .apply();
        }
    }

    public String getServerUrl() {
        if (!prefs.getBoolean(KEY_CUSTOM_URL_SET, false)) {
            return DEFAULT_SERVER_URL;
        }
        String url = prefs.getString(KEY_SERVER_URL, DEFAULT_SERVER_URL);
        if (url == null || url.trim().isEmpty()) {
            return DEFAULT_SERVER_URL;
        }
        return url.trim();
    }

    public void setServerUrl(String url) {
        String clean = (url == null || url.trim().isEmpty()) ? DEFAULT_SERVER_URL : url.trim();
        if (!clean.startsWith("http://") && !clean.startsWith("https://")) {
            clean = "https://" + clean;
        }
        boolean isCustom = !clean.equals(DEFAULT_SERVER_URL);
        prefs.edit()
                .putString(KEY_SERVER_URL, clean)
                .putBoolean(KEY_CUSTOM_URL_SET, isCustom)
                .apply();
    }

    /** 0 表示 1080p 默认比例；70–150 表示手动字号缩放百分比 */
    public int getTextZoom() {
        int z = prefs.getInt(KEY_TEXT_ZOOM, 0);
        if (z == 0) {
            return 0;
        }
        return Math.max(70, Math.min(150, z));
    }

    public void setTextZoom(int zoom) {
        int clean = (zoom <= 0) ? 0 : Math.max(70, Math.min(150, zoom));
        prefs.edit().putInt(KEY_TEXT_ZOOM, clean).apply();
    }

    public boolean isAutoSyncCloudEnabled() {
        return prefs.getBoolean(KEY_AUTO_SYNC_CLOUD, true);
    }

    public void setAutoSyncCloudEnabled(boolean enabled) {
        prefs.edit().putBoolean(KEY_AUTO_SYNC_CLOUD, enabled).apply();
    }

    public String getLastCloudVersion() {
        return prefs.getString(KEY_CLOUD_VERSION, "");
    }

    public String getLastCloudCommit() {
        return prefs.getString(KEY_CLOUD_COMMIT, "");
    }

    public String getLastCloudClient() {
        return prefs.getString(KEY_CLOUD_CLIENT, "");
    }

    public void saveCloudBuild(String version, String commit, String client) {
        prefs.edit()
                .putString(KEY_CLOUD_VERSION, version == null ? "" : version)
                .putString(KEY_CLOUD_COMMIT, commit == null ? "" : commit)
                .putString(KEY_CLOUD_CLIENT, client == null ? "" : client)
                .apply();
    }
}
