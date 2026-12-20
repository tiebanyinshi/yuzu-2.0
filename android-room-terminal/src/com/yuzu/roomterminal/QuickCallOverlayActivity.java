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

/**
 * 「一键呼叫服务」后台承载浮层（方案 B2 · Shell v2.1.0）
 *
 * - 不注册桌面 LAUNCHER 图标，仅允许同发布密钥签名的独立小包 com.yuzu.roomcall（「一键呼叫服务」）
 *   通过 signature 级权限 com.yuzu.roomterminal.permission.QUICK_CALL 唤起；
 * - 独立任务栈（singleInstance + 独立 taskAffinity）+ 透明底部窄条窗口（WRAP_CONTENT + Gravity.BOTTOM），
 *   绝不拉起「按摩安排」包房终端页面、不占用大屏空间；
 * - 发送前通过 PendingQuickCallStore 将操作编号（clientKey）与原请求同步落盘并读回核对，存不了就不发；
 *   超时、断网、5xx 或回包异常时保留原编号，下次点击原样重提核对，不重复建单；
 * - 直接复用本机已登录的终端账号与房号绑定 Cookie（yuzu_sid + yuzu_room_terminal）调用 POST /api/room-terminal/calls，
 *   呼叫成功后在屏幕底部弹出轻提示「已呼叫服务」并在 2.2 秒后自动消失。
 */
public class QuickCallOverlayActivity extends Activity {

    private static final long SUCCESS_COOLDOWN_MS = 2500L;
    private static final long WARM_FALLBACK_TIMEOUT_MS = 2500L;
    private static final long COLD_CALL_TIMEOUT_MS = 12000L;
    private static final long DISMISS_SUCCESS_MS = 2200L;
    private static final long DISMISS_ERROR_MS = 3500L;

    private static long sLastSuccessAtMs = 0L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private TerminalConfig config;
    private PendingQuickCallStore pendingStore;
    private float screenDensity = 1.0f;

    private LinearLayout pillContainer;
    private GradientDrawable pillBackground;
    private TextView badgeView;
    private GradientDrawable badgeBackground;
    private TextView messageView;
    private FrameLayout hiddenGeckoHost;

    private boolean inFlight = false;
    private boolean lastOutcomeSuccess = false;
    private int activeWarmRequestId = -1;
    private int activeColdRequestId = -1;
    private PendingQuickCallStore.PendingQuickCall activePending = null;
    private boolean coldCallPosted = false;

    private GeckoView coldGeckoView;
    private GeckoSession coldSession;

    private final Runnable autoDismissTask = this::finishSilently;

    private final Runnable warmFallbackTask = () -> {
        if (!inFlight || activeWarmRequestId < 0 || activePending == null || isFinishing()) {
            return;
        }
        int staleId = activeWarmRequestId;
        activeWarmRequestId = -1;
        GeckoEngineHolder.cancelQuickCallListener(staleId);
        startColdFallback(activePending);
    };

    private final Runnable coldTimeoutTask = () -> {
        if (!inFlight || activePending == null || isFinishing()) {
            return;
        }
        completeCall(activePending.clientKey, false, false, 0, "TIMEOUT", "连接超时，结果待确认");
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        overridePendingTransition(0, 0);

        config = new TerminalConfig(this);
        pendingStore = new PendingQuickCallStore(this);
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
        String serverUrl = config.getServerUrl();
        if (pendingStore.load(serverUrl) == null
                && lastOutcomeSuccess
                && (SystemClock.uptimeMillis() - sLastSuccessAtMs) < SUCCESS_COOLDOWN_MS) {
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

        hiddenGeckoHost = new FrameLayout(this);
        hiddenGeckoHost.setAlpha(0f);
        hiddenGeckoHost.setClickable(false);
        hiddenGeckoHost.setFocusable(false);
        FrameLayout.LayoutParams hiddenLp = new FrameLayout.LayoutParams(1, 1, Gravity.BOTTOM | Gravity.START);
        root.addView(hiddenGeckoHost, hiddenLp);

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

        String serverUrl = config.getServerUrl();
        long now = SystemClock.uptimeMillis();
        if (pendingStore.load(serverUrl) == null
                && sLastSuccessAtMs > 0L
                && (now - sLastSuccessAtMs) < SUCCESS_COOLDOWN_MS) {
            inFlight = false;
            lastOutcomeSuccess = true;
            showSuccessPill();
            scheduleDismiss(DISMISS_SUCCESS_MS);
            return;
        }

        // 「结果待确认」：发送前必须先落盘并读回原编号与原请求；已有未确认记录时严格原样复用，存不了就不发
        PendingQuickCallStore.PendingQuickCall pending = pendingStore.prepareOrReuse(serverUrl);
        if (pending == null) {
            inFlight = false;
            lastOutcomeSuccess = false;
            activePending = null;
            showErrorPill("本机无法保存操作编号，未发起呼叫");
            scheduleDismiss(DISMISS_ERROR_MS);
            return;
        }

        inFlight = true;
        lastOutcomeSuccess = false;
        coldCallPosted = false;
        activePending = pending;
        showCallingPill(pending.reused);

        final int reqId = GeckoEngineHolder.nextRequestId();
        final String reqClientKey = pending.clientKey;
        activeWarmRequestId = reqId;
        boolean dispatchedWarm = GeckoEngineHolder.dispatchQuickCallViaMain(
                pending.serverUrl,
                reqId,
                pending.clientKey,
                pending.target,
                pending.note,
                (ok, alreadyOpen, status, code, message) -> {
                    if (isFinishing() || activeWarmRequestId != reqId) {
                        return;
                    }
                    activeWarmRequestId = -1;
                    mainHandler.removeCallbacks(warmFallbackTask);
                    completeCall(reqClientKey, ok, alreadyOpen, status, code, message);
                });

        if (dispatchedWarm) {
            mainHandler.postDelayed(warmFallbackTask, WARM_FALLBACK_TIMEOUT_MS);
        } else {
            activeWarmRequestId = -1;
            startColdFallback(pending);
        }
    }

    private void startColdFallback(PendingQuickCallStore.PendingQuickCall pending) {
        if (!inFlight || pending == null || isFinishing()) {
            return;
        }
        cleanupColdSession();

        final int reqId = GeckoEngineHolder.nextRequestId();
        final String reqClientKey = pending.clientKey;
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
                            || GeckoEngineHolder.isSameOrigin(uri, pending.serverUrl)) {
                        return GeckoResult.allow();
                    }
                    return GeckoResult.deny();
                }

