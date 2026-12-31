package com.tangqi.roompanel;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * 汤崎「包房钟控」持久化配置与云端热同步配置（v2.2.0）：
 * - 默认启用轻量化云端热页模式（/room-panel/index.html，60 秒空闲自动静默热刷新，无需安装确认弹窗），内置纯原生界面作为断网/旧服兜底；
 * - 免账号登录：持久化 1 年期设备钥匙 yuzu_panel_device（同步 commit 落盘，重启/升级/改终端号密码均不掉绑）；
 * - 兼容从 v2.0.0 覆盖升级：保留旧 yuzu_sid / yuzu_room_terminal 供首次启动自动调用 /panel-device/adopt 平滑转为设备钥匙；
 * - 支持从同源 /api/ping 与 /apps/room-panel/config.json 双向感知云端版本更新与热配置变更；
 * - 持久化已播报的 4 节点语音去重键（rem5 / end0），确保每张钟同一计划下钟时刻严格只提醒一次。
 */
public final class PanelConfig {

    public static final String APP_VERSION_NAME = "2.2.1";
    public static final int APP_VERSION_CODE = 202100;

    public static final String MODE_NATIVE = "native";
    public static final String MODE_CLOUD_WEB = "cloud_web";

    public static final String PROD_ORIGIN = "https://sys.yuzusystem.xyz";
    public static final String DEFAULT_WEB_PATH = "/room-panel/index.html";

    private static final String PREF_NAME = "tangqi_room_panel_cfg";
    private static final int CURRENT_SCHEMA = 3;

    private static final String KEY_SCHEMA = "cfg_schema";
    private static final String KEY_MODE = "mode";
    private static final String KEY_SERVER_ORIGIN = "server_origin";
    private static final String KEY_CLOUD_URL = "cloud_url";
    private static final String KEY_SESSION_TOKEN = "yuzu_sid";
    private static final String KEY_DEVICE_KEY = "yuzu_room_terminal";
    private static final String KEY_PANEL_DEVICE_KEY = "yuzu_panel_device";
    private static final String KEY_ADOPT_CLIENT_KEY = "adopt_client_key";
    private static final String KEY_LAST_ROOM_LABEL = "last_room_label";

    // 云端系统版本追踪（来自 /api/ping，用于 60 秒空闲静默热刷新）
    private static final String KEY_LAST_CLOUD_VERSION = "last_cloud_version";
    private static final String KEY_LAST_CLOUD_COMMIT = "last_cloud_commit";
    private static final String KEY_LAST_CLOUD_CLIENT = "last_cloud_client";

    // 云端热同步配置（来自 /apps/room-panel/config.json）
    private static final String KEY_REMOTE_ETAG = "remote_cfg_etag";
    private static final String KEY_REMOTE_VERSION = "remote_cfg_ver";
    private static final String KEY_REMOTE_RENDER_MODE = "remote_render_mode";
    private static final String KEY_REMOTE_WEB_URL = "remote_web_url";
    private static final String KEY_VOICE_ENABLED = "voice_enabled";
    private static final String KEY_VOICE_REMIND_MIN = "voice_remind_min";
    private static final String KEY_VOICE_USE_TTS = "voice_use_tts";
    private static final String KEY_VOICE_START_TPL = "voice_start_tpl";
    private static final String KEY_VOICE_EXTEND_TPL = "voice_extend_tpl";
    private static final String KEY_VOICE_REM5_TPL = "voice_rem5_tpl";
    private static final String KEY_VOICE_FINISH_TPL = "voice_finish_tpl";
    private static final String KEY_CALL_BUTTON_LABEL = "call_button_label";
    private static final String KEY_AUTO_UPDATE = "auto_update_enabled";
    private static final String KEY_CLOUD_OTA_ENABLED = "cloud_ota_enabled";
    private static final String KEY_OTA_INTERVAL_MIN = "ota_interval_min";

    // 语音去重键集合（最多保留 32 条）
    private static final String KEY_VOICE_FIRED = "voice_fired_keys";
    private static final int MAX_FIRED_KEYS = 32;

    public static final class RemoteConfigApplyResult {
        public final boolean modeOrUrlChanged;
        public final boolean revisionChanged;
        public final String configVersion;

