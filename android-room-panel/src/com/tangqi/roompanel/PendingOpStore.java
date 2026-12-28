package com.tangqi.roompanel;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

import java.util.UUID;

/**
 * 「结果待确认」本地同步持久化存储（遵循 AGENTS.md 开发红线）：
 * - 加钟（extend）、一键呼叫服务（call）、设备绑房（bind）发请求前，必须先生成操作编号（clientKey）
 *   同步 commit() 写盘并立即读回核对，存不了就不发；
 * - 超时、断网、HTTP 5xx 或回包中断时保留原编号与原请求体，界面顶部提示「结果待确认」，
 *   仅可原样重新提交核对（服务端按编号幂等识别，绝不重复记账或重复建单）；
 * - 仅在服务端返回明确终态（生效或明确拒绝）时按 key 精准清除。
 */
public final class PendingOpStore {

    public static final String KIND_EXTEND = "extend";
    public static final String KIND_CALL = "call";
    public static final String KIND_BIND = "bind";

    private static final String PREF_NAME = "tangqi_panel_pending_ops";

    public static final class PendingOp {
        public final String kind;
        public final String key;
        public final String origin;
        public final String path;
        public final String bodyJson;
        public final String summary;
        public final long createdAtMs;

        public PendingOp(String kind, String key, String origin, String path, String bodyJson, String summary, long createdAtMs) {
            this.kind = kind;
            this.key = key;
            this.origin = origin;
            this.path = path;
            this.bodyJson = bodyJson;
            this.summary = summary;
            this.createdAtMs = createdAtMs;
        }
    }

    private final SharedPreferences prefs;

    public PendingOpStore(Context ctx) {
        this.prefs = ctx.getApplicationContext().getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
    }

    public synchronized PendingOp load(String kind, String expectedOrigin) {
        String raw = prefs.getString("op_" + kind, "");
        if (raw == null || raw.isEmpty()) return null;
        try {
            JSONObject o = new JSONObject(raw);
            String k = o.optString("key", "");
            String orig = o.optString("origin", "");
            String path = o.optString("path", "");
            String body = o.optString("bodyJson", "");
            String sum = o.optString("summary", "");
            long at = o.optLong("createdAtMs", 0L);
            if (k.isEmpty() || path.isEmpty() || body.isEmpty() || at <= 0L) return null;
            if (expectedOrigin != null && !expectedOrigin.equals(orig)) return null;
            return new PendingOp(kind, k, orig, path, body, sum, at);
        } catch (Throwable ignored) {
            return null;
        }
    }

    /** 写入并立刻读回核对；落盘或校验失败返回 null，调用方必须禁止发出网络请求 */
    public synchronized PendingOp saveAndVerify(String kind, String key, String origin, String path, JSONObject body, String summary) {
        if (kind == null || key == null || key.isEmpty() || origin == null || origin.isEmpty() || path == null || body == null) {
            return null;
        }
        String bodyStr = body.toString();
        long now = System.currentTimeMillis();
        JSONObject record = new JSONObject();
        try {
            record.put("key", key);
            record.put("origin", origin);
            record.put("path", path);
            record.put("bodyJson", bodyStr);
            record.put("summary", summary == null ? "" : summary);
            record.put("createdAtMs", now);
        } catch (Throwable ignored) {
            return null;
        }
        boolean ok;
        try {
            ok = prefs.edit().putString("op_" + kind, record.toString()).commit();
        } catch (Throwable ignored) {
            return null;
        }
        if (!ok) return null;
        PendingOp verified = load(kind, origin);
        if (verified == null
                || !key.equals(verified.key)
                || !path.equals(verified.path)
                || !bodyStr.equals(verified.bodyJson)) {
            return null;
        }
        return verified;
    }

    public synchronized PendingOp prepareExtend(String origin, int sessionId, int expectedTotal, String extendMode, String summary) {
        PendingOp existing = load(KIND_EXTEND, origin);
        if (existing != null) return null; // 上一笔加钟未确认时严禁另开新编号
        String key = UUID.randomUUID().toString();
        JSONObject body = new JSONObject();
        try {
            body.put("clientKey", key);
            body.put("expectedTotal", expectedTotal);
            if (extendMode != null && !extendMode.isEmpty()) {
                body.put("extendMode", extendMode);
            }
        } catch (Throwable ignored) {
            return null;
        }
        return saveAndVerify(KIND_EXTEND, key, origin, "/api/room-terminal/sessions/" + sessionId + "/extend", body, summary);
    }

    public synchronized PendingOp prepareOrReuseCall(String origin, String note) {
        PendingOp existing = load(KIND_CALL, origin);
        if (existing != null) return existing;
        String key = UUID.randomUUID().toString();
        JSONObject body = new JSONObject();
        try {
            body.put("clientKey", key);
            body.put("target", "service");
            body.put("note", note == null ? "" : note);
        } catch (Throwable ignored) {
            return null;
        }
        return saveAndVerify(KIND_CALL, key, origin, "/api/room-terminal/calls", body, "一键呼叫服务");
    }

    public synchronized PendingOp prepareBind(String origin, int spaceId, boolean replace, String roomLabel) {
        PendingOp existing = load(KIND_BIND, origin);
        if (existing != null) return existing;
        String key = PanelLogic.generateDeviceKey();
        JSONObject body = new JSONObject();
        try {
            body.put("deviceKey", key);
            body.put("spaceId", spaceId);
            body.put("replace", replace);
        } catch (Throwable ignored) {
            return null;
        }
        return saveAndVerify(KIND_BIND, key, origin, "/api/room-terminal/bind", body, "绑定房间 " + roomLabel);
    }

    public synchronized void clearIfMatches(String kind, String key) {
        PendingOp cur = load(kind, null);
        if (cur != null && cur.key.equals(key)) {
            prefs.edit().remove("op_" + kind).commit();
        }
    }

    public synchronized void clearAll() {
        prefs.edit().clear().commit();
    }
}
