package com.yuzu.store;

import android.content.Context;

import org.json.JSONObject;
import org.mozilla.geckoview.GeckoRuntime;
import org.mozilla.geckoview.GeckoRuntimeSettings;
import org.mozilla.geckoview.GeckoSession;
import org.mozilla.geckoview.GeckoSessionSettings;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** 进程里唯一的 GeckoView 内核，以及读门店系统 /api/ping 之类的小工具 */
final class Engine {
    private static GeckoRuntime sRuntime;

    private Engine() {
    }

    static synchronized GeckoRuntime runtime(Context context) {
        if (sRuntime == null) {
            GeckoRuntimeSettings settings = new GeckoRuntimeSettings.Builder()
                    .javaScriptEnabled(true)
                    .remoteDebuggingEnabled(BuildConfig.REMOTE_DEBUG)
                    .consoleOutput(BuildConfig.REMOTE_DEBUG)
                    .aboutConfigEnabled(false)
                    .automaticFontSizeAdjustment(false)
                    .doubleTapZoomingEnabled(false)
                    .inputAutoZoomEnabled(false)
                    .loginAutofillEnabled(false)
                    .enterpriseRootsEnabled(true)
                    .preferredColorScheme(GeckoRuntimeSettings.COLOR_SCHEME_LIGHT)
                    .locales(new String[]{"zh-CN"})
                    .build();
            sRuntime = GeckoRuntime.create(context.getApplicationContext(), settings);
        }
        return sRuntime;
    }

    /** 外壳打开的每个页面（主页面与弹出的打印窗口）用同一套设置：浏览器标识后面加上外壳名与版本，日志里分得出来 */
    static GeckoSessionSettings sessionSettings() {
        return new GeckoSessionSettings.Builder()
                .usePrivateMode(false)
                .useTrackingProtection(false)
                .allowJavascript(true)
                .userAgentOverride(GeckoSession.getDefaultUserAgent() + " YuzuStore/" + BuildConfig.VERSION_NAME)
                .build();
    }

    /** GET 一个 JSON（不走缓存、8 秒超时）；不是 200 或不是 JSON 抛错 */
    static JSONObject getJson(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setConnectTimeout(8000);
            c.setReadTimeout(8000);
            c.setUseCaches(false);
            c.setRequestProperty("Cache-Control", "no-cache");
            c.setRequestProperty("Accept", "application/json");
            int code = c.getResponseCode();
            if (code != 200) throw new IOException("HTTP " + code);
            String body = readAll(c.getInputStream(), 256 * 1024);
            try {
                return new JSONObject(body);
            } catch (Exception e) {
                throw new IOException("回的不是 JSON");
            }
        } finally {
            c.disconnect();
        }
    }

    static String readAll(InputStream in, int max) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) >= 0) {
            out.write(buf, 0, n);
            if (out.size() > max) throw new IOException("内容太大");
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    /** 门店系统的 /api/ping（src/server/app.ts）：{ ok, version, commit, instance, client, time, timezone } */
    static final class Ping {
        final String instance;
        final String version;
        final String commit;

        Ping(String instance, String version, String commit) {
            this.instance = instance;
            this.version = version;
            this.commit = commit;
        }
    }

    static Ping ping(String origin) throws IOException {
        JSONObject o = getJson(origin + "/api/ping");
        if (!o.optBoolean("ok", false) || o.optString("instance", "").isEmpty()) throw new IOException("不是柚子门店系统（/api/ping 没有实例标识）");
        return new Ping(o.optString("instance"), o.optString("version"), o.optString("commit"));
    }

    /** 与 src/shared/instance.ts 的 INSTANCE_LABELS 对应 */
    static String instanceLabel(String instance) {
        switch (instance) {
            case "prod":
                return "正式服";
            case "shadow":
                return "影子运行·不作数";
            case "test":
                return "测试服·不作数";
            case "demo":
                return "演示·不作数";
            case "dev":
                return "开发环境";
            case "trial":
                return "试用";
            case "unset":
                return "未设置实例标识";
            default:
                return instance;
        }
    }
}