        public RemoteConfigApplyResult(boolean modeOrUrlChanged, boolean revisionChanged, String configVersion) {
            this.modeOrUrlChanged = modeOrUrlChanged;
            this.revisionChanged = revisionChanged;
            this.configVersion = configVersion == null ? "" : configVersion;
        }
    }

    private final SharedPreferences prefs;

    public PanelConfig(Context ctx) {
        this.prefs = ctx.getApplicationContext().getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
        migrateIfNeeded();
    }

    private void migrateIfNeeded() {
        int schema = prefs.getInt(KEY_SCHEMA, 1);
        if (schema >= CURRENT_SCHEMA) {
            return;
        }
        SharedPreferences.Editor ed = prefs.edit().putInt(KEY_SCHEMA, CURRENT_SCHEMA);
        if (schema < 2) {
            String legacyUrl = prefs.getString(KEY_CLOUD_URL, "");
            String origin = extractOrigin(legacyUrl);
            if (origin.isEmpty()) {
                origin = PROD_ORIGIN;
            }
            ed.putString(KEY_SERVER_ORIGIN, origin);
        }
        // v2.2.0（schema 3）：升级默认切入轻量化云端热页架构（保留已配对设备钥匙 yuzu_panel_device 与门店地址）
        ed.putString(KEY_MODE, MODE_CLOUD_WEB);
        String oldCustomUrl = prefs.getString(KEY_CLOUD_URL, "");
        if (oldCustomUrl != null && oldCustomUrl.contains("/room-terminal")) {
            ed.remove(KEY_CLOUD_URL);
        }
        ed.commit();
    }

    public SharedPreferences prefs() {
        return prefs;
    }

    /** 有效渲染模式：优先尊重云端热配置下发的 renderMode，否则沿用本机模式（v2.2.0 起默认 cloud_web） */
    public String getEffectiveMode() {
        String remote = prefs.getString(KEY_REMOTE_RENDER_MODE, "");
        if (MODE_CLOUD_WEB.equals(remote)) {
            return MODE_CLOUD_WEB;
        }
        if (MODE_NATIVE.equals(remote)) {
            return MODE_NATIVE;
        }
        return getLocalMode();
    }

    public String getLocalMode() {
        String m = prefs.getString(KEY_MODE, MODE_CLOUD_WEB);
        if (MODE_NATIVE.equals(m)) {
            return MODE_NATIVE;
        }
        return MODE_CLOUD_WEB;
    }

    public void setLocalMode(String mode) {
        String clean = MODE_NATIVE.equals(mode) ? MODE_NATIVE : MODE_CLOUD_WEB;
        prefs.edit().putString(KEY_MODE, clean).commit();
    }

    public String getServerOrigin() {
        String raw = prefs.getString(KEY_SERVER_ORIGIN, PROD_ORIGIN);
        String clean = extractOrigin(raw);
        return clean.isEmpty() ? PROD_ORIGIN : clean;
    }

    public void setServerOrigin(String rawUrlOrOrigin) {
        String clean = extractOrigin(rawUrlOrOrigin);
        if (clean.isEmpty()) {
            clean = PROD_ORIGIN;
        }
        String oldOrigin = getServerOrigin();
        SharedPreferences.Editor ed = prefs.edit().putString(KEY_SERVER_ORIGIN, clean);
        if (!clean.equals(oldOrigin)) {
            // 切换门店服务器源时清理旧服务器会话与设备配对钥匙，防止串环境
            ed.remove(KEY_SESSION_TOKEN)
                    .remove(KEY_DEVICE_KEY)
                    .remove(KEY_PANEL_DEVICE_KEY)
                    .remove(KEY_ADOPT_CLIENT_KEY)
                    .remove(KEY_LAST_ROOM_LABEL)
                    .remove(KEY_REMOTE_ETAG)
                    .remove(KEY_REMOTE_VERSION)
                    .remove(KEY_REMOTE_RENDER_MODE)
                    .remove(KEY_REMOTE_WEB_URL)
                    .remove(KEY_LAST_CLOUD_VERSION)
                    .remove(KEY_LAST_CLOUD_COMMIT)
                    .remove(KEY_LAST_CLOUD_CLIENT)
                    .remove(KEY_CLOUD_OTA_ENABLED)
                    .remove(KEY_OTA_INTERVAL_MIN);
        }
        ed.commit();
    }

