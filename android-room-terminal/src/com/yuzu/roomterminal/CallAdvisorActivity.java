package com.yuzu.roomterminal;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;
import org.mozilla.geckoview.AllowOrDeny;
import org.mozilla.geckoview.GeckoResult;
import org.mozilla.geckoview.GeckoRuntime;
import org.mozilla.geckoview.GeckoSession;
import org.mozilla.geckoview.GeckoSessionSettings;
import org.mozilla.geckoview.GeckoView;
import org.mozilla.geckoview.WebExtension;
import org.mozilla.geckoview.WebRequestError;

import java.util.UUID;

/**
 * 电视桌面底栏快捷入口：「呼叫服务顾问」（方案 B1 · Shell v2.1.0）
 *
 * 设计要点：
 * 1. 与「按摩安排」（MainActivity）同属 com.yuzu.roomterminal APK，共享同一套 GeckoRuntime 持久化 Cookie
 *    （yuzu_sid 登录态 + yuzu_room_terminal 设备房号绑定），无需再次登录或重新绑房，也无需电视厂家开发接口；
 * 2. 独立任务栈（singleInstance + 独立 taskAffinity）+ 透明底部窄条窗口（WRAP_CONTENT + Gravity.BOTTOM），
 *    点击后直接发出呼叫，仅在屏幕底部弹出轻提示「已呼叫服务」，绝不切出电视桌面、不占用大屏画面；
 * 3. 优先走热路径（复用 MainActivity 后台桥接通道，约 200ms 送达康美部）；若开机后尚未打开过「按摩安排」或后台通道超时，
 *    自动用同一幂等 clientKey 走 1×1 隐形 GeckoView 冷启动兜底，冷热态均稳定可用且不重复建单。
 */
public class CallAdvisorActivity extends Activity {

    /** 连续点击防抖间隔（毫秒）：刚呼叫成功时再次轻点直接提示「已呼叫服务」 */
    private static final long SUCCESS_COOLDOWN_MS = 2500L;
    /** 热路径等待超时（毫秒），超时后自动以同一 clientKey 转入冷启动兜底 */
    private static final long WARM_FALLBACK_TIMEOUT_MS = 2500L;
    /** 冷启动兜底总超时（毫秒），确保断网时不长期滞留 */
    private static final long COLD_CALL_TIMEOUT_MS = 12000L;
    /** 呼叫成功后底部提示条自动消失时间（毫秒） */
    private static final long DISMISS_SUCCESS_MS = 2200L;
    /** 呼叫失败后底部提示条自动消失时间（毫秒） */
    private static final long DISMISS_ERROR_MS = 3500L;

    private static long sLastSuccessAtMs = 0L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private TerminalConfig config;
    private float screenDensity = 1.0f;

    // 仅占底部窄条的轻提示 UI
    private LinearLayout pillContainer;
    private GradientDrawable pillBackground;
    private TextView badgeView;
    private GradientDrawable badgeBackground;
    private TextView messageView;
    private FrameLayout hiddenGeckoHost;

    // 当前单次呼叫状态
    private boolean inFlight = false;
    private boolean lastOutcomeSuccess = false;
    private int activeWarmRequestId = -1;
    private int activeColdRequestId = -1;
    private String currentClientKey = "";
    private boolean coldCallPosted = false;

    // 冷启动兜底用的 1×1 隐形 GeckoView / GeckoSession
    private GeckoView coldGeckoView;
    private GeckoSession coldSession;

    private final Runnable autoDismissTask = this::finishSilently;

    private final Runnable warmFallbackTask = () -> {
        if (!inFlight || activeWarmRequestId < 0 || isFinishing()) {
            return;
        }
        int staleId = activeWarmRequestId;
        activeWarmRequestId = -1;
        GeckoEngineHolder.cancelQuickCallListener(staleId);
        startColdFallback(currentClientKey);
    };

