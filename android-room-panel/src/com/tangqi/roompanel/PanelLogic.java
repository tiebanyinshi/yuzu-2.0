package com.tangqi.roompanel;

import java.net.URI;
import java.security.SecureRandom;
import java.util.Calendar;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 纯 Java 业务规则与工具集（零 Android 依赖，可在普通 JVM 上直接做自动化单元测试）：
 * - ISO-8601 UTC 时间戳解析（兼容 Android 5.0+，不依赖 API 26 java.time）；
 * - 金额整数分格式化、倒计时格式化、门店时区时钟显示；
 * - 同源地址归一化与防外域跳转校验；
 * - Set-Cookie 解析（准确提取 yuzu_sid 与 yuzu_room_terminal）；
 * - 4 节点精准语音提醒判定（距离下钟 5 分钟只提醒一次 + 到点下钟一次）；
 * - OTA 自更新包名/版本/文件名/SHA-256、撤回丢弃与失败上限策略。
 */
public final class PanelLogic {

    public static final int MAX_AUTO_UPDATE_FAILURES = 3;
    public static final long OTA_INSTALL_INFLIGHT_GUARD_MS = 120_000L;
    public static final long OTA_FAILURE_RETRY_COOLDOWN_MS = 15 * 60_000L;
    public static final long OTA_FOREGROUND_IDLE_MS = 120_000L;
    public static final long TIME_UP_GRACE_WINDOW_MS = 180_000L;
    public static final long REM5_MIN_LEFT_MS = 15_000L;
    /** 已绑房运行中持续断连满 60 秒才显示离线状态，短时抖动静默重连 */
    public static final long OFFLINE_NOTICE_DELAY_MS = 60_000L;
    public static final long POLL_PAIRING_MS = 4_000L;
    public static final long POLL_FOREGROUND_MS = 5_000L;
    public static final long POLL_BACKGROUND_MS = 20_000L;

    private static final Pattern ISO_UTC_PAT = Pattern.compile(
            "^(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2}):(\\d{2})(?:\\.(\\d{1,9}))?(Z|[+-]\\d{2}:?\\d{2})$");