    public String getCloudWebUrl() {
        String remote = getRemoteWebUrl();
        if (!remote.isEmpty()) {
            return PanelLogic.appendPanelQueryParam(resolveSameOriginUrl(getServerOrigin(), remote));
        }
        String custom = prefs.getString(KEY_CLOUD_URL, "");
        if (custom != null && !custom.trim().isEmpty()) {
            String resolved = resolveSameOriginUrl(getServerOrigin(), custom.trim());
            if (!resolved.isEmpty()) return PanelLogic.appendPanelQueryParam(resolved);
        }
        return PanelLogic.appendPanelQueryParam(getServerOrigin() + DEFAULT_WEB_PATH);
    }

    public String getRemoteWebUrl() {
        return prefs.getString(KEY_REMOTE_WEB_URL, "");
    }

    public void setCustomCloudWebUrl(String url) {
        String clean = url == null ? "" : url.trim();
        if (!clean.isEmpty()) {
            String orig = extractOrigin(clean);
            if (!orig.isEmpty()) {
                setServerOrigin(orig);
            }
        }
        prefs.edit().putString(KEY_CLOUD_URL, clean).commit();
    }

    public String getSessionToken() {
        return prefs.getString(KEY_SESSION_TOKEN, "");
    }

    public void setSessionToken(String token) {
        if (token == null || token.trim().isEmpty()) {
            prefs.edit().remove(KEY_SESSION_TOKEN).commit();
        } else {
            prefs.edit().putString(KEY_SESSION_TOKEN, token.trim()).commit();
        }
    }

    public String getDeviceKey() {
        return prefs.getString(KEY_DEVICE_KEY, "");
    }

    public void setDeviceKey(String key) {
        if (key == null || key.trim().isEmpty()) {
            prefs.edit().remove(KEY_DEVICE_KEY).commit();
        } else {
            prefs.edit().putString(KEY_DEVICE_KEY, key.trim()).commit();
        }
    }

    public String getPanelDeviceKey() {
        return prefs.getString(KEY_PANEL_DEVICE_KEY, "");
    }

    public boolean setPanelDeviceKey(String key) {
        if (key == null || key.trim().isEmpty()) {
            return prefs.edit().remove(KEY_PANEL_DEVICE_KEY).commit();
        }
        String clean = key.trim();
        return prefs.edit().putString(KEY_PANEL_DEVICE_KEY, clean).commit()
                && clean.equals(prefs.getString(KEY_PANEL_DEVICE_KEY, ""));
    }

    public void clearPanelDeviceKey() {
        prefs.edit().remove(KEY_PANEL_DEVICE_KEY).commit();
    }

    /**
     * 发送 /panel-device/adopt 前必须先落盘并读回同一个 UUID 操作编号（结果待确认时原样重提可恢复设备钥匙）。
     * 若本机无法持久化落盘则返回空串，调用方不得发请求。
     */
    public String getOrCreateAdoptClientKey() {
        String existing = prefs.getString(KEY_ADOPT_CLIENT_KEY, "");
        if (existing != null && existing.trim().length() == 36) {
            return existing.trim();
        }
        String created = UUID.randomUUID().toString();
        boolean saved = prefs.edit().putString(KEY_ADOPT_CLIENT_KEY, created).commit();
        if (!saved) return "";
        String readBack = prefs.getString(KEY_ADOPT_CLIENT_KEY, "");
        return created.equals(readBack) ? created : "";
    }

    public void clearAdoptClientKey() {
        prefs.edit().remove(KEY_ADOPT_CLIENT_KEY).commit();
    }

    public void clearLegacyAuth() {
        prefs.edit().remove(KEY_SESSION_TOKEN).remove(KEY_DEVICE_KEY).commit();
    }

    public void clearSessionOnly() {
        prefs.edit().remove(KEY_SESSION_TOKEN).commit();
    }

    public String getLastRoomLabel() {
        return prefs.getString(KEY_LAST_ROOM_LABEL, "");
    }

    public void setLastRoomLabel(String label) {
        prefs.edit().putString(KEY_LAST_ROOM_LABEL, label == null ? "" : label).apply();
    }

    public boolean isVoiceEnabled() {
        return prefs.getBoolean(KEY_VOICE_ENABLED, true);
    }

    public void setVoiceEnabled(boolean enabled) {
        prefs.edit().putBoolean(KEY_VOICE_ENABLED, enabled).apply();
    }

    public int getVoiceRemindMinutes() {
        int m = prefs.getInt(KEY_VOICE_REMIND_MIN, 5);
        return Math.max(1, Math.min(30, m));
    }

