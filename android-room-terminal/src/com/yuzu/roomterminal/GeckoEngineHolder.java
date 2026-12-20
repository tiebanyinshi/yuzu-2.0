package com.yuzu.roomterminal;

import android.content.Context;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONObject;
import org.mozilla.geckoview.GeckoRuntime;
import org.mozilla.geckoview.GeckoRuntimeSettings;
import org.mozilla.geckoview.GeckoSession;
import org.mozilla.geckoview.WebExtension;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 进程级 GeckoView 128 引擎与桥接协调器（Shell v2.1.0）
 *
 * - 严格维护单进程唯一的 GeckoRuntime 实例，使主界面（MainActivity「按摩安排」）与同签名唤起的透明呼叫浮层
 *   （QuickCallOverlayActivity）完全共享持久化 Cookie（yuzu_sid 登录态 + yuzu_room_terminal 房号绑定）；
 * - 当 MainActivity 已在后台存活且已连接同源桥接通道时，直接复用其桥接通道发送同源呼叫（约 200ms 送达康美部）；
 * - 当 MainActivity 尚未打开或已销毁（冷启动）时，QuickCallOverlayActivity 直接使用共享 GeckoRuntime 走 1×1 隐形兜底。
 */
public final class GeckoEngineHolder {
    public static final String EXTENSION_LOCATION = "resource://android/assets/yuzu-bridge/";
    public static final String EXTENSION_ID = "yuzu-bridge@yuzusystem.xyz";
    public static final String NATIVE_APP_NAME = "yuzuShell";

    public interface ExtensionCallback {
        void onReady(WebExtension extension);
        void onError(Throwable error);
    }