                @Override
                public GeckoResult<String> onLoadError(GeckoSession s, String uri, WebRequestError error) {
                    mainHandler.post(() -> {
                        if (inFlight && activeColdRequestId == reqId) {
                            completeCall(reqClientKey, false, false, 0, "LOAD_ERROR", "网络异常，结果待确认");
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
                    bindColdBridgeAndLoad(ext, session, reqId, pending);
                }

                @Override
                public void onError(Throwable error) {
                    if (inFlight && activeColdRequestId == reqId) {
                        completeCall(reqClientKey, false, false, 0, "BRIDGE_ERROR", "呼叫组件启动失败，请重试");
                    }
                }
            });
        } catch (Throwable err) {
            completeCall(reqClientKey, false, false, 0, "ENGINE_ERROR", "呼叫服务暂不可用，请重试");
        }
    }

    private void bindColdBridgeAndLoad(
            WebExtension ext,
            GeckoSession session,
            int reqId,
            PendingQuickCallStore.PendingQuickCall pending) {
        final String reqClientKey = pending.clientKey;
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
                                    req.put("clientKey", pending.clientKey);
                                    req.put("target", pending.target);
                                    req.put("note", pending.note);
                                    p.postMessage(req);
                                } catch (Throwable ignored) {
                                    completeCall(reqClientKey, false, false, 0, "PORT_ERROR", "呼叫发送失败，请重试");
                                }
                            }
                        } else if ("quick_call_result".equals(type)) {
                            int respId = obj.optInt("requestId", -1);
                            if (respId == reqId && inFlight && activeColdRequestId == reqId) {
                                completeCall(
                                        reqClientKey,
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
                        if (inFlight && activeColdRequestId == reqId) {
                            coldCallPosted = false;
                        }
                    }
                });
            }
        }, GeckoEngineHolder.NATIVE_APP_NAME);

        session.loadUri(pending.serverUrl);
    }

    private void completeCall(
            String clientKey,
            boolean ok,
            boolean alreadyOpen,
            int status,
            String code,
            String message) {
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
            activePending = null;
            cleanupColdSession();

            // 仅在服务端明确终态（已生效或该编号明确作废）时清除持久化记录；超时/断网/5xx/回包异常一律保留以便下次原样核对
            if (PendingQuickCallStore.shouldClearPending(ok, status, code)) {
                pendingStore.clearIfMatches(clientKey);
            }

            if (ok) {
                sLastSuccessAtMs = SystemClock.uptimeMillis();
                lastOutcomeSuccess = true;
                showSuccessPill();
                scheduleDismiss(DISMISS_SUCCESS_MS);
            } else {
                lastOutcomeSuccess = false;
                boolean uncertain = PendingQuickCallStore.isUncertainFailure(false, status);
                showErrorPill(friendlyErrorText(status, code, message, uncertain));
                scheduleDismiss(DISMISS_ERROR_MS);
            }
        });
    }

    private static String friendlyErrorText(int status, String code, String rawMessage, boolean uncertain) {
        if (status == 401 || "UNAUTHORIZED".equals(code)) {
            return "请先在「按摩安排」登录终端号";
        }
        if ("TERMINAL_NOT_BOUND".equals(code)) {
            return "请先在「按摩安排」绑定本房间";
        }
        if (status == 403) {
            return "请在「按摩安排」用包房终端号登录";
        }
        if (status == 409 && "IDEMPOTENCY_CONFLICT".equals(code)) {
            return "上次呼叫属旧房间，已重置请再点一次";
        }
        if (uncertain) {
            return "结果待确认，再点一次原样核对";
        }
        if (rawMessage != null && !rawMessage.trim().isEmpty()) {
            String trimmed = rawMessage.trim();
            return trimmed.length() > 28 ? trimmed.substring(0, 28) + "…" : trimmed;
        }
        return "呼叫失败，请稍后重试";
    }

    private void showCallingPill(boolean retryingPending) {
        pillBackground.setColor(Color.parseColor("#EB1C231F"));
        pillBackground.setStroke(dp(1), Color.parseColor("#44F2C230"));
        badgeBackground.setColor(Color.parseColor("#F2C230"));
        badgeView.setTextColor(Color.parseColor("#1C231F"));
        badgeView.setText("•");
        messageView.setText(retryingPending ? "正在核对上次呼叫…" : "正在呼叫服务…");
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