    public boolean isVoiceUseTts() {
        return prefs.getBoolean(KEY_VOICE_USE_TTS, false);
    }

    public String getVoiceStartTpl() {
        return prefs.getString(KEY_VOICE_START_TPL, "");
    }

    public String getVoiceExtendTpl() {
        return prefs.getString(KEY_VOICE_EXTEND_TPL, "");
    }

    public String getVoiceRem5Tpl() {
        return prefs.getString(KEY_VOICE_REM5_TPL, "");
    }

    public String getVoiceFinishTpl() {
        return prefs.getString(KEY_VOICE_FINISH_TPL, "");
    }

    public String getCallButtonLabel() {
        String s = prefs.getString(KEY_CALL_BUTTON_LABEL, "一键呼叫服务");
        return (s == null || s.trim().isEmpty()) ? "一键呼叫服务" : s.trim();
    }

    public boolean isAutoUpdateEnabled() {
        return prefs.getBoolean(KEY_AUTO_UPDATE, true);
    }

    public void setAutoUpdateEnabled(boolean enabled) {
        prefs.edit().putBoolean(KEY_AUTO_UPDATE, enabled).apply();
    }

    /** 云端 config.json 的总控开关（默认开；云端可随时置 false 暂停全店自动推送） */
    public boolean isCloudOtaEnabled() {
        return prefs.getBoolean(KEY_CLOUD_OTA_ENABLED, true);
    }

    /** 云端 OTA 检查周期（默认 15 分钟，可在 config.json 中调为 5–120 分钟） */
    public long getOtaCheckIntervalMs() {
        int mins = prefs.getInt(KEY_OTA_INTERVAL_MIN, 15);
        int clamped = Math.max(5, Math.min(120, mins));
        return clamped * 60_000L;
    }

    public String getRemoteConfigVersion() {
        return prefs.getString(KEY_REMOTE_VERSION, "");
    }

    public String getLastCloudVersion() {
        return prefs.getString(KEY_LAST_CLOUD_VERSION, "");
    }

    public String getLastCloudCommit() {
        return prefs.getString(KEY_LAST_CLOUD_COMMIT, "");
    }

    public String getLastCloudClient() {
        return prefs.getString(KEY_LAST_CLOUD_CLIENT, "");
    }

    public void saveCloudBuild(String version, String commit, String client) {
        prefs.edit()
                .putString(KEY_LAST_CLOUD_VERSION, version == null ? "" : version.trim())
                .putString(KEY_LAST_CLOUD_COMMIT, commit == null ? "" : commit.trim())
                .putString(KEY_LAST_CLOUD_CLIENT, client == null ? "" : client.trim())
                .apply();
    }

    /** 构造传给云端热页（window.__tangqiApplyConfig / getPanelConfigJson）的同步配置快照 */
    public JSONObject buildWebConfigSnapshot() {
        JSONObject o = new JSONObject();
        try {
            o.put("callButtonLabel", getCallButtonLabel());
            o.put("remindMinutes", getVoiceRemindMinutes());
            o.put("cloudVersion", getLastCloudVersion());
            o.put("configVersion", getRemoteConfigVersion());
            o.put("appVersion", APP_VERSION_NAME);
            o.put("mode", getEffectiveMode());
        } catch (Throwable ignored) {
        }
        return o;
    }