    public interface QuickCallListener {
        void onResult(boolean ok, boolean alreadyOpen, int status, String code, String message);
    }

    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());
    private static final AtomicInteger NEXT_REQUEST_ID = new AtomicInteger(1);
    private static final Map<Integer, QuickCallListener> QUICK_CALL_LISTENERS = new HashMap<>();
    private static final List<ExtensionCallback> PENDING_EXT_CALLBACKS = new ArrayList<>();

    private static GeckoRuntime sRuntime;
    private static WebExtension sBridgeExtension;
    private static boolean sInstallingExtension = false;

    private static GeckoSession sMainSession;
    private static WebExtension.Port sMainBridgePort;
    private static String sMainLocation = "";
    private static boolean sMainResumed = false;

    private GeckoEngineHolder() {
    }

    public static int nextRequestId() {
        return NEXT_REQUEST_ID.getAndIncrement();
    }

    public static synchronized GeckoRuntime ensureRuntime(Context context, TerminalConfig config) {
        if (sRuntime == null) {
            GeckoRuntimeSettings.Builder builder = new GeckoRuntimeSettings.Builder()
                    .javaScriptEnabled(true)
                    .remoteDebuggingEnabled(BuildConfig.WEBVIEW_DEBUG)
                    .consoleOutput(true)
                    .automaticFontSizeAdjustment(false)
                    .fontInflation(false)
                    .doubleTapZoomingEnabled(false)
                    .inputAutoZoomEnabled(false)
                    .enterpriseRootsEnabled(true)
                    .extensionsWebAPIEnabled(true)
                    .preferredColorScheme(GeckoRuntimeSettings.COLOR_SCHEME_LIGHT)
                    .locales(new String[]{"zh-CN"});
            sRuntime = GeckoRuntime.create(context.getApplicationContext(), builder.build());
        }
        applyRuntimeZoom(config);
        return sRuntime;
    }

    public static synchronized GeckoRuntime getRuntimeOrNull() {
        return sRuntime;
    }

    public static synchronized void applyRuntimeZoom(TerminalConfig config) {
        if (sRuntime == null || config == null) {
            return;
        }
        int manualZoom = config.getTextZoom();
        float factor = (manualZoom > 0) ? (manualZoom / 100.0f) : 1.0f;
        try {
            sRuntime.getSettings().setFontSizeFactor(factor);
        } catch (Throwable ignored) {
        }
    }

    public static void ensureBridgeExtension(GeckoRuntime runtime, ExtensionCallback callback) {
        if (runtime == null) {
            if (callback != null) {
                MAIN_HANDLER.post(() -> callback.onError(new IllegalStateException("GeckoRuntime 未就绪")));
            }
            return;
        }
        WebExtension ready;
        boolean needStart = false;
        synchronized (GeckoEngineHolder.class) {
            ready = sBridgeExtension;
            if (ready == null) {
                if (callback != null) {
                    PENDING_EXT_CALLBACKS.add(callback);
                }
                if (!sInstallingExtension) {
                    sInstallingExtension = true;
                    needStart = true;
                }
            }
        }
        if (ready != null) {
            if (callback != null) {
                MAIN_HANDLER.post(() -> callback.onReady(ready));
            }
            return;
        }
        if (!needStart) {
            return;
        }
        runtime.getWebExtensionController()
                .ensureBuiltIn(EXTENSION_LOCATION, EXTENSION_ID)
                .accept(ext -> {
                    List<ExtensionCallback> callbacks;
                    synchronized (GeckoEngineHolder.class) {
                        sInstallingExtension = false;
                        sBridgeExtension = ext;
                        callbacks = new ArrayList<>(PENDING_EXT_CALLBACKS);
                        PENDING_EXT_CALLBACKS.clear();
                    }
                    MAIN_HANDLER.post(() -> {
                        for (ExtensionCallback cb : callbacks) {
                            if (ext != null) {
                                cb.onReady(ext);
                            } else {
                                cb.onError(new IllegalStateException("内置桥接扩展返回空对象"));
                            }
                        }
                    });
                }, err -> {
                    List<ExtensionCallback> callbacks;
                    synchronized (GeckoEngineHolder.class) {
                        sInstallingExtension = false;
                        callbacks = new ArrayList<>(PENDING_EXT_CALLBACKS);
                        PENDING_EXT_CALLBACKS.clear();
                    }
                    Throwable cause = err != null ? err : new IllegalStateException("内置桥接扩展注册失败");
                    MAIN_HANDLER.post(() -> {
                        for (ExtensionCallback cb : callbacks) {
                            cb.onError(cause);
                        }
                    });
                });
    }

    public static synchronized void registerMainSession(GeckoSession session) {
        sMainSession = session;
    }

    public static synchronized void clearMainSession(GeckoSession session) {
        if (sMainSession == session) {
            sMainSession = null;
            sMainBridgePort = null;
            sMainLocation = "";
        }
    }

    public static synchronized void registerMainBridgePort(GeckoSession session, WebExtension.Port port, String location) {
        if (sMainSession == null || sMainSession == session) {
            sMainSession = session;
            sMainBridgePort = port;
            if (location != null && !location.isEmpty()) {
                sMainLocation = location;
            }
        }
    }

    public static synchronized void unregisterMainBridgePort(WebExtension.Port port) {
        if (sMainBridgePort == port) {
            sMainBridgePort = null;
        }
    }

    public static synchronized void updateMainLocation(String location) {
        if (location != null) {
            sMainLocation = location;
        }
    }

    public static synchronized void setMainResumed(boolean resumed) {
        sMainResumed = resumed;
    }

    public static boolean dispatchQuickCallViaMain(
            String expectedServerUrl,
            int requestId,
            String clientKey,
            String target,
            String note,
            QuickCallListener listener) {
        GeckoSession session;
        WebExtension.Port port;
        boolean needTempWake;
        synchronized (GeckoEngineHolder.class) {
            session = sMainSession;
            port = sMainBridgePort;
            if (session == null || port == null || !isSameOrigin(sMainLocation, expectedServerUrl)) {
                return false;
            }
            needTempWake = !sMainResumed;
            if (listener != null) {
                QUICK_CALL_LISTENERS.put(requestId, listener);
            }
        }
        try {
            if (needTempWake) {
                session.setActive(true);
            }
            JSONObject msg = new JSONObject();
            msg.put("type", "quick_call");
            msg.put("requestId", requestId);
            msg.put("clientKey", clientKey != null ? clientKey : "");
            msg.put("target", target != null ? target : PendingQuickCallStore.TARGET_SERVICE);
            msg.put("note", note != null ? note : "");
            port.postMessage(msg);
            return true;
        } catch (Throwable ignored) {
            cancelQuickCallListener(requestId);
            return false;
        }
    }

    public static void handleQuickCallResult(JSONObject obj) {
        if (obj == null) {
            return;
        }
        int requestId = obj.optInt("requestId", -1);
        boolean ok = obj.optBoolean("ok", false);
        boolean alreadyOpen = obj.optBoolean("alreadyOpen", false);
        int status = obj.optInt("status", 0);
        String code = obj.optString("code", "");
        String message = obj.optString("message", "");

        QuickCallListener listener;
        GeckoSession sessionToSleep = null;
        synchronized (GeckoEngineHolder.class) {
            listener = QUICK_CALL_LISTENERS.remove(requestId);
            if (!sMainResumed && QUICK_CALL_LISTENERS.isEmpty() && sMainSession != null) {
                sessionToSleep = sMainSession;
            }
        }
        final GeckoSession sleepTarget = sessionToSleep;
        MAIN_HANDLER.post(() -> {
            if (sleepTarget != null) {
                try {
                    sleepTarget.setActive(false);
                } catch (Throwable ignored) {
                }
            }
            if (listener != null) {
                listener.onResult(ok, alreadyOpen, status, code, message);
            }
        });
    }

    public static void cancelQuickCallListener(int requestId) {
        GeckoSession sessionToSleep = null;
        synchronized (GeckoEngineHolder.class) {
            QUICK_CALL_LISTENERS.remove(requestId);
            if (!sMainResumed && QUICK_CALL_LISTENERS.isEmpty() && sMainSession != null) {
                sessionToSleep = sMainSession;
            }
        }
        if (sessionToSleep != null) {
            final GeckoSession sleepTarget = sessionToSleep;
            MAIN_HANDLER.post(() -> {
                try {
                    sleepTarget.setActive(false);
                } catch (Throwable ignored) {
                }
            });
        }
    }

    public static boolean isSameOrigin(String rawUriA, String rawUriB) {
        if (rawUriA == null || rawUriA.isEmpty() || rawUriB == null || rawUriB.isEmpty()) {
            return false;
        }
        try {
            Uri a = Uri.parse(rawUriA);
            Uri b = Uri.parse(rawUriB);
            if (a == null || b == null) {
                return false;
            }
            String sa = a.getScheme();
            String sb = b.getScheme();
            String ha = a.getHost();
            String hb = b.getHost();
            if (sa == null || sb == null || ha == null || hb == null) {
                return false;
            }
            return sa.equalsIgnoreCase(sb)
                    && ha.equalsIgnoreCase(hb)
                    && effectivePort(sa, a.getPort()) == effectivePort(sb, b.getPort());
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static int effectivePort(String scheme, int port) {
        if (port > 0) {
            return port;
        }
        if ("https".equalsIgnoreCase(scheme)) {
            return 443;
        }
        if ("http".equalsIgnoreCase(scheme)) {
            return 80;
        }
        return -1;
    }
}
