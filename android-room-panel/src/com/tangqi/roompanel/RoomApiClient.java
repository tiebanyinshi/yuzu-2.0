package com.tangqi.roompanel;

import android.os.Build;
import android.os.SystemClock;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * 纯原生 HTTPS JSON 客户端：
 * - 零第三方网络库依赖、极低内存占用；
 * - 自动携带同源 Origin（通过服务端 CSRF 校验）与持久化 Cookie（yuzu_sid + yuzu_room_terminal）；
 * - 每次响应自动捕获 Set-Cookie 并落盘，同时按 serverTime 校准本机服务器时钟偏移；
 * - 严格区分「服务端明确拒绝」与「结果待确认（断网/超时/5xx/回包中断）」。
 */
public final class RoomApiClient {

    private static final int CONNECT_TIMEOUT_MS = 8000;
    private static final int READ_TIMEOUT_MS = 10000;
    private static final int MAX_BODY_BYTES = 512 * 1024;

    public static final class ApiResponse {
        public final int status;
        public final JSONObject json;
        public final String errorCode;
        public final String errorMessage;
        public final boolean networkError;

        public ApiResponse(int status, JSONObject json, String errorCode, String errorMessage, boolean networkError) {
            this.status = status;
            this.json = json;
            this.errorCode = errorCode == null ? "" : errorCode;
            this.errorMessage = errorMessage == null ? "" : errorMessage;
            this.networkError = networkError;
        }

        public boolean isOk() {
            return !networkError && status >= 200 && status < 300 && json != null && errorCode.isEmpty();
        }

        public boolean isUnauthorized() {
            return !networkError && (status == 401 || "UNAUTHORIZED".equals(errorCode));
        }

        public boolean isUncertain() {
            return networkError || PanelLogic.isUncertainHttpStatus(status) || (status >= 200 && status < 300 && json == null);
        }

        public boolean isDefiniteRejection() {
            return !isOk() && !isUncertain();
        }

        public String displayError(String fallback) {
            if (errorMessage != null && !errorMessage.isEmpty()) return errorMessage;
            if (networkError) return "网络连接失败，请检查门店 Wi-Fi 或网线";
            if (status >= 500) return "门店服务器正在重启或维护（HTTP " + status + "）";
            if (status == 401) return "终端登录已失效，请重新登录终端号";
            if (status == 403) return "该账号没有「包房终端」权限";
            return fallback;
        }
    }

    private final PanelConfig config;
    private volatile long serverClockOffsetMs = 0L;
    private volatile boolean clockCalibrated = false;

    public RoomApiClient(PanelConfig config) {
        this.config = config;
    }

    public long currentServerNowMs() {
        if (!clockCalibrated) return System.currentTimeMillis();
        return SystemClock.elapsedRealtime() + serverClockOffsetMs;
    }

    private void calibrateServerClock(JSONObject json) {
        if (json == null) return;
        String serverTime = json.optString("serverTime", "");
        if (serverTime.isEmpty()) serverTime = json.optString("time", "");
        long ms = PanelLogic.parseIsoUtcMs(serverTime);
        if (ms > 0L) {
            serverClockOffsetMs = ms - SystemClock.elapsedRealtime();
            clockCalibrated = true;
        }
    }

    public ApiResponse ping() {
        return request("GET", "/api/ping", null, false);
    }

    public ApiResponse login(String username, String password) {
        JSONObject body = new JSONObject();
        try {
            body.put("username", username == null ? "" : username.trim());
            body.put("password", password == null ? "" : password);
        } catch (Throwable ignored) {
        }
        return request("POST", "/api/auth/login", body.toString(), true);
    }

    public ApiResponse logout() {
        ApiResponse res = request("POST", "/api/auth/logout", "{}", true);
        config.clearSessionOnly();
        return res;
    }

    public ApiResponse changePassword(String currentPassword, String newPassword) {
        JSONObject body = new JSONObject();
        try {
            body.put("currentPassword", currentPassword == null ? "" : currentPassword);
            body.put("newPassword", newPassword == null ? "" : newPassword);
        } catch (Throwable ignored) {
        }
        return request("POST", "/api/auth/change-password", body.toString(), true);
    }

    public ApiResponse fetchTerminalView() {
        return request("GET", "/api/room-terminal", null, true);
    }

    public ApiResponse fetchBindOptions() {
        return request("GET", "/api/room-terminal/rooms", null, true);
    }

    public ApiResponse postRaw(String path, String bodyJson) {
        return request("POST", path, bodyJson == null ? "{}" : bodyJson, true);
    }

    public ApiResponse lookupTechnician(String rawInput) {
        String clean = rawInput == null ? "" : rawInput.trim();
        String uid = PanelLogic.normalizeCardUidIfMatch(clean);
        try {
            if (!uid.isEmpty()) {
                ApiResponse byUid = request("GET", "/api/room-terminal/technician?uid=" + URLEncoder.encode(uid, "UTF-8"), null, true);
                if (byUid.isOk() || byUid.status != 404) {
                    return byUid;
                }
            }
            return request("GET", "/api/room-terminal/technician?code=" + URLEncoder.encode(clean, "UTF-8"), null, true);
        } catch (Throwable e) {
            return new ApiResponse(0, null, "ENCODE_ERROR", e.getMessage(), true);
        }
    }

