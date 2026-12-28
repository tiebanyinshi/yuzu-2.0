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
 * - 免账号登录：自动携带同源 Origin（通过服务端 CSRF 校验）与持久化 1 年期设备钥匙（yuzu_panel_device）；
 * - 每次响应自动捕获 Set-Cookie 并落盘（同步兼容 v2.0.0 旧登录向设备钥匙平滑迁移），同时按 serverTime 校准本机服务器时钟偏移；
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

        public boolean isNotBound() {
            return !networkError && status == 409 && "TERMINAL_NOT_BOUND".equals(errorCode);
        }

        public boolean isAccountOff() {
            return !networkError && status == 403 && "TERMINAL_ACCOUNT_OFF".equals(errorCode);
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
            if (status == 401) return "设备尚未配对，请在后台输入 6 位设备码绑定房间";
            if (status == 403) return "背后的终端号账号已停用或无「包房终端」权限，请联系店长处理";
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

    public ApiResponse fetchPanelDeviceState() {
        return request("GET", "/api/room-terminal/panel-device", null, true);
    }

    public ApiResponse enrollPanelDevice() {
        return request("POST", "/api/room-terminal/panel-device/enroll", "{}", true);
    }

    public ApiResponse adoptPanelDevice(String clientKey) {
        JSONObject body = new JSONObject();
        try {
            if (clientKey != null && !clientKey.trim().isEmpty()) {
                body.put("clientKey", clientKey.trim());
            }
        } catch (Throwable ignored) {
        }
        return request("POST", "/api/room-terminal/panel-device/adopt", body.toString(), true);
    }

    public ApiResponse fetchTerminalView() {
        return request("GET", "/api/room-terminal", null, true);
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
        boolean isRoomTerminal = path != null && path.startsWith("/api/room-terminal");
        if (isRoomTerminal) {
            String panelKey = config.getPanelDeviceKey();
            if (!panelKey.isEmpty()) {
                sb.append("yuzu_panel_device=").append(panelKey);
                return sb.toString();
            }
        }
        // 仅在尚未持有 yuzu_panel_device 时附带旧版登录 Cookie，供 v2.0.0 -> v2.1.0 首次启动自动 adopt 平滑切换
        String sid = config.getSessionToken();
        if (!sid.isEmpty()) {
            sb.append("yuzu_sid=").append(sid);
        }
        if (isRoomTerminal) {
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
            String panelKey = PanelLogic.extractCookieValue(setCookies, "yuzu_panel_device");
            if (panelKey != null && !panelKey.isEmpty()) {
                config.setPanelDeviceKey(panelKey);
            }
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