    /**
     * 应用从同源 /apps/room-panel/config.json 拉回的云端热配置。
     * 区分「渲染模式/热页地址变化」与「configVersion 修订号变化」（后者在云端热页模式下触发 60 秒空闲静默热刷新）。
     */
    public synchronized RemoteConfigApplyResult applyRemoteConfig(JSONObject json) {
        if (json == null) return new RemoteConfigApplyResult(false, false, getRemoteConfigVersion());
        String prevMode = getEffectiveMode();
        String prevWeb = getCloudWebUrl();
        String prevCfgVer = getRemoteConfigVersion();

        SharedPreferences.Editor ed = prefs.edit();
        String ver = json.optString("configVersion", "").trim();
        if (!ver.isEmpty()) ed.putString(KEY_REMOTE_VERSION, ver);

        if (json.has("renderMode")) {
            String rm = json.optString("renderMode", "").trim();
            if (MODE_NATIVE.equals(rm) || MODE_CLOUD_WEB.equals(rm)) {
                ed.putString(KEY_REMOTE_RENDER_MODE, rm);
            } else if (rm.isEmpty()) {
                ed.remove(KEY_REMOTE_RENDER_MODE);
            }
        }
        if (json.has("cloudWebUrl")) {
            String rawWeb = json.optString("cloudWebUrl", "").trim();
            String safe = resolveSameOriginUrl(getServerOrigin(), rawWeb);
            ed.putString(KEY_REMOTE_WEB_URL, safe);
        }
        if (json.has("voiceEnabled")) {
            ed.putBoolean(KEY_VOICE_ENABLED, json.optBoolean("voiceEnabled", true));
        }
        if (json.has("remindMinutes")) {
            int rm = json.optInt("remindMinutes", 5);
            ed.putInt(KEY_VOICE_REMIND_MIN, Math.max(1, Math.min(30, rm)));
        }
        if (json.has("voiceUseTts")) {
            ed.putBoolean(KEY_VOICE_USE_TTS, json.optBoolean("voiceUseTts", false));
        }
        if (json.has("callButtonLabel")) {
            String lbl = json.optString("callButtonLabel", "").trim();
            if (!lbl.isEmpty() && lbl.length() <= 16) {
                ed.putString(KEY_CALL_BUTTON_LABEL, lbl);
            }
        }
        if (json.has("otaEnabled")) {
            ed.putBoolean(KEY_CLOUD_OTA_ENABLED, json.optBoolean("otaEnabled", true));
        }
        if (json.has("otaCheckIntervalMinutes")) {
            int iv = json.optInt("otaCheckIntervalMinutes", 15);
            ed.putInt(KEY_OTA_INTERVAL_MIN, Math.max(5, Math.min(120, iv)));
        }
        JSONObject voiceTpls = json.optJSONObject("voiceTemplates");
        if (voiceTpls != null) {
            ed.putString(KEY_VOICE_START_TPL, voiceTpls.optString("start", "").trim());
            ed.putString(KEY_VOICE_EXTEND_TPL, voiceTpls.optString("extend", "").trim());
            ed.putString(KEY_VOICE_REM5_TPL, voiceTpls.optString("rem5", "").trim());
            ed.putString(KEY_VOICE_FINISH_TPL, voiceTpls.optString("finish", "").trim());
        }
        ed.commit();

        boolean modeOrUrlChanged = !prevMode.equals(getEffectiveMode()) || !prevWeb.equals(getCloudWebUrl());
        boolean revChanged = PanelLogic.hasRemoteConfigRevisionChanged(prevCfgVer, getRemoteConfigVersion());
        return new RemoteConfigApplyResult(modeOrUrlChanged, revChanged, getRemoteConfigVersion());
    }

    /**
     * 原子检查并登记语音播报去重键：
     * 首次出现返回 true 并持久化，之后再次检查同一键返回 false，保证「距下钟 5 分钟」与「到点下钟」严格只播一次。
     */
    public synchronized boolean markVoiceFiredIfNew(String dedupKey) {
        if (dedupKey == null || dedupKey.isEmpty()) return false;
        List<String> keys = loadFiredKeys();
        if (keys.contains(dedupKey)) {
            return false;
        }
        keys.add(dedupKey);
        while (keys.size() > MAX_FIRED_KEYS) {
            keys.remove(0);
        }
        JSONArray arr = new JSONArray();
        for (String k : keys) arr.put(k);
        prefs.edit().putString(KEY_VOICE_FIRED, arr.toString()).commit();
        return true;
    }

    public synchronized boolean hasVoiceFired(String dedupKey) {
        return dedupKey != null && loadFiredKeys().contains(dedupKey);
    }

    private List<String> loadFiredKeys() {
        List<String> out = new ArrayList<String>();
        String raw = prefs.getString(KEY_VOICE_FIRED, "[]");
        try {
            JSONArray arr = new JSONArray(raw);
            for (int i = 0; i < arr.length(); i++) {
                String k = arr.optString(i, "");
                if (!k.isEmpty()) out.add(k);
            }
        } catch (Throwable ignored) {
        }
        return out;
    }

    public static String extractOrigin(String raw) {
        return PanelLogic.extractOrigin(raw);
    }

    public static String resolveSameOriginUrl(String origin, String candidate) {
        return PanelLogic.resolveSameOriginUrl(origin, candidate);
    }
}