    private final Runnable coldTimeoutTask = () -> {
        if (!inFlight || isFinishing()) {
            return;
        }
        completeCall(false, false, 0, "TIMEOUT", "连接超时，请稍后重试");
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        overridePendingTransition(0, 0);

        config = new TerminalConfig(this);
        DisplayMetrics dm = getResources().getDisplayMetrics();
        screenDensity = dm.density > 0f ? dm.density : 1.0f;

        configureBottomOverlayWindow();
        buildBottomPillUi();
        triggerQuickCall();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (inFlight) {
            return;
        }
        if (lastOutcomeSuccess && (SystemClock.uptimeMillis() - sLastSuccessAtMs) < SUCCESS_COOLDOWN_MS) {
            showSuccessPill();
            scheduleDismiss(DISMISS_SUCCESS_MS);
            return;
        }
        triggerQuickCall();
    }

    private void configureBottomOverlayWindow() {
        Window win = getWindow();
        if (win == null) {
            return;
        }
        win.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
        win.addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                | WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH);
        WindowManager.LayoutParams lp = win.getAttributes();
        lp.width = WindowManager.LayoutParams.MATCH_PARENT;
        lp.height = WindowManager.LayoutParams.WRAP_CONTENT;
        lp.gravity = Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL;
        lp.dimAmount = 0f;
        win.setAttributes(lp);
    }

    private void buildBottomPillUi() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.TRANSPARENT);
        root.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT));

        // 1×1 隐形容器：仅在冷启动兜底时挂载 GeckoView，不可见、不拦截点击、不占大屏空间
        hiddenGeckoHost = new FrameLayout(this);
        hiddenGeckoHost.setAlpha(0f);
        hiddenGeckoHost.setClickable(false);
        hiddenGeckoHost.setFocusable(false);
        FrameLayout.LayoutParams hiddenLp = new FrameLayout.LayoutParams(1, 1, Gravity.BOTTOM | Gravity.START);
        root.addView(hiddenGeckoHost, hiddenLp);

        // 底部居中紧凑圆角胶囊提示条
        pillContainer = new LinearLayout(this);
        pillContainer.setOrientation(LinearLayout.HORIZONTAL);
        pillContainer.setGravity(Gravity.CENTER_VERTICAL);
        pillContainer.setPadding(dp(22), dp(11), dp(24), dp(11));
        pillContainer.setElevation(dp(8));

        pillBackground = new GradientDrawable();
        pillBackground.setCornerRadius(dp(999));
        pillBackground.setColor(Color.parseColor("#EB1C231F"));
        pillBackground.setStroke(dp(1), Color.parseColor("#40F2C230"));
        pillContainer.setBackground(pillBackground);

        badgeView = new TextView(this);
        badgeView.setGravity(Gravity.CENTER);
        badgeView.setTextSize(13f);
        badgeView.setTypeface(Typeface.DEFAULT_BOLD);
        badgeView.setTextColor(Color.parseColor("#1C231F"));
        badgeView.setText("•");

        badgeBackground = new GradientDrawable();
        badgeBackground.setShape(GradientDrawable.OVAL);
        badgeBackground.setColor(Color.parseColor("#F2C230"));
        badgeView.setBackground(badgeBackground);

        LinearLayout.LayoutParams badgeLp = new LinearLayout.LayoutParams(dp(22), dp(22));
        badgeLp.rightMargin = dp(10);
        pillContainer.addView(badgeView, badgeLp);

        messageView = new TextView(this);
        messageView.setTextSize(16f);
        messageView.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        messageView.setTextColor(Color.parseColor("#FFFDF8"));
        messageView.setSingleLine(true);
        messageView.setText("正在呼叫服务…");
        pillContainer.addView(messageView);

        pillContainer.setOnClickListener(v -> {
            if (!inFlight) {
                finishSilently();
            }
        });

        FrameLayout.LayoutParams pillLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        pillLp.bottomMargin = dp(32);
        pillLp.topMargin = dp(8);
        pillLp.leftMargin = dp(24);
        pillLp.rightMargin = dp(24);
        root.addView(pillContainer, pillLp);

        setContentView(root);
    }

    private void triggerQuickCall() {
        mainHandler.removeCallbacks(autoDismissTask);
        mainHandler.removeCallbacks(warmFallbackTask);
        mainHandler.removeCallbacks(coldTimeoutTask);

        long now = SystemClock.uptimeMillis();
        if (sLastSuccessAtMs > 0L && (now - sLastSuccessAtMs) < SUCCESS_COOLDOWN_MS) {
            inFlight = false;
            lastOutcomeSuccess = true;
            showSuccessPill();
            scheduleDismiss(DISMISS_SUCCESS_MS);
            return;
        }

        inFlight = true;
        lastOutcomeSuccess = false;
        coldCallPosted = false;
        currentClientKey = UUID.randomUUID().toString();
        showCallingPill();

        final int reqId = GeckoEngineHolder.nextRequestId();
        activeWarmRequestId = reqId;
        boolean dispatchedWarm = GeckoEngineHolder.dispatchQuickCallViaMain(
                config.getServerUrl(),
                reqId,
                currentClientKey,
                (ok, alreadyOpen, status, code, message) -> {
                    if (isFinishing() || activeWarmRequestId != reqId) {
                        return;
                    }
                    activeWarmRequestId = -1;
                    mainHandler.removeCallbacks(warmFallbackTask);
                    completeCall(ok, alreadyOpen, status, code, message);
                });

        if (dispatchedWarm) {
            mainHandler.postDelayed(warmFallbackTask, WARM_FALLBACK_TIMEOUT_MS);
        } else {
            activeWarmRequestId = -1;
            startColdFallback(currentClientKey);
        }
    }

    private void startColdFallback(String clientKey) {
        if (!inFlight || isFinishing()) {
            return;
        }
        cleanupColdSession();

        final int reqId = GeckoEngineHolder.nextRequestId();
        activeColdRequestId = reqId;
        coldCallPosted = false;
        mainHandler.removeCallbacks(coldTimeoutTask);
        mainHandler.postDelayed(coldTimeoutTask, COLD_CALL_TIMEOUT_MS);

        try {
            GeckoRuntime runtime = GeckoEngineHolder.ensureRuntime(this, config);
            GeckoView gv = new GeckoView(this);
            gv.setAlpha(0f);
            gv.setClickable(false);
            gv.setFocusable(false);
            coldGeckoView = gv;
            hiddenGeckoHost.removeAllViews();
            hiddenGeckoHost.addView(gv, new FrameLayout.LayoutParams(1, 1));

            GeckoSessionSettings settings = new GeckoSessionSettings.Builder()
                    .usePrivateMode(false)
                    .useTrackingProtection(false)
                    .allowJavascript(true)
                    .displayMode(GeckoSessionSettings.DISPLAY_MODE_STANDALONE)
                    .viewportMode(GeckoSessionSettings.VIEWPORT_MODE_MOBILE)
                    .suspendMediaWhenInactive(false)
                    .build();

            GeckoSession session = new GeckoSession(settings);
            session.setNavigationDelegate(new GeckoSession.NavigationDelegate() {
                @Override
                public GeckoResult<AllowOrDeny> onLoadRequest(GeckoSession s, LoadRequest request) {
                    if (request == null || request.uri == null) {
                        return GeckoResult.allow();
                    }
                    String uri = request.uri;
                    if ("about:blank".equalsIgnoreCase(uri)
                            || uri.startsWith("blob:")
                            || uri.startsWith("resource://")
                            || GeckoEngineHolder.isSameOrigin(uri, config.getServerUrl())) {
                        return GeckoResult.allow();
                    }
                    return GeckoResult.deny();
                }

                @Override
                public GeckoResult<String> onLoadError(GeckoSession s, String uri, WebRequestError error) {
                    mainHandler.post(() -> {
                        if (inFlight && activeColdRequestId == reqId) {
                            completeCall(false, false, 0, "LOAD_ERROR", "网络异常，呼叫失败");
                        }
                    });
                    return GeckoResult.fromValue(null);
                }
            });

            session.open(runtime);
            session.setActive(true);
            coldSession = session;
            gv.setSession(session);

            GeckoEngineHolder.ensureBridgeExtension(runtime, new GeckoEngineHolder.ExtensionCallback() {
                @Override
                public void onReady(WebExtension ext) {
                    if (isFinishing() || coldSession != session || activeColdRequestId != reqId) {
                        return;
                    }
                    bindColdBridgeAndLoad(ext, session, reqId, clientKey);
                }

                @Override
                public void onError(Throwable error) {
                    if (inFlight && activeColdRequestId == reqId) {
                        completeCall(false, false, 0, "BRIDGE_ERROR", "呼叫组件启动失败，请重试");
                    }
                }
            });
        } catch (Throwable err) {
            completeCall(false, false, 0, "ENGINE_ERROR", "呼叫服务暂不可用，请重试");
        }
    }

    private void bindColdBridgeAndLoad(WebExtension ext, GeckoSession session, int reqId, String clientKey) {
        session.getWebExtensionController().setMessageDelegate(ext, new WebExtension.MessageDelegate() {
            @Override
            public void onConnect(WebExtension.Port port) {
                port.setDelegate(new WebExtension.PortDelegate() {
                    @Override
                    public void onPortMessage(Object message, WebExtension.Port p) {
                        if (!(message instanceof JSONObject)) {
                            return;
                        }
                        JSONObject obj = (JSONObject) message;
                        String type = obj.optString("type", "");
                        if ("ready".equals(type)) {
                            if (!coldCallPosted && inFlight && activeColdRequestId == reqId) {
                                coldCallPosted = true;
                                try {
                                    JSONObject req = new JSONObject();
                                    req.put("type", "quick_call");
                                    req.put("requestId", reqId);
                                    req.put("clientKey", clientKey);
                                    req.put("note", "");
                                    p.postMessage(req);
                                } catch (Throwable ignored) {
                                    completeCall(false, false, 0, "PORT_ERROR", "呼叫发送失败，请重试");
                                }
                            }
                        } else if ("quick_call_result".equals(type)) {
                            int respId = obj.optInt("requestId", -1);
                            if (respId == reqId && inFlight && activeColdRequestId == reqId) {
                                completeCall(
                                        obj.optBoolean("ok", false),
                                        obj.optBoolean("alreadyOpen", false),
                                        obj.optInt("status", 0),
                                        obj.optString("code", ""),
                                        obj.optString("message", ""));
                            }
                        }
                    }

                    @Override
                    public void onDisconnect(WebExtension.Port p) {
                        // 冷启动期间若页面发生同源跳转导致旧端口断开，允许新端口以同一 clientKey 幂等补发
                        if (inFlight && activeColdRequestId == reqId) {
                            coldCallPosted = false;
                        }
                    }
                });
            }
        }, GeckoEngineHolder.NATIVE_APP_NAME);

        session.loadUri(config.getServerUrl());
    }

    private void completeCall(boolean ok, boolean alreadyOpen, int status, String code, String message) {
        mainHandler.post(() -> {
            if (isFinishing()) {
                return;
            }
            mainHandler.removeCallbacks(warmFallbackTask);
            mainHandler.removeCallbacks(coldTimeoutTask);
            if (activeWarmRequestId >= 0) {
                GeckoEngineHolder.cancelQuickCallListener(activeWarmRequestId);
                activeWarmRequestId = -1;
            }
            activeColdRequestId = -1;
            inFlight = false;
            cleanupColdSession();

            if (ok) {
                sLastSuccessAtMs = SystemClock.uptimeMillis();
                lastOutcomeSuccess = true;
                showSuccessPill();
                scheduleDismiss(DISMISS_SUCCESS_MS);
            } else {
                lastOutcomeSuccess = false;
                showErrorPill(friendlyErrorText(status, code, message));
                scheduleDismiss(DISMISS_ERROR_MS);
            }
        });
    }

    private static String friendlyErrorText(int status, String code, String rawMessage) {
        if (status == 401 || "UNAUTHORIZED".equals(code)) {
            return "请先在「按摩安排」登录终端号";
        }
        if ("TERMINAL_NOT_BOUND".equals(code)) {
            return "请先在「按摩安排」绑定本房间";
        }
        if (status == 403) {
            return "请在「按摩安排」用包房终端号登录";
        }
        if (status >= 500) {
            return "系统暂时繁忙，请稍后重试";
        }
        if (status == 0) {
            return "暂时连不上门店系统，请稍后重试";
        }
        if (rawMessage != null && !rawMessage.trim().isEmpty()) {
            String trimmed = rawMessage.trim();
            return trimmed.length() > 28 ? trimmed.substring(0, 28) + "…" : trimmed;
        }
        return "呼叫失败，请稍后重试";
    }

    private void showCallingPill() {
        pillBackground.setColor(Color.parseColor("#EB1C231F"));
        pillBackground.setStroke(dp(1), Color.parseColor("#44F2C230"));
        badgeBackground.setColor(Color.parseColor("#F2C230"));
        badgeView.setTextColor(Color.parseColor("#1C231F"));
        badgeView.setText("•");
        messageView.setText("正在呼叫服务…");
    }

    private void showSuccessPill() {
        pillBackground.setColor(Color.parseColor("#F224493A"));
        pillBackground.setStroke(dp(1), Color.parseColor("#88F2C230"));
        badgeBackground.setColor(Color.parseColor("#F2C230"));
        badgeView.setTextColor(Color.parseColor("#1C231F"));
        badgeView.setText("✓");
        messageView.setText("已呼叫服务");
    }

    private void showErrorPill(String text) {
        pillBackground.setColor(Color.parseColor("#F28E2C24"));
        pillBackground.setStroke(dp(1), Color.parseColor("#66FFFDF8"));
        badgeBackground.setColor(Color.parseColor("#FFFDF8"));
        badgeView.setTextColor(Color.parseColor("#8E2C24"));
        badgeView.setText("!");
        messageView.setText(text);
    }

    private void scheduleDismiss(long delayMs) {
        mainHandler.removeCallbacks(autoDismissTask);
        mainHandler.postDelayed(autoDismissTask, delayMs);
    }

    private void cleanupColdSession() {
        if (coldGeckoView != null) {
            try {
                coldGeckoView.releaseSession();
            } catch (Throwable ignored) {
            }
            if (hiddenGeckoHost != null) {
                hiddenGeckoHost.removeAllViews();
            }
            coldGeckoView = null;
        }
        if (coldSession != null) {
            try {
                coldSession.close();
            } catch (Throwable ignored) {
            }
            coldSession = null;
        }
    }

    private void finishSilently() {
        if (!isFinishing()) {
            finish();
            overridePendingTransition(0, 0);
        }
    }

    @Override
    public boolean onTouchEvent(MotionEvent event) {
        if (event != null && event.getAction() == MotionEvent.ACTION_OUTSIDE && !inFlight) {
            finishSilently();
            return true;
        }
        return super.onTouchEvent(event);
    }

    @Override
    protected void onDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        if (activeWarmRequestId >= 0) {
            GeckoEngineHolder.cancelQuickCallListener(activeWarmRequestId);
            activeWarmRequestId = -1;
        }
        activeColdRequestId = -1;
        inFlight = false;
        cleanupColdSession();
        super.onDestroy();
    }

    private int dp(int value) {
        return Math.round(value * screenDensity);
    }
}
