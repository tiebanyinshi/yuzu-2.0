package com.tangqi.roompanel;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 汤崎「包房钟控」方案 A 纯原生轻量主界面 + 云端免重装热同步容器（v2.0.0 · 1024×600 小为面板专用）：
 * 1. 默认运行纯原生引擎（零 WebView 内存占用，总运行内存 ~30MB，1GB RAM 品为道小为面板稳如泰山）；
 * 2. 直连柚子云端 /api/room-terminal/* 实况接口，完整打通康美养生与钟房联动：
 *    - 技师上下钟（刷卡或输工号 + 当面核对客人手牌，下钟 5 秒撤销）；
 *    - 加钟（单/双钟动态算价 + 5 秒撤销 + 结果待确认防重挂账）；
 *    - 一键呼叫服务（页内常驻大按钮，≤ 0.5 秒弹窗+响铃通知康美养生）；
 *    - 4 节点语音提醒（上钟 / 加钟 / 距下钟 5 分钟仅一次 / 到点下钟），后台服务保活退回小为灯控/睡眠屏保不漏报；
 * 3. 三重免重装云端同步：实时业务接口 + /apps/room-panel/config.json 热配置（可远程切云端兼容热页并带白屏自动回退原生）+ /apps/room-panel/latest.json OTA 自更新。
 */
public final class MainActivity extends Activity implements ClockMonitorService.StateListener, PanelUpdater.Listener {

    // 汤崎黑金视觉色板
    private static final int C_BG_DEEP = 0xFF15100D;
    private static final int C_BG_PANEL = 0xFF1B1612;
    private static final int C_BG_RAIL = 0xFF201A15;
    private static final int C_BG_CARD = 0xFF251E19;
    private static final int C_BG_CARD_HI = 0xFF2F261F;
    private static final int C_LINE = 0xFF3A2F26;
    private static final int C_GOLD_HI = 0xFFECD3A2;
    private static final int C_GOLD = 0xFFE5C993;
    private static final int C_GOLD_MID = 0xFFCFA86B;
    private static final int C_INK = 0xFFF5EDE2;
    private static final int C_INK_2 = 0xFFDFD3C3;
    private static final int C_INK_3 = 0xFFB5A495;
    private static final int C_INK_ON_GOLD = 0xFF1E1610;
    private static final int C_OK = 0xFF4EC991;
    private static final int C_OK_BG = 0xFF1C352A;
    private static final int C_WARN = 0xFFE5A94C;
    private static final int C_WARN_BG = 0xFF3A2B18;
    private static final int C_ERR = 0xFFD96B5B;
    private static final int C_ERR_BG = 0xFF3B1E1A;

    private static final long SECRET_TAP_WINDOW_MS = 2500L;
    private static final int SECRET_TAP_TARGET = 5;
    private static final long WEB_LOAD_TIMEOUT_MS = 12000L;
    private static final long WEB_WHITE_CHECK_MS = 2800L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService actionExecutor = Executors.newSingleThreadExecutor();

    private PanelConfig config;
    private PendingOpStore pendingStore;
    private UsbCardReader usbCardReader;

    private float dp = 1.0f;
    private String activeRenderMode = PanelConfig.MODE_NATIVE;

    // 根视图
    private FrameLayout rootFrame;
    private LinearLayout nativeRoot;
    private FrameLayout webHost;
    private WebView webView;
    private boolean webLoadFailed = false;
    private String webLastError = "";

    // 顶栏与横幅控件
    private TextView tvRoomTitle;
    private TextView tvSyncBadge;
    private TextView tvServerClock;
    private Button btnChangeRoom;
    private LinearLayout bannerUpdate;
    private TextView tvUpdateText;
    private Button btnUpdateAction;
    private boolean awaitingInstallPermForUpgrade = false;
    private LinearLayout bannerPending;
    private TextView tvPendingText;
    private Button btnPendingRetry;
    private TextView tvNoticeBar;
    private FrameLayout bodyContainer;

    // 主体页面状态
    private ClockMonitorService.Snapshot latestSnapshot;
    private int selectedSessionId = -1;
    private boolean changingRoom = false;
    private TerminalModels.BindOptions bindOptions;
    private String selectedBindTypeKey = "";
    private boolean bindLoading = false;
    private String bindLoadError = "";

    // 登录与上钟表单状态
    private String loginUsernameDraft = "";
    private String loginPasswordDraft = "";
    private String loginError = "";
    private boolean actionBusy = false;

    private int startFormSessionId = -1;
    private String startBadgeDraft = "";
    private TerminalModels.TechLookup verifiedTech;
    private String startTagDraft = "";
    private String startError = "";
    private EditText activeBadgeInput;
    private EditText activeTagInput;

    // 5 秒撤销倒计时状态（加钟 / 下钟）
    private String undoKind = ""; // "" | "extend" | "finish"
    private TerminalModels.SessionInfo undoSession;
    private TerminalModels.ExtendOption undoExtendOpt;
    private int undoSecondsLeft = 0;

    // 实时动态刷新引用（每秒刷新倒计时不重绘整个表单）
    private TextView liveCountdownView;
    private TextView liveSubClockView;
    private TextView liveUndoTextView;
    private TextView liveVoiceLogView;
    private int renderedSessionIdForLive = -1;
    private String lastRenderedUiSignature = "";

    // 左上角隐藏管理入口
    private long firstSecretTapMs = 0L;
    private int secretTapCount = 0;

    private final Runnable uiClockTicker = new Runnable() {
        @Override
        public void run() {
            updateLiveClockViews();
            mainHandler.postDelayed(this, 1000L);
        }
    };

    private final Runnable undoTickTask = new Runnable() {
        @Override
        public void run() {
            if (undoKind.isEmpty() || undoSession == null) return;
            undoSecondsLeft -= 1;
            if (undoSecondsLeft <= 0) {
                String k = undoKind;
                TerminalModels.SessionInfo s = undoSession;
                TerminalModels.ExtendOption opt = undoExtendOpt;
                clearUndoState();
                if ("extend".equals(k) && opt != null) {
                    executeExtend(s, opt);
                } else if ("finish".equals(k)) {
                    executeFinish(s);
                }
                return;
            }
            if (liveUndoTextView != null) {
                liveUndoTextView.setText(formatUndoBannerText());
            } else {
                forceRenderNativeBody();
            }
            mainHandler.postDelayed(this, 1000L);
        }
    };

    private final Runnable noticeHideTask = new Runnable() {
        @Override
        public void run() {
            if (tvNoticeBar != null) {
                tvNoticeBar.setVisibility(View.GONE);
            }
        }
    };

    private final Runnable webTimeoutTask = new Runnable() {
        @Override
        public void run() {
            if (!webLoadFailed && PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) {
                fallbackFromWebToNative("云端热页加载超时，已自动切回纯原生钟控引擎");
            }
        }
    };