    public ApiResponse startSession(int sessionId, int technicianId, String tagCode) {
        JSONObject body = new JSONObject();
        try {
            body.put("technicianId", technicianId);
            body.put("tagCode", PanelLogic.normalizeTagCode(tagCode));
        } catch (Throwable ignored) {
        }
        return request("POST", "/api/room-terminal/sessions/" + sessionId + "/start", body.toString(), true);
    }

    public ApiResponse finishSession(int sessionId) {
        return request("POST", "/api/room-terminal/sessions/" + sessionId + "/finish", "{}", true);
    }

    public ApiResponse cancelCall(int callId) {
        return request("POST", "/api/room-terminal/calls/" + callId + "/cancel", "{}", true);
    }

    public ApiResponse fetchRemoteConfig() {
        return request("GET", "/apps/room-panel/config.json", null, false);
    }

    public ApiResponse fetchOtaManifest() {
        return request("GET", "/apps/room-panel/latest.json", null, false);
    }

    private ApiResponse request(String method, String path, String bodyJson, boolean withAuth) {
        String origin = config.getServerOrigin();
        HttpURLConnection conn = null;
        try {
            URL url = new URL(origin + path);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod(method);
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setUseCaches(false);
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("Cache-Control", "no-store");
            conn.setRequestProperty("User-Agent", "TangqiRoomPanel/" + PanelConfig.APP_VERSION_NAME + " (Android " + Build.VERSION.RELEASE + ")");
            if (!"GET".equals(method) && !"HEAD".equals(method)) {
                conn.setRequestProperty("Origin", origin);
                conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
            }
            if (withAuth) {
                String cookieHeader = buildCookieHeader(path);
                if (!cookieHeader.isEmpty()) {
                    conn.setRequestProperty("Cookie", cookieHeader);
                }
            }
            if (bodyJson != null) {
                byte[] bytes = bodyJson.getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream out = conn.getOutputStream()) {
                    out.write(bytes);
                }
            }

            int status = conn.getResponseCode();
            if (withAuth) {
                captureSetCookies(conn);
            }
            InputStream stream = (status >= 200 && status < 400) ? conn.getInputStream() : conn.getErrorStream();
            String rawText = readStream(stream);
            JSONObject json = null;
            if (rawText != null && !rawText.trim().isEmpty()) {
                try {
                    json = new JSONObject(rawText);
                } catch (Throwable ignored) {
                }
            }
            if (status >= 200 && status < 300 && json != null) {
                calibrateServerClock(json);
            }
            String errCode = "";
            String errMsg = "";
            if (json != null) {
                JSONObject errObj = json.optJSONObject("error");
                if (errObj != null) {
                    errCode = errObj.optString("code", "");
                    errMsg = errObj.optString("message", "");
                }
            }
            return new ApiResponse(status, json, errCode, errMsg, false);
        } catch (Throwable e) {
            return new ApiResponse(0, null, "NETWORK_ERROR", e.getMessage(), true);
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private String buildCookieHeader(String path) {
        StringBuilder sb = new StringBuilder();
        String sid = config.getSessionToken();
        if (!sid.isEmpty()) {
            sb.append("yuzu_sid=").append(sid);
        }
        if (path != null && path.startsWith("/api/room-terminal")) {
            String dev = config.getDeviceKey();
            if (!dev.isEmpty()) {
                if (sb.length() > 0) sb.append("; ");
                sb.append("yuzu_room_terminal=").append(dev);
            }
        }
        return sb.toString();
    }

    private void captureSetCookies(HttpURLConnection conn) {
        try {
            Map<String, List<String>> headers = conn.getHeaderFields();
            if (headers == null) return;
            List<String> setCookies = new ArrayList<String>();
            for (Map.Entry<String, List<String>> e : headers.entrySet()) {
                if (e.getKey() != null && "set-cookie".equalsIgnoreCase(e.getKey()) && e.getValue() != null) {
                    setCookies.addAll(e.getValue());
                }
            }
            if (setCookies.isEmpty()) return;
            String sid = PanelLogic.extractCookieValue(setCookies, "yuzu_sid");
            if (sid != null) {
                config.setSessionToken(sid);
            }
            String devKey = PanelLogic.extractCookieValue(setCookies, "yuzu_room_terminal");
            if (devKey != null && !devKey.isEmpty()) {
                config.setDeviceKey(devKey);
            }
        } catch (Throwable ignored) {
        }
    }

    private static String readStream(InputStream is) {
        if (is == null) return "";
        try {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            int total = 0;
            while ((n = is.read(buf)) > 0) {
                total += n;
                if (total > MAX_BODY_BYTES) break;
                bos.write(buf, 0, n);
            }
            return new String(bos.toByteArray(), StandardCharsets.UTF_8);
        } catch (Throwable ignored) {
            return "";
        } finally {
            try {
                is.close();
            } catch (Throwable ignored) {
            }
        }
    }
}
