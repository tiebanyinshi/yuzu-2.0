package com.yuzu.roomterminal;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.graphics.Rect;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.text.InputType;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;
import org.mozilla.geckoview.AllowOrDeny;
import org.mozilla.geckoview.GeckoResult;
import org.mozilla.geckoview.GeckoRuntime;
import org.mozilla.geckoview.GeckoSession;
import org.mozilla.geckoview.GeckoSessionSettings;
import org.mozilla.geckoview.GeckoView;
import org.mozilla.geckoview.StorageController;
import org.mozilla.geckoview.WebExtension;
import org.mozilla.geckoview.WebRequestError;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 柚子 · 包房技师终端 Android 11 独立内核外壳（Shell v2.0.0 · 内置 Mozilla GeckoView 128 ESR）
 *
 * 核心设计：
 * 1. 内置 Mozilla GeckoView 128 ESR（Firefox 128 现代引擎，arm64-v8a），彻底摆脱国产 Android 11
 *    无 GMS 商显面板（如 rockchip TS-2288）出厂老旧系统 WebView（Chrome 83）导致的 ES2021 / Tailwind v4 白屏问题；
 * 2. 定时轮询同源 /api/ping（Cache-Control: no-store，每 60 秒）核对 version / commit / client 入口脚本，
 *    发现云端发版后自动避让操作弹窗与 5 秒撤销倒计时，空闲时自动清理 ALL_CACHES 并热刷新（完整保留登录 Cookie 与房号绑定）；
 * 3. 原生 USB HID 读卡器全局拦截（适配 Sycreader SYC ID&IC USB Reader [FFFF:0035]，兼容带回车与无回车 180ms 自动提交），
 *    经 GeckoView 内置 WebExtension 通道无侵入回填云端 #rt-badge / #rt-tag，100% 遵循服务端 CSP；
 * 4. 专为 1920×1080 横屏智能面板打造：沉浸式全屏、常亮、进程崩溃自动恢复、原生断网诊断覆盖层（5 秒自动重连）；
 * 5. 左上角热区 2.5 秒内连续轻点 5 下（或按菜单键）呼出「终端外壳设置与诊断」。
 */
public class MainActivity extends Activity implements UsbCardReader.Listener {

    /** 云端版本静默巡检间隔（60 秒，轮询带 no-store 的 /api/ping） */
    private static final long CLOUD_SYNC_INTERVAL_MS = 60 * 1000L;
    /** 技师操作中延后自动刷新的重试间隔（15 秒） */
    private static final long CLOUD_SYNC_DEFER_MS = 15 * 1000L;
    /** 断网诊断页自动重试倒计时（秒） */
    private static final int OFFLINE_RETRY_SECONDS = 5;
    /** 页面加载完成后等待云端 React 应用挂载的看门狗超时（毫秒），用于识别 HTTP 502/503 等网关错误页 */
    private static final long APP_MOUNT_WATCHDOG_MS = 6000L;

    private static final Pattern JSON_VERSION_PAT = Pattern.compile("\"version\"\\s*:\\s*\"([^\"]{1,64})\"");
    private static final Pattern JSON_COMMIT_PAT = Pattern.compile("\"commit\"\\s*:\\s*\"([^\"]{1,64})\"");
    private static final Pattern JSON_CLIENT_PAT = Pattern.compile("\"client\"\\s*:\\s*\"([^\"]{1,160})\"");
    private static final Pattern JSON_INSTANCE_PAT = Pattern.compile("\"instance\"\\s*:\\s*\"([^\"]{1,32})\"");
    private static final Pattern SAFE_HOST_PAT = Pattern.compile("^[A-Za-z0-9.-]{1,253}$");

    private TerminalConfig config;
    private FrameLayout rootLayout;
    private GeckoView geckoView;
    private GeckoSession geckoSession;
    private WebExtension bridgeExtension;
    private WebExtension.Port activeBridgePort;
    private UsbCardReader usbCardReader;
    private TextToSpeech tts;
    private boolean ttsReady = false;
    private long lastBackPressMs = 0L;

    // 原生加载与断网诊断覆盖层
    private View overlayContainer;
    private TextView overlayTitleView;
    private TextView overlaySubView;
    private TextView overlayDetailView;
    private TextView overlayCountdownView;
    private View overlayActionsRow;
    private boolean showingOfflineOverlay = false;
    private int offlineRetryLeftSec = OFFLINE_RETRY_SECONDS;

    // 左上角连续 5 次点击呼出管理员外壳设置
    private int cornerTapCount = 0;
    private long firstCornerTapMs = 0L;

    // 运行期状态
    private String currentLocation = "";
    private boolean pageCanGoBack = false;
    private boolean appMountedOnCurrentLoad = false;
    private int pageLoadGeneration = 0;
    private String liveCloudVersion = "";
    private String liveCloudCommit = "";
    private String liveCloudClient = "";
    private String liveCloudInstance = "";
    private String pendingSyncVersion = "";
    private int idleCheckSeq = 0;
    private boolean waitingIdleCheck = false;
    private int physWidthPx = 1920;
    private int physHeightPx = 1080;
    private float screenDensity = 1.0f;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();

    private final Runnable cloudSyncTicker = new Runnable() {
        @Override
        public void run() {
            checkCloudVersionAndSync(false);
            mainHandler.postDelayed(this, CLOUD_SYNC_INTERVAL_MS);
        }
    };

    private final Runnable deferredSyncTask = () -> {
        if (!pendingSyncVersion.isEmpty() && !isFinishing()) {
            requestIdleCheckAndSync(pendingSyncVersion);
        }
    };

    private final Runnable idleCheckTimeoutTask = () -> {
        if (waitingIdleCheck && !pendingSyncVersion.isEmpty()) {
            waitingIdleCheck = false;
            performCloudHotSync(pendingSyncVersion);
        }
    };

    private final Runnable offlineCountdownTicker = new Runnable() {
        @Override
        public void run() {
            if (!showingOfflineOverlay || isFinishing()) {
                return;
            }
            offlineRetryLeftSec -= 1;
            if (offlineRetryLeftSec <= 0) {
                offlineRetryLeftSec = OFFLINE_RETRY_SECONDS;
                if (overlayCountdownView != null) {
                    overlayCountdownView.setText("正在重新连接门店服务器…");
                }
                loadTargetUrl(true);
                mainHandler.removeCallbacks(mountWatchdogTask);
                mainHandler.postDelayed(mountWatchdogTask, APP_MOUNT_WATCHDOG_MS);
                return;
            }
            if (overlayCountdownView != null) {
                overlayCountdownView.setText(offlineRetryLeftSec + " 秒后自动重试…");
            }
            mainHandler.postDelayed(this, 1000L);
        }
    };