    private static final Pattern DEVICE_KEY_PAT = Pattern.compile("^[A-Za-z0-9_-]{43}$");
    private static final Pattern UUID_PAT = Pattern.compile("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$");
    private static final Pattern PENDING_EXTEND_PATH_PAT = Pattern.compile("^/api/room-terminal/sessions/[0-9]+/extend$");
    private static final Pattern PAIR_CODE_PAT = Pattern.compile("^[2-9A-HJKMNP-Z]{6}$");
    private static final Pattern CARD_UID_HEX_PAT = Pattern.compile("^[0-9A-Fa-f]{8,64}$");
    private static final Pattern SAFE_APK_FILE_PAT = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._-]{0,119}\\.apk$");
    private static final Pattern SHA256_PAT = Pattern.compile("^[0-9a-f]{64}$");

    private static final char[] BASE64URL =
            "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".toCharArray();

    private PanelLogic() {
    }

    /** 解析 ISO-8601 时间字符串为 UTC 毫秒；解析失败返回 -1 */
    public static long parseIsoUtcMs(String iso) {
        if (iso == null) return -1L;
        Matcher m = ISO_UTC_PAT.matcher(iso.trim());
        if (!m.matches()) return -1L;
        try {
            int year = Integer.parseInt(m.group(1));
            int month = Integer.parseInt(m.group(2));
            int day = Integer.parseInt(m.group(3));
            int hour = Integer.parseInt(m.group(4));
            int min = Integer.parseInt(m.group(5));
            int sec = Integer.parseInt(m.group(6));
            int millis = 0;
            String frac = m.group(7);
            if (frac != null && !frac.isEmpty()) {
                String padded = (frac + "000").substring(0, 3);
                millis = Integer.parseInt(padded);
            }
            Calendar cal = Calendar.getInstance(TimeZone.getTimeZone("UTC"), Locale.US);
            cal.setLenient(false);
            cal.set(year, month - 1, day, hour, min, sec);
            cal.set(Calendar.MILLISECOND, millis);
            long utcMs = cal.getTimeInMillis();

            String tz = m.group(8);
            if (!"Z".equals(tz)) {
                int sign = tz.charAt(0) == '-' ? -1 : 1;
                String digits = tz.substring(1).replace(":", "");
                int offH = Integer.parseInt(digits.substring(0, 2));
                int offM = Integer.parseInt(digits.substring(2, 4));
                utcMs -= sign * ((offH * 60L) + offM) * 60_000L;
            }
            return utcMs;
        } catch (Throwable ignored) {
            return -1L;
        }
    }

    /** 格式化整数分为人民币元（如 19800 -> "¥198"，19850 -> "¥198.50"） */
    public static String formatYuan(int cents) {
        boolean neg = cents < 0;
        int abs = Math.abs(cents);
        int yuan = abs / 100;
        int rem = abs % 100;
        String body = rem == 0
                ? String.format(Locale.US, "¥%d", yuan)
                : String.format(Locale.US, "¥%d.%02d", yuan, rem);
        return neg ? ("-" + body) : body;
    }

    /** 格式化倒计时毫秒（正数 "84:59"，超时 "+02:15"） */
    public static String formatCountdown(long remainingMs) {
        boolean over = remainingMs < 0L;
        long totalSec = Math.abs(remainingMs) / 1000L;
        long mins = totalSec / 60L;
        long secs = totalSec % 60L;
        String text = String.format(Locale.US, "%02d:%02d", mins, secs);
        return over ? ("+" + text) : text;
    }

    /** 按北京时间（Asia/Shanghai，门店默认时区）格式化时钟 HH:mm 或 HH:mm:ss */
    public static String formatStoreTime(long utcMs, boolean withSeconds) {
        if (utcMs <= 0L) return "--:--";
        Calendar cal = Calendar.getInstance(TimeZone.getTimeZone("GMT+08:00"), Locale.US);
        cal.setTimeInMillis(utcMs);
        int h = cal.get(Calendar.HOUR_OF_DAY);
        int m = cal.get(Calendar.MINUTE);
        int s = cal.get(Calendar.SECOND);
        return withSeconds
                ? String.format(Locale.US, "%02d:%02d:%02d", h, m, s)
                : String.format(Locale.US, "%02d:%02d", h, m);
    }

    /** 提取规范的 scheme://host[:port]（仅允许 http / https，不含用户信息与非法字符） */
    public static String extractOrigin(String raw) {
        if (raw == null) return "";
        String s = raw.trim();
        if (s.isEmpty()) return "";
        if (!s.startsWith("http://") && !s.startsWith("https://")) {
            s = "https://" + s;
        }
        try {
            URI u = new URI(s);
            String scheme = u.getScheme();
            String host = u.getHost();
            if (scheme == null || host == null || host.isEmpty()) return "";
            if (u.getUserInfo() != null) return "";
            String lower = scheme.toLowerCase(Locale.US);
            if (!"https".equals(lower) && !"http".equals(lower)) return "";
            int port = u.getPort();
            if (port == 0 || port > 65535) return "";
            if (port > 0) {
                if (("https".equals(lower) && port == 443) || ("http".equals(lower) && port == 80)) {
                    return lower + "://" + host.toLowerCase(Locale.US);
                }
                return lower + "://" + host.toLowerCase(Locale.US) + ":" + port;
            }
            return lower + "://" + host.toLowerCase(Locale.US);
        } catch (Throwable ignored) {
            return "";
        }
    }

    /** 仅允许同源绝对地址或以单个 / 开头的站内路径，严防 //外域 协议相对跳转 */
    public static String resolveSameOriginUrl(String origin, String candidate) {
        String cleanOrigin = extractOrigin(origin);
        if (cleanOrigin.isEmpty() || candidate == null) return "";
        String c = candidate.trim();
        if (c.isEmpty()) return "";
        if (c.startsWith("/")) {
            if (c.startsWith("//") || c.contains("\\")) return "";
            return cleanOrigin + c;
        }
        String candOrigin = extractOrigin(c);
        if (cleanOrigin.equalsIgnoreCase(candOrigin)) {
            return c;
        }
        return "";
    }

    public static boolean isHttpsOrigin(String origin) {
        String clean = extractOrigin(origin);
        return clean.startsWith("https://");
    }

    /** 校验目标 URL 是否与门店服务器严格同源（用于 WebView 防跨站导航，保护 JavascriptInterface） */
    public static boolean isSameOriginUrl(String expectedOrigin, String targetUrl) {
        String base = extractOrigin(expectedOrigin);
        String target = extractOrigin(targetUrl);
        return !base.isEmpty() && !target.isEmpty() && base.equalsIgnoreCase(target);
    }

    /** 校验操作编号是否为标准 UUID 字符串 */
    public static boolean isValidUuid(String raw) {
        return raw != null && UUID_PAT.matcher(raw.trim()).matches();
    }

    /** R15：校验「结果待确认」路径白名单（仅允许加钟或一键呼叫接口，严防伪造路径） */
    public static boolean isAllowedPendingOpPath(String kind, String path) {
        if (kind == null || path == null) return false;
        if ("extend".equals(kind)) {
            return PENDING_EXTEND_PATH_PAT.matcher(path).matches();
        }
        if ("call".equals(kind)) {
            return "/api/room-terminal/calls".equals(path);
        }
        return false;
    }

    /** 生成符合服务端 DEVICE_KEY_PATTERN（32 字节 base64url，43 位）的随机设备钥匙 */
    public static String generateDeviceKey() {
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        return encodeBase64UrlNoPad(bytes);
    }

    public static boolean isValidDeviceKey(String key) {
        return key != null && DEVICE_KEY_PAT.matcher(key).matches();
    }

    /** 校验 6 位免登配对设备码（去掉易混淆字符 0/1/I/L/O，与服务端 GM_PAIR_CODE_PATTERN 同口径） */
    public static boolean isValidPairCode(String code) {
        return code != null && PAIR_CODE_PAT.matcher(code).matches();
    }

    /** 6 位设备码按 3+3 分组展示（如 K7Q3MF -> K7Q 3MF） */
    public static String formatPairCode(String code) {
        if (code == null) return "";
        String clean = code.trim().toUpperCase(Locale.US);
        if (clean.length() == 6) {
            return clean.substring(0, 3) + " " + clean.substring(3);
        }
        return clean;
    }

    /** 判断当前设备配对状态是否需要向服务端发起 POST /panel-device/enroll 领新码 */
    public static boolean shouldEnrollPairCode(String state, long expiresAtMs, long serverNowMs) {
        if (state == null || state.isEmpty() || "none".equals(state) || "ended".equals(state)) {
            return true;
        }
        return "pending".equals(state) && expiresAtMs > 0L && serverNowMs > 0L && expiresAtMs <= serverNowMs;
    }

    /** 计算当前 6 位设备码剩余有效分钟数（向上取整，最低 0） */
    public static int pairCodeMinutesLeft(long expiresAtMs, long serverNowMs) {
        if (expiresAtMs <= 0L || serverNowMs <= 0L) return 0;
        long diff = expiresAtMs - serverNowMs;
        if (diff <= 0L) return 0;
        return (int) ((diff + 59_999L) / 60_000L);
    }

    public static String encodeBase64UrlNoPad(byte[] data) {
        StringBuilder sb = new StringBuilder((data.length * 4 + 2) / 3);
        int i = 0;
        while (i < data.length) {
            int b0 = data[i++] & 0xff;
            int b1 = i < data.length ? (data[i++] & 0xff) : -1;
            int b2 = i < data.length ? (data[i++] & 0xff) : -1;
            sb.append(BASE64URL[(b0 >> 2) & 0x3f]);
            sb.append(BASE64URL[((b0 & 0x03) << 4) | (b1 >= 0 ? ((b1 >> 4) & 0x0f) : 0)]);
            if (b1 >= 0) {
                sb.append(BASE64URL[((b1 & 0x0f) << 2) | (b2 >= 0 ? ((b2 >> 6) & 0x03) : 0)]);
            }
            if (b2 >= 0) {
                sb.append(BASE64URL[b2 & 0x3f]);
            }
        }
        return sb.toString();
    }

    /** 判断输入是否像 IC/ID 卡芯片号（去除冒号横杠后 8–64 位十六进制） */
    public static String normalizeCardUidIfMatch(String raw) {
        if (raw == null) return "";
        String cleaned = raw.trim().replace(":", "").replace("-", "").replace(" ", "");
        if (CARD_UID_HEX_PAT.matcher(cleaned).matches()) {
            return cleaned.toUpperCase(Locale.US);
        }
        return "";
    }

    /** 规范化手牌输入（全角转半角 + 去空格 + 大写） */
    public static String normalizeTagCode(String raw) {
        if (raw == null) return "";
        StringBuilder sb = new StringBuilder(raw.length());
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (c == 0x3000) c = ' ';
            else if (c >= 0xFF01 && c <= 0xFF5E) c = (char) (c - 0xFEE0);
            if (!Character.isWhitespace(c)) {
                sb.append(Character.toUpperCase(c));
            }
        }
        return sb.toString();
    }

    /** 从多条 Set-Cookie 响应头中提取指定名称的 Cookie 值；未出现返回 null，显式清空返回 "" */
    public static String extractCookieValue(List<String> setCookieHeaders, String cookieName) {
        if (setCookieHeaders == null || cookieName == null) return null;
        String found = null;
        String prefix = cookieName + "=";
        for (String header : setCookieHeaders) {
            if (header == null) continue;
            String firstPart = header.split(";", 2)[0].trim();
            if (firstPart.startsWith(prefix)) {
                found = firstPart.substring(prefix.length()).trim();
            }
        }
        return found;
    }

    /** 定时语音提醒评估结果（严格区分「距下钟 5 分钟」与「到点下钟」） */
    public enum TimerVoiceCue {
        NONE,
        REMIND_BEFORE_END,
        TIME_UP
    }

    /**
     * 判定单张上钟中的钟单当前时刻是否命中定时语音播报节点：
     * - 非上钟中、正在暂停、或没有计划下钟时间：绝不播报；
     * - 剩余时间在 (15 秒, remindMinutes * 60 秒] 区间内 → REMIND_BEFORE_END（去重键 rem5:<id>:<plannedEndMs>，只提醒一次）；
     * - 剩余时间在 [-3 分钟, 0] 区间内 → TIME_UP（去重键 end0:<id>:<plannedEndMs>，到点提醒一次）。
     */
    public static TimerVoiceCue evaluateTimerCue(
            boolean isServing,
            boolean isPaused,
            long plannedEndMs,
            long serverNowMs,
            int remindMinutes) {
        if (!isServing || isPaused || plannedEndMs <= 0L || serverNowMs <= 0L) {
            return TimerVoiceCue.NONE;
        }
        long remainingMs = plannedEndMs - serverNowMs;
        long remindWindowMs = Math.max(1, remindMinutes) * 60_000L;
        if (remainingMs <= 0L && remainingMs >= -TIME_UP_GRACE_WINDOW_MS) {
            return TimerVoiceCue.TIME_UP;
        }
        if (remainingMs > REM5_MIN_LEFT_MS && remainingMs <= remindWindowMs) {
            return TimerVoiceCue.REMIND_BEFORE_END;
        }
        return TimerVoiceCue.NONE;
    }

    public static String voiceDedupKey(TimerVoiceCue cue, int sessionId, long plannedEndMs) {
        if (cue == TimerVoiceCue.REMIND_BEFORE_END) {
            return "rem5:" + sessionId + ":" + plannedEndMs;
        }
        if (cue == TimerVoiceCue.TIME_UP) {
            return "end0:" + sessionId + ":" + plannedEndMs;
        }
        return "";
    }

    /** 替换云端话术模板变量（{techNo} {itemName} {minutes} {modeLabel} {remindMin}） */
    public static String renderVoiceTemplate(
            String template,
            String techNo,
            String itemName,
            int minutes,
            String modeLabel,
            int remindMin) {
        if (template == null || template.trim().isEmpty()) return "";
        return template
                .replace("{techNo}", techNo == null ? "" : techNo)
                .replace("{itemName}", itemName == null ? "" : itemName)
                .replace("{minutes}", String.valueOf(minutes))
                .replace("{modeLabel}", modeLabel == null ? "" : modeLabel)
                .replace("{remindMin}", String.valueOf(remindMin));
    }

    /** 判断 HTTP 状态是否属于「结果待确认」（可能服务端已生效但回包未达） */
    public static boolean isUncertainHttpStatus(int status) {
        return status <= 0 || status == 408 || status == 429 || status >= 500;
    }

    /** v2.0.0 旧登录向免账号设备钥匙平滑迁移（/panel-device/adopt）的结果分类 */
    public enum AdoptOutcome {
        /** 服务端已确认 bound 且本机已成功落盘非空 yuzu_panel_device，可安全清理旧凭证 */
        CONFIRMED,
        /** 结果待确认（断网/超时/5xx/429 或 2xx 但未落盘新钥匙）：必须保留旧凭证与同一 clientKey 原样重试，绝不转去领新号 */
        RETRY_KEEP_LEGACY,
        /** 服务端明确业务拒绝（4xx，如旧登录失效或该房已另绑设备）：可清理旧凭证并转入 6 位设备码配对 */
        FALLBACK_ENROLL
    }

    public static AdoptOutcome classifyAdoptResult(
            int status,
            boolean networkError,
            String errorCode,
            boolean hasSavedPanelKey,
            String resultState) {
        if (networkError || isUncertainHttpStatus(status)) {
            return AdoptOutcome.RETRY_KEEP_LEGACY;
        }
        if (status >= 200 && status < 300 && (errorCode == null || errorCode.isEmpty())) {
            if (hasSavedPanelKey && "bound".equals(resultState)) {
                return AdoptOutcome.CONFIRMED;
            }
            // 回包截断或响应头丢失 Set-Cookie：按结果待确认保留旧凭证并原样重试恢复
            return AdoptOutcome.RETRY_KEEP_LEGACY;
        }
        return AdoptOutcome.FALLBACK_ENROLL;
    }

    /** 为 /room-terminal 云端热页自动附带 ?panel=1，保证 WebView 走免账号设备配对入口而非旧登录页 */
    public static String appendPanelQueryParam(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return "";
        String url = rawUrl.trim();
        int hashIdx = url.indexOf('#');
        String hash = hashIdx >= 0 ? url.substring(hashIdx) : "";
        String beforeHash = hashIdx >= 0 ? url.substring(0, hashIdx) : url;
        int qIdx = beforeHash.indexOf('?');
        String base = qIdx >= 0 ? beforeHash.substring(0, qIdx) : beforeHash;
        String query = qIdx >= 0 ? beforeHash.substring(qIdx + 1) : "";
        if (!base.endsWith("/room-terminal") && !base.endsWith("/room-terminal/")) {
            return url;
        }
        if (!query.isEmpty()) {
            for (String part : query.split("&")) {
                if (part.startsWith("panel=")) {
                    return url;
                }
            }
            return base + "?" + query + "&panel=1" + hash;
        }
        return base + "?panel=1" + hash;
    }

    /** 判定当前加载的是否为包房钟控专用轻量化云端热页（用于白屏/旧版回退校验） */
    public static boolean isDedicatedRoomPanelWebUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return false;
        String url = rawUrl.trim();
        int hashIdx = url.indexOf('#');
        if (hashIdx >= 0) url = url.substring(0, hashIdx);
        int qIdx = url.indexOf('?');
        if (qIdx >= 0) url = url.substring(0, qIdx);
        String lower = url.toLowerCase(Locale.US);
        return lower.contains("/room-panel/")
                || lower.endsWith("/room-panel")
                || lower.contains("/apps/room-panel/web/");
    }

    /** 为云端热页地址追加或替换 _sync=<tag> 防缓存参数（保留原有 query 与 hash） */
    public static String appendCacheBustParam(String rawUrl, String tag) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return "";
        String cleanTag = tag == null ? "" : tag.trim();
        if (cleanTag.isEmpty()) return rawUrl.trim();
        String url = rawUrl.trim();
        int hashIdx = url.indexOf('#');
        String hash = hashIdx >= 0 ? url.substring(hashIdx) : "";
        String beforeHash = hashIdx >= 0 ? url.substring(0, hashIdx) : url;
        int qIdx = beforeHash.indexOf('?');
        String base = qIdx >= 0 ? beforeHash.substring(0, qIdx) : beforeHash;
        String query = qIdx >= 0 ? beforeHash.substring(qIdx + 1) : "";

        StringBuilder sb = new StringBuilder();
        if (!query.isEmpty()) {
            for (String part : query.split("&")) {
                if (part.isEmpty() || part.startsWith("_sync=")) continue;
                if (sb.length() > 0) sb.append('&');
                sb.append(part);
            }
        }
        if (sb.length() > 0) sb.append('&');
        sb.append("_sync=").append(cleanTag);
        return base + "?" + sb.toString() + hash;
    }

    /** 判定 /api/ping 返回的服务端版本/提交/前端入口是否发生变化（首次记录不误判为变更） */
    public static boolean hasCloudBuildChanged(
            String prevVersion,
            String prevCommit,
            String prevClient,
            String newVersion,
            String newCommit,
            String newClient) {
        if (isNonEmptyDifferent(prevCommit, newCommit)) return true;
        if (isNonEmptyDifferent(prevVersion, newVersion)) return true;
        return isNonEmptyDifferent(prevClient, newClient);
    }

    /** 判定 /apps/room-panel/config.json 的 configVersion 是否发生热更新 */
    public static boolean hasRemoteConfigRevisionChanged(String prevConfigVer, String newConfigVer) {
        return isNonEmptyDifferent(prevConfigVer, newConfigVer);
    }

    private static boolean isNonEmptyDifferent(String prev, String next) {
        String a = prev == null ? "" : prev.trim();
        String b = next == null ? "" : next.trim();
        return !a.isEmpty() && !b.isEmpty() && !a.equals(b);
    }

    /** 从 CookieManager.getCookie(url) 返回的 "k1=v1; k2=v2" 字符串中提取指定 Cookie 值 */
    public static String extractCookieFromHeader(String cookieHeader, String cookieName) {
        if (cookieHeader == null || cookieHeader.trim().isEmpty() || cookieName == null || cookieName.isEmpty()) {
            return "";
        }
        String prefix = cookieName + "=";
        String found = "";
        for (String seg : cookieHeader.split(";")) {
            String trimmed = seg.trim();
            if (trimmed.startsWith(prefix)) {
                found = trimmed.substring(prefix.length()).trim();
            }
        }
        return found;
    }

    /** 构造写入 Android CookieManager 的 Set-Cookie 字符串（自动按 HTTPS 补 Secure） */
    public static String buildCookieSetHeader(String name, String value, String path, boolean secure, long maxAgeSeconds) {
        StringBuilder sb = new StringBuilder();
        sb.append(name).append('=').append(value == null ? "" : value.trim());
        sb.append("; Path=").append((path == null || path.isEmpty()) ? "/" : path);
        if (maxAgeSeconds >= 0L) {
            sb.append("; Max-Age=").append(maxAgeSeconds);
        }
        if (secure) {
            sb.append("; Secure");
        }
        return sb.toString();
    }

    // ───────────────────────── OTA 自更新校验策略 ─────────────────────────

    public static String otaRejectReason(
            String ownPackage,
            String manifestPackage,
            long offeredVersionCode,
            long installedVersionCode,
            String fileName,
            String sha256) {
        if (ownPackage == null || !ownPackage.equals(manifestPackage)) {
            return "包名不匹配";
        }
        if (offeredVersionCode <= installedVersionCode) {
            return "latest";
        }
        if (fileName == null || !SAFE_APK_FILE_PAT.matcher(fileName).matches() || fileName.contains("..")) {
            return "安装包文件名不合法";
        }
        if (sha256 == null || !SHA256_PAT.matcher(sha256.toLowerCase(Locale.US)).matches()) {
            return "缺少合法 SHA-256 校验值";
        }
        return null;
    }

    /**
     * 已下载等待安装的缓存包是否保留（与 android-store-app UpdatePolicy.keepStaged 同口径）：
     * 只有云端清单仍在发布同一个 versionCode 且清单合法时才保留；若云端撤回、回退或换了版本则立即丢弃。
     */
    public static boolean keepStagedOta(long stagedVersionCode, long offeredVersionCode, String rejectReason) {
        return stagedVersionCode > 0L && stagedVersionCode == offeredVersionCode && rejectReason == null;
    }

    public static boolean mayAutoInstallOta(long offeredVersionCode, long failedVersionCode, int failedCount) {
        return offeredVersionCode != failedVersionCode || failedCount < MAX_AUTO_UPDATE_FAILURES;
    }

    public static int failuresAfterOta(long offeredVersionCode, long failedVersionCode, int failedCount) {
        return offeredVersionCode == failedVersionCode ? (failedCount + 1) : 1;
    }

    public static boolean isForceUpdatePrompt(long installedVersionCode, long minVersionCode, boolean forcePrompt) {
        return forcePrompt || (minVersionCode > 0L && installedVersionCode < minVersionCode);
    }

    /**
     * 判定当前时刻是否允许自动触发已校验就绪的 OTA 安装（手动点顶栏「立即升级」不受空闲与冷却限制）：
     * 1. 未超过同版本自动安装失败上限（MAX_AUTO_UPDATE_FAILURES = 3）；
     * 2. 当前未处于「后台被系统降级为待人工确认」的等待态（防每秒重复建 PackageInstaller 会话）；
     * 3. 距上次发起安装会话已满 OTA_INSTALL_INFLIGHT_GUARD_MS（防系统安装中或确认窗打开期间重入）；
     * 4. 上次同版本自动安装失败或取消后需满足 OTA_FAILURE_RETRY_COOLDOWN_MS 冷却；
     * 5. 后台自动触发仅允许 Android 12+（sdkInt >= 31）或已激活 Device Owner 的设备；
     * 6. 前台自动触发需满足连续无触控/按键空闲满 OTA_FOREGROUND_IDLE_MS，不打断正在操作的技师。
     */
    public static boolean shouldAutoTriggerOtaInstall(
            int sdkInt,
            boolean isDeviceOwner,
            boolean inBackground,
            long foregroundIdleMs,
            boolean waitingUserConfirm,
            long nowElapsedMs,
            long installAttemptStartedAtMs,
            long lastFailureElapsedMs,
            long offeredVersionCode,
            long failedVersionCode,
            int failedCount) {
        if (!mayAutoInstallOta(offeredVersionCode, failedVersionCode, failedCount)) {
            return false;
        }
        if (waitingUserConfirm) {
            return false;
        }
        if (installAttemptStartedAtMs > 0L && nowElapsedMs >= installAttemptStartedAtMs
                && (nowElapsedMs - installAttemptStartedAtMs) < OTA_INSTALL_INFLIGHT_GUARD_MS) {
            return false;
        }
        if (lastFailureElapsedMs > 0L && offeredVersionCode == failedVersionCode
                && nowElapsedMs >= lastFailureElapsedMs
                && (nowElapsedMs - lastFailureElapsedMs) < OTA_FAILURE_RETRY_COOLDOWN_MS) {
            return false;
        }
        if (inBackground) {
            return isDeviceOwner || sdkInt >= 31;
        }
        return foregroundIdleMs >= OTA_FOREGROUND_IDLE_MS;
    }

    /** 已绑房运行中是否已持续断连满 60 秒，需要提示离线状态 */
    public static boolean shouldShowBoundOfflineNotice(boolean offline, long offlineSinceElapsedMs, long nowElapsedMs) {
        return offline
                && offlineSinceElapsedMs > 0L
                && nowElapsedMs >= offlineSinceElapsedMs
                && (nowElapsedMs - offlineSinceElapsedMs) >= OFFLINE_NOTICE_DELAY_MS;
    }

    /**
     * 计算原生后台守护服务的有效轮询间隔：
     * - 后台运行：20 秒低功耗同步与语音守护；
     * - 前台已绑房且正在运行云端热页（panel.js 自身每 5 秒同步）：原生降为 20 秒兜底，避免双端并发轮询放大弱网抖动；
     * - 前台原生模式未绑房：4 秒；已绑房：5 秒。
     */
    public static long effectivePollIntervalMs(
            boolean uiForeground,
            boolean cloudWebForeground,
            boolean hasPanelKey,
            boolean bound) {
        if (!uiForeground) return POLL_BACKGROUND_MS;
        if (cloudWebForeground && hasPanelKey && bound) return POLL_BACKGROUND_MS;
        return bound ? POLL_FOREGROUND_MS : POLL_PAIRING_MS;
    }

    /** 生成供 5 连击诊断弹窗与脚本桥展示的免点击静默更新就绪说明 */
    public static String describeSilentUpdateReadiness(
            int sdkInt,
            String releaseName,
            boolean canRequestInstall,
            boolean isDeviceOwner,
            String ownPackage,
            String installerPackage) {
        if (isDeviceOwner) {
            return "已就绪 ✓（Device Owner 模式，Android 7–14 全版本免点击静默升级）";
        }
        if (sdkInt >= 31) {
            if (!canRequestInstall) {
                return "未就绪（请先开启「允许本应用安装未知应用」权限）";
            }
            if (ownPackage != null && !ownPackage.isEmpty() && ownPackage.equals(installerPackage)) {
                return "已就绪 ✓（Android 12+ 自身安装来源，房间空闲自动免点击静默升级）";
            }
            String src = (installerPackage == null || installerPackage.trim().isEmpty())
                    ? "手动/ADB"
                    : installerPackage.trim();
            return "待激活（当前安装来源：" + src + "；完成 1 次云端自升级后即永久免点击静默升级）";
        }
        String rel = (releaseName == null || releaseName.trim().isEmpty()) ? ("API " + sdkInt) : releaseName.trim();
        return "需点确认（Android " + rel + " 普通应用不支持静默装；装机执行 dpm set-device-owner 可启用全自动静默）";
    }
}
