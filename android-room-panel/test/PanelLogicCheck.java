package com.tangqi.roompanel;

import java.util.Arrays;
import java.util.List;

/**
 * 纯 JVM 核心逻辑单元测试（不依赖 Android 设备，构建前与 --check 强制运行）：
 * 校验时间解析、金额与倒计时格式、同源地址安全归一化、Set-Cookie 提取、
 * 4 节点语音触发与去重、话术模板替换、OTA 在线自更新安全与撤回丢弃策略。
 */
public final class PanelLogicCheck {

    private static int passed = 0;

    private static void assertTrue(String name, boolean cond) {
        if (!cond) {
            throw new AssertionError("FAILED: " + name);
        }
        passed++;
    }

    private static void assertEq(String name, Object expected, Object actual) {
        if (expected == null ? actual != null : !expected.equals(actual)) {
            throw new AssertionError("FAILED: " + name + " | expected=" + expected + " actual=" + actual);
        }
        passed++;
    }

    public static void main(String[] args) {
        // 1. ISO-8601 时间解析（UTC 与 +08:00 等价）
        long tUtc = PanelLogic.parseIsoUtcMs("2026-12-28T12:30:45.500Z");
        long tBj = PanelLogic.parseIsoUtcMs("2026-12-28T20:30:45.5+08:00");
        assertTrue("ISO UTC valid", tUtc > 0L);
        assertEq("ISO UTC == +08:00", tUtc, tBj);
        assertEq("formatStoreTime with sec", "20:30:45", PanelLogic.formatStoreTime(tUtc, true));
        assertEq("formatStoreTime without sec", "20:30", PanelLogic.formatStoreTime(tUtc, false));
        assertEq("invalid ISO", -1L, PanelLogic.parseIsoUtcMs("not-a-date"));

        // 2. 金额与倒计时格式
        assertEq("yuan whole", "¥198", PanelLogic.formatYuan(19800));
        assertEq("yuan cents", "¥198.50", PanelLogic.formatYuan(19850));
        assertEq("countdown positive", "05:00", PanelLogic.formatCountdown(300_000L));
        assertEq("countdown overtime", "+02:15", PanelLogic.formatCountdown(-135_000L));

        // 3. 同源地址提取与防外域跳转
        assertEq("origin bare host", "https://sys.yuzusystem.xyz", PanelLogic.extractOrigin("sys.yuzusystem.xyz/room-terminal"));
        assertEq("origin default port stripped", "https://sys.yuzusystem.xyz", PanelLogic.extractOrigin("https://SYS.YUZUSYSTEM.XYZ:443/a"));
        assertEq("origin custom port kept", "http://192.168.1.10:3000", PanelLogic.extractOrigin("http://192.168.1.10:3000/api"));
        assertEq("origin rejects javascript", "", PanelLogic.extractOrigin("javascript:alert(1)"));
        assertEq("origin rejects userinfo", "", PanelLogic.extractOrigin("https://user:pass@sys.yuzusystem.xyz"));
        assertEq("same origin relative", "https://sys.yuzusystem.xyz/room-terminal",
                PanelLogic.resolveSameOriginUrl("https://sys.yuzusystem.xyz", "/room-terminal"));
        assertEq("same origin rejects protocol-relative", "",
                PanelLogic.resolveSameOriginUrl("https://sys.yuzusystem.xyz", "//evil.example/a"));
        assertEq("same origin rejects cross-origin", "",
                PanelLogic.resolveSameOriginUrl("https://sys.yuzusystem.xyz", "https://evil.example/room-terminal"));
        assertTrue("isHttpsOrigin true", PanelLogic.isHttpsOrigin("https://sys.yuzusystem.xyz"));
        assertTrue("isHttpsOrigin false for http", !PanelLogic.isHttpsOrigin("http://192.168.1.10:3000"));

        // 4. 32 字节 base64url 设备钥匙（43 位）与 6 位免登配对设备码
        String dk1 = PanelLogic.generateDeviceKey();
        String dk2 = PanelLogic.generateDeviceKey();
        assertTrue("deviceKey matches 43 base64url", PanelLogic.isValidDeviceKey(dk1));
        assertTrue("deviceKeys are unique", !dk1.equals(dk2));
        assertTrue("pair code valid", PanelLogic.isValidPairCode("K7Q3MF"));
        assertTrue("pair code rejects ambiguous 0/1/I/L/O", !PanelLogic.isValidPairCode("K7Q0MF")
                && !PanelLogic.isValidPairCode("K7Q1MF")
                && !PanelLogic.isValidPairCode("K7QIMF")
                && !PanelLogic.isValidPairCode("K7QLMF")
                && !PanelLogic.isValidPairCode("K7QOMF"));
        assertTrue("pair code rejects wrong length", !PanelLogic.isValidPairCode("K7Q3M"));
        assertEq("format pair code", "K7Q 3MF", PanelLogic.formatPairCode("k7q3mf"));
        assertTrue("shouldEnroll none/ended", PanelLogic.shouldEnrollPairCode("none", -1L, tUtc)
                && PanelLogic.shouldEnrollPairCode("ended", -1L, tUtc));
        assertTrue("shouldEnroll expired pending", PanelLogic.shouldEnrollPairCode("pending", tUtc - 1000L, tUtc));
        assertTrue("shouldEnroll active pending false", !PanelLogic.shouldEnrollPairCode("pending", tUtc + 60_000L, tUtc));
        assertTrue("shouldEnroll bound/account_off false", !PanelLogic.shouldEnrollPairCode("bound", -1L, tUtc)
                && !PanelLogic.shouldEnrollPairCode("account_off", -1L, tUtc));
        assertEq("pairCodeMinutesLeft ceil", 15, PanelLogic.pairCodeMinutesLeft(tUtc + 14 * 60_000L + 1000L, tUtc));
        assertEq("pairCodeMinutesLeft zero when expired", 0, PanelLogic.pairCodeMinutesLeft(tUtc - 1000L, tUtc));

        // 5. 卡号与手牌规范化
        assertEq("card uid normalize", "04A1B2C3", PanelLogic.normalizeCardUidIfMatch("04:a1-b2 c3"));
        assertEq("short badge not uid", "", PanelLogic.normalizeCardUidIfMatch("08"));
        assertEq("tag fullwidth normalize", "A088", PanelLogic.normalizeTagCode("  ａ０８８ "));

        // 6. 多条 Set-Cookie 精确提取（含 yuzu_panel_device 免登设备钥匙）
        List<String> cookies = Arrays.asList(
                "yuzu_sid=abc123token; Path=/; HttpOnly; SameSite=Lax",
                "yuzu_room_terminal=devKeyXYZ43; Path=/api/room-terminal; HttpOnly; SameSite=Strict",
                "yuzu_panel_device=" + dk1 + "; Path=/api/room-terminal; HttpOnly; SameSite=Strict"
        );
        assertEq("extract yuzu_sid", "abc123token", PanelLogic.extractCookieValue(cookies, "yuzu_sid"));
        assertEq("extract yuzu_room_terminal", "devKeyXYZ43", PanelLogic.extractCookieValue(cookies, "yuzu_room_terminal"));
        assertEq("extract yuzu_panel_device", dk1, PanelLogic.extractCookieValue(cookies, "yuzu_panel_device"));
        assertEq("missing cookie null", null, PanelLogic.extractCookieValue(cookies, "other"));

        // 7. 4 节点定时语音策略（距离下钟 5 分钟只提醒一次 + 到点下钟 + 暂停不播 + 加钟换键）
        long planned = tUtc + 10 * 60_000L;
        assertEq("10m left -> NONE", PanelLogic.TimerVoiceCue.NONE,
                PanelLogic.evaluateTimerCue(true, false, planned, tUtc, 5));
        assertEq("5m left -> REMIND_BEFORE_END", PanelLogic.TimerVoiceCue.REMIND_BEFORE_END,
                PanelLogic.evaluateTimerCue(true, false, planned, planned - 5 * 60_000L, 5));
        assertEq("paused at 4m -> NONE", PanelLogic.TimerVoiceCue.NONE,
                PanelLogic.evaluateTimerCue(true, true, planned, planned - 4 * 60_000L, 5));
        assertEq("10s left -> NONE (avoid overlap with timeup)", PanelLogic.TimerVoiceCue.NONE,
                PanelLogic.evaluateTimerCue(true, false, planned, planned - 10_000L, 5));
        assertEq("0s left -> TIME_UP", PanelLogic.TimerVoiceCue.TIME_UP,
                PanelLogic.evaluateTimerCue(true, false, planned, planned, 5));
        assertEq("overtime 5m -> NONE (stale)", PanelLogic.TimerVoiceCue.NONE,
                PanelLogic.evaluateTimerCue(true, false, planned, planned + 5 * 60_000L, 5));

        String kRemBefore = PanelLogic.voiceDedupKey(PanelLogic.TimerVoiceCue.REMIND_BEFORE_END, 101, planned);
        String kRemAfterExtend = PanelLogic.voiceDedupKey(PanelLogic.TimerVoiceCue.REMIND_BEFORE_END, 101, planned + 90 * 60_000L);
        assertTrue("extend changes dedup key", !kRemBefore.equals(kRemAfterExtend));
        assertEq("voice template render",
                "16号技师 瑞典舒压 剩余5分钟",
                PanelLogic.renderVoiceTemplate("{techNo}号技师 {itemName} 剩余{remindMin}分钟", "16", "瑞典舒压", 70, "", 5));

        // 8. OTA 在线自更新策略（安全校验 + 撤回丢弃 + 失败计数 + 强制提示）
        String goodSha = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        assertEq("ota valid", null, PanelLogic.otaRejectReason("com.tangqi.roompanel", "com.tangqi.roompanel", 200100, 200000, "panel-2.0.1.apk", goodSha));
        assertEq("ota same version", "latest", PanelLogic.otaRejectReason("com.tangqi.roompanel", "com.tangqi.roompanel", 200000, 200000, "panel-2.0.0.apk", goodSha));
        assertTrue("ota wrong pkg rejected", PanelLogic.otaRejectReason("com.tangqi.roompanel", "com.evil.pkg", 200100, 200000, "a.apk", goodSha) != null);
        assertTrue("ota path traversal rejected", PanelLogic.otaRejectReason("com.tangqi.roompanel", "com.tangqi.roompanel", 200100, 200000, "../a.apk", goodSha) != null);
        assertTrue("ota bad sha rejected", PanelLogic.otaRejectReason("com.tangqi.roompanel", "com.tangqi.roompanel", 200100, 200000, "a.apk", "short") != null);
        assertTrue("keepStaged when same valid offer", PanelLogic.keepStagedOta(200100, 200100, null));
        assertTrue("dropStaged when withdrawn/reverted", !PanelLogic.keepStagedOta(200100, 200000, "latest"));
        assertTrue("dropStaged when replaced by newer", !PanelLogic.keepStagedOta(200100, 200200, null));
        assertTrue("ota failure limit", !PanelLogic.mayAutoInstallOta(200100, 200100, 3));
        assertTrue("ota new version resets failures", PanelLogic.mayAutoInstallOta(200200, 200100, 3));
        assertEq("failuresAfter same ver", 2, PanelLogic.failuresAfterOta(200100, 200100, 1));
        assertEq("failuresAfter new ver", 1, PanelLogic.failuresAfterOta(200200, 200100, 3));
        assertTrue("force prompt by minVersion", PanelLogic.isForceUpdatePrompt(200000, 200100, false));
        assertTrue("force prompt by flag", PanelLogic.isForceUpdatePrompt(200100, 0, true));
        assertTrue("no force prompt", !PanelLogic.isForceUpdatePrompt(200100, 200000, false));

        // 8b. OTA 自动安装防重入、待确认拦截、失败冷却、Device Owner 与前台空闲守护
        long nowMono = 2_000_000L;
        assertTrue("bg api32 allowed when idle and clear",
                PanelLogic.shouldAutoTriggerOtaInstall(32, false, true, 0L, false, nowMono, 0L, 0L, 201400, -1L, 0));
        assertTrue("bg api30 blocked without device owner",
                !PanelLogic.shouldAutoTriggerOtaInstall(30, false, true, 300_000L, false, nowMono, 0L, 0L, 201400, -1L, 0));
        assertTrue("bg api30 allowed with device owner",
                PanelLogic.shouldAutoTriggerOtaInstall(30, true, true, 0L, false, nowMono, 0L, 0L, 201400, -1L, 0));
        assertTrue("bg api32 blocked when waiting user confirm (prevent session spam)",
                !PanelLogic.shouldAutoTriggerOtaInstall(32, false, true, 0L, true, nowMono, 0L, 0L, 201400, -1L, 0));
        assertTrue("in-flight guard blocks 1s re-entry",
                !PanelLogic.shouldAutoTriggerOtaInstall(32, false, true, 0L, false, nowMono, nowMono - 1_000L, 0L, 201400, -1L, 0));
        assertTrue("in-flight guard expires after 2m for stuck recovery",
                PanelLogic.shouldAutoTriggerOtaInstall(32, false, true, 0L, false, nowMono, nowMono - PanelLogic.OTA_INSTALL_INFLIGHT_GUARD_MS, 0L, 201400, -1L, 0));
        assertTrue("failure cooldown blocks retry within 15m for same version",
                !PanelLogic.shouldAutoTriggerOtaInstall(32, false, true, 0L, false, nowMono, 0L, nowMono - 60_000L, 201400, 201400, 1));
        assertTrue("failure cooldown allows retry after 15m",
                PanelLogic.shouldAutoTriggerOtaInstall(32, false, true, 0L, false, nowMono, 0L, nowMono - PanelLogic.OTA_FAILURE_RETRY_COOLDOWN_MS, 201400, 201400, 1));
        assertTrue("failure cooldown does not block newer version",
                PanelLogic.shouldAutoTriggerOtaInstall(32, false, true, 0L, false, nowMono, 0L, nowMono - 60_000L, 201500, 201400, 3));
        assertTrue("fg blocked when user recently interacted (<2m)",
                !PanelLogic.shouldAutoTriggerOtaInstall(30, false, false, 30_000L, false, nowMono, 0L, 0L, 201400, -1L, 0));
        assertTrue("fg allowed after 2m idle",
                PanelLogic.shouldAutoTriggerOtaInstall(30, false, false, PanelLogic.OTA_FOREGROUND_IDLE_MS, false, nowMono, 0L, 0L, 201400, -1L, 0));
        assertTrue("blocked when failed 3 times",
                !PanelLogic.shouldAutoTriggerOtaInstall(32, false, true, 0L, false, nowMono, 0L, nowMono - PanelLogic.OTA_FAILURE_RETRY_COOLDOWN_MS, 201400, 201400, 3));

        // 8c. 免点击静默更新就绪态文案校验
        assertTrue("silent ready via device owner",
                PanelLogic.describeSilentUpdateReadiness(30, "11", false, true, "com.tangqi.roompanel", "").contains("Device Owner"));
        assertTrue("silent ready on api32 self-installed",
                PanelLogic.describeSilentUpdateReadiness(32, "12", true, false, "com.tangqi.roompanel", "com.tangqi.roompanel").contains("已就绪"));
        assertTrue("silent pending activation on api32 adb-installed",
                PanelLogic.describeSilentUpdateReadiness(32, "12", true, false, "com.tangqi.roompanel", "").contains("待激活"));
        assertTrue("silent blocked without install perm on api32",
                PanelLogic.describeSilentUpdateReadiness(32, "12", false, false, "com.tangqi.roompanel", "com.tangqi.roompanel").contains("未就绪"));
        assertTrue("silent needs confirm on api30 without device owner",
                PanelLogic.describeSilentUpdateReadiness(30, "11", true, false, "com.tangqi.roompanel", "com.tangqi.roompanel").contains("需点确认"));

        // 9. v2.0.0 旧凭证平滑迁移结果待确认分类与云端热页 ?panel=1 附加
        assertEq("adopt confirmed", PanelLogic.AdoptOutcome.CONFIRMED,
                PanelLogic.classifyAdoptResult(200, false, "", true, "bound"));
        assertEq("adopt network err keeps legacy", PanelLogic.AdoptOutcome.RETRY_KEEP_LEGACY,
                PanelLogic.classifyAdoptResult(0, true, "NETWORK_ERROR", false, ""));
        assertEq("adopt 502 keeps legacy", PanelLogic.AdoptOutcome.RETRY_KEEP_LEGACY,
                PanelLogic.classifyAdoptResult(502, false, "", false, ""));
        assertEq("adopt 429 keeps legacy", PanelLogic.AdoptOutcome.RETRY_KEEP_LEGACY,
                PanelLogic.classifyAdoptResult(429, false, "RATE_LIMITED", false, ""));
        assertEq("adopt 200 missing Set-Cookie keeps legacy", PanelLogic.AdoptOutcome.RETRY_KEEP_LEGACY,
                PanelLogic.classifyAdoptResult(200, false, "", false, "bound"));
        assertEq("adopt 409 taken falls back to enroll", PanelLogic.AdoptOutcome.FALLBACK_ENROLL,
                PanelLogic.classifyAdoptResult(409, false, "GM_DEVICE_TAKEN", false, ""));
        assertEq("adopt 401 falls back to enroll", PanelLogic.AdoptOutcome.FALLBACK_ENROLL,
                PanelLogic.classifyAdoptResult(401, false, "UNAUTHORIZED", false, ""));

        assertEq("append panel=1 on default room-terminal",
                "https://sys.yuzusystem.xyz/room-terminal?panel=1",
                PanelLogic.appendPanelQueryParam("https://sys.yuzusystem.xyz/room-terminal"));
        assertEq("append panel=1 preserving query and hash",
                "https://sys.yuzusystem.xyz/room-terminal?foo=1&panel=1#top",
                PanelLogic.appendPanelQueryParam("https://sys.yuzusystem.xyz/room-terminal?foo=1#top"));
        assertEq("do not duplicate panel=1",
                "https://sys.yuzusystem.xyz/room-terminal?panel=1",
                PanelLogic.appendPanelQueryParam("https://sys.yuzusystem.xyz/room-terminal?panel=1"));
        assertEq("keep unrelated url unchanged",
                "https://sys.yuzusystem.xyz/guest-massage/room",
                PanelLogic.appendPanelQueryParam("https://sys.yuzusystem.xyz/guest-massage/room"));

        // 10. v2.2.0 云端热页 60 秒空闲静默热刷、防缓存参数、Cookie 双向同步与专用热页识别
        assertTrue("dedicated room-panel url detected",
                PanelLogic.isDedicatedRoomPanelWebUrl("https://sys.yuzusystem.xyz/room-panel/index.html?_sync=123"));
        assertTrue("dedicated apps/room-panel/web url detected",
                PanelLogic.isDedicatedRoomPanelWebUrl("https://sys.yuzusystem.xyz/apps/room-panel/web/index.html"));
        assertTrue("unrelated url not dedicated",
                !PanelLogic.isDedicatedRoomPanelWebUrl("https://sys.yuzusystem.xyz/room-terminal?panel=1"));

        assertEq("append cache bust fresh",
                "https://sys.yuzusystem.xyz/room-panel/index.html?_sync=999",
                PanelLogic.appendCacheBustParam("https://sys.yuzusystem.xyz/room-panel/index.html", "999"));
        assertEq("replace existing cache bust preserving other params and hash",
                "https://sys.yuzusystem.xyz/room-panel/index.html?a=1&_sync=200#top",
                PanelLogic.appendCacheBustParam("https://sys.yuzusystem.xyz/room-panel/index.html?a=1&_sync=100#top", "200"));

        assertTrue("cloud build initial baseline does not trigger change",
                !PanelLogic.hasCloudBuildChanged("", "", "", "8.5.295", "abc123", "/assets/index-1.js"));
        assertTrue("cloud build same values no change",
                !PanelLogic.hasCloudBuildChanged("8.5.295", "abc123", "/assets/index-1.js", "8.5.295", "abc123", "/assets/index-1.js"));
        assertTrue("cloud build version bump triggers change",
                PanelLogic.hasCloudBuildChanged("8.5.295", "abc123", "/assets/index-1.js", "8.5.296", "abc123", "/assets/index-1.js"));
        assertTrue("cloud build commit change triggers change",
                PanelLogic.hasCloudBuildChanged("8.5.295", "abc123", "/assets/index-1.js", "8.5.295", "def456", "/assets/index-1.js"));
        assertTrue("cloud build client entry change triggers change",
                PanelLogic.hasCloudBuildChanged("8.5.295", "abc123", "/assets/index-1.js", "8.5.295", "abc123", "/assets/index-2.js"));
        assertTrue("remote config revision initial no change",
                !PanelLogic.hasRemoteConfigRevisionChanged("", "2026-12-31.1"));
        assertTrue("remote config revision bump triggers change",
                PanelLogic.hasRemoteConfigRevisionChanged("2026-12-31.1", "2026-12-31.2"));

        assertEq("extract cookie from CookieManager header",
                dk1,
                PanelLogic.extractCookieFromHeader("other=1; yuzu_panel_device=" + dk1 + "; foo=bar", "yuzu_panel_device"));
        assertEq("extract cookie missing returns empty",
                "",
                PanelLogic.extractCookieFromHeader("other=1; foo=bar", "yuzu_panel_device"));
        assertEq("build secure cookie set header",
                "yuzu_panel_device=" + dk1 + "; Path=/api/room-terminal; Max-Age=31536000; Secure",
                PanelLogic.buildCookieSetHeader("yuzu_panel_device", dk1, "/api/room-terminal", true, 31536000L));
        assertEq("build http cookie set header omits Secure",
                "yuzu_panel_device=; Path=/api/room-terminal; Max-Age=0",
                PanelLogic.buildCookieSetHeader("yuzu_panel_device", "", "/api/room-terminal", false, 0L));

        assertTrue("same origin check matches https",
                PanelLogic.isSameOriginUrl("https://sys.yuzusystem.xyz", "https://sys.yuzusystem.xyz/room-panel/index.html"));
        assertTrue("same origin check blocks cross-origin and javascript",
                !PanelLogic.isSameOriginUrl("https://sys.yuzusystem.xyz", "https://evil.example/room-panel/index.html")
                        && !PanelLogic.isSameOriginUrl("https://sys.yuzusystem.xyz", "javascript:alert(1)"));
        assertTrue("uuid validation",
                PanelLogic.isValidUuid("11111111-1111-4111-8111-111111111111")
                        && !PanelLogic.isValidUuid("not-a-uuid"));
        assertTrue("pending op path whitelist",
                PanelLogic.isAllowedPendingOpPath("extend", "/api/room-terminal/sessions/42/extend")
                        && PanelLogic.isAllowedPendingOpPath("call", "/api/room-terminal/calls")
                        && !PanelLogic.isAllowedPendingOpPath("extend", "/api/admin/hack")
                        && !PanelLogic.isAllowedPendingOpPath("call", "/api/room-terminal/sessions/42/extend"));

        // 11. 2027-01-02 网络降噪：已绑房持续断连满 60 秒才提示离线；前台云端热页时原生降频避免双倍轮询
        assertTrue("offline under 60s stays quiet",
                !PanelLogic.shouldShowBoundOfflineNotice(true, 100_000L, 159_999L));
        assertTrue("offline at 60s shows notice",
                PanelLogic.shouldShowBoundOfflineNotice(true, 100_000L, 160_000L));
        assertTrue("online never shows offline notice",
                !PanelLogic.shouldShowBoundOfflineNotice(false, 100_000L, 200_000L));
        assertEq("poll interval bg is 20s", PanelLogic.POLL_BACKGROUND_MS,
                PanelLogic.effectivePollIntervalMs(false, false, true, true));
        assertEq("poll interval cloud_web bound steps down to 20s", PanelLogic.POLL_BACKGROUND_MS,
                PanelLogic.effectivePollIntervalMs(true, true, true, true));
        assertEq("poll interval native bound stays 5s", PanelLogic.POLL_FOREGROUND_MS,
                PanelLogic.effectivePollIntervalMs(true, false, true, true));
        assertEq("poll interval native pairing stays 4s", PanelLogic.POLL_PAIRING_MS,
                PanelLogic.effectivePollIntervalMs(true, false, false, false));

        System.out.println("PanelLogicCheck PASSED (" + passed + " assertions)");
    }
}