    private final Runnable mountWatchdogTask = () -> {
        if (isFinishing() || showingOfflineOverlay || appMountedOnCurrentLoad) {
            return;
        }
        final int gen = pageLoadGeneration;
        probeMainEndpointAndRecover(gen, "页面未能正常挂载（可能遇到 HTTP 5xx 维护页或脚本异常）");
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        config = new TerminalConfig(this);
        detectScreenMetrics();

        try {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        } catch (Throwable ignored) {
        }

        initTts();

        rootLayout = new FrameLayout(this);
        rootLayout.setBackgroundColor(Color.parseColor("#F6F3EC"));
        setContentView(rootLayout);
        applyImmersiveFullscreen();

        buildOverlayView();

        usbCardReader = new UsbCardReader(this, this);
        usbCardReader.start();

        if (!initGeckoEngine()) {
            return;
        }

        loadTargetUrl(false);
        mainHandler.postDelayed(cloudSyncTicker, 2000L);
    }

    private void detectScreenMetrics() {
        try {
            DisplayMetrics dm = getResources().getDisplayMetrics();
            screenDensity = dm.density > 0f ? dm.density : 1.0f;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Rect bounds = getWindowManager().getCurrentWindowMetrics().getBounds();
                physWidthPx = Math.max(bounds.width(), bounds.height());
                physHeightPx = Math.min(bounds.width(), bounds.height());
            } else {
                DisplayMetrics real = new DisplayMetrics();
                @SuppressWarnings("deprecation")
                android.view.Display disp = getWindowManager().getDefaultDisplay();
                if (disp != null) {
                    disp.getRealMetrics(real);
                    physWidthPx = Math.max(real.widthPixels, real.heightPixels);
                    physHeightPx = Math.min(real.widthPixels, real.heightPixels);
                } else {
                    physWidthPx = Math.max(dm.widthPixels, dm.heightPixels);
                    physHeightPx = Math.min(dm.widthPixels, dm.heightPixels);
                }
            }
        } catch (Throwable ignored) {
            physWidthPx = 1920;
            physHeightPx = 1080;
            screenDensity = 1.0f;
        }
    }

    private int dp(int value) {
        return Math.round(value * screenDensity);
    }

    private boolean isFhdPhysicalPanel() {
        return physWidthPx >= 1600 && physHeightPx >= 900;
    }

    private void buildOverlayView() {
        FrameLayout container = new FrameLayout(this);
        container.setBackgroundColor(Color.parseColor("#F6F3EC"));
        container.setClickable(true);

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);

        LinearLayout centerWrap = new LinearLayout(this);
        centerWrap.setOrientation(LinearLayout.VERTICAL);
        centerWrap.setGravity(Gravity.CENTER);
        centerWrap.setPadding(dp(32), dp(24), dp(32), dp(24));

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setGravity(Gravity.CENTER_HORIZONTAL);
        card.setPadding(dp(36), dp(30), dp(36), dp(28));
        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setColor(Color.parseColor("#FFFDF8"));
        cardBg.setCornerRadius(dp(18));
        cardBg.setStroke(dp(2), Color.parseColor("#E4DED1"));
        card.setBackground(cardBg);

        TextView badge = new TextView(this);
        badge.setText("柚");
        badge.setTextSize(24f);
        badge.setTextColor(Color.parseColor("#F2C230"));
        badge.setGravity(Gravity.CENTER);
        GradientDrawable badgeBg = new GradientDrawable();
        badgeBg.setColor(Color.parseColor("#24493A"));
        badgeBg.setCornerRadius(dp(14));
        badge.setBackground(badgeBg);
        LinearLayout.LayoutParams badgeLp = new LinearLayout.LayoutParams(dp(56), dp(56));
        badgeLp.bottomMargin = dp(16);
        card.addView(badge, badgeLp);

        overlayTitleView = new TextView(this);
        overlayTitleView.setText("柚子包房终端 · 正在启动独立现代内核");
        overlayTitleView.setTextSize(22f);
        overlayTitleView.setTextColor(Color.parseColor("#1C231F"));
        overlayTitleView.setGravity(Gravity.CENTER);
        card.addView(overlayTitleView);

        overlaySubView = new TextView(this);
        overlaySubView.setText("正在连接门店云端系统，请稍候…");
        overlaySubView.setTextSize(15f);
        overlaySubView.setTextColor(Color.parseColor("#4A524C"));
        overlaySubView.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        subLp.topMargin = dp(8);
        card.addView(overlaySubView, subLp);

        overlayDetailView = new TextView(this);
        overlayDetailView.setTextSize(14f);
        overlayDetailView.setTextColor(Color.parseColor("#4A524C"));
        overlayDetailView.setPadding(dp(16), dp(12), dp(16), dp(12));
        GradientDrawable detailBg = new GradientDrawable();
        detailBg.setColor(Color.parseColor("#F6F3EC"));
        detailBg.setCornerRadius(dp(10));
        overlayDetailView.setBackground(detailBg);
        LinearLayout.LayoutParams detailLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        detailLp.topMargin = dp(16);
        card.addView(overlayDetailView, detailLp);

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        actions.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams actLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        actLp.topMargin = dp(20);

        Button btnRetry = new Button(this);
        btnRetry.setText("立即重连");
        btnRetry.setOnClickListener(v -> loadTargetUrl(true));
        actions.addView(btnRetry);

        Button btnShell = new Button(this);
        btnShell.setText("终端外壳设置");
        btnShell.setOnClickListener(v -> showShellSettingsDialog());
        actions.addView(btnShell);

        Button btnSys = new Button(this);
        btnSys.setText("系统设置");
        btnSys.setOnClickListener(v -> openSystemSettings());
        actions.addView(btnSys);

        overlayActionsRow = actions;
        card.addView(actions, actLp);

        overlayCountdownView = new TextView(this);
        overlayCountdownView.setTextSize(13f);
        overlayCountdownView.setTextColor(Color.parseColor("#616761"));
        overlayCountdownView.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams cdLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cdLp.topMargin = dp(12);
        card.addView(overlayCountdownView, cdLp);

        LinearLayout.LayoutParams cardLp = new LinearLayout.LayoutParams(
                Math.min(dp(680), ViewGroup.LayoutParams.MATCH_PARENT),
                ViewGroup.LayoutParams.WRAP_CONTENT);
        cardLp.width = dp(680);
        centerWrap.addView(card, cardLp);
        scroll.addView(centerWrap, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        container.addView(scroll, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        overlayContainer = container;
        showLoadingOverlay();
    }

    private void showLoadingOverlay() {
        showingOfflineOverlay = false;
        mainHandler.removeCallbacks(offlineCountdownTicker);
        if (overlayTitleView != null) {
            overlayTitleView.setText("柚子包房终端 · 正在连接云端");
            overlaySubView.setText("已启用内置独立现代内核（GeckoView 128 ESR），正在加载包房终端…");
            overlayDetailView.setText("目标地址：" + config.getServerUrl() + "\n"
                    + "渲染内核：" + TerminalConfig.ENGINE_LABEL + "\n"
                    + "屏幕像素：" + physWidthPx + " × " + physHeightPx + " (density=" + screenDensity + ")\n"
                    + "外壳版本：v" + TerminalConfig.SHELL_VERSION_NAME + " (" + TerminalConfig.SHELL_VERSION_CODE + ")");
            overlayActionsRow.setVisibility(View.GONE);
            overlayCountdownView.setText("首次冷启动内核约需 2–4 秒，请稍候…");
            overlayContainer.setVisibility(View.VISIBLE);
        }
    }

    private void showOfflineOverlay(String title, String detail) {
        showingOfflineOverlay = true;
        offlineRetryLeftSec = OFFLINE_RETRY_SECONDS;
        mainHandler.removeCallbacks(offlineCountdownTicker);
        if (overlayTitleView != null) {
            overlayTitleView.setText(title);
            overlaySubView.setText("终端将自动重试连接云端包房页面，网络恢复后自动进入。");
            overlayDetailView.setText("目标地址：" + config.getServerUrl() + "\n"
                    + "诊断详情：" + detail + "\n"
                    + "系统环境：Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ") · "
                    + Build.MANUFACTURER + " " + Build.MODEL + "\n"
                    + "渲染内核：" + TerminalConfig.ENGINE_LABEL + "\n"
                    + "屏幕像素：" + physWidthPx + " × " + physHeightPx + " (density=" + screenDensity + ")\n"
                    + "外壳版本：v" + TerminalConfig.SHELL_VERSION_NAME + " (" + TerminalConfig.SHELL_VERSION_CODE + ")");
            overlayActionsRow.setVisibility(View.VISIBLE);
            overlayCountdownView.setText(offlineRetryLeftSec + " 秒后自动重试…");
            overlayContainer.setVisibility(View.VISIBLE);
        }
        mainHandler.postDelayed(offlineCountdownTicker, 1000L);
    }

    private void hideOverlay() {
        showingOfflineOverlay = false;
        mainHandler.removeCallbacks(offlineCountdownTicker);
        if (overlayContainer != null) {
            overlayContainer.setVisibility(View.GONE);
        }
    }

    private GeckoRuntime ensureRuntime() {
        return GeckoEngineHolder.ensureRuntime(this, config);
    }

    private void applyRuntimeZoom() {
        GeckoEngineHolder.applyRuntimeZoom(config);
    }

    private boolean initGeckoEngine() {
        try {
            GeckoRuntime runtime = ensureRuntime();

            if (geckoView != null) {
                try {
                    geckoView.releaseSession();
                } catch (Throwable ignored) {
                }
                rootLayout.removeView(geckoView);
                geckoView = null;
            }

            GeckoView gv = new GeckoView(this);
            gv.coverUntilFirstPaint(Color.parseColor("#F6F3EC"));
            geckoView = gv;

            rootLayout.removeAllViews();
            rootLayout.addView(gv, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            rootLayout.addView(overlayContainer, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

            createAndAttachSession(runtime);
            ensureBridgeExtension(runtime);
            return true;
        } catch (Throwable err) {
            rootLayout.removeAllViews();
            rootLayout.addView(overlayContainer, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            showOfflineOverlay("内置现代内核启动失败", err.getClass().getSimpleName() + ": " + err.getMessage());
            return false;
        }
    }

    private void createAndAttachSession(GeckoRuntime runtime) {
        if (geckoSession != null) {
            GeckoEngineHolder.clearMainSession(geckoSession);
            try {
                geckoSession.close();
            } catch (Throwable ignored) {
            }
            geckoSession = null;
        }
        activeBridgePort = null;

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
            public void onLocationChange(GeckoSession s, String url,
                                         List<GeckoSession.PermissionDelegate.ContentPermission> perms,
                                         Boolean hasUserGesture) {
                if (url != null) {
                    currentLocation = url;
                    GeckoEngineHolder.updateMainLocation(url);
                }
            }

            @Override
            public void onCanGoBack(GeckoSession s, boolean canGoBack) {
                pageCanGoBack = canGoBack;
            }

            @Override
            public GeckoResult<AllowOrDeny> onLoadRequest(GeckoSession s, LoadRequest request) {
                if (request == null || request.uri == null) {
                    return GeckoResult.allow();
                }
                if (isAllowedNavigationUri(request.uri)) {
                    return GeckoResult.allow();
                }
                mainHandler.post(() -> Toast.makeText(MainActivity.this,
                        "已拦截非受信任域名的跳转", Toast.LENGTH_SHORT).show());
                return GeckoResult.deny();
            }

            @Override
            public GeckoResult<String> onLoadError(GeckoSession s, String uri, WebRequestError error) {
                String title = "暂时连不上门店服务器";
                String detail = "网络未连接或服务器正在重启";
                if (error != null) {
                    if (error.category == WebRequestError.ERROR_CATEGORY_SECURITY) {
                        title = "HTTPS 安全证书校验失败";
                        detail = "请检查平板「系统设置 → 日期和时间」是否准确（错误码 " + error.code + "）";
                    } else if (error.code == WebRequestError.ERROR_UNKNOWN_HOST) {
                        detail = "域名解析失败，请检查门店网线/Wi-Fi 与 DNS 配置";
                    } else if (error.code == WebRequestError.ERROR_NET_TIMEOUT) {
                        detail = "连接服务器超时，请检查门店外网连接";
                    } else if (error.code == WebRequestError.ERROR_CONNECTION_REFUSED) {
                        detail = "服务器拒绝连接，可能正在发版重启中";
                    } else {
                        detail = "网络请求异常（类别 " + error.category + " / 错误码 " + error.code + "）";
                    }
                }
                final String fTitle = title;
                final String fDetail = detail;
                mainHandler.post(() -> showOfflineOverlay(fTitle, fDetail));
                return GeckoResult.fromValue(null);
            }
        });

        session.setProgressDelegate(new GeckoSession.ProgressDelegate() {
            @Override
            public void onPageStart(GeckoSession s, String url) {
                mainHandler.post(() -> {
                    pageLoadGeneration += 1;
                    appMountedOnCurrentLoad = false;
                    mainHandler.removeCallbacks(mountWatchdogTask);
                });
            }

            @Override
            public void onPageStop(GeckoSession s, boolean success) {
                if (success) {
                    mainHandler.post(() -> {
                        if (showingOfflineOverlay) {
                            return;
                        }
                        if (appMountedOnCurrentLoad) {
                            hideOverlay();
                        } else {
                            // GeckoView 对 HTTP 502/503 等网关错误页也会回调 onPageStop(success=true)，
                            // 此处先等待 WebExtension 确认 #root 挂载或超时后主动探测主地址 HTTP 状态，防止卡死在 5xx 错误页。
                            requestBridgeMountCheck();
                            mainHandler.removeCallbacks(mountWatchdogTask);
                            mainHandler.postDelayed(mountWatchdogTask, APP_MOUNT_WATCHDOG_MS);
                        }
                    });
                }
            }
        });

        session.setContentDelegate(new GeckoSession.ContentDelegate() {
            @Override
            public void onFirstContentfulPaint(GeckoSession s) {
                mainHandler.post(() -> {
                    if (appMountedOnCurrentLoad && !showingOfflineOverlay) {
                        hideOverlay();
                    }
                });
            }

            @Override
            public void onCrash(GeckoSession s) {
                recoverGeckoSession("页面渲染进程异常，已自动恢复");
            }

            @Override
            public void onKill(GeckoSession s) {
                recoverGeckoSession("页面渲染进程被系统回收，已自动恢复");
            }
        });

        session.open(runtime);
        geckoSession = session;
        GeckoEngineHolder.registerMainSession(session);
        if (geckoView != null) {
            geckoView.setSession(session);
        }
        if (bridgeExtension != null) {
            bindExtensionToSession(bridgeExtension, session);
        }
    }

    private void recoverGeckoSession(String toastText) {
        mainHandler.post(() -> {
            if (isFinishing()) return;
            Toast.makeText(MainActivity.this, toastText, Toast.LENGTH_SHORT).show();
            try {
                GeckoRuntime runtime = ensureRuntime();
                createAndAttachSession(runtime);
                loadTargetUrl(false);
            } catch (Throwable err) {
                showOfflineOverlay("内置渲染内核恢复失败", err.getClass().getSimpleName() + ": " + err.getMessage());
            }
        });
    }

    private void ensureBridgeExtension(GeckoRuntime runtime) {
        if (bridgeExtension != null) {
            if (geckoSession != null) {
                bindExtensionToSession(bridgeExtension, geckoSession);
            }
            return;
        }
        GeckoEngineHolder.ensureBridgeExtension(runtime, new GeckoEngineHolder.ExtensionCallback() {
            @Override
            public void onReady(WebExtension ext) {
                if (ext != null) {
                    bridgeExtension = ext;
                    if (geckoSession != null) {
                        bindExtensionToSession(ext, geckoSession);
                    }
                }
            }

            @Override
            public void onError(Throwable error) {
                // 扩展注册失败不影响主页面打开
            }
        });
    }

    private void bindExtensionToSession(WebExtension ext, GeckoSession session) {
        session.getWebExtensionController().setMessageDelegate(ext, new WebExtension.MessageDelegate() {
            @Override
            public void onConnect(WebExtension.Port port) {
                activeBridgePort = port;
                GeckoEngineHolder.registerMainBridgePort(session, port, currentLocation);
                port.setDelegate(new WebExtension.PortDelegate() {
                    @Override
                    public void onPortMessage(Object message, WebExtension.Port p) {
                        handleBridgeMessage(message);
                    }

                    @Override
                    public void onDisconnect(WebExtension.Port p) {
                        GeckoEngineHolder.unregisterMainBridgePort(p);
                        if (activeBridgePort == p) {
                            activeBridgePort = null;
                        }
                    }
                });
                pushBridgeConfig();
            }
        }, GeckoEngineHolder.NATIVE_APP_NAME);
    }

    private void handleBridgeMessage(Object message) {
        if (!(message instanceof JSONObject)) {
            return;
        }
        JSONObject obj = (JSONObject) message;
        String type = obj.optString("type", "");
        if ("ready".equals(type)) {
            String href = obj.optString("href", "");
            if (!href.isEmpty()) {
                currentLocation = href;
                GeckoEngineHolder.updateMainLocation(href);
            }
            pushBridgeConfig();
            handleMountStatusReport(obj.optBoolean("hasRoot", false), obj.optBoolean("mounted", false));
        } else if ("mount_status".equals(type)) {
            handleMountStatusReport(obj.optBoolean("hasRoot", false), obj.optBoolean("mounted", false));
        } else if ("quick_call_result".equals(type)) {
            GeckoEngineHolder.handleQuickCallResult(obj);
        } else if ("tts_speak".equals(type)) {
            String text = obj.optString("text", "");
            speakNow(text);
        } else if ("idle_status".equals(type)) {
            int reqId = obj.optInt("requestId", -1);
            boolean busy = obj.optBoolean("busy", false);
            if (!waitingIdleCheck || reqId != idleCheckSeq) {
                return;
            }
            waitingIdleCheck = false;
            mainHandler.removeCallbacks(idleCheckTimeoutTask);
            if (busy) {
                // 技师正在操作弹窗或 5 秒撤销倒计时中：延后 15 秒再检测，绝不打断
                mainHandler.removeCallbacks(deferredSyncTask);
                mainHandler.postDelayed(deferredSyncTask, CLOUD_SYNC_DEFER_MS);
            } else if (!pendingSyncVersion.isEmpty()) {
                performCloudHotSync(pendingSyncVersion);
            }
        }
    }

    private void handleMountStatusReport(boolean hasRoot, boolean mounted) {
        if (mounted) {
            appMountedOnCurrentLoad = true;
            mainHandler.removeCallbacks(mountWatchdogTask);
            hideOverlay();
            return;
        }
        if (!hasRoot && !showingOfflineOverlay) {
            // 缺少 #root（例如反向代理返回的 HTTP 502/503/504 错误页）：立即探测 HTTP 状态并切入 5 秒自动重连
            final int gen = pageLoadGeneration;
            probeMainEndpointAndRecover(gen, "服务器返回了非终端页面（可能为维护/网关错误页）");
        }
    }

    private void requestBridgeMountCheck() {
        WebExtension.Port port = activeBridgePort;
        if (port == null) return;
        try {
            JSONObject msg = new JSONObject();
            msg.put("type", "check_mount");
            port.postMessage(msg);
        } catch (Throwable ignored) {
        }
    }

    /**
     * 针对 GeckoView 不触发 onLoadError 的 HTTP 5xx 响应（如网关 502/503）做兜底探测：
     * 主地址返回 >= 500、连接失败或未挂载终端应用时，切入原生诊断覆盖层并每 5 秒自动带 BYPASS_CACHE 重连。
     */
    private void probeMainEndpointAndRecover(int expectedGen, String fallbackReason) {
        final URL targetUrl = buildValidatedServerUrl(config.getServerUrl());
        if (targetUrl == null) {
            return;
        }
        ioExecutor.execute(() -> {
            HttpURLConnection conn = null;
            int statusCode = -1;
            String errMsg = null;
            try {
                conn = (HttpURLConnection) targetUrl.openConnection();
                conn.setRequestMethod("GET");
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(5000);
                conn.setReadTimeout(5000);
                conn.setUseCaches(false);
                conn.setRequestProperty("Cache-Control", "no-cache");
                statusCode = conn.getResponseCode();
            } catch (Throwable e) {
                errMsg = e.getClass().getSimpleName() + ": " + e.getMessage();
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }

            final int finalStatus = statusCode;
            final String finalErr = errMsg;
            mainHandler.post(() -> {
                if (isFinishing() || pageLoadGeneration != expectedGen || appMountedOnCurrentLoad) {
                    return;
                }
                if (finalStatus >= 500) {
                    showOfflineOverlay("服务器正在维护或重启（HTTP " + finalStatus + "）",
                            "云端服务返回状态码 " + finalStatus + "，终端将每 " + OFFLINE_RETRY_SECONDS + " 秒自动重试连接。");
                } else if (finalStatus < 0) {
                    showOfflineOverlay("暂时连不上门店服务器",
                            finalErr != null ? finalErr : fallbackReason);
                } else if (activeBridgePort != null) {
                    showOfflineOverlay("包房终端页面未就绪（HTTP " + finalStatus + "）",
                            fallbackReason + "，终端将每 " + OFFLINE_RETRY_SECONDS + " 秒自动重试连接。");
                } else {
                    // 服务器已返回 2xx/3xx 且仅扩展通道暂未就绪时放行页面，避免遮挡正常已渲染界面
                    hideOverlay();
                }
            });
        });
    }

    private static URL buildValidatedServerUrl(String serverUrl) {
        try {
            Uri u = Uri.parse(serverUrl);
            if (u == null) return null;
            String scheme = u.getScheme();
            String host = u.getHost();
            if (scheme == null || host == null) return null;
            String lowerScheme = scheme.toLowerCase(Locale.US);
            if (!"https".equals(lowerScheme) && !"http".equals(lowerScheme)) return null;
            if (!SAFE_HOST_PAT.matcher(host).matches()) return null;
            int port = u.getPort();
            if (port < -1 || port > 65535) return null;
            String path = (u.getPath() == null || u.getPath().isEmpty()) ? "/" : u.getPath();
            return new URI(lowerScheme, null, host, port, path, u.getQuery(), null).toURL();
        } catch (Throwable ignored) {
            return null;
        }
    }

    private void pushBridgeConfig() {
        WebExtension.Port port = activeBridgePort;
        if (port == null) return;
        try {
            JSONObject msg = new JSONObject();
            msg.put("type", "config");
            msg.put("enhanceFhd", config.isFhdEnhanceEnabled() && isFhdPhysicalPanel());
            msg.put("shellVersion", TerminalConfig.SHELL_VERSION_NAME);
            msg.put("ttsReady", ttsReady);
            msg.put("usbConnected", usbCardReader != null && usbCardReader.isConnected());
            msg.put("usbDevice", usbCardReader != null ? usbCardReader.getDeviceName() : "");
            port.postMessage(msg);
        } catch (Throwable ignored) {
        }
    }

    /**
     * 云端版本迭代自动热同步（升级为 /api/ping + Cache-Control: no-store + 避让技师操作）：
     * 每 60 秒及切回前台时静默探测 version / commit / client 入口脚本；
     * 检测到云端发版后先确认页面无弹窗/无倒计时，再仅清理 HTTP 缓存（保留登录 Cookie 与房间绑定）并热刷新。
     */
    private void checkCloudVersionAndSync(boolean manual) {
        if (!manual && !config.isAutoSyncCloudEnabled()) {
            return;
        }
        final String configuredUrl = config.getServerUrl();
        final URL pingUrl = buildSameOriginApiUrl(configuredUrl, "/api/ping");
        if (pingUrl == null) {
            return;
        }

        ioExecutor.execute(() -> {
            String body = fetchJsonNoCache(pingUrl);
            if (body == null) {
                URL healthUrl = buildSameOriginApiUrl(configuredUrl, "/api/health");
                if (healthUrl != null) {
                    body = fetchJsonNoCache(healthUrl);
                }
            }
            if (body == null) {
                return;
            }

            String ver = extractJsonField(JSON_VERSION_PAT, body);
            String commit = extractJsonField(JSON_COMMIT_PAT, body);
            String client = extractJsonField(JSON_CLIENT_PAT, body);
            String inst = extractJsonField(JSON_INSTANCE_PAT, body);
            if (ver.isEmpty() && commit.isEmpty() && client.isEmpty()) {
                return;
            }

            final String prevVer = config.getLastCloudVersion();
            final String prevCommit = config.getLastCloudCommit();
            final String prevClient = config.getLastCloudClient();
            final boolean changed = (!prevCommit.isEmpty() && !commit.isEmpty() && !prevCommit.equals(commit))
                    || (!prevVer.isEmpty() && !ver.isEmpty() && !prevVer.equals(ver))
                    || (!prevClient.isEmpty() && !client.isEmpty() && !prevClient.equals(client));

            liveCloudVersion = ver;
            liveCloudCommit = commit;
            liveCloudClient = client;
            liveCloudInstance = inst;
            config.saveCloudBuild(ver, commit, client);

            if (changed || manual) {
                mainHandler.post(() -> {
                    if (isFinishing() || geckoSession == null) return;
                    if (changed) {
                        if (manual) {
                            performCloudHotSync(ver);
                        } else {
                            requestIdleCheckAndSync(ver);
                        }
                    } else if (manual) {
                        Toast.makeText(MainActivity.this,
                                "已同步云端最新版本 v" + ver,
                                Toast.LENGTH_SHORT).show();
                    }
                });
            }
        });
    }

    private void requestIdleCheckAndSync(String newVersion) {
        pendingSyncVersion = newVersion != null ? newVersion : "";
        WebExtension.Port port = activeBridgePort;
        if (port == null) {
            performCloudHotSync(pendingSyncVersion);
            return;
        }
        try {
            idleCheckSeq += 1;
            waitingIdleCheck = true;
            JSONObject msg = new JSONObject();
            msg.put("type", "check_idle");
            msg.put("requestId", idleCheckSeq);
            port.postMessage(msg);
            mainHandler.removeCallbacks(idleCheckTimeoutTask);
            mainHandler.postDelayed(idleCheckTimeoutTask, 2000L);
        } catch (Throwable ignored) {
            waitingIdleCheck = false;
            performCloudHotSync(pendingSyncVersion);
        }
    }

    private void performCloudHotSync(String newVersion) {
        pendingSyncVersion = "";
        waitingIdleCheck = false;
        mainHandler.removeCallbacks(deferredSyncTask);
        mainHandler.removeCallbacks(idleCheckTimeoutTask);
        if (isFinishing() || geckoSession == null) return;

        Toast.makeText(MainActivity.this,
                "检测到云端已更新至 v" + newVersion + "，正在自动同步…",
                Toast.LENGTH_LONG).show();

        // 仅清理 HTTP / 图片缓存（ALL_CACHES），绝不清理 COOKIES 与 DOM_STORAGES，保证不掉登录态、不解绑房间
        GeckoRuntime rt = GeckoEngineHolder.getRuntimeOrNull();
        if (rt != null) {
            rt.getStorageController()
                    .clearData(StorageController.ClearFlags.ALL_CACHES)
                    .finally_(() -> mainHandler.post(() -> loadTargetUrl(true)));
        } else {
            loadTargetUrl(true);
        }
    }

    private static String fetchJsonNoCache(URL url) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(5000);
            conn.setUseCaches(false);
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("Cache-Control", "no-cache");

            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                return null;
            }
            InputStream is = conn.getInputStream();
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[1024];
            int n;
            int total = 0;
            while ((n = is.read(buf)) > 0 && total < 4096) {
                bos.write(buf, 0, n);
                total += n;
            }
            is.close();
            return new String(bos.toByteArray(), StandardCharsets.UTF_8);
        } catch (Throwable ignored) {
            return null;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private static URL buildSameOriginApiUrl(String serverUrl, String apiPath) {
        try {
            Uri u = Uri.parse(serverUrl);
            if (u == null) return null;
            String scheme = u.getScheme();
            String host = u.getHost();
            if (scheme == null || host == null) return null;
            String lowerScheme = scheme.toLowerCase(Locale.US);
            if (!"https".equals(lowerScheme) && !"http".equals(lowerScheme)) return null;
            if (!SAFE_HOST_PAT.matcher(host).matches()) return null;
            int port = u.getPort();
            if (port < -1 || port > 65535) return null;
            return new URI(lowerScheme, null, host, port, apiPath, null, null).toURL();
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static String extractJsonField(Pattern pattern, String json) {
        if (json == null) return "";
        Matcher m = pattern.matcher(json);
        return m.find() && m.group(1) != null ? m.group(1).trim() : "";
    }

    /** 仅放行当前配置的同源地址及内部空白/Blob 页，拦截非受信任外域跳转 */
    private boolean isAllowedNavigationUri(String rawUri) {
        if (rawUri == null || rawUri.isEmpty()) return false;
        if ("about:blank".equalsIgnoreCase(rawUri) || rawUri.startsWith("blob:") || rawUri.startsWith("resource://")) {
            return true;
        }
        Uri target = Uri.parse(rawUri);
        Uri configured = Uri.parse(config.getServerUrl());
        if (target == null || configured == null) return false;
        String cScheme = configured.getScheme();
        String cHost = configured.getHost();
        String tScheme = target.getScheme();
        String tHost = target.getHost();
        if (cScheme == null || cHost == null || tScheme == null || tHost == null) {
            return false;
        }
        return cScheme.equalsIgnoreCase(tScheme)
                && cHost.equalsIgnoreCase(tHost)
                && configured.getPort() == target.getPort();
    }

    private void loadTargetUrl(boolean bypassCache) {
        if (geckoSession == null) return;
        applyRuntimeZoom();
        pageLoadGeneration += 1;
        appMountedOnCurrentLoad = false;
        showingOfflineOverlay = false;
        mainHandler.removeCallbacks(offlineCountdownTicker);
        mainHandler.removeCallbacks(mountWatchdogTask);
        String url = config.getServerUrl();
        if (bypassCache) {
            geckoSession.load(new GeckoSession.Loader()
                    .uri(url)
                    .flags(GeckoSession.LOAD_FLAGS_BYPASS_CACHE));
        } else {
            geckoSession.loadUri(url);
        }
    }

    private void initTts() {
        try {
            tts = new TextToSpeech(getApplicationContext(), status -> {
                if (status == TextToSpeech.SUCCESS && tts != null) {
                    int res = tts.setLanguage(Locale.CHINA);
                    if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
                        tts.setLanguage(Locale.SIMPLIFIED_CHINESE);
                    }
                    tts.setSpeechRate(0.95f);
                    ttsReady = true;
                    mainHandler.post(this::pushBridgeConfig);
                }
            });
        } catch (Throwable ignored) {
            ttsReady = false;
        }
    }

    private void speakNow(String text) {
        if (text == null || text.trim().isEmpty()) return;
        mainHandler.post(() -> {
            if (tts != null && ttsReady) {
                try {
                    tts.speak(text, TextToSpeech.QUEUE_ADD, null, "yuzu_" + System.currentTimeMillis());
                } catch (Throwable ignored) {
                }
            }
        });
    }

    private void openSystemSettings() {
        try {
            startActivity(new Intent(Settings.ACTION_SETTINGS));
        } catch (Throwable ignored) {
        }
    }

    private void onCornerHotspotTap() {
        long now = SystemClock.uptimeMillis();
        if (now - firstCornerTapMs > 2500L) {
            firstCornerTapMs = now;
            cornerTapCount = 1;
        } else {
            cornerTapCount += 1;
        }
        if (cornerTapCount >= 5) {
            cornerTapCount = 0;
            firstCornerTapMs = 0L;
            showShellSettingsDialog();
        }
    }

    @SuppressWarnings("deprecation")
    private void applyImmersiveFullscreen() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                getWindow().setDecorFitsSystemWindows(false);
                WindowInsetsController controller = getWindow().getInsetsController();
                if (controller != null) {
                    controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                    controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                }
            } else {
                View decor = getWindow().getDecorView();
                decor.setSystemUiVisibility(
                        View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                                | View.SYSTEM_UI_FLAG_FULLSCREEN
                                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                );
            }
        } catch (Throwable ignored) {
        }
    }

    /**
     * 管理员外壳设置弹窗（左上角连点 5 下、菜单键或诊断页呼出）
     */
    private void showShellSettingsDialog() {
        if (usbCardReader != null) {
            usbCardReader.setPaused(true);
            usbCardReader.refreshUsbDevices();
        }
        detectScreenMetrics();

        ScrollView scroll = new ScrollView(this);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(22), dp(16), dp(22), dp(12));
        scroll.addView(box);

        TextView info = new TextView(this);
        info.setTextSize(14f);
        info.setTextColor(Color.parseColor("#4A524C"));
        String usbDesc = usbCardReader != null ? usbCardReader.getDetailedUsbSummary() : "未初始化";
        String lastUid = (usbCardReader != null && !usbCardReader.getLastReadUid().isEmpty())
                ? usbCardReader.getLastReadUid()
                : "暂无";
        boolean overlayGranted = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || Settings.canDrawOverlays(this);
        String cloudDesc = !liveCloudVersion.isEmpty()
                ? ("v" + liveCloudVersion + (liveCloudCommit.length() >= 8 ? " (" + liveCloudCommit.substring(0, 8) + ")" : "")
                    + (liveCloudInstance.isEmpty() ? "" : " · " + liveCloudInstance))
                : (!config.getLastCloudVersion().isEmpty()
                    ? ("v" + config.getLastCloudVersion() + "（已缓存）")
                    : ("基线 v" + TerminalConfig.CLOUD_BASELINE_VERSION + "（连接中）"));
        info.setText("外壳版本：v" + TerminalConfig.SHELL_VERSION_NAME + " (code " + TerminalConfig.SHELL_VERSION_CODE + ") · " + TerminalConfig.ENV_LABEL + "\n"
                + "渲染内核：" + TerminalConfig.ENGINE_LABEL + "\n"
                + "云端同步版本：" + cloudDesc + "\n"
                + "系统版本：Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ") · " + Build.MANUFACTURER + " " + Build.MODEL + "\n"
                + "物理分辨率：" + physWidthPx + " × " + physHeightPx + " (density=" + screenDensity + ")\n"
                + "桥接通道：" + (activeBridgePort != null ? "已连接（支持免聚焦刷卡与空闲热同步）" : "等待页面就绪") + "\n"
                + "原生中文语音：" + (ttsReady ? "已就绪" : "未安装系统 TTS 引擎（自动回退浏览器语音）") + "\n"
                + "开机自启权限：" + (overlayGranted ? "已具备后台拉起豁免" : "建议设为默认主屏幕或授予上层显示权限") + "\n"
                + "USB 设备清单：" + usbDesc + "\n"
                + "最近刷卡 UID：" + lastUid + "\n"
                + "当前页面：" + (!currentLocation.isEmpty() ? currentLocation : config.getServerUrl()));
        box.addView(info);

        LinearLayout bootTools = new LinearLayout(this);
        bootTools.setOrientation(LinearLayout.HORIZONTAL);
        bootTools.setPadding(0, dp(8), 0, 0);

        Button btnHome = new Button(this);
        btnHome.setText("设为默认主屏幕（推荐开机直进）");
        btnHome.setOnClickListener(v -> {
            try {
                startActivity(new Intent(Settings.ACTION_HOME_SETTINGS));
            } catch (Throwable ignored) {
                Toast.makeText(this, "请在系统设置 → 默认应用中选择「柚子包房终端」", Toast.LENGTH_LONG).show();
            }
        });
        bootTools.addView(btnHome);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(this)) {
            Button btnOverlay = new Button(this);
            btnOverlay.setText("授予开机拉起权限");
            btnOverlay.setOnClickListener(v -> {
                try {
                    Intent i = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName()));
                    startActivity(i);
                } catch (Throwable ignored) {
                }
            });
            bootTools.addView(btnOverlay);
        }
        box.addView(bootTools);

        TextView lblUrl = new TextView(this);
        lblUrl.setText("\n云端 / 门店服务器地址（云端发版 60 秒内空闲自动热同步）：");
        lblUrl.setTextSize(14f);
        lblUrl.setTextColor(Color.parseColor("#1C231F"));
        box.addView(lblUrl);

        EditText etUrl = new EditText(this);
        etUrl.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        etUrl.setText(config.getServerUrl());
        etUrl.setHint(TerminalConfig.DEFAULT_SERVER_URL);
        box.addView(etUrl);

        TextView lblZoom = new TextView(this);
        lblZoom.setText("\n页面字号缩放百分比（0 = 1080p 默认，或手动 70–150）：");
        lblZoom.setTextSize(14f);
        lblZoom.setTextColor(Color.parseColor("#1C231F"));
        box.addView(lblZoom);

        EditText etZoom = new EditText(this);
        etZoom.setInputType(InputType.TYPE_CLASS_NUMBER);
        etZoom.setText(String.valueOf(config.getTextZoom()));
        box.addView(etZoom);

        CheckBox cbSync = new CheckBox(this);
        cbSync.setText("自动跟随云端版本迭代热同步（空闲时静默刷新，保留登录态）");
        cbSync.setChecked(config.isAutoSyncCloudEnabled());
        box.addView(cbSync);

        CheckBox cbFhd = new CheckBox(this);
        cbFhd.setText("启用 1920×1080 大屏布局增强（放大倒计时与触控按钮）");
        cbFhd.setChecked(config.isFhdEnhanceEnabled());
        box.addView(cbFhd);

        CheckBox cbBoot = new CheckBox(this);
        cbBoot.setText("平板通电开机后自动启动包房终端");
        cbBoot.setChecked(config.isAutoBootEnabled());
        box.addView(cbBoot);

        AlertDialog dlg = new AlertDialog.Builder(this)
                .setTitle("柚子包房终端 · 外壳设置与诊断 (v" + TerminalConfig.SHELL_VERSION_NAME + ")")
                .setView(scroll)
                .setPositiveButton("保存并重新加载", (d, w) -> {
                    config.setServerUrl(etUrl.getText().toString());
                    try {
                        config.setTextZoom(Integer.parseInt(etZoom.getText().toString().trim()));
                    } catch (NumberFormatException ignored) {
                    }
                    config.setAutoSyncCloudEnabled(cbSync.isChecked());
                    config.setFhdEnhanceEnabled(cbFhd.isChecked());
                    config.setAutoBootEnabled(cbBoot.isChecked());
                    pushBridgeConfig();
                    loadTargetUrl(true);
                    checkCloudVersionAndSync(true);
                    Toast.makeText(this, "设置已保存并重新连接云端", Toast.LENGTH_SHORT).show();
                })
                .setNeutralButton("立即同步云端最新版 / 试音", (d, w) -> {
                    speakNow("语音播报正常，18号技师上钟，泰式古法舒压，90分钟");
                    GeckoRuntime rt = GeckoEngineHolder.getRuntimeOrNull();
                    if (rt != null) {
                        rt.getStorageController()
                                .clearData(StorageController.ClearFlags.ALL_CACHES)
                                .finally_(() -> mainHandler.post(() -> loadTargetUrl(true)));
                    } else {
                        loadTargetUrl(true);
                    }
                    checkCloudVersionAndSync(true);
                })
                .setNegativeButton("取消", null)
                .create();

        dlg.setOnDismissListener(d -> {
            if (usbCardReader != null) {
                usbCardReader.setPaused(false);
            }
            applyImmersiveFullscreen();
        });
        dlg.show();
    }

    @Override
    protected void onResume() {
        super.onResume();
        GeckoEngineHolder.setMainResumed(true);
        applyImmersiveFullscreen();
        if (geckoSession != null) {
            geckoSession.setActive(true);
        }
        checkCloudVersionAndSync(false);
    }

    @Override
    protected void onPause() {
        GeckoEngineHolder.setMainResumed(false);
        if (geckoSession != null) {
            geckoSession.setActive(false);
        }
        super.onPause();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applyImmersiveFullscreen();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (usbCardReader != null) {
            usbCardReader.refreshUsbDevices();
        }
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent ev) {
        if (ev != null && ev.getAction() == MotionEvent.ACTION_DOWN) {
            if (ev.getX() <= dp(120) && ev.getY() <= dp(80)) {
                onCornerHotspotTap();
            }
        }
        return super.dispatchTouchEvent(ev);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event != null && event.getAction() == KeyEvent.ACTION_DOWN
                && event.getKeyCode() == KeyEvent.KEYCODE_MENU) {
            showShellSettingsDialog();
            return true;
        }
        if (usbCardReader != null && usbCardReader.handleKeyEvent(event)) {
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    public void onBackPressed() {
        if (pageCanGoBack && geckoSession != null) {
            geckoSession.goBack();
            return;
        }
        long now = System.currentTimeMillis();
        if (now - lastBackPressMs < 2000L) {
            super.onBackPressed();
        } else {
            lastBackPressMs = now;
            Toast.makeText(this, "再按一次返回退出包房终端（左上角连点 5 下进设置）", Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    public void onCardRead(String uid, String deviceName) {
        mainHandler.post(() -> {
            WebExtension.Port port = activeBridgePort;
            if (port != null) {
                try {
                    JSONObject msg = new JSONObject();
                    msg.put("type", "usb_card");
                    msg.put("uid", uid);
                    msg.put("deviceName", deviceName != null ? deviceName : "");
                    port.postMessage(msg);
                    return;
                } catch (Throwable ignored) {
                }
            }
            Toast.makeText(MainActivity.this, "已识别刷卡：" + uid + "（页面加载完成后即可自动填入）", Toast.LENGTH_SHORT).show();
        });
    }

    @Override
    public void onStatusChanged(boolean connected, String deviceName) {
        mainHandler.post(() -> {
            WebExtension.Port port = activeBridgePort;
            if (port != null) {
                try {
                    JSONObject msg = new JSONObject();
                    msg.put("type", "usb_status");
                    msg.put("connected", connected);
                    msg.put("deviceName", deviceName != null ? deviceName : "");
                    port.postMessage(msg);
                } catch (Throwable ignored) {
                }
            }
        });
    }

    @Override
    protected void onDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        ioExecutor.shutdownNow();
        if (usbCardReader != null) {
            usbCardReader.stop();
        }
        if (tts != null) {
            try {
                tts.stop();
                tts.shutdown();
            } catch (Throwable ignored) {
            }
        }
        if (geckoView != null) {
            try {
                geckoView.releaseSession();
                rootLayout.removeView(geckoView);
            } catch (Throwable ignored) {
            }
            geckoView = null;
        }
        if (geckoSession != null) {
            GeckoEngineHolder.clearMainSession(geckoSession);
            try {
                geckoSession.close();
            } catch (Throwable ignored) {
            }
            geckoSession = null;
        }
        if (activeBridgePort != null) {
            GeckoEngineHolder.unregisterMainBridgePort(activeBridgePort);
            activeBridgePort = null;
        }
        super.onDestroy();
    }
}