    private final Runnable webWhiteScreenTask = new Runnable() {
        @Override
        public void run() {
            if (webView == null || webLoadFailed || !PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) return;
            try {
                webView.evaluateJavascript(
                        "(function(){try{var t=(document.body&&document.body.innerText)?document.body.innerText.trim().length:0;var n=(document.body&&document.body.querySelectorAll)?document.body.querySelectorAll('*').length:0;return t+':'+n;}catch(e){return 'ERR:'+e.message;}})()",
                        new ValueCallback<String>() {
                            @Override
                            public void onReceiveValue(String value) {
                                if (value == null) return;
                                String clean = value.replace("\"", "").trim();
                                if (clean.startsWith("ERR:")) {
                                    fallbackFromWebToNative("云端热页脚本异常，已自动切回纯原生引擎");
                                    return;
                                }
                                String[] parts = clean.split(":");
                                if (parts.length == 2) {
                                    try {
                                        int tLen = Integer.parseInt(parts[0]);
                                        int nodes = Integer.parseInt(parts[1]);
                                        if (tLen < 4 && nodes < 8) {
                                            fallbackFromWebToNative("检测到云端热页白屏，已自动切回纯原生引擎");
                                        }
                                    } catch (Throwable ignored) {
                                    }
                                }
                            }
                        }
                );
            } catch (Throwable ignored) {
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        applyImmersiveFullscreen();

        DisplayMetrics dm = getResources().getDisplayMetrics();
        dp = dm.density > 0f ? dm.density : 1.0f;

        config = new PanelConfig(this);
        pendingStore = new PendingOpStore(this);
        ClockMonitorService.ensureStarted(this);

        usbCardReader = new UsbCardReader(this, new UsbCardReader.Listener() {
            @Override
            public void onCardRead(String uid, String deviceName) {
                handleScannedCard(uid);
            }
        });
        usbCardReader.start();

        rootFrame = new FrameLayout(this);
        rootFrame.setBackgroundColor(C_BG_PANEL);
        setContentView(rootFrame);

        buildNativeSkeleton();
        webHost = new FrameLayout(this);
        webHost.setBackgroundColor(C_BG_PANEL);
        webHost.setVisibility(View.GONE);
        rootFrame.addView(webHost, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        applyEffectiveRenderMode(true);
        mainHandler.post(uiClockTicker);
    }

    @Override
    protected void onResume() {
        super.onResume();
        applyImmersiveFullscreen();
        ClockMonitorService.ensureStarted(this);
        ClockMonitorService.setListener(this);
        ClockMonitorService.setUiForeground(true);

        PanelUpdater updater = PanelUpdater.get(this);
        updater.setListener(this);
        updater.checkIfDue(false);
        updateOtaBanner();

        if (webView != null) {
            try {
                webView.onResume();
            } catch (Throwable ignored) {
            }
        }
        if (awaitingInstallPermForUpgrade && updater.canRequestInstall() && updater.hasStagedUpdate()) {
            awaitingInstallPermForUpgrade = false;
            showNotice("在线更新权限已开启，正在启动升级…", C_OK_BG, C_OK);
            updater.installNow();
            return;
        }
        awaitingInstallPermForUpgrade = false;
        Intent pendingInstall = PanelUpdater.pendingConfirmIntent;
        if (pendingInstall != null) {
            PanelUpdater.pendingConfirmIntent = null;
            try {
                startActivity(pendingInstall);
            } catch (Throwable ignored) {
            }
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        PanelUpdater.get(this).setListener(null);
        ClockMonitorService.setUiForeground(false);
        if (webView != null) {
            try {
                webView.onPause();
            } catch (Throwable ignored) {
            }
        }
    }

    @Override
    protected void onDestroy() {
        PanelUpdater.get(this).setListener(null);
        ClockMonitorService.setListener(null);
        mainHandler.removeCallbacksAndMessages(null);
        actionExecutor.shutdownNow();
        if (usbCardReader != null) {
            usbCardReader.stop();
        }
        destroyWebViewQuietly();
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applyImmersiveFullscreen();
        }
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent ev) {
        if (ev != null && ev.getAction() == MotionEvent.ACTION_DOWN) {
            if (ev.getX() <= dp(130) && ev.getY() <= dp(84)) {
                long now = SystemClock.uptimeMillis();
                if (firstSecretTapMs == 0L || (now - firstSecretTapMs) > SECRET_TAP_WINDOW_MS) {
                    firstSecretTapMs = now;
                    secretTapCount = 1;
                } else {
                    secretTapCount += 1;
                }
                if (secretTapCount >= SECRET_TAP_TARGET) {
                    firstSecretTapMs = 0L;
                    secretTapCount = 0;
                    showAdminDialog();
                    return true;
                }
            }
        }
        return super.dispatchTouchEvent(ev);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (usbCardReader != null && usbCardReader.handleKeyEvent(event)) {
            return true;
        }
        if (event != null && event.getAction() == KeyEvent.ACTION_DOWN && event.getKeyCode() == KeyEvent.KEYCODE_MENU) {
            showAdminDialog();
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webHost.getVisibility() == View.VISIBLE && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        // 不阻拦返回小为客控桌面；退后台后 ClockMonitorService 照常保活并准时播报语音
        moveTaskToBack(true);
    }

    // ───────────────────────── Service 回调 ─────────────────────────

    @Override
    public void onStateUpdated(ClockMonitorService.Snapshot snapshot) {
        latestSnapshot = snapshot;
        if (PanelConfig.MODE_NATIVE.equals(activeRenderMode)) {
            renderNativeIfChanged();
        }
    }

    @Override
    public void onRemoteConfigChanged() {
        showNotice("已同步云端最新面板配置", C_OK_BG, C_OK);
        applyEffectiveRenderMode(false);
    }

    @Override
    public void onVoiceAnnounced(String summary) {
        showNotice("语音提醒：" + summary, C_WARN_BG, C_GOLD_HI);
        if (liveVoiceLogView != null && latestSnapshot != null) {
            liveVoiceLogView.setText(latestSnapshot.lastVoiceLog);
        }
    }

    @Override
    public void onUpdateStateChanged() {
        updateOtaBanner();
    }

    // ───────────────────────── 模式切换：纯原生 / 云端热页 / 离线演示 ─────────────────────────

    private void applyEffectiveRenderMode(boolean initial) {
        String desired = config.getEffectiveMode();
        if (!initial && desired.equals(activeRenderMode) && !PanelConfig.MODE_CLOUD_WEB.equals(desired)) {
            forceRenderNativeBody();
            return;
        }
        activeRenderMode = desired;
        if (PanelConfig.MODE_NATIVE.equals(desired)) {
            destroyWebViewQuietly();
            webHost.setVisibility(View.GONE);
            nativeRoot.setVisibility(View.VISIBLE);
            forceRenderNativeBody();
        } else {
            nativeRoot.setVisibility(View.GONE);
            webHost.setVisibility(View.VISIBLE);
            String url = PanelConfig.MODE_DEMO.equals(desired) ? PanelConfig.LOCAL_DEMO_URL : config.getCloudWebUrl();
            initAndLoadWebView(url);
        }
    }

    // ───────────────────────── 纯原生 1024×600 UI 骨架 ─────────────────────────

    private void buildNativeSkeleton() {
        nativeRoot = new LinearLayout(this);
        nativeRoot.setOrientation(LinearLayout.VERTICAL);
        nativeRoot.setBackgroundColor(C_BG_PANEL);

        // 顶栏（54dp）
        LinearLayout topBar = new LinearLayout(this);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        topBar.setBackgroundColor(C_BG_DEEP);
        topBar.setPadding(dp(16), 0, dp(14), 0);

        TextView mark = new TextView(this);
        mark.setText("汤崎");
        mark.setTextColor(C_INK_ON_GOLD);
        mark.setTextSize(13f);
        mark.setTypeface(Typeface.DEFAULT_BOLD);
        mark.setGravity(Gravity.CENTER);
        mark.setBackground(roundRect(C_GOLD_MID, dp(10), 0, 0));
        LinearLayout.LayoutParams markLp = new LinearLayout.LayoutParams(dp(42), dp(34));
        markLp.rightMargin = dp(12);
        topBar.addView(mark, markLp);

        tvRoomTitle = new TextView(this);
        tvRoomTitle.setText("包房钟控");
        tvRoomTitle.setTextColor(C_GOLD_HI);
        tvRoomTitle.setTextSize(19f);
        tvRoomTitle.setTypeface(Typeface.DEFAULT_BOLD);
        topBar.addView(tvRoomTitle);

        tvSyncBadge = new TextView(this);
        tvSyncBadge.setText("● 连接中");
        tvSyncBadge.setTextColor(C_OK);
        tvSyncBadge.setTextSize(12f);
        tvSyncBadge.setPadding(dp(10), dp(4), dp(10), dp(4));
        tvSyncBadge.setBackground(roundRect(C_OK_BG, dp(99), dp(1), C_LINE));
        LinearLayout.LayoutParams syncLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        syncLp.leftMargin = dp(12);
        topBar.addView(tvSyncBadge, syncLp);

        View spacer = new View(this);
        topBar.addView(spacer, new LinearLayout.LayoutParams(0, 1, 1f));

        tvServerClock = new TextView(this);
        tvServerClock.setText("--:--:--");
        tvServerClock.setTextColor(C_INK);
        tvServerClock.setTextSize(17f);
        tvServerClock.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        LinearLayout.LayoutParams clkLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clkLp.rightMargin = dp(14);
        topBar.addView(tvServerClock, clkLp);

        Button btnRefresh = makeButton("刷新", false, 13f);
        btnRefresh.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                ClockMonitorService svc = ClockMonitorService.getInstance();
                if (svc != null) svc.triggerImmediateSync();
                showNotice("正在同步康美与钟房最新状态…", C_BG_CARD_HI, C_GOLD_HI);
            }
        });
        LinearLayout.LayoutParams topBtnLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(36));
        topBtnLp.rightMargin = dp(8);
        topBar.addView(btnRefresh, topBtnLp);

        btnChangeRoom = makeButton("换房", false, 13f);
        btnChangeRoom.setVisibility(View.GONE);
        btnChangeRoom.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                changingRoom = true;
                loadBindOptionsAsync();
                forceRenderNativeBody();
            }
        });
        topBar.addView(btnChangeRoom, topBtnLp);

        Button btnBackXiaowei = makeButton("返回小为", false, 13f);
        btnBackXiaowei.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                moveTaskToBack(true);
            }
        });
        topBar.addView(btnBackXiaowei, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(36)));

        nativeRoot.addView(topBar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(54)));

        View topDiv = new View(this);
        topDiv.setBackgroundColor(C_LINE);
        nativeRoot.addView(topDiv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, dp(1))));

        // 云端在线更新横幅（发现已校验的新版时出现，一键原地升级，无需厂商重装）
        bannerUpdate = new LinearLayout(this);
        bannerUpdate.setOrientation(LinearLayout.HORIZONTAL);
        bannerUpdate.setGravity(Gravity.CENTER_VERTICAL);
        bannerUpdate.setBackgroundColor(C_OK_BG);
        bannerUpdate.setPadding(dp(16), dp(8), dp(16), dp(8));
        bannerUpdate.setVisibility(View.GONE);

        tvUpdateText = new TextView(this);
        tvUpdateText.setTextColor(C_GOLD_HI);
        tvUpdateText.setTextSize(13.5f);
        tvUpdateText.setTypeface(Typeface.DEFAULT_BOLD);
        bannerUpdate.addView(tvUpdateText, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        btnUpdateAction = makeButton("立即升级", true, 13f);
        bannerUpdate.addView(btnUpdateAction, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(36)));
        nativeRoot.addView(bannerUpdate, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // 结果待确认横幅
        bannerPending = new LinearLayout(this);
        bannerPending.setOrientation(LinearLayout.HORIZONTAL);
        bannerPending.setGravity(Gravity.CENTER_VERTICAL);
        bannerPending.setBackgroundColor(C_WARN_BG);
        bannerPending.setPadding(dp(16), dp(8), dp(16), dp(8));
        bannerPending.setVisibility(View.GONE);

        tvPendingText = new TextView(this);
        tvPendingText.setTextColor(C_GOLD_HI);
        tvPendingText.setTextSize(13.5f);
        tvPendingText.setTypeface(Typeface.DEFAULT_BOLD);
        bannerPending.addView(tvPendingText, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        btnPendingRetry = makeButton("原样重新提交核对", true, 13f);
        bannerPending.addView(btnPendingRetry, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(36)));
        nativeRoot.addView(bannerPending, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // 轻提示横幅
        tvNoticeBar = new TextView(this);
        tvNoticeBar.setTextSize(13.5f);
        tvNoticeBar.setTypeface(Typeface.DEFAULT_BOLD);
        tvNoticeBar.setPadding(dp(16), dp(7), dp(16), dp(7));
        tvNoticeBar.setVisibility(View.GONE);
        nativeRoot.addView(tvNoticeBar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // 主体容器
        bodyContainer = new FrameLayout(this);
        nativeRoot.addView(bodyContainer, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        rootFrame.addView(nativeRoot, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void showNotice(final String text, final int bgColor, final int textColor) {
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                if (tvNoticeBar == null) return;
                tvNoticeBar.setText(text);
                tvNoticeBar.setBackgroundColor(bgColor);
                tvNoticeBar.setTextColor(textColor);
                tvNoticeBar.setVisibility(View.VISIBLE);
                mainHandler.removeCallbacks(noticeHideTask);
                mainHandler.postDelayed(noticeHideTask, 4000L);
            }
        });
    }

    // ───────────────────────── 原生渲染调度 ─────────────────────────

    private String computeUiSignature() {
        ClockMonitorService.Snapshot snap = latestSnapshot;
        PendingOpStore.PendingOp pExt = pendingStore.load(PendingOpStore.KIND_EXTEND, config.getServerOrigin());
        PendingOpStore.PendingOp pCall = pendingStore.load(PendingOpStore.KIND_CALL, config.getServerOrigin());
        PendingOpStore.PendingOp pBind = pendingStore.load(PendingOpStore.KIND_BIND, config.getServerOrigin());

        StringBuilder sb = new StringBuilder();
        sb.append(config.getServerOrigin()).append('|')
                .append(config.getCallButtonLabel()).append('|')
                .append(changingRoom).append('|')
                .append(bindLoading).append('|')
                .append(selectedBindTypeKey).append('|')
                .append(bindLoadError).append('|')
                .append(actionBusy).append('|')
                .append(loginError).append('|')
                .append(selectedSessionId).append('|')
                .append(verifiedTech != null ? verifiedTech.id : 0).append('|')
                .append(startError).append('|')
                .append(undoKind).append('|')
                .append(pExt != null ? pExt.key : "").append('|')
                .append(pCall != null ? pCall.key : "").append('|')
                .append(pBind != null ? pBind.key : "").append('|');
        if (snap == null) {
            sb.append("null");
        } else {
            sb.append(snap.unauthorized).append('|')
                    .append(snap.offline).append('|')
                    .append(snap.lastError).append('|')
                    .append(snap.lastVoiceLog).append('|');
            if (snap.view != null) {
                sb.append(snap.view.bound).append('|')
                        .append(snap.view.roomId).append('|')
                        .append(snap.view.roomLabel).append('|');
                for (TerminalModels.SessionInfo s : snap.view.sessions) {
                    sb.append(s.id).append(':').append(s.status).append(':').append(s.clocks)
                            .append(':').append(s.minutes).append(':').append(s.plannedEndMs)
                            .append(':').append(s.pausedAtMs).append(',');
                }
                sb.append('|');
                for (TerminalModels.CallInfo c : snap.view.calls) {
                    sb.append(c.id).append(':').append(c.status).append(':').append(c.ackedByName).append(',');
                }
            }
        }
        return sb.toString();
    }

    private void renderNativeIfChanged() {
        String sig = computeUiSignature();
        if (sig.equals(lastRenderedUiSignature)) {
            updateTopBarStatus();
            updateLiveClockViews();
            return;
        }
        lastRenderedUiSignature = sig;
        renderNativeNow();
    }

    private void forceRenderNativeBody() {
        lastRenderedUiSignature = "";
        renderNativeIfChanged();
    }

    private void updateTopBarStatus() {
        ClockMonitorService.Snapshot snap = latestSnapshot;
        if (snap != null && snap.view != null && snap.view.bound) {
            tvRoomTitle.setText(snap.view.roomLabel);
            btnChangeRoom.setVisibility(View.VISIBLE);
        } else {
            String last = config.getLastRoomLabel();
            tvRoomTitle.setText(last.isEmpty() ? "包房钟控 · 汤崎" : (last + "（未绑定）"));
            btnChangeRoom.setVisibility(View.GONE);
        }

        if (snap == null) {
            tvSyncBadge.setText("● 连接云端中");
            tvSyncBadge.setTextColor(C_GOLD);
            tvSyncBadge.setBackground(roundRect(C_BG_CARD, dp(99), dp(1), C_LINE));
        } else if (snap.unauthorized) {
            tvSyncBadge.setText("● 需登录终端号");
            tvSyncBadge.setTextColor(C_WARN);
            tvSyncBadge.setBackground(roundRect(C_WARN_BG, dp(99), dp(1), C_WARN));
        } else if (snap.offline) {
            tvSyncBadge.setText("● 断网重试中");
            tvSyncBadge.setTextColor(C_ERR);
            tvSyncBadge.setBackground(roundRect(C_ERR_BG, dp(99), dp(1), C_ERR));
        } else {
            tvSyncBadge.setText("● 康美/钟房在线联动");
            tvSyncBadge.setTextColor(C_OK);
            tvSyncBadge.setBackground(roundRect(C_OK_BG, dp(99), dp(1), C_OK));
        }
    }

    private void updatePendingBanner() {
        String origin = config.getServerOrigin();
        final PendingOpStore.PendingOp op = firstPendingOp(origin);
        if (op == null) {
            bannerPending.setVisibility(View.GONE);
            return;
        }
        bannerPending.setVisibility(View.VISIBLE);
        tvPendingText.setText("结果待确认：「" + op.summary + "」未收到门店系统回包，请原样重新提交核对（不重复记账）");
        btnPendingRetry.setEnabled(!actionBusy);
        btnPendingRetry.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                retryPendingOp(op);
            }
        });
    }

    private PendingOpStore.PendingOp firstPendingOp(String origin) {
        PendingOpStore.PendingOp b = pendingStore.load(PendingOpStore.KIND_BIND, origin);
        if (b != null) return b;
        PendingOpStore.PendingOp e = pendingStore.load(PendingOpStore.KIND_EXTEND, origin);
        if (e != null) return e;
        return pendingStore.load(PendingOpStore.KIND_CALL, origin);
    }

    private void updateOtaBanner() {
        if (bannerUpdate == null) return;
        final PanelUpdater updater = PanelUpdater.get(this);
        if (!updater.hasStagedUpdate()) {
            bannerUpdate.setVisibility(View.GONE);
            return;
        }
        String ver = updater.getStagedVersionName();
        String notes = updater.getStagedReleaseNotes();
        String notesSuffix = notes.isEmpty() ? "" : ("（" + notes + "）");
        bannerUpdate.setVisibility(View.VISIBLE);
        if (updater.canRequestInstall()) {
            bannerUpdate.setBackgroundColor(updater.isStagedForcePrompt() ? C_WARN_BG : C_OK_BG);
            tvUpdateText.setText("云端新版 v" + ver + " 已校验就绪" + notesSuffix + " · 点右侧立即升级，无需厂商重装");
            btnUpdateAction.setText(updater.isBusy() ? "升级中…" : "立即升级 v" + ver);
            btnUpdateAction.setEnabled(!updater.isBusy());
            btnUpdateAction.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    if (!updater.installNow()) {
                        awaitingInstallPermForUpgrade = true;
                        openUnknownAppsPermissionSettings();
                    }
                }
            });
        } else {
            bannerUpdate.setBackgroundColor(C_WARN_BG);
            tvUpdateText.setText("发现云端新版 v" + ver + " · 请点右侧一次性开启「允许本应用安装更新」权限即可原地升级");
            btnUpdateAction.setText("开启更新权限");
            btnUpdateAction.setEnabled(true);
            btnUpdateAction.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    awaitingInstallPermForUpgrade = true;
                    openUnknownAppsPermissionSettings();
                }
            });
        }
    }

    private void openUnknownAppsPermissionSettings() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        try {
            startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
        } catch (Throwable e) {
            showNotice("无法直接打开系统授权页，请在系统设置中允许「包房钟控」安装未知应用", C_WARN_BG, C_GOLD_HI);
        }
    }

    private void renderNativeNow() {
        updateTopBarStatus();
        updateOtaBanner();
        updatePendingBanner();

        liveCountdownView = null;
        liveSubClockView = null;
        liveUndoTextView = null;
        liveVoiceLogView = null;
        activeBadgeInput = null;
        activeTagInput = null;
        renderedSessionIdForLive = -1;

        bodyContainer.removeAllViews();

        ClockMonitorService.Snapshot snap = latestSnapshot;
        if (snap == null) {
            if (!config.getSessionToken().isEmpty()) {
                bodyContainer.addView(buildConnectingView("正在连接门店系统并同步本房钟单…"));
            } else {
                bodyContainer.addView(buildLoginView());
            }
            return;
        }
        if (snap.unauthorized) {
            bodyContainer.addView(buildLoginView());
            return;
        }
        TerminalModels.TerminalView view = snap.view;
        PendingOpStore.PendingOp pendingBind = pendingStore.load(PendingOpStore.KIND_BIND, config.getServerOrigin());
        if (view == null) {
            bodyContainer.addView(buildConnectingView(snap.offline ? snap.lastError : "正在获取包房钟单…"));
            return;
        }
        if (!view.bound || changingRoom || pendingBind != null) {
            if (bindOptions == null && !bindLoading && bindLoadError.isEmpty()) {
                loadBindOptionsAsync();
            }
            bodyContainer.addView(buildBindRoomView(view.bound ? view.roomId : -1));
            return;
        }
        bodyContainer.addView(buildMainTerminalView(view));
        updateLiveClockViews();
    }

    // ───────────────────────── 界面 1：终端号登录 ─────────────────────────

    private View buildConnectingView(String message) {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setPadding(dp(24), dp(16), dp(24), dp(16));

        TextView tv = new TextView(this);
        tv.setText(message);
        tv.setTextColor(C_INK_2);
        tv.setTextSize(16.5f);
        tv.setGravity(Gravity.CENTER);
        box.addView(tv);

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams rLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rLp.topMargin = dp(18);

        Button retry = makeButton("立即重试", true, 15f);
        retry.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                ClockMonitorService svc = ClockMonitorService.getInstance();
                if (svc != null) svc.triggerImmediateSync();
            }
        });
        LinearLayout.LayoutParams b1 = new LinearLayout.LayoutParams(dp(150), dp(46));
        b1.rightMargin = dp(12);
        row.addView(retry, b1);

        Button relogin = makeButton("切换账号", false, 15f);
        relogin.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                executeLogout();
            }
        });
        row.addView(relogin, new LinearLayout.LayoutParams(dp(150), dp(46)));

        box.addView(row, rLp);
        return box;
    }

    private View buildLoginView() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);

        LinearLayout center = new LinearLayout(this);
        center.setOrientation(LinearLayout.VERTICAL);
        center.setGravity(Gravity.CENTER);
        center.setPadding(dp(24), dp(18), dp(24), dp(18));

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(roundRect(C_BG_CARD, dp(16), dp(1), C_LINE));
        card.setPadding(dp(28), dp(22), dp(28), dp(22));

        TextView title = new TextView(this);
        title.setText("登录门店包房终端号");
        title.setTextColor(C_GOLD_HI);
        title.setTextSize(20f);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        card.addView(title);

        TextView sub = new TextView(this);
        sub.setText("服务器：" + config.getServerOrigin() + "（登录后选择本机所属房间即可永久自动联动康美与钟房）");
        sub.setTextColor(C_INK_3);
        sub.setTextSize(12.5f);
        LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        subLp.topMargin = dp(6);
        subLp.bottomMargin = dp(16);
        card.addView(sub, subLp);

        final EditText etUser = makeInput("包房终端账号（如 rt0001）", loginUsernameDraft, false);
        etUser.addTextChangedListener(simpleWatcher(new TextConsumer() {
            @Override
            public void accept(String text) {
                loginUsernameDraft = text;
            }
        }));
        card.addView(etUser, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48)));

        final EditText etPass = makeInput("终端号密码", loginPasswordDraft, true);
        etPass.addTextChangedListener(simpleWatcher(new TextConsumer() {
            @Override
            public void accept(String text) {
                loginPasswordDraft = text;
            }
        }));
        LinearLayout.LayoutParams passLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48));
        passLp.topMargin = dp(12);
        card.addView(etPass, passLp);

        if (!loginError.isEmpty()) {
            TextView err = new TextView(this);
            err.setText(loginError);
            err.setTextColor(C_ERR);
            err.setTextSize(13f);
            LinearLayout.LayoutParams errLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            errLp.topMargin = dp(10);
            card.addView(err, errLp);
        }

        final Runnable doLogin = new Runnable() {
            @Override
            public void run() {
                loginUsernameDraft = etUser.getText().toString().trim();
                loginPasswordDraft = etPass.getText().toString();
                if (loginUsernameDraft.isEmpty() || loginPasswordDraft.isEmpty()) {
                    loginError = "请输入包房终端账号与密码";
                    forceRenderNativeBody();
                    return;
                }
                executeLogin(loginUsernameDraft, loginPasswordDraft);
            }
        };

        etPass.setImeOptions(EditorInfo.IME_ACTION_DONE);
        etPass.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            @Override
            public boolean onEditorAction(TextView v, int actionId, KeyEvent event) {
                if (actionId == EditorInfo.IME_ACTION_DONE) {
                    doLogin.run();
                    return true;
                }
                return false;
            }
        });

        Button btnLogin = makeButton(actionBusy ? "正在登录…" : "登录并连接门店系统", true, 16f);
        btnLogin.setEnabled(!actionBusy);
        btnLogin.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                doLogin.run();
            }
        });
        LinearLayout.LayoutParams btnLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(50));
        btnLp.topMargin = dp(16);
        card.addView(btnLogin, btnLp);

        TextView tip = new TextView(this);
        tip.setText("提示：左上角区域连续点击 5 下可打开设备诊断、切换服务器地址或离线演示。");
        tip.setTextColor(C_INK_3);
        tip.setTextSize(12f);
        tip.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams tipLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tipLp.topMargin = dp(12);
        card.addView(tip, tipLp);

        PanelUpdater loginUpdater = PanelUpdater.get(this);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !loginUpdater.canRequestInstall()) {
            LinearLayout otaRow = new LinearLayout(this);
            otaRow.setOrientation(LinearLayout.HORIZONTAL);
            otaRow.setGravity(Gravity.CENTER_VERTICAL);
            otaRow.setBackground(roundRect(C_WARN_BG, dp(10), dp(1), C_WARN));
            otaRow.setPadding(dp(12), dp(8), dp(12), dp(8));

            TextView otaHint = new TextView(this);
            otaHint.setText("首次装机建议开启一次「云端在线更新」权限，以后更新无需再找厂商");
            otaHint.setTextColor(C_GOLD_HI);
            otaHint.setTextSize(12f);
            otaRow.addView(otaHint, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

            Button btnGrantOta = makeButton("去开启", true, 12f);
            btnGrantOta.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    openUnknownAppsPermissionSettings();
                }
            });
            LinearLayout.LayoutParams gLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(34));
            gLp.leftMargin = dp(8);
            otaRow.addView(btnGrantOta, gLp);

            LinearLayout.LayoutParams otaRowLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            otaRowLp.topMargin = dp(12);
            card.addView(otaRow, otaRowLp);
        }

        center.addView(card, new LinearLayout.LayoutParams(dp(490), ViewGroup.LayoutParams.WRAP_CONTENT));
        scroll.addView(center);
        return scroll;
    }

    // ───────────────────────── 界面 2：选房型 & 选房号绑定 ─────────────────────────

    private View buildBindRoomView(final int currentRoomId) {
        LinearLayout wrap = new LinearLayout(this);
        wrap.setOrientation(LinearLayout.VERTICAL);
        wrap.setPadding(dp(16), dp(12), dp(16), dp(12));

        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);

        TextView title = new TextView(this);
        title.setText(currentRoomId > 0 ? "切换本机绑定的包房" : "请选择这台小为面板所属的房间");
        title.setTextColor(C_GOLD_HI);
        title.setTextSize(18f);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        header.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        Button btnReload = makeButton("刷新房间", false, 13f);
        btnReload.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                loadBindOptionsAsync();
            }
        });
        LinearLayout.LayoutParams bLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(36));
        bLp.rightMargin = dp(8);
        header.addView(btnReload, bLp);

        if (currentRoomId > 0) {
            Button btnCancel = makeButton("不换了", false, 13f);
            btnCancel.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    changingRoom = false;
                    forceRenderNativeBody();
                }
            });
            header.addView(btnCancel, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(36)));
        }
        wrap.addView(header, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        if (bindLoading) {
            TextView loading = new TextView(this);
            loading.setText("正在读取门店房型与房号列表…");
            loading.setTextColor(C_INK_2);
            loading.setTextSize(15f);
            loading.setGravity(Gravity.CENTER);
            wrap.addView(loading, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
            return wrap;
        }
        if (!bindLoadError.isEmpty() || bindOptions == null) {
            TextView err = new TextView(this);
            err.setText(bindLoadError.isEmpty() ? "未能获取可绑房间列表" : bindLoadError);
            err.setTextColor(C_ERR);
            err.setTextSize(15f);
            err.setGravity(Gravity.CENTER);
            wrap.addView(err, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
            return wrap;
        }
        if (!bindOptions.canBind) {
            LinearLayout blk = new LinearLayout(this);
            blk.setOrientation(LinearLayout.VERTICAL);
            blk.setGravity(Gravity.CENTER);
            TextView msg = new TextView(this);
            String reason;
            if ("relogin".equals(bindOptions.blocked)) {
                reason = "当前登录已超过 15 分钟绑房窗口，请退出后重新用终端号登录再选房间。";
            } else if ("not_terminal_account".equals(bindOptions.blocked)) {
                reason = "当前登录账号不是「包房终端」专用账号，请退出后改用终端号登录。";
            } else {
                reason = "当前账号暂无法在设备上绑房（" + bindOptions.blocked + "），请重新登录或联系店长。";
            }
            msg.setText(reason);
            msg.setTextColor(C_WARN);
            msg.setTextSize(16f);
            msg.setGravity(Gravity.CENTER);
            blk.addView(msg);

            Button relogin = makeButton("退出并重新登录", true, 15f);
            relogin.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    executeLogout();
                }
            });
            LinearLayout.LayoutParams rLp = new LinearLayout.LayoutParams(dp(220), dp(48));
            rLp.topMargin = dp(18);
            blk.addView(relogin, rLp);
            wrap.addView(blk, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
            return wrap;
        }

        // 双栏：左房型、右房号网格
        LinearLayout split = new LinearLayout(this);
        split.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams splitLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f);
        splitLp.topMargin = dp(12);
        wrap.addView(split, splitLp);

        TerminalModels.BindType activeType = null;
        for (TerminalModels.BindType t : bindOptions.types) {
            if (t.key.equals(selectedBindTypeKey)) {
                activeType = t;
                break;
            }
        }
        if (activeType == null && !bindOptions.types.isEmpty()) {
            activeType = bindOptions.types.get(0);
            selectedBindTypeKey = activeType.key;
        }

        ScrollView leftScroll = new ScrollView(this);
        LinearLayout typeCol = new LinearLayout(this);
        typeCol.setOrientation(LinearLayout.VERTICAL);
        for (final TerminalModels.BindType t : bindOptions.types) {
            boolean sel = activeType != null && t.key.equals(activeType.key);
            Button tb = makeButton(t.label + " (" + t.rooms.size() + ")", sel, 14f);
            tb.setGravity(Gravity.CENTER_VERTICAL | Gravity.START);
            tb.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    selectedBindTypeKey = t.key;
                    forceRenderNativeBody();
                }
            });
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48));
            lp.bottomMargin = dp(8);
            typeCol.addView(tb, lp);
        }
        leftScroll.addView(typeCol);
        LinearLayout.LayoutParams leftLp = new LinearLayout.LayoutParams(dp(220), ViewGroup.LayoutParams.MATCH_PARENT);
        leftLp.rightMargin = dp(14);
        split.addView(leftScroll, leftLp);

        ScrollView rightScroll = new ScrollView(this);
        LinearLayout roomGrid = new LinearLayout(this);
        roomGrid.setOrientation(LinearLayout.VERTICAL);
        if (activeType != null) {
            List<TerminalModels.BindRoom> rooms = activeType.rooms;
            int cols = 3;
            for (int i = 0; i < rooms.size(); i += cols) {
                LinearLayout row = new LinearLayout(this);
                row.setOrientation(LinearLayout.HORIZONTAL);
                for (int c = 0; c < cols; c++) {
                    int idx = i + c;
                    if (idx < rooms.size()) {
                        final TerminalModels.BindRoom r = rooms.get(idx);
                        boolean mine = r.id == currentRoomId;
                        LinearLayout card = new LinearLayout(this);
                        card.setOrientation(LinearLayout.VERTICAL);
                        card.setPadding(dp(12), dp(10), dp(12), dp(10));
                        card.setBackground(roundRect(mine ? C_OK_BG : C_BG_CARD, dp(10), dp(1), mine ? C_OK : C_LINE));

                        TextView rName = new TextView(this);
                        rName.setText(r.label);
                        rName.setTextColor(mine ? C_OK : C_INK);
                        rName.setTextSize(15.5f);
                        rName.setTypeface(Typeface.DEFAULT_BOLD);
                        card.addView(rName);

                        TextView rMeta = new TextView(this);
                        String st = mine ? "当前已绑定" : (r.taken ? (r.takenOnline ? "已有终端·在线" : "已有终端·离线") : "空闲可绑");
                        rMeta.setText(r.floorCode + " · " + st);
                        rMeta.setTextColor(r.taken && !mine ? C_WARN : C_INK_3);
                        rMeta.setTextSize(12f);
                        card.addView(rMeta);

                        if (!mine) {
                            card.setOnClickListener(new View.OnClickListener() {
                                @Override
                                public void onClick(View v) {
                                    confirmBindRoom(r);
                                }
                            });
                        }
                        LinearLayout.LayoutParams cLp = new LinearLayout.LayoutParams(0, dp(72), 1f);
                        if (c < cols - 1) cLp.rightMargin = dp(8);
                        row.addView(card, cLp);
                    } else {
                        View empty = new View(this);
                        LinearLayout.LayoutParams eLp = new LinearLayout.LayoutParams(0, dp(72), 1f);
                        if (c < cols - 1) eLp.rightMargin = dp(8);
                        row.addView(empty, eLp);
                    }
                }
                LinearLayout.LayoutParams rLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                rLp.bottomMargin = dp(8);
                roomGrid.addView(row, rLp);
            }
        }
        rightScroll.addView(roomGrid);
        split.addView(rightScroll, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f));
        return wrap;
    }

    // ───────────────────────── 界面 3：包房钟控主屏（1024×600 三栏） ─────────────────────────

    private View buildMainTerminalView(final TerminalModels.TerminalView view) {
        TerminalModels.SessionInfo current = pickCurrentSession(view.sessions);
        if (current != null) {
            selectedSessionId = current.id;
            if (startFormSessionId != current.id) {
                startFormSessionId = current.id;
                startBadgeDraft = "";
                verifiedTech = null;
                startTagDraft = "";
                startError = "";
            }
        } else {
            selectedSessionId = -1;
        }

        LinearLayout grid = new LinearLayout(this);
        grid.setOrientation(LinearLayout.HORIZONTAL);

        // 左栏：本房的钟（215dp）
        LinearLayout leftRail = new LinearLayout(this);
        leftRail.setOrientation(LinearLayout.VERTICAL);
        leftRail.setBackgroundColor(C_BG_RAIL);
        leftRail.setPadding(dp(12), dp(12), dp(12), dp(12));

        TextView leftTitle = new TextView(this);
        leftTitle.setText("本房的钟 · " + view.sessions.size());
        leftTitle.setTextColor(C_INK_3);
        leftTitle.setTextSize(13f);
        leftTitle.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams ltLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        ltLp.bottomMargin = dp(10);
        leftRail.addView(leftTitle, ltLp);

        ScrollView leftScroll = new ScrollView(this);
        LinearLayout sessionList = new LinearLayout(this);
        sessionList.setOrientation(LinearLayout.VERTICAL);
        if (view.sessions.isEmpty()) {
            TextView empty = new TextView(this);
            empty.setText("暂无派钟\n\n康美养生或钟房派单至本房后，将在 5 秒内自动显示。");
            empty.setTextColor(C_INK_3);
            empty.setTextSize(13f);
            empty.setLineSpacing(dp(4), 1f);
            sessionList.addView(empty);
        } else {
            for (final TerminalModels.SessionInfo s : view.sessions) {
                boolean sel = current != null && s.id == current.id;
                LinearLayout item = new LinearLayout(this);
                item.setOrientation(LinearLayout.VERTICAL);
                item.setPadding(dp(11), dp(10), dp(11), dp(10));
                item.setBackground(roundRect(sel ? C_BG_CARD_HI : C_BG_CARD, dp(10), dp(1), sel ? C_GOLD_MID : C_LINE));

                LinearLayout topRow = new LinearLayout(this);
                topRow.setOrientation(LinearLayout.HORIZONTAL);
                topRow.setGravity(Gravity.CENTER_VERTICAL);
                TextView tech = new TextView(this);
                tech.setText(s.techNo + "号 " + s.techName);
                tech.setTextColor(sel ? C_GOLD_HI : C_INK);
                tech.setTextSize(15f);
                tech.setTypeface(Typeface.DEFAULT_BOLD);
                topRow.addView(tech, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

                TextView badge = new TextView(this);
                String stText = s.isServing() ? (s.isPaused() ? "已暂停" : "上钟中") : "待上钟";
                badge.setText(stText);
                badge.setTextSize(11.5f);
                badge.setTextColor(s.isServing() ? (s.isPaused() ? C_WARN : C_OK) : C_INK_2);
                badge.setPadding(dp(6), dp(2), dp(6), dp(2));
                badge.setBackground(roundRect(s.isServing() ? (s.isPaused() ? C_WARN_BG : C_OK_BG) : C_BG_DEEP, dp(6), 0, 0));
                topRow.addView(badge);
                item.addView(topRow);

                TextView sub = new TextView(this);
                sub.setText(s.itemName + " · " + s.minutes + "分 · " + s.callTypeLabel());
                sub.setTextColor(C_INK_3);
                sub.setTextSize(12f);
                LinearLayout.LayoutParams sLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                sLp.topMargin = dp(4);
                item.addView(sub, sLp);

                item.setOnClickListener(new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        selectedSessionId = s.id;
                        forceRenderNativeBody();
                    }
                });
                LinearLayout.LayoutParams itLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                itLp.bottomMargin = dp(8);
                sessionList.addView(item, itLp);
            }
        }
        leftScroll.addView(sessionList);
        leftRail.addView(leftScroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        grid.addView(leftRail, new LinearLayout.LayoutParams(dp(215), ViewGroup.LayoutParams.MATCH_PARENT));

        View div1 = new View(this);
        div1.setBackgroundColor(C_LINE);
        grid.addView(div1, new LinearLayout.LayoutParams(Math.max(1, dp(1)), ViewGroup.LayoutParams.MATCH_PARENT));

        // 中栏：核心操作区（弹性）
        FrameLayout centerWrap = new FrameLayout(this);
        centerWrap.setPadding(dp(18), dp(14), dp(18), dp(14));
        if (current == null) {
            centerWrap.addView(buildEmptyCenterView());
        } else if (!current.isServing()) {
            centerWrap.addView(buildWaitingCenterView(current));
        } else {
            centerWrap.addView(buildServingCenterView(current));
        }
        grid.addView(centerWrap, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f));

        View div2 = new View(this);
        div2.setBackgroundColor(C_LINE);
        grid.addView(div2, new LinearLayout.LayoutParams(Math.max(1, dp(1)), ViewGroup.LayoutParams.MATCH_PARENT));

        // 右栏：一键呼叫服务 + 4 节点语音守护状态（225dp）
        grid.addView(buildRightRail(view), new LinearLayout.LayoutParams(dp(225), ViewGroup.LayoutParams.MATCH_PARENT));
        return grid;
    }

    private View buildEmptyCenterView() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);

        TextView icon = new TextView(this);
        icon.setText("汤崎 · 包房钟控");
        icon.setTextColor(C_GOLD_HI);
        icon.setTextSize(22f);
        icon.setTypeface(Typeface.DEFAULT_BOLD);
        box.addView(icon);

        TextView hint = new TextView(this);
        hint.setText("本房当前空闲，康美养生或钟房派钟后自动呈现。\n技师到房后可在此核对上钟、加钟、下钟并播报语音提醒。");
        hint.setTextColor(C_INK_3);
        hint.setTextSize(14f);
        hint.setGravity(Gravity.CENTER);
        hint.setLineSpacing(dp(5), 1f);
        LinearLayout.LayoutParams hLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        hLp.topMargin = dp(10);
        box.addView(hint, hLp);

        return box;
    }

    private View buildWaitingCenterView(final TerminalModels.SessionInfo s) {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);

        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);

        TextView meta = new TextView(this);
        meta.setText("钟单 " + s.sessionNo + " · " + s.callTypeLabel() + " · 待到房核对上钟");
        meta.setTextColor(C_INK_3);
        meta.setTextSize(13f);
        box.addView(meta);

        TextView title = new TextView(this);
        title.setText(s.itemName + " · " + s.minutes + " 分钟");
        title.setTextColor(C_GOLD_HI);
        title.setTextSize(23f);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams tLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tLp.topMargin = dp(4);
        box.addView(title, tLp);

        TextView assign = new TextView(this);
        assign.setText("指派技师：" + s.techNo + " 号 " + s.techName);
        assign.setTextColor(C_INK_2);
        assign.setTextSize(15.5f);
        LinearLayout.LayoutParams aLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        aLp.topMargin = dp(4);
        aLp.bottomMargin = dp(14);
        box.addView(assign, aLp);

        // 步骤 ① 刷工牌或输入工号
        TextView lbl1 = new TextView(this);
        lbl1.setText("① 刷工牌或输入技师工号");
        lbl1.setTextColor(C_INK);
        lbl1.setTextSize(14f);
        lbl1.setTypeface(Typeface.DEFAULT_BOLD);
        box.addView(lbl1);

        LinearLayout row1 = new LinearLayout(this);
        row1.setOrientation(LinearLayout.HORIZONTAL);
        row1.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams r1Lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        r1Lp.topMargin = dp(6);
        r1Lp.bottomMargin = dp(12);

        final EditText etBadge = makeInput("刷工牌或输入工号（如 " + s.techNo + "）", startBadgeDraft, false);
        etBadge.setEnabled(verifiedTech == null && !actionBusy);
        etBadge.addTextChangedListener(simpleWatcher(new TextConsumer() {
            @Override
            public void accept(String text) {
                startBadgeDraft = text;
            }
        }));
        etBadge.setImeOptions(EditorInfo.IME_ACTION_NEXT);
        etBadge.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            @Override
            public boolean onEditorAction(TextView v, int actionId, KeyEvent event) {
                if (actionId == EditorInfo.IME_ACTION_NEXT || actionId == EditorInfo.IME_ACTION_DONE) {
                    startBadgeDraft = etBadge.getText().toString().trim();
                    verifyTechnicianForStart(s, startBadgeDraft);
                    return true;
                }
                return false;
            }
        });
        activeBadgeInput = etBadge;
        row1.addView(etBadge, new LinearLayout.LayoutParams(0, dp(48), 1f));

        if (verifiedTech != null) {
            TextView okTech = new TextView(this);
            okTech.setText("✓ " + verifiedTech.techNo + "号 " + verifiedTech.name);
            okTech.setTextColor(C_OK);
            okTech.setTextSize(14f);
            okTech.setTypeface(Typeface.DEFAULT_BOLD);
            okTech.setPadding(dp(12), 0, dp(10), 0);
            row1.addView(okTech);

            Button btnRe = makeButton("重刷", false, 13.5f);
            btnRe.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    verifiedTech = null;
                    startBadgeDraft = "";
                    startError = "";
                    forceRenderNativeBody();
                }
            });
            row1.addView(btnRe, new LinearLayout.LayoutParams(dp(76), dp(48)));
        } else {
            Button btnId = makeButton("认技师", false, 14.5f);
            btnId.setEnabled(!actionBusy);
            btnId.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    startBadgeDraft = etBadge.getText().toString().trim();
                    verifyTechnicianForStart(s, startBadgeDraft);
                }
            });
            LinearLayout.LayoutParams b1Lp = new LinearLayout.LayoutParams(dp(106), dp(48));
            b1Lp.leftMargin = dp(8);
            row1.addView(btnId, b1Lp);
        }
        box.addView(row1, r1Lp);

        // 步骤 ② 当面核对客人手牌号
        TextView lbl2 = new TextView(this);
        lbl2.setText("② 当面询问客人手牌号并填写（不自动带入，对不上不计时）");
        lbl2.setTextColor(C_INK);
        lbl2.setTextSize(14f);
        lbl2.setTypeface(Typeface.DEFAULT_BOLD);
        box.addView(lbl2);

        final EditText etTag = makeInput("请输入客人手牌号", startTagDraft, false);
        etTag.setEnabled(verifiedTech != null && !actionBusy);
        etTag.addTextChangedListener(simpleWatcher(new TextConsumer() {
            @Override
            public void accept(String text) {
                startTagDraft = text;
            }
        }));
        activeTagInput = etTag;
        LinearLayout.LayoutParams tagLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48));
        tagLp.topMargin = dp(6);
        box.addView(etTag, tagLp);

        if (!startError.isEmpty()) {
            TextView err = new TextView(this);
            err.setText(startError);
            err.setTextColor(C_ERR);
            err.setTextSize(13.5f);
            err.setPadding(dp(12), dp(8), dp(12), dp(8));
            err.setBackground(roundRect(C_ERR_BG, dp(8), dp(1), C_ERR));
            LinearLayout.LayoutParams errLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            errLp.topMargin = dp(10);
            box.addView(err, errLp);
        }

        final Runnable doStart = new Runnable() {
            @Override
            public void run() {
                if (verifiedTech == null) return;
                startTagDraft = etTag.getText().toString().trim();
                executeStart(s, verifiedTech, startTagDraft);
            }
        };
        etTag.setImeOptions(EditorInfo.IME_ACTION_DONE);
        etTag.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            @Override
            public boolean onEditorAction(TextView v, int actionId, KeyEvent event) {
                if (actionId == EditorInfo.IME_ACTION_DONE) {
                    doStart.run();
                    return true;
                }
                return false;
            }
        });

        Button btnStart = makeButton(actionBusy ? "正在核对上钟…" : "核对无误 · 上钟并播报", true, 17f);
        btnStart.setEnabled(verifiedTech != null && !actionBusy);
        btnStart.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                doStart.run();
            }
        });
        LinearLayout.LayoutParams goLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(58));
        goLp.topMargin = dp(16);
        box.addView(btnStart, goLp);

        scroll.addView(box);
        return scroll;
    }

    private View buildServingCenterView(final TerminalModels.SessionInfo s) {
        renderedSessionIdForLive = s.id;
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);

        // 5 秒撤销倒计时条
        if (!undoKind.isEmpty() && undoSession != null && undoSession.id == s.id) {
            LinearLayout undoBar = new LinearLayout(this);
            undoBar.setOrientation(LinearLayout.HORIZONTAL);
            undoBar.setGravity(Gravity.CENTER_VERTICAL);
            undoBar.setBackground(roundRect(C_WARN_BG, dp(10), dp(1), C_WARN));
            undoBar.setPadding(dp(14), dp(8), dp(12), dp(8));

            liveUndoTextView = new TextView(this);
            liveUndoTextView.setText(formatUndoBannerText());
            liveUndoTextView.setTextColor(C_GOLD_HI);
            liveUndoTextView.setTextSize(14f);
            liveUndoTextView.setTypeface(Typeface.DEFAULT_BOLD);
            undoBar.addView(liveUndoTextView, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

            Button btnUndo = makeButton("立即撤销", false, 14f);
            btnUndo.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    String k = undoKind;
                    clearUndoState();
                    showNotice("extend".equals(k) ? "已撤销加钟，未记账" : "已撤销下钟，继续计时", C_OK_BG, C_OK);
                    forceRenderNativeBody();
                }
            });
            undoBar.addView(btnUndo, new LinearLayout.LayoutParams(dp(100), dp(38)));

            LinearLayout.LayoutParams uLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            uLp.bottomMargin = dp(10);
            box.addView(undoBar, uLp);
        }

        // 钟单信息头
        TextView meta = new TextView(this);
        meta.setText("钟单 " + s.sessionNo + " · " + s.callTypeLabel() + " · 客人手牌 " + s.tagHint + " · 共 " + s.clocks + " 钟");
        meta.setTextColor(C_INK_3);
        meta.setTextSize(13f);
        box.addView(meta);

        TextView head = new TextView(this);
        head.setText(s.techNo + " 号 " + s.techName + " · " + s.itemName);
        head.setTextColor(C_INK);
        head.setTextSize(21f);
        head.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams hLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        hLp.topMargin = dp(4);
        box.addView(head, hLp);

        // 中央大倒计时区
        LinearLayout clockWrap = new LinearLayout(this);
        clockWrap.setOrientation(LinearLayout.VERTICAL);
        clockWrap.setGravity(Gravity.CENTER);

        liveCountdownView = new TextView(this);
        liveCountdownView.setText("--:--");
        liveCountdownView.setTextColor(C_GOLD_HI);
        liveCountdownView.setTextSize(68f);
        liveCountdownView.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        liveCountdownView.setGravity(Gravity.CENTER);
        clockWrap.addView(liveCountdownView);

        liveSubClockView = new TextView(this);
        liveSubClockView.setTextColor(C_INK_2);
        liveSubClockView.setTextSize(15f);
        liveSubClockView.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams scLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        scLp.topMargin = dp(6);
        clockWrap.addView(liveSubClockView, scLp);

        // 4 节点语音状态胶囊行
        LinearLayout cueRow = new LinearLayout(this);
        cueRow.setOrientation(LinearLayout.HORIZONTAL);
        cueRow.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams crLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        crLp.topMargin = dp(12);
        boolean rem5Done = config.hasVoiceFired(PanelLogic.voiceDedupKey(PanelLogic.TimerVoiceCue.REMIND_BEFORE_END, s.id, s.plannedEndMs));
        boolean end0Done = config.hasVoiceFired(PanelLogic.voiceDedupKey(PanelLogic.TimerVoiceCue.TIME_UP, s.id, s.plannedEndMs));
        addCueChip(cueRow, "① 上钟已播", true);
        addCueChip(cueRow, "② 加钟即播", s.clocks > 1);
        addCueChip(cueRow, "③ 剩" + config.getVoiceRemindMinutes() + "分提醒(1次)", rem5Done);
        addCueChip(cueRow, "④ 到点下钟", end0Done);
        clockWrap.addView(cueRow, crLp);

        box.addView(clockWrap, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        // 底部主按钮栏：加钟 + 下钟（大尺寸 62dp 高）
        PendingOpStore.PendingOp pExt = pendingStore.load(PendingOpStore.KIND_EXTEND, config.getServerOrigin());
        boolean busyLock = !undoKind.isEmpty() || actionBusy;

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);

        Button btnExtend = makeButton("+ 加钟", true, 18f);
        btnExtend.setEnabled(!busyLock && pExt == null && s.unitPrice > 0);
        btnExtend.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showExtendDialog(s);
            }
        });
        LinearLayout.LayoutParams b1Lp = new LinearLayout.LayoutParams(0, dp(64), 1f);
        b1Lp.rightMargin = dp(12);
        actions.addView(btnExtend, b1Lp);

        Button btnFinish = makeButton("下钟", false, 18f);
        btnFinish.setEnabled(!busyLock);
        btnFinish.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showFinishDialog(s);
            }
        });
        actions.addView(btnFinish, new LinearLayout.LayoutParams(0, dp(64), 1f));

        box.addView(actions, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return box;
    }

    private void addCueChip(LinearLayout row, String text, boolean lit) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextSize(11.5f);
        tv.setTextColor(lit ? C_GOLD_HI : C_INK_3);
        tv.setPadding(dp(9), dp(4), dp(9), dp(4));
        tv.setBackground(roundRect(lit ? C_WARN_BG : C_BG_CARD, dp(99), dp(1), lit ? C_GOLD_MID : C_LINE));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.leftMargin = dp(4);
        lp.rightMargin = dp(4);
        row.addView(tv, lp);
    }

    private View buildRightRail(final TerminalModels.TerminalView view) {
        LinearLayout rail = new LinearLayout(this);
        rail.setOrientation(LinearLayout.VERTICAL);
        rail.setBackgroundColor(C_BG_RAIL);
        rail.setPadding(dp(12), dp(12), dp(12), dp(12));

        // 1. 一键呼叫服务（醒目大按钮，直连康美养生 ≤ 0.5 秒弹窗）
        final TerminalModels.CallInfo openCall = view.activeCall();
        Button btnCall = makeButton(openCall != null ? "正在呼叫康美…" : config.getCallButtonLabel(), true, 16.5f);
        btnCall.setEnabled(openCall == null && !actionBusy);
        if (openCall == null) {
            btnCall.setBackground(roundRect(0xFFB8672B, dp(12), dp(1), C_GOLD_HI));
            btnCall.setTextColor(C_INK);
        }
        btnCall.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                executeQuickCall();
            }
        });
        rail.addView(btnCall, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(64)));

        // 当前呼叫状态卡片
        LinearLayout callCard = new LinearLayout(this);
        callCard.setOrientation(LinearLayout.VERTICAL);
        callCard.setBackground(roundRect(C_BG_CARD, dp(10), dp(1), openCall != null ? C_WARN : C_LINE));
        callCard.setPadding(dp(12), dp(10), dp(12), dp(10));
        LinearLayout.LayoutParams ccLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        ccLp.topMargin = dp(10);

        TextView ccTitle = new TextView(this);
        ccTitle.setText("康美服务呼叫状态");
        ccTitle.setTextColor(C_INK_3);
        ccTitle.setTextSize(12f);
        ccTitle.setTypeface(Typeface.DEFAULT_BOLD);
        callCard.addView(ccTitle);

        TextView ccBody = new TextView(this);
        if (openCall != null) {
            ccBody.setText("● " + openCall.statusLabel() + "\n" + PanelLogic.formatStoreTime(openCall.createdAtMs, false) + " 已推送康美弹窗");
            ccBody.setTextColor(C_GOLD_HI);
        } else {
            ccBody.setText("点击上方按钮，0.5 秒内弹窗并响铃通知康美与前台。");
            ccBody.setTextColor(C_INK_3);
        }
        ccBody.setTextSize(12.5f);
        ccBody.setLineSpacing(dp(3), 1f);
        LinearLayout.LayoutParams cbLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cbLp.topMargin = dp(6);
        callCard.addView(ccBody, cbLp);

        if (openCall != null) {
            Button btnCancelCall = makeButton("取消呼叫", false, 12.5f);
            btnCancelCall.setEnabled(!actionBusy);
            btnCancelCall.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    executeCancelCall(openCall.id);
                }
            });
            LinearLayout.LayoutParams canLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(36));
            canLp.topMargin = dp(8);
            callCard.addView(btnCancelCall, canLp);
        }
        rail.addView(callCard, ccLp);

        // 2. 语音提醒守护卡片
        LinearLayout voiceCard = new LinearLayout(this);
        voiceCard.setOrientation(LinearLayout.VERTICAL);
        voiceCard.setBackground(roundRect(C_BG_CARD, dp(10), dp(1), C_LINE));
        voiceCard.setPadding(dp(12), dp(10), dp(12), dp(10));
        LinearLayout.LayoutParams vcLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f);
        vcLp.topMargin = dp(10);

        TextView vcTitle = new TextView(this);
        vcTitle.setText("语音提醒守护 · " + (config.isVoiceEnabled() ? "已开启" : "已静音"));
        vcTitle.setTextColor(config.isVoiceEnabled() ? C_OK : C_WARN);
        vcTitle.setTextSize(12.5f);
        vcTitle.setTypeface(Typeface.DEFAULT_BOLD);
        voiceCard.addView(vcTitle);

        TextView vcRules = new TextView(this);
        vcRules.setText("播报节点：\n• 上钟 / 加钟即时播报\n• 距下钟 " + config.getVoiceRemindMinutes() + " 分钟（仅1次）\n• 到点下钟准时播报\n• 切回小为灯控/睡眠照常播");
        vcRules.setTextColor(C_INK_3);
        vcRules.setTextSize(12f);
        vcRules.setLineSpacing(dp(3), 1f);
        LinearLayout.LayoutParams vrLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        vrLp.topMargin = dp(6);
        voiceCard.addView(vcRules, vrLp);

        liveVoiceLogView = new TextView(this);
        liveVoiceLogView.setText("最近：" + (latestSnapshot != null ? latestSnapshot.lastVoiceLog : "等待播报"));
        liveVoiceLogView.setTextColor(C_GOLD);
        liveVoiceLogView.setTextSize(11.5f);
        LinearLayout.LayoutParams vlLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        vlLp.topMargin = dp(10);
        voiceCard.addView(liveVoiceLogView, vlLp);

        rail.addView(voiceCard, vcLp);
        return rail;
    }

    private void updateLiveClockViews() {
        ClockMonitorService svc = ClockMonitorService.getInstance();
        long serverNow = svc != null ? svc.currentServerNowMs() : System.currentTimeMillis();
        if (tvServerClock != null) {
            tvServerClock.setText(PanelLogic.formatStoreTime(serverNow, true));
        }
        if (liveCountdownView == null || latestSnapshot == null || latestSnapshot.view == null) return;

        TerminalModels.SessionInfo target = null;
        for (TerminalModels.SessionInfo s : latestSnapshot.view.sessions) {
            if (s.id == renderedSessionIdForLive) {
                target = s;
                break;
            }
        }
        if (target == null || !target.isServing() || target.plannedEndMs <= 0L) return;

        long baseNow = target.isPaused() ? latestSnapshot.view.serverTimeMs : serverNow;
        long remainMs = target.plannedEndMs - baseNow;
        liveCountdownView.setText(PanelLogic.formatCountdown(remainMs));
        if (remainMs < 0L) {
            liveCountdownView.setTextColor(C_ERR);
        } else if (target.isPaused() || remainMs <= config.getVoiceRemindMinutes() * 60_000L) {
            liveCountdownView.setTextColor(C_WARN);
        } else {
            liveCountdownView.setTextColor(C_GOLD_HI);
        }
        if (liveSubClockView != null) {
            String line = target.isPaused()
                    ? "已暂停（暂停时长不计提成）"
                    : (remainMs < 0L ? "已到下钟时间" : ("预计 " + PanelLogic.formatStoreTime(target.plannedEndMs, false) + " 下钟"));
            line += " · 共 " + target.minutes + " 分钟";
            if (target.pausedSeconds > 0) {
                line += " · 已停 " + Math.round(target.pausedSeconds / 60.0) + " 分";
            }
            liveSubClockView.setText(line);
        }
    }

    private TerminalModels.SessionInfo pickCurrentSession(List<TerminalModels.SessionInfo> sessions) {
        if (sessions == null || sessions.isEmpty()) return null;
        for (TerminalModels.SessionInfo s : sessions) {
            if (s.id == selectedSessionId) return s;
        }
        for (TerminalModels.SessionInfo s : sessions) {
            if (s.isServing()) return s;
        }
        return sessions.get(0);
    }

    // ───────────────────────── 交互确认弹窗（绑房 / 加钟 / 下钟） ─────────────────────────

    private void confirmBindRoom(final TerminalModels.BindRoom room) {
        String msg = "确认将这台小为智能面板绑定到「" + room.label + "」？\n绑定后本机只显示与操作这一间房的钟单。";
        if (room.taken) {
            msg += "\n\n注意：这间房目前已有绑定终端，确认后将替换成这台，原设备自动解绑。";
        }
        new AlertDialog.Builder(this)
                .setTitle("确认绑定房间 · " + room.label)
                .setMessage(msg)
                .setPositiveButton(room.taken ? "确认换成这台" : "确认绑定", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int w) {
                        executeBindRoom(room);
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private void showExtendDialog(final TerminalModels.SessionInfo s) {
        final List<TerminalModels.ExtendOption> opts = s.extendOptions;
        if (opts == null || opts.isEmpty()) {
            showNotice("当前钟单无法加钟，请联系钟房", C_ERR_BG, C_ERR);
            return;
        }
        final int[] pickedIdx = new int[]{0};
        String[] labels = new String[opts.size()];
        for (int i = 0; i < opts.size(); i++) {
            TerminalModels.ExtendOption o = opts.get(i);
            labels[i] = o.label() + " · +" + o.minutes + " 分钟 · " + PanelLogic.formatYuan(o.unitPrice);
        }
        AlertDialog.Builder b = new AlertDialog.Builder(this)
                .setTitle("确认加钟 · " + s.techNo + "号 " + s.itemName)
                .setNegativeButton("取消", null)
                .setPositiveButton("确认加钟（5秒内可撤销）", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int w) {
                        startUndoCountdown("extend", s, opts.get(pickedIdx[0]));
                    }
                });
        if (opts.size() > 1) {
            b.setSingleChoiceItems(labels, 0, new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface dialog, int which) {
                    pickedIdx[0] = which;
                }
            });
        } else {
            b.setMessage(labels[0] + "\n\n挂账到客人手牌 " + s.tagHint + "，同一技师继续服务。\n确认后 5 秒内可撤销，撤销不记账。");
        }
        b.show();
    }

    private void showFinishDialog(final TerminalModels.SessionInfo s) {
        ClockMonitorService svc = ClockMonitorService.getInstance();
        long now = svc != null ? svc.currentServerNowMs() : System.currentTimeMillis();
        long servedMin = s.startedAtMs > 0L ? Math.max(0L, Math.round((now - s.startedAtMs - s.pausedSeconds * 1000L) / 60_000.0)) : 0L;
        new AlertDialog.Builder(this)
                .setTitle("确认下钟")
                .setMessage(s.techNo + " 号 " + s.techName + " · " + s.itemName + "\n已上钟约 " + servedMin + " 分钟（共 " + s.minutes + " 分钟）。\n\n确认后 5 秒内可撤销，下钟后立即同步钟房与技师业绩。")
                .setPositiveButton("确认下钟（5秒内可撤销）", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int w) {
                        startUndoCountdown("finish", s, null);
                    }
                })
                .setNegativeButton("还没做完", null)
                .show();
    }

    private void startUndoCountdown(String kind, TerminalModels.SessionInfo s, TerminalModels.ExtendOption opt) {
        clearUndoState();
        undoKind = kind;
        undoSession = s;
        undoExtendOpt = opt;
        undoSecondsLeft = 5;
        forceRenderNativeBody();
        mainHandler.postDelayed(undoTickTask, 1000L);
    }

    private void clearUndoState() {
        mainHandler.removeCallbacks(undoTickTask);
        undoKind = "";
        undoSession = null;
        undoExtendOpt = null;
        undoSecondsLeft = 0;
    }

    private String formatUndoBannerText() {
        if ("extend".equals(undoKind) && undoExtendOpt != null && undoSession != null) {
            return undoSecondsLeft + " 秒后提交" + undoExtendOpt.label() + "（+" + undoExtendOpt.minutes + "分 " + PanelLogic.formatYuan(undoExtendOpt.unitPrice) + "）";
        }
        if ("finish".equals(undoKind) && undoSession != null) {
            return undoSecondsLeft + " 秒后下钟：" + undoSession.techNo + "号 " + undoSession.techName + " · " + undoSession.itemName;
        }
        return "";
    }

    // ───────────────────────── 云端业务写操作（带结果待确认防重） ─────────────────────────

    private RoomApiClient apiClient() {
        ClockMonitorService svc = ClockMonitorService.getInstance();
        return svc != null ? svc.getApiClient() : new RoomApiClient(config);
    }

    private void executeLogin(final String user, final String pass) {
        actionBusy = true;
        loginError = "";
        forceRenderNativeBody();
        actionExecutor.execute(new Runnable() {
            @Override
            public void run() {
                final RoomApiClient.ApiResponse res = apiClient().login(user, pass);
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        actionBusy = false;
                        if (res.isOk()) {
                            JSONObject staffObj = res.json != null ? res.json.optJSONObject("staff") : null;
                            boolean mustChange = staffObj != null && staffObj.optBoolean("mustChangePassword", false);
                            loginPasswordDraft = "";
                            loginError = "";
                            bindOptions = null;
                            bindLoadError = "";
                            if (mustChange) {
                                showFirstChangePasswordDialog(pass);
                            } else {
                                ClockMonitorService svc = ClockMonitorService.getInstance();
                                if (svc != null) svc.triggerImmediateSync();
                                showNotice("终端号登录成功，正在同步本机房间…", C_OK_BG, C_OK);
                            }
                        } else {
                            loginError = res.displayError("登录失败，请检查账号和密码");
                        }
                        forceRenderNativeBody();
                    }
                });
            }
        });
    }

    private void showFirstChangePasswordDialog(final String currentPass) {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(20), dp(14), dp(20), dp(8));

        TextView tip = new TextView(this);
        tip.setText("该终端号为首次登录，请设置一个新的正式密码（至少 8 位且包含字母与数字）：");
        tip.setTextSize(13.5f);
        box.addView(tip);

        final EditText etNew = new EditText(this);
        etNew.setHint("输入新密码");
        etNew.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        box.addView(etNew);

        final EditText etConfirm = new EditText(this);
        etConfirm.setHint("再次确认新密码");
        etConfirm.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        box.addView(etConfirm);

        new AlertDialog.Builder(this)
                .setTitle("首次登录 · 修改初始密码")
                .setCancelable(false)
                .setView(box)
                .setPositiveButton("保存并进入选房", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int w) {
                        final String p1 = etNew.getText().toString();
                        String p2 = etConfirm.getText().toString();
                        if (p1.length() < 8 || !p1.equals(p2)) {
                            showNotice("两次输入的新密码不一致或不足 8 位，请重新设置", C_ERR_BG, C_ERR);
                            showFirstChangePasswordDialog(currentPass);
                            return;
                        }
                        actionBusy = true;
                        forceRenderNativeBody();
                        actionExecutor.execute(new Runnable() {
                            @Override
                            public void run() {
                                final RoomApiClient.ApiResponse r = apiClient().changePassword(currentPass, p1);
                                mainHandler.post(new Runnable() {
                                    @Override
                                    public void run() {
                                        actionBusy = false;
                                        if (r.isOk()) {
                                            ClockMonitorService svc = ClockMonitorService.getInstance();
                                            if (svc != null) svc.triggerImmediateSync();
                                            showNotice("密码已修改，请选择本机房间", C_OK_BG, C_OK);
                                        } else {
                                            showNotice(r.displayError("修改密码失败"), C_ERR_BG, C_ERR);
                                            showFirstChangePasswordDialog(currentPass);
                                        }
                                        forceRenderNativeBody();
                                    }
                                });
                            }
                        });
                    }
                })
                .setNegativeButton("退出登录", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int w) {
                        executeLogout();
                    }
                })
                .show();
    }

    private void executeLogout() {
        actionBusy = true;
        forceRenderNativeBody();
        actionExecutor.execute(new Runnable() {
            @Override
            public void run() {
                apiClient().logout();
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        actionBusy = false;
                        changingRoom = false;
                        bindOptions = null;
                        ClockMonitorService svc = ClockMonitorService.getInstance();
                        if (svc != null) svc.markLoggedOut();
                        forceRenderNativeBody();
                    }
                });
            }
        });
    }

    private void loadBindOptionsAsync() {
        if (bindLoading) return;
        bindLoading = true;
        bindLoadError = "";
        forceRenderNativeBody();
        actionExecutor.execute(new Runnable() {
            @Override
            public void run() {
                final RoomApiClient.ApiResponse res = apiClient().fetchBindOptions();
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        bindLoading = false;
                        if (res.isOk()) {
                            bindOptions = TerminalModels.BindOptions.fromJson(res.json);
                            bindLoadError = "";
                        } else if (res.isUnauthorized()) {
                            ClockMonitorService svc = ClockMonitorService.getInstance();
                            if (svc != null) svc.markLoggedOut();
                        } else {
                            bindLoadError = res.displayError("获取可绑房间失败");
                        }
                        forceRenderNativeBody();
                    }
                });
            }
        });
    }

    private void executeBindRoom(final TerminalModels.BindRoom room) {
        final PendingOpStore.PendingOp op = pendingStore.prepareBind(config.getServerOrigin(), room.id, room.taken, room.label);
        if (op == null) {
            showNotice("本机无法保存绑定编号，已取消提交", C_ERR_BG, C_ERR);
            return;
        }
        submitPendingOp(op);
    }

    private void verifyTechnicianForStart(final TerminalModels.SessionInfo s, final String rawInput) {
        if (rawInput == null || rawInput.trim().isEmpty()) {
            startError = "请刷工牌或输入技师工号";
            forceRenderNativeBody();
            return;
        }
        actionBusy = true;
        startError = "";
        forceRenderNativeBody();
        actionExecutor.execute(new Runnable() {
            @Override
            public void run() {
                final RoomApiClient.ApiResponse res = apiClient().lookupTechnician(rawInput);
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        actionBusy = false;
                        if (res.isOk()) {
                            TerminalModels.TechLookup t = TerminalModels.TechLookup.fromJson(res.json);
                            if (t.id != s.technicianId) {
                                startError = "刷到/输入的是 " + t.techNo + " 号 " + t.name + "，本单派给 " + s.techNo + " 号 " + s.techName + "。换技师请找钟房改派";
                            } else {
                                verifiedTech = t;
                                startError = "";
                            }
                        } else {
                            startError = res.displayError("未找到该工牌或工号对应的技师");
                        }
                        forceRenderNativeBody();
                    }
                });
            }
        });
    }

    private void executeStart(final TerminalModels.SessionInfo s, final TerminalModels.TechLookup tech, final String tagCode) {
        final String cleanTag = PanelLogic.normalizeTagCode(tagCode);
        if (cleanTag.isEmpty()) {
            startError = "请填写客人手牌号";
            forceRenderNativeBody();
            return;
        }
        actionBusy = true;
        startError = "";
        forceRenderNativeBody();
        actionExecutor.execute(new Runnable() {
            @Override
            public void run() {
                final RoomApiClient.ApiResponse res = apiClient().startSession(s.id, tech.id, cleanTag);
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        actionBusy = false;
                        if (res.isOk()) {
                            TerminalModels.TerminalView v = TerminalModels.TerminalView.fromJson(res.json);
                            verifiedTech = null;
                            startBadgeDraft = "";
                            startTagDraft = "";
                            startError = "";
                            ClockMonitorService svc = ClockMonitorService.getInstance();
                            if (svc != null) {
                                svc.acceptFreshView(v);
                                svc.announceStart(tech.techNo, s.itemName, s.minutes);
                            }
                            showNotice(tech.techNo + " 号已上钟：" + s.itemName + " " + s.minutes + " 分钟", C_OK_BG, C_OK);
                        } else {
                            startError = res.isUncertain()
                                    ? "上钟未收到回包，请点右上角「刷新」确认是否已开始计时"
                                    : res.displayError("上钟核对失败");
                        }
                        forceRenderNativeBody();
                    }
                });
            }
        });
    }

    private void executeExtend(final TerminalModels.SessionInfo s, final TerminalModels.ExtendOption opt) {
        String sum = s.techNo + "号 " + opt.label() + " +" + opt.minutes + "分 " + PanelLogic.formatYuan(opt.unitPrice);
        final PendingOpStore.PendingOp op = pendingStore.prepareExtend(config.getServerOrigin(), s.id, opt.unitPrice, opt.mode, sum);
        if (op == null) {
            showNotice("上一笔加钟结果待确认，请先点上方「原样重新提交核对」", C_WARN_BG, C_WARN);
            forceRenderNativeBody();
            return;
        }
        submitPendingOpWithCallback(op, new Runnable() {
            @Override
            public void run() {
                ClockMonitorService svc = ClockMonitorService.getInstance();
                if (svc != null) {
                    svc.announceExtend(opt.mode, s.techNo, s.itemName, opt.minutes);
                }
            }
        });
    }

    private void executeFinish(final TerminalModels.SessionInfo s) {
        actionBusy = true;
        forceRenderNativeBody();
        actionExecutor.execute(new Runnable() {
            @Override
            public void run() {
                final RoomApiClient.ApiResponse res = apiClient().finishSession(s.id);
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        actionBusy = false;
                        if (res.isOk()) {
                            TerminalModels.TerminalView v = TerminalModels.TerminalView.fromJson(res.json);
                            ClockMonitorService svc = ClockMonitorService.getInstance();
                            if (svc != null) {
                                svc.acceptFreshView(v);
                                svc.announceManualFinish(s.techNo, s.itemName);
                            }
                            showNotice(s.techNo + " 号已下钟，钟房与业绩已同步", C_OK_BG, C_OK);
                        } else {
                            showNotice(res.isUncertain()
                                    ? "下钟未收到回包，请点「刷新」核对；未下可再次点击下钟"
                                    : res.displayError("下钟失败"), C_WARN_BG, C_WARN);
                        }
                        forceRenderNativeBody();
                    }
                });
            }
        });
    }

    private void executeQuickCall() {
        final PendingOpStore.PendingOp op = pendingStore.prepareOrReuseCall(config.getServerOrigin(), "");
        if (op == null) {
            showNotice("本机无法保存呼叫编号，未发起呼叫", C_ERR_BG, C_ERR);
            return;
        }
        submitPendingOp(op);
    }

    private void executeCancelCall(final int callId) {
        actionBusy = true;
        forceRenderNativeBody();
        actionExecutor.execute(new Runnable() {
            @Override
            public void run() {
                final RoomApiClient.ApiResponse res = apiClient().cancelCall(callId);
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        actionBusy = false;
                        if (res.isOk()) {
                            ClockMonitorService svc = ClockMonitorService.getInstance();
                            if (svc != null) svc.acceptFreshView(TerminalModels.TerminalView.fromJson(res.json));
                            showNotice("已取消呼叫", C_OK_BG, C_OK);
                        } else {
                            showNotice(res.displayError("取消呼叫失败"), C_ERR_BG, C_ERR);
                        }
                        forceRenderNativeBody();
                    }
                });
            }
        });
    }

    private void retryPendingOp(PendingOpStore.PendingOp op) {
        submitPendingOp(op);
    }

    private void submitPendingOp(PendingOpStore.PendingOp op) {
        submitPendingOpWithCallback(op, null);
    }

    private void submitPendingOpWithCallback(final PendingOpStore.PendingOp op, final Runnable onSuccessExtra) {
        actionBusy = true;
        forceRenderNativeBody();
        actionExecutor.execute(new Runnable() {
            @Override
            public void run() {
                final RoomApiClient.ApiResponse res = apiClient().postRaw(op.path, op.bodyJson);
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        actionBusy = false;
                        boolean callAlreadyOpen = PendingOpStore.KIND_CALL.equals(op.kind)
                                && res.status == 409 && "CALL_OPEN".equals(res.errorCode);
                        if (res.isOk() || callAlreadyOpen) {
                            pendingStore.clearIfMatches(op.kind, op.key);
                            if (PendingOpStore.KIND_BIND.equals(op.kind)) {
                                changingRoom = false;
                            }
                            ClockMonitorService svc = ClockMonitorService.getInstance();
                            if (res.isOk() && svc != null) {
                                svc.acceptFreshView(TerminalModels.TerminalView.fromJson(res.json));
                            } else if (svc != null) {
                                svc.triggerImmediateSync();
                            }
                            if (onSuccessExtra != null) onSuccessExtra.run();
                            showNotice(callAlreadyOpen ? "已呼叫服务（进行中）" : ("已生效：" + op.summary), C_OK_BG, C_OK);
                        } else if (res.isDefiniteRejection()) {
                            // 401/403 不清除待确认（重新登录后仍可原样核对）；其余明确业务拒绝则清除
                            if (!res.isUnauthorized() && res.status != 403 && !"TERMINAL_NOT_BOUND".equals(res.errorCode)) {
                                pendingStore.clearIfMatches(op.kind, op.key);
                            }
                            if (res.isUnauthorized()) {
                                ClockMonitorService svc = ClockMonitorService.getInstance();
                                if (svc != null) svc.markLoggedOut();
                            }
                            showNotice(res.displayError("操作被门店系统拒绝"), C_ERR_BG, C_ERR);
                        } else {
                            // 结果待确认：严格保留本地原编号与原请求
                            showNotice("「" + op.summary + "」未收到回包，已保留在上方「结果待确认」，请原样重试", C_WARN_BG, C_WARN);
                        }
                        forceRenderNativeBody();
                    }
                });
            }
        });
    }

    // ───────────────────────── USB 刷卡统一路由 ─────────────────────────

    private void handleScannedCard(final String uid) {
        if (PanelConfig.MODE_NATIVE.equals(activeRenderMode)) {
            if (activeBadgeInput != null && activeBadgeInput.isEnabled() && latestSnapshot != null && latestSnapshot.view != null) {
                TerminalModels.SessionInfo cur = pickCurrentSession(latestSnapshot.view.sessions);
                if (cur != null && !cur.isServing()) {
                    startBadgeDraft = uid;
                    activeBadgeInput.setText(uid);
                    verifyTechnicianForStart(cur, uid);
                    return;
                }
            }
            if (activeTagInput != null && activeTagInput.isEnabled()) {
                startTagDraft = uid;
                activeTagInput.setText(uid);
                return;
            }
            showNotice("已读取刷卡：" + uid, C_BG_CARD_HI, C_GOLD_HI);
            return;
        }
        // Web 模式下注入给网页
        final String quoted = JSONObject.quote(uid);
        evalJsSafe("(function(){if(window.__onNativeCardScanned){window.__onNativeCardScanned(" + quoted + ");}})();");
    }

    // ───────────────────────── 按需轻量 WebView 容器（云端热页 / 离线 Demo） ─────────────────────────

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void initAndLoadWebView(final String url) {
        destroyWebViewQuietly();
        webLoadFailed = false;
        webLastError = "";
        try {
            webView = new WebView(this);
            webView.setBackgroundColor(C_BG_PANEL);
            webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
            WebSettings s = webView.getSettings();
            s.setJavaScriptEnabled(true);
            s.setDomStorageEnabled(true);
            s.setDatabaseEnabled(true);
            s.setAllowFileAccess(true);
            s.setUseWideViewPort(true);
            s.setLoadWithOverviewMode(true);
            s.setMediaPlaybackRequiresUserGesture(false);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
            }
            // 将原生持久化 Cookie 同步注入给云端热页 WebView，避免切云端热页时重复登录与重绑房
            syncCookiesToWebView();

            webView.addJavascriptInterface(new TangqiNativeBridge(), "TangqiNative");
            webView.setWebChromeClient(new WebChromeClient() {
                @Override
                public boolean onConsoleMessage(ConsoleMessage m) {
                    if (m != null && m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                        webLastError = m.message();
                    }
                    return super.onConsoleMessage(m);
                }
            });
            webView.setWebViewClient(new WebViewClient() {
                @Override
                public void onPageStarted(WebView view, String u, Bitmap favicon) {
                    webLoadFailed = false;
                    mainHandler.removeCallbacks(webTimeoutTask);
                    mainHandler.removeCallbacks(webWhiteScreenTask);
                    if (PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) {
                        mainHandler.postDelayed(webTimeoutTask, WEB_LOAD_TIMEOUT_MS);
                    }
                }

                @Override
                public void onPageFinished(WebView view, String u) {
                    mainHandler.removeCallbacks(webTimeoutTask);
                    if (!webLoadFailed && PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) {
                        mainHandler.removeCallbacks(webWhiteScreenTask);
                        mainHandler.postDelayed(webWhiteScreenTask, WEB_WHITE_CHECK_MS);
                    }
                }

                @Override
                public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                    if (req != null && req.isForMainFrame() && PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) {
                        webLoadFailed = true;
                        fallbackFromWebToNative("云端热页加载失败，已自动切回纯原生引擎");
                    }
                }

                @Override
                public void onReceivedHttpError(WebView view, WebResourceRequest req, WebResourceResponse resp) {
                    if (req != null && req.isForMainFrame() && resp != null && resp.getStatusCode() >= 400
                            && PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) {
                        webLoadFailed = true;
                        fallbackFromWebToNative("云端热页返回 HTTP " + resp.getStatusCode() + "，已自动切回纯原生引擎");
                    }
                }

                @Override
                public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                    handler.cancel();
                    if (PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) {
                        webLoadFailed = true;
                        fallbackFromWebToNative("安全证书校验未通过，已切回纯原生引擎");
                    }
                }

                @Override
                public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                    fallbackFromWebToNative("WebView 进程被回收，已自动切回纯原生引擎");
                    return true;
                }
            });
            webHost.removeAllViews();
            webHost.addView(webView, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            webView.loadUrl(url);
        } catch (Throwable t) {
            fallbackFromWebToNative("本机 WebView 不可用，已切回纯原生引擎");
        }
    }

    private void syncCookiesToWebView() {
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            String origin = config.getServerOrigin();
            String sid = config.getSessionToken();
            if (!sid.isEmpty()) {
                cm.setCookie(origin, "yuzu_sid=" + sid + "; Path=/");
            }
            String dev = config.getDeviceKey();
            if (!dev.isEmpty()) {
                cm.setCookie(origin, "yuzu_room_terminal=" + dev + "; Path=/api/room-terminal");
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                cm.flush();
            }
        } catch (Throwable ignored) {
        }
    }

    private void fallbackFromWebToNative(final String noticeText) {
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                config.setLocalMode(PanelConfig.MODE_NATIVE);
                activeRenderMode = PanelConfig.MODE_NATIVE;
                destroyWebViewQuietly();
                webHost.setVisibility(View.GONE);
                nativeRoot.setVisibility(View.VISIBLE);
                showNotice(noticeText, C_WARN_BG, C_GOLD_HI);
                forceRenderNativeBody();
            }
        });
    }

    private void destroyWebViewQuietly() {
        mainHandler.removeCallbacks(webTimeoutTask);
        mainHandler.removeCallbacks(webWhiteScreenTask);
        if (webView != null) {
            try {
                webHost.removeView(webView);
                webView.stopLoading();
                webView.setWebChromeClient(null);
                webView.setWebViewClient(null);
                webView.destroy();
            } catch (Throwable ignored) {
            }
            webView = null;
        }
    }

    private void evalJsSafe(final String js) {
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                if (webView != null) {
                    try {
                        webView.evaluateJavascript(js, null);
                    } catch (Throwable ignored) {
                    }
                }
            }
        });
    }

    // ───────────────────────── 左上角连点 5 下 · 隐藏设备诊断与云端管理弹窗 ─────────────────────────

    private void showAdminDialog() {
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                if (isFinishing()) return;
                if (usbCardReader != null) usbCardReader.refreshUsbStatus();
                DisplayMetrics dm = getResources().getDisplayMetrics();
                String abi = (Build.SUPPORTED_ABIS != null && Build.SUPPORTED_ABIS.length > 0) ? Build.SUPPORTED_ABIS[0] : "未知";
                Runtime rt = Runtime.getRuntime();
                long usedMb = (rt.totalMemory() - rt.freeMemory()) / (1024 * 1024);
                PanelUpdater updater = PanelUpdater.get(MainActivity.this);
                ClockMonitorService svc = ClockMonitorService.getInstance();

                ScrollView scroll = new ScrollView(MainActivity.this);
                LinearLayout box = new LinearLayout(MainActivity.this);
                box.setOrientation(LinearLayout.VERTICAL);
                box.setPadding(dp(20), dp(14), dp(20), dp(10));
                scroll.addView(box);

                TextView info = new TextView(MainActivity.this);
                info.setTextSize(13f);
                info.setLineSpacing(dp(3), 1f);
                String permText = updater.canRequestInstall() ? "已开启 ✓（支持云端直接升级，无需厂商重装）" : "未开启（请点下方「开启更新权限」一次性授权）";
                info.setText(
                        "应用版本：包房钟控 v" + PanelConfig.APP_VERSION_NAME + " (code " + PanelConfig.APP_VERSION_CODE + ") · " + getPackageName() + "\n"
                                + "设备系统：Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ") · 芯片架构 " + abi + "\n"
                                + "屏幕参数：" + dm.widthPixels + " × " + dm.heightPixels + " px (density=" + dm.density + ") · 内存约 " + usedMb + " MB\n"
                                + "当前引擎：" + activeRenderMode + "（云端热配置：" + (config.getRemoteConfigVersion().isEmpty() ? "默认" : config.getRemoteConfigVersion()) + "）\n"
                                + "后台守护：" + (svc != null ? "运行中（退回小为灯控/睡眠照常播报4节点语音）" : "启动中") + "\n"
                                + "更新权限：" + permText + "\n"
                                + "云端更新：" + updater.getStatusText() + "\n"
                                + "外接读卡：" + (usbCardReader != null ? usbCardReader.getUsbSummary() : "无")
                );
                box.addView(info);

                TextView lblSrv = new TextView(MainActivity.this);
                lblSrv.setText("\n门店云端服务器地址（改后自动同步）：");
                lblSrv.setTextSize(13f);
                lblSrv.setTypeface(Typeface.DEFAULT_BOLD);
                box.addView(lblSrv);

                final EditText etOrigin = new EditText(MainActivity.this);
                etOrigin.setSingleLine(true);
                etOrigin.setText(config.getServerOrigin());
                etOrigin.setHint(PanelConfig.PROD_ORIGIN);
                box.addView(etOrigin);

                final CheckBox cbVoice = new CheckBox(MainActivity.this);
                cbVoice.setText("启用 4 节点语音播报（上钟 / 加钟 / 距下钟5分仅1次 / 到点下钟）");
                cbVoice.setChecked(config.isVoiceEnabled());
                box.addView(cbVoice);

                final CheckBox cbAutoOta = new CheckBox(MainActivity.this);
                cbAutoOta.setText("允许后台静默检查云端更新（/apps/room-panel/latest.json）");
                cbAutoOta.setChecked(config.isAutoUpdateEnabled());
                box.addView(cbAutoOta);

                // 快捷试听与切服行
                LinearLayout row1 = new LinearLayout(MainActivity.this);
                row1.setOrientation(LinearLayout.HORIZONTAL);
                row1.setPadding(0, dp(8), 0, dp(4));
                addDialogMiniBtn(row1, "填正式服", new Runnable() {
                    @Override
                    public void run() {
                        etOrigin.setText(PanelConfig.PROD_ORIGIN);
                    }
                });
                addDialogMiniBtn(row1, "填演示服", new Runnable() {
                    @Override
                    public void run() {
                        etOrigin.setText(PanelConfig.DEMO_ORIGIN);
                    }
                });
                addDialogMiniBtn(row1, "试听5分女声", new Runnable() {
                    @Override
                    public void run() {
                        ClockMonitorService s = ClockMonitorService.getInstance();
                        if (s != null && s.getVoicePlayer() != null) s.getVoicePlayer().play("rem_5");
                    }
                });
                addDialogMiniBtn(row1, "试听到点女声", new Runnable() {
                    @Override
                    public void run() {
                        ClockMonitorService s = ClockMonitorService.getInstance();
                        if (s != null && s.getVoicePlayer() != null) s.getVoicePlayer().play("finish_normal");
                    }
                });
                box.addView(row1);

                final AlertDialog dlg = new AlertDialog.Builder(MainActivity.this)
                        .setTitle("包房钟控 v" + PanelConfig.APP_VERSION_NAME + " · 诊断与云端管理")
                        .setView(scroll)
                        .setPositiveButton("保存并同步云端", new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface d, int w) {
                                config.setServerOrigin(etOrigin.getText().toString());
                                config.setVoiceEnabled(cbVoice.isChecked());
                                config.setAutoUpdateEnabled(cbAutoOta.isChecked());
                                config.setLocalMode(PanelConfig.MODE_NATIVE);
                                ClockMonitorService s = ClockMonitorService.getInstance();
                                if (s != null) {
                                    s.triggerImmediateSync();
                                    s.triggerRemoteConfigNow();
                                }
                                applyEffectiveRenderMode(false);
                            }
                        })
                        .setNeutralButton(updater.hasStagedUpdate() ? ("立即升级 v" + updater.getStagedVersionName()) : "检查云端更新", new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface d, int w) {
                                PanelUpdater u = PanelUpdater.get(MainActivity.this);
                                if (u.hasStagedUpdate()) {
                                    if (!u.installNow()) {
                                        awaitingInstallPermForUpgrade = true;
                                        openUnknownAppsPermissionSettings();
                                    }
                                } else {
                                    u.checkIfDue(true);
                                    ClockMonitorService s = ClockMonitorService.getInstance();
                                    if (s != null) s.triggerRemoteConfigNow();
                                    Toast.makeText(MainActivity.this, "已触发云端热配置与外壳版本检查", Toast.LENGTH_SHORT).show();
                                }
                            }
                        })
                        .setNegativeButton("关闭", null)
                        .create();

                LinearLayout row2 = new LinearLayout(MainActivity.this);
                row2.setOrientation(LinearLayout.HORIZONTAL);
                addDialogMiniBtn(row2, "离线Demo", new Runnable() {
                    @Override
                    public void run() {
                        dlg.dismiss();
                        config.setLocalMode(PanelConfig.MODE_DEMO);
                        applyEffectiveRenderMode(false);
                    }
                });
                addDialogMiniBtn(row2, "纯原生云端", new Runnable() {
                    @Override
                    public void run() {
                        dlg.dismiss();
                        config.setLocalMode(PanelConfig.MODE_NATIVE);
                        applyEffectiveRenderMode(false);
                    }
                });
                addDialogMiniBtn(row2, "退出账号", new Runnable() {
                    @Override
                    public void run() {
                        dlg.dismiss();
                        executeLogout();
                    }
                });
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !updater.canRequestInstall()) {
                    addDialogMiniBtn(row2, "开启更新权限", new Runnable() {
                        @Override
                        public void run() {
                            openUnknownAppsPermissionSettings();
                        }
                    });
                }
                box.addView(row2);

                dlg.show();
            }
        });
    }

    private void addDialogMiniBtn(LinearLayout row, String label, final Runnable action) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(11.5f);
        b.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                action.run();
            }
        });
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        lp.rightMargin = dp(4);
        row.addView(b, lp);
    }

    // ───────────────────────── Web 模式桥接 ─────────────────────────

    private final class TangqiNativeBridge {
        @JavascriptInterface
        public void playVoice(String clipKey) {
            ClockMonitorService s = ClockMonitorService.getInstance();
            if (s != null && s.getVoicePlayer() != null) {
                s.getVoicePlayer().play(clipKey);
            }
        }

        @JavascriptInterface
        public void speakTts(String text) {
            ClockMonitorService s = ClockMonitorService.getInstance();
            if (s != null && s.getVoicePlayer() != null) {
                s.getVoicePlayer().speakTts(text);
            }
        }

        @JavascriptInterface
        public void stopVoice() {
            ClockMonitorService s = ClockMonitorService.getInstance();
            if (s != null && s.getVoicePlayer() != null) {
                s.getVoicePlayer().stop();
            }
        }

        @JavascriptInterface
        public void openAdminPanel() {
            showAdminDialog();
        }

        @JavascriptInterface
        public void returnToXiaowei() {
            mainHandler.post(new Runnable() {
                @Override
                public void run() {
                    moveTaskToBack(true);
                }
            });
        }

        @JavascriptInterface
        public String getDeviceInfoJson() {
            JSONObject obj = new JSONObject();
            try {
                DisplayMetrics dm = getResources().getDisplayMetrics();
                obj.put("appVersion", PanelConfig.APP_VERSION_NAME);
                obj.put("versionCode", PanelConfig.APP_VERSION_CODE);
                obj.put("packageName", getPackageName());
                obj.put("androidVersion", Build.VERSION.RELEASE);
                obj.put("sdkInt", Build.VERSION.SDK_INT);
                obj.put("abi", Build.SUPPORTED_ABIS != null && Build.SUPPORTED_ABIS.length > 0 ? Build.SUPPORTED_ABIS[0] : "unknown");
                obj.put("screenPx", dm.widthPixels + "x" + dm.heightPixels);
                obj.put("density", dm.density);
                obj.put("mode", activeRenderMode);
                obj.put("serverOrigin", config.getServerOrigin());
            } catch (Throwable ignored) {
            }
            return obj.toString();
        }
    }

    // ───────────────────────── UI 工具函数 ─────────────────────────

    private int dp(int v) {
        return Math.round(v * dp);
    }

    private GradientDrawable roundRect(int fillColor, int radiusPx, int strokeWidthPx, int strokeColor) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(fillColor);
        d.setCornerRadius(radiusPx);
        if (strokeWidthPx > 0) {
            d.setStroke(strokeWidthPx, strokeColor);
        }
        return d;
    }

    private Button makeButton(String text, boolean primary, float textSizeSp) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(textSizeSp);
        b.setPadding(dp(14), dp(6), dp(14), dp(6));
        if (primary) {
            b.setTextColor(C_INK_ON_GOLD);
            b.setTypeface(Typeface.DEFAULT_BOLD);
            b.setBackground(roundRect(C_GOLD_MID, dp(10), 0, 0));
        } else {
            b.setTextColor(C_INK);
            b.setBackground(roundRect(C_BG_CARD_HI, dp(10), dp(1), C_LINE));
        }
        return b;
    }

    private interface TextConsumer {
        void accept(String text);
    }

    private static TextWatcher simpleWatcher(final TextConsumer consumer) {
        return new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {
            }

            @Override
            public void onTextChanged(CharSequence s, int start, int before, int count) {
            }

            @Override
            public void afterTextChanged(Editable s) {
                consumer.accept(s == null ? "" : s.toString());
            }
        };
    }

    private EditText makeInput(String hint, String value, boolean password) {
        EditText et = new EditText(this);
        et.setHint(hint);
        et.setHintTextColor(C_INK_3);
        et.setText(value == null ? "" : value);
        et.setTextColor(C_INK);
        et.setTextSize(15.5f);
        et.setSingleLine(true);
        et.setPadding(dp(14), dp(8), dp(14), dp(8));
        et.setBackground(roundRect(C_BG_DEEP, dp(10), dp(1), C_LINE));
        et.setInputType(password
                ? (InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD)
                : (InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS));
        return et;
    }

    @SuppressWarnings("deprecation")
    private void applyImmersiveFullscreen() {
        try {
            View decor = getWindow().getDecorView();
            if (decor != null) {
                decor.setSystemUiVisibility(
                        View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                                | View.SYSTEM_UI_FLAG_FULLSCREEN
                );
            }
        } catch (Throwable ignored) {
        }
    }
}
