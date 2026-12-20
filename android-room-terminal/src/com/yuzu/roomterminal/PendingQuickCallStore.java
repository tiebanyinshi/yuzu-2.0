package com.yuzu.roomterminal;

import android.content.Context;
import android.content.SharedPreferences;

import java.util.UUID;
import java.util.regex.Pattern;

/**
 * 「一键呼叫服务」本地「结果待确认」持久化存储（遵循 AGENTS.md 开发约定）
 *
 * - 发送前必须先写入磁盘并同步 commit() + 立即读回核对，存不了就不发；
 * - 仅接受封闭格式（UUID clientKey + target="service" + note<=40 + 同源 serverUrl）；
 * - 超时、断网、5xx、回包异常或浮层中途销毁时保留原编号与原请求，下次点击原样重提（服务端按 client_key 幂等认出同一笔，不重复建单）；
 * - 仅在服务端明确确认生效（200 / 409 CALL_OPEN）或明确拒绝且该编号不可再用于本终端（400 / 422 / 409 IDEMPOTENCY_CONFLICT）时清除。
 */
public final class PendingQuickCallStore {

    public static final String TARGET_SERVICE = "service";
    public static final int MAX_NOTE_LENGTH = 40;

    private static final String PREF_NAME = "yuzu_quick_call_pending_op";
    private static final String KEY_CLIENT_KEY = "client_key";
    private static final String KEY_TARGET = "target";
    private static final String KEY_NOTE = "note";
    private static final String KEY_SERVER_URL = "server_url";
    private static final String KEY_CREATED_AT = "created_at_ms";

    private static final Pattern UUID_PATTERN = Pattern.compile(
            "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$");

    public static final class PendingQuickCall {
        public final String clientKey;
        public final String target;
        public final String note;
        public final String serverUrl;
        public final long createdAtMs;
        public final boolean reused;

        public PendingQuickCall(
                String clientKey,
                String target,
                String note,
                String serverUrl,
                long createdAtMs,
                boolean reused) {
            this.clientKey = clientKey;
            this.target = target;
            this.note = note;
            this.serverUrl = serverUrl;
            this.createdAtMs = createdAtMs;
            this.reused = reused;
        }
    }

    private final SharedPreferences prefs;

    public PendingQuickCallStore(Context context) {
        this.prefs = context.getApplicationContext().getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
    }

    /** 读取当前门店地址下未确认的原请求；格式不合规或地址不匹配时返回 null。 */
    public synchronized PendingQuickCall load(String expectedServerUrl) {
        String expected = normalizeUrl(expectedServerUrl);
        if (expected.isEmpty()) {
            return null;
        }
        String clientKey = prefs.getString(KEY_CLIENT_KEY, "");
        String target = prefs.getString(KEY_TARGET, "");
        String note = prefs.getString(KEY_NOTE, "");
        String savedUrl = normalizeUrl(prefs.getString(KEY_SERVER_URL, ""));
        long createdAtMs = prefs.getLong(KEY_CREATED_AT, 0L);

        if (clientKey == null || !UUID_PATTERN.matcher(clientKey).matches()) {
            return null;
        }
        if (!TARGET_SERVICE.equals(target)) {
            return null;
        }
        if (note == null || note.length() > MAX_NOTE_LENGTH) {
            return null;
        }
        if (!expected.equals(savedUrl) || createdAtMs <= 0L) {
            return null;
        }
        return new PendingQuickCall(clientKey, target, note, savedUrl, createdAtMs, true);
    }

    /**
     * 若已有未确认记录则原样复用；否则生成新 UUID、同步落盘并立刻读回核对。
     * 落盘失败或读回不一致时返回 null，调用方禁止发起请求。
     */
    public synchronized PendingQuickCall prepareOrReuse(String serverUrl) {
        String normalized = normalizeUrl(serverUrl);
        if (normalized.isEmpty()) {
            return null;
        }
        PendingQuickCall existing = load(normalized);
        if (existing != null) {
            return existing;
        }

        String newKey = UUID.randomUUID().toString();
        long nowMs = System.currentTimeMillis();
        boolean committed;
        try {
            committed = prefs.edit()
                    .putString(KEY_CLIENT_KEY, newKey)
                    .putString(KEY_TARGET, TARGET_SERVICE)
                    .putString(KEY_NOTE, "")
                    .putString(KEY_SERVER_URL, normalized)
                    .putLong(KEY_CREATED_AT, nowMs)
                    .commit();
        } catch (Throwable ignored) {
            return null;
        }
        if (!committed) {
            return null;
        }

        PendingQuickCall verified = load(normalized);
        if (verified == null
                || !newKey.equals(verified.clientKey)
                || !TARGET_SERVICE.equals(verified.target)
                || !"".equals(verified.note)
                || !normalized.equals(verified.serverUrl)) {
            return null;
        }
        return new PendingQuickCall(newKey, TARGET_SERVICE, "", normalized, verified.createdAtMs, false);
    }

    /** 仅当持久化中的编号与已确认结果一致时同步清除，防止旧回调误删新记录。 */
    public synchronized boolean clearIfMatches(String clientKey) {
        if (clientKey == null || clientKey.isEmpty()) {
            return false;
        }
        String stored = prefs.getString(KEY_CLIENT_KEY, "");
        if (!clientKey.equals(stored)) {
            return false;
        }
        try {
            return prefs.edit().clear().commit();
        } catch (Throwable ignored) {
            return false;
        }
    }

    /**
     * 判断本次返回是否属于「已确定终态」可安全清除待确认记录：
     * - ok == true（200 合法 JSON 或 409 CALL_OPEN）：服务端已确认记录；
     * - 400 / 422 / 409 IDEMPOTENCY_CONFLICT：服务端明确拒绝且该编号不可再用于本终端；
     * - 其余（断网 status=0、408、429、5xx、401/403/TERMINAL_NOT_BOUND）一律保留原编号以便原样核对。
     */
    public static boolean shouldClearPending(boolean ok, int status, String code) {
        if (ok) {
            return true;
        }
        if (status == 400 || status == 422) {
            return true;
        }
        return status == 409 && "IDEMPOTENCY_CONFLICT".equals(code);
    }

    /** 判断本次失败是否属于「结果待确认」（可能已在服务端生效但回包丢失）。 */
    public static boolean isUncertainFailure(boolean ok, int status) {
        if (ok) {
            return false;
        }
        return status == 0 || status == 408 || status == 429 || status >= 500;
    }

    private static String normalizeUrl(String url) {
        return url == null ? "" : url.trim();
    }
}
