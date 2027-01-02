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
    private static final long WEB_DEFERRED_SYNC_MS = 15000L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService actionExecutor = Executors.newSingleThreadExecutor();

    private PanelConfig config;
    private PendingOpStore pendingStore;
    private UsbCardReader usbCardReader;

    private float dp = 1.0f;
    private String activeRenderMode = PanelConfig.MODE_CLOUD_WEB;
    private boolean webFallbackActive = false;
    private String currentWebUrl = "";
    private String pendingHotSyncLabel = "";
    private boolean webHotSyncProbing = false;
    private AlertDialog activeAdminDialog;
    private AlertDialog activeActionFailureDialog;

    // 根视图
    private FrameLayout rootFrame;
    private LinearLayout nativeRoot;
    private FrameLayout webHost;
    private WebView webView;
    private boolean webLoadFailed = false;
    private String webLastError = "";

    // 顶栏与横幅控件
    private TextView tvRoomTitle;
    private TextView tvServerClock;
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
    private TextView livePairCountdownView;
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
            final boolean requireDedicatedMarker = PanelLogic.isDedicatedRoomPanelWebUrl(currentWebUrl);
            try {
                webView.evaluateJavascript(
                        "(function(){try{var m=(window.__TANGQI_ROOM_PANEL_WEB__==='1')?'1':'0';var t=(document.body&&document.body.innerText)?document.body.innerText.trim().length:0;var n=(document.body&&document.body.querySelectorAll)?document.body.querySelectorAll('*').length:0;return m+':'+t+':'+n;}catch(e){return 'ERR:'+e.message;}})()",
                        new ValueCallback<String>() {
                            @Override
                            public void onReceiveValue(String value) {
                                if (value == null) return;
                                String clean = value.replace("\"", "").trim();
                                if (clean.startsWith("ERR:")) {
                                    fallbackFromWebToNative("云端热页脚本异常，已暂时切回原生兜底");
                                    return;
                                }
                                String[] parts = clean.split(":");
                                if (parts.length == 3) {
                                    try {
                                        boolean markerOk = "1".equals(parts[0]);
                                        int tLen = Integer.parseInt(parts[1]);
                                        int nodes = Integer.parseInt(parts[2]);
                                        if (requireDedicatedMarker && !markerOk) {
                                            fallbackFromWebToNative("当前门店系统尚未启用轻量化热页，已自动切回原生兜底");
                                            return;
                                        }
                                        if (tLen < 4 && nodes < 8) {
                                            fallbackFromWebToNative("检测到云端热页白屏，已暂时切回原生兜底");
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

    private final Runnable deferredWebSyncTask = new Runnable() {
        @Override
        public void run() {
            if (pendingHotSyncLabel == null || pendingHotSyncLabel.isEmpty()) return;
            if (!PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode) || webView == null) {
                pendingHotSyncLabel = "";
                return;
            }
            requestWebIdleCheckAndHotSync(pendingHotSyncLabel);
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
        ClockMonitorService.setCloudWebForeground(PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode) && !webFallbackActive);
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
            updater.markPendingConfirmLaunched();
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
        ClockMonitorService.setCloudWebForeground(false);
        if (webView != null) {
            try {
                webView.onPause();
            } catch (Throwable ignored) {
            }
        }
    }

    @Override
    protected void onDestroy() {
        ClockMonitorService.setUiUndoActive(false);
        ClockMonitorService.setCloudWebForeground(false);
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
            ClockMonitorService.noteUserInteraction();
            if (ev.getX() <= dp(160) && ev.getY() <= dp(96)) {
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
        if (event != null && event.getAction() == KeyEvent.ACTION_DOWN) {
            ClockMonitorService.noteUserInteraction();
        }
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
        webFallbackActive = false;
        showNotice("已同步云端最新面板配置", C_OK_BG, C_OK);
        applyEffectiveRenderMode(false);
    }

    @Override
    public void onRemoteConfigDataUpdated() {
        if (PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode) && webView != null) {
            pushConfigToWebView();
        }
    }

    @Override
    public void onCloudBuildUpdated(final String label, final boolean changed, final boolean manual) {
        if (isFinishing()) return;
        String safeLabel = (label == null || label.trim().isEmpty()) ? "最新云端" : label.trim();
        if (!PanelConfig.MODE_CLOUD_WEB.equals(config.getEffectiveMode())) {
            if (manual) {
                Toast.makeText(MainActivity.this, "当前为原生兜底模式；云端版本：" + safeLabel, Toast.LENGTH_SHORT).show();
            }
            return;
        }
        if (webFallbackActive) {
            if (changed || manual) {
                webFallbackActive = false;
                Toast.makeText(MainActivity.this, "检测到云端更新（" + safeLabel + "），正在恢复云端热页…", Toast.LENGTH_SHORT).show();
                applyEffectiveRenderMode(false);
            }
            return;
        }
        if (changed) {
            if (manual) {
                performWebHotSync(safeLabel, false);
            } else {
                requestWebIdleCheckAndHotSync(safeLabel);
            }
        } else if (manual) {
            performWebHotSync(safeLabel, false);
        }
    }

    @Override
    public void onCloudHeartbeatOk(final String label) {
        if (isFinishing() || !webFallbackActive) return;
        if (!PanelConfig.MODE_CLOUD_WEB.equals(config.getEffectiveMode())) return;
        boolean dialogOpen = (activeAdminDialog != null && activeAdminDialog.isShowing())
                || (activeActionFailureDialog != null && activeActionFailureDialog.isShowing());
        if (!undoKind.isEmpty() || actionBusy || dialogOpen || firstPendingOp(config.getServerOrigin()) != null) {
            return;
        }
        webFallbackActive = false;
        applyEffectiveRenderMode(false);
    }

    @Override
    public void onVoiceAnnounced(String summary) {
        showNotice("语音提醒：" + summary, C_WARN_BG, C_GOLD_HI);
    }

    @Override
    public void onUpdateStateChanged() {
        updateOtaBanner();
    }

    // ───────────────────────── 模式切换：云端热页（默认，60秒静默热刷）/ 纯原生兜底 ─────────────────────────

    private void applyEffectiveRenderMode(boolean initial) {
        String desired = config.getEffectiveMode();
        boolean useWeb = PanelConfig.MODE_CLOUD_WEB.equals(desired) && !webFallbackActive;
        String targetMode = useWeb ? PanelConfig.MODE_CLOUD_WEB : PanelConfig.MODE_NATIVE;
        if (!initial && targetMode.equals(activeRenderMode) && !useWeb) {
            forceRenderNativeBody();
            return;
        }
        activeRenderMode = targetMode;
        if (!useWeb) {
            ClockMonitorService.setCloudWebForeground(false);
            destroyWebViewQuietly();
            webHost.setVisibility(View.GONE);
            nativeRoot.setVisibility(View.VISIBLE);
            forceRenderNativeBody();
        } else {
            ClockMonitorService.setCloudWebForeground(true);
            nativeRoot.setVisibility(View.GONE);
            webHost.setVisibility(View.VISIBLE);
            initAndLoadWebView(config.getCloudWebUrl());
        }
    }

    // ───────────────────────── 纯原生 1024×600 UI 骨架 ─────────────────────────

    private void buildNativeSkeleton() {
        nativeRoot = new LinearLayout(this);
        nativeRoot.setOrientation(LinearLayout.VERTICAL);
        nativeRoot.setBackgroundColor(C_BG_PANEL);

        // 顶栏（92dp：右侧功能按钮放大 1 倍至 72dp 便于 7 寸面板盲点，左侧同步微调放大保持平衡）
        LinearLayout topBar = new LinearLayout(this);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        topBar.setBackgroundColor(C_BG_DEEP);
        topBar.setPadding(dp(16), 0, dp(14), 0);

        TextView mark = new TextView(this);
        mark.setText("汤崎");
        mark.setTextColor(C_INK_ON_GOLD);
        mark.setTextSize(16f);
        mark.setTypeface(Typeface.DEFAULT_BOLD);
        mark.setGravity(Gravity.CENTER);
        mark.setBackground(roundRect(C_GOLD_MID, dp(12), 0, 0));
        LinearLayout.LayoutParams markLp = new LinearLayout.LayoutParams(dp(56), dp(46));
        markLp.rightMargin = dp(14);
        topBar.addView(mark, markLp);

        tvRoomTitle = new TextView(this);
        tvRoomTitle.setText("包房钟控");
        tvRoomTitle.setTextColor(C_GOLD_HI);
        tvRoomTitle.setTextSize(22f);
        tvRoomTitle.setTypeface(Typeface.DEFAULT_BOLD);
        topBar.addView(tvRoomTitle);

        View spacer = new View(this);
        topBar.addView(spacer, new LinearLayout.LayoutParams(0, 1, 1f));

        tvServerClock = new TextView(this);
        tvServerClock.setText("--:--:--");
        tvServerClock.setTextColor(C_INK);
        tvServerClock.setTextSize(26f);
        tvServerClock.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        LinearLayout.LayoutParams clkLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clkLp.rightMargin = dp(16);
        topBar.addView(tvServerClock, clkLp);

        Button btnRefresh = makeButton("刷新", false, 22f);
        btnRefresh.setTypeface(Typeface.DEFAULT_BOLD);
        btnRefresh.setPadding(dp(24), dp(6), dp(24), dp(6));
        btnRefresh.setBackground(roundRect(C_BG_CARD_HI, dp(14), dp(1), C_LINE));
        btnRefresh.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                ClockMonitorService svc = ClockMonitorService.getInstance();
                if (svc != null) svc.triggerImmediateSync();
                showNotice("正在同步康美与钟房最新状态…", C_BG_CARD_HI, C_GOLD_HI);
            }
        });
        LinearLayout.LayoutParams topBtnLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(72));
        topBtnLp.rightMargin = dp(12);
        topBar.addView(btnRefresh, topBtnLp);

        Button btnBackXiaowei = makeButton("返回小为", false, 22f);
        btnBackXiaowei.setTypeface(Typeface.DEFAULT_BOLD);
        btnBackXiaowei.setPadding(dp(24), dp(6), dp(24), dp(6));
        btnBackXiaowei.setBackground(roundRect(C_BG_CARD_HI, dp(14), dp(1), C_LINE));
        btnBackXiaowei.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                moveTaskToBack(true);
            }
        });
        topBar.addView(btnBackXiaowei, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(72)));

        nativeRoot.addView(topBar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(92)));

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

        StringBuilder sb = new StringBuilder();
        sb.append(config.getServerOrigin()).append('|')
                .append(config.getCallButtonLabel()).append('|')
                .append(actionBusy).append('|')
                .append(selectedSessionId).append('|')
                .append(verifiedTech != null ? verifiedTech.id : 0).append('|')
                .append(startError).append('|')
                .append(undoKind).append('|')
                .append(pExt != null ? pExt.key : "").append('|')
                .append(pCall != null ? pCall.key : "").append('|');
        if (snap == null) {
            sb.append("null");
        } else {
            sb.append(snap.offline).append('|')
                    .append(snap.lastError).append('|');
            if (snap.deviceState != null) {
                sb.append(snap.deviceState.state).append(':')
                        .append(snap.deviceState.code).append(':')
                        .append(snap.deviceState.expiresAtMs).append(':')
                        .append(snap.deviceState.reason).append('|');
            }
            if (snap.view != null) {
                sb.append(snap.view.bound).append('|')
                        .append(snap.view.orderActive).append('|')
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
        } else {
            String last = config.getLastRoomLabel();
            tvRoomTitle.setText(last.isEmpty() ? "包房钟控 · 汤崎" : (last + "（未绑定）"));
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
        livePairCountdownView = null;
        activeBadgeInput = null;
        activeTagInput = null;
        renderedSessionIdForLive = -1;

        bodyContainer.removeAllViews();

        ClockMonitorService.Snapshot snap = latestSnapshot;
        if (snap == null) {
            bodyContainer.addView(buildConnectingView("正在连接门店系统并核对设备绑定…"));
            return;
        }
        TerminalModels.TerminalView view = snap.view;
        if (view != null && view.bound) {
            bodyContainer.addView(buildMainTerminalView(view));
            updateLiveClockViews();
            return;
        }
        bodyContainer.addView(buildPairCodeView(snap.deviceState, snap.offline, snap.lastError));
        updateLiveClockViews();
    }

    // ───────────────────────── 界面 1：免账号登录 · 6 位设备码后台匹配 ─────────────────────────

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

        Button retry = makeButton("立即重试", true, 15f);
        retry.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                ClockMonitorService svc = ClockMonitorService.getInstance();
                if (svc != null) svc.triggerImmediateSync();
            }
        });
        LinearLayout.LayoutParams rLp = new LinearLayout.LayoutParams(dp(170), dp(46));
        rLp.topMargin = dp(18);
        box.addView(retry, rLp);
        return box;
    }

    private View buildPairCodeView(TerminalModels.PanelDeviceState st, boolean offline, String lastError) {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);

        LinearLayout center = new LinearLayout(this);
        center.setOrientation(LinearLayout.VERTICAL);
        center.setGravity(Gravity.CENTER);
        center.setPadding(dp(24), dp(16), dp(24), dp(16));

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setGravity(Gravity.CENTER_HORIZONTAL);
        card.setBackground(roundRect(C_BG_CARD, dp(16), dp(1), C_LINE));
        card.setPadding(dp(30), dp(22), dp(30), dp(20));

        if (st != null && st.isAccountOff()) {
            TextView title = new TextView(this);
            title.setText("这台面板暂时不能使用");
            title.setTextColor(C_ERR);
            title.setTextSize(21f);
            title.setTypeface(Typeface.DEFAULT_BOLD);
            card.addView(title);

            TextView desc = new TextView(this);
            desc.setText("这台面板背后的门店「包房终端」账号已停用或缺少权限，请联系店长在后台恢复后自动恢复使用。");
            desc.setTextColor(C_INK_2);
            desc.setTextSize(14.5f);
            desc.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams dLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            dLp.topMargin = dp(12);
            card.addView(desc, dLp);

            Button retry = makeButton("重新检测状态", true, 15f);
            retry.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    ClockMonitorService svc = ClockMonitorService.getInstance();
                    if (svc != null) svc.triggerImmediateSync();
                }
            });
            LinearLayout.LayoutParams bLp = new LinearLayout.LayoutParams(dp(220), dp(46));
            bLp.topMargin = dp(18);
            card.addView(retry, bLp);
        } else if (offline && (st == null || !st.isPending() || st.code.isEmpty())) {
            TextView title = new TextView(this);
            title.setText("暂时连不上门店系统");
            title.setTextColor(C_WARN);
            title.setTextSize(21f);
            title.setTypeface(Typeface.DEFAULT_BOLD);
            card.addView(title);

            TextView err = new TextView(this);
            err.setText((lastError != null && !lastError.isEmpty() ? lastError : "网络未连接或服务器正在重启") + "\n服务器：" + config.getServerOrigin());
            err.setTextColor(C_INK_2);
            err.setTextSize(14f);
            err.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams eLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            eLp.topMargin = dp(10);
            card.addView(err, eLp);

            Button retry = makeButton("立即重试连接", true, 15f);
            retry.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    ClockMonitorService svc = ClockMonitorService.getInstance();
                    if (svc != null) svc.triggerImmediateSync();
                }
            });
            LinearLayout.LayoutParams bLp = new LinearLayout.LayoutParams(dp(200), dp(46));
            bLp.topMargin = dp(18);
            card.addView(retry, bLp);
        } else if (st != null && st.isPending() && !st.code.isEmpty()) {
            TextView title = new TextView(this);
            title.setText("包房钟控 · 6 位设备码后台绑定房间");
            title.setTextColor(C_GOLD_HI);
            title.setTextSize(19.5f);
            title.setTypeface(Typeface.DEFAULT_BOLD);
            card.addView(title);

            TextView sub = new TextView(this);
            sub.setText("免账号登录：请管理员在电脑或手机打开后台「包房终端」页，输入下方 6 位设备码并选择本机房间，绑好后几秒内自动进入。");
            sub.setTextColor(C_INK_2);
            sub.setTextSize(13.5f);
            sub.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams sLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            sLp.topMargin = dp(8);
            card.addView(sub, sLp);

            LinearLayout codeBox = new LinearLayout(this);
            codeBox.setOrientation(LinearLayout.VERTICAL);
            codeBox.setGravity(Gravity.CENTER);
            codeBox.setBackground(roundRect(C_BG_DEEP, dp(14), dp(2), C_GOLD_MID));
            codeBox.setPadding(dp(36), dp(14), dp(36), dp(14));

            TextView codeLbl = new TextView(this);
            codeLbl.setText("6 位设备码");
            codeLbl.setTextColor(C_INK_3);
            codeLbl.setTextSize(12.5f);
            codeBox.addView(codeLbl);

            TextView codeVal = new TextView(this);
            codeVal.setText(PanelLogic.formatPairCode(st.code));
            codeVal.setTextColor(C_GOLD_HI);
            codeVal.setTextSize(48f);
            codeVal.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
            codeVal.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams cvLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            cvLp.topMargin = dp(4);
            codeBox.addView(codeVal, cvLp);

            LinearLayout.LayoutParams cbLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            cbLp.topMargin = dp(16);
            card.addView(codeBox, cbLp);

            ClockMonitorService svc = ClockMonitorService.getInstance();
            long serverNow = svc != null ? svc.currentServerNowMs() : System.currentTimeMillis();
            int minsLeft = PanelLogic.pairCodeMinutesLeft(st.expiresAtMs, serverNow);
            livePairCountdownView = new TextView(this);
            livePairCountdownView.setText("绑好后自动进入 · 约 " + minsLeft + " 分钟后自动换新码 · " + config.getServerOrigin());
            livePairCountdownView.setTextColor(C_INK_3);
            livePairCountdownView.setTextSize(12.5f);
            livePairCountdownView.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams cdLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            cdLp.topMargin = dp(14);
            card.addView(livePairCountdownView, cdLp);

            Button btnCheck = makeButton("立即检查绑定状态", true, 14.5f);
            btnCheck.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    ClockMonitorService s = ClockMonitorService.getInstance();
                    if (s != null) s.triggerImmediateSync();
                    showNotice("正在查询后台绑定状态…", C_BG_CARD_HI, C_GOLD_HI);
                }
            });
            LinearLayout.LayoutParams btnLp = new LinearLayout.LayoutParams(dp(230), dp(44));
            btnLp.topMargin = dp(14);
            card.addView(btnCheck, btnLp);
        } else {
            TextView loading = new TextView(this);
            loading.setText("正在向门店系统申请 6 位设备码…");
            loading.setTextColor(C_INK_2);
            loading.setTextSize(16f);
            card.addView(loading);
        }

        TextView tip = new TextView(this);
        tip.setText("提示：左上角区域连续点击 5 下可打开设备诊断、切换服务器地址或重新领码。");
        tip.setTextColor(C_INK_3);
        tip.setTextSize(12f);
        tip.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams tipLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tipLp.topMargin = dp(12);
        card.addView(tip, tipLp);

        PanelUpdater pairUpdater = PanelUpdater.get(this);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !pairUpdater.canRequestInstall()) {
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
            otaRowLp.topMargin = dp(10);
            card.addView(otaRow, otaRowLp);
        }

        center.addView(card, new LinearLayout.LayoutParams(dp(590), ViewGroup.LayoutParams.WRAP_CONTENT));
        scroll.addView(center);
        return scroll;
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

        // 右栏：一键呼叫服务（225dp）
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

    private View buildRightRail(final TerminalModels.TerminalView view) {
        LinearLayout rail = new LinearLayout(this);
        rail.setOrientation(LinearLayout.VERTICAL);
        rail.setBackgroundColor(C_BG_RAIL);
        rail.setPadding(dp(12), dp(12), dp(12), dp(12));

        // 1. 一键呼叫服务（仅待响应态锁定，康美部完成响应后立即刷新恢复可再次呼叫）
        final TerminalModels.CallInfo pendingCall = view.pendingCall();
        final List<TerminalModels.CallInfo> orderCalls = view.orderCalls();
        final TerminalModels.CallInfo latestCall = pendingCall != null
                ? pendingCall
                : (orderCalls.isEmpty() ? null : orderCalls.get(0));

        Button btnCall = makeButton(pendingCall != null ? "正在呼叫康美…" : config.getCallButtonLabel(), true, 16.5f);
        btnCall.setEnabled(pendingCall == null && !actionBusy);
        if (pendingCall == null) {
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

        // 当前呼叫状态卡片（跟随订单刷新清空呼叫次数记录）
        int borderColor = pendingCall != null ? C_WARN : (latestCall != null ? C_OK : C_LINE);
        LinearLayout callCard = new LinearLayout(this);
        callCard.setOrientation(LinearLayout.VERTICAL);
        callCard.setBackground(roundRect(C_BG_CARD, dp(10), dp(1), borderColor));
        callCard.setPadding(dp(12), dp(10), dp(12), dp(10));
        LinearLayout.LayoutParams ccLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        ccLp.topMargin = dp(10);

        LinearLayout ccHead = new LinearLayout(this);
        ccHead.setOrientation(LinearLayout.HORIZONTAL);
        ccHead.setGravity(Gravity.CENTER_VERTICAL);

        TextView ccTitle = new TextView(this);
        ccTitle.setText("康美服务呼叫状态");
        ccTitle.setTextColor(C_INK_3);
        ccTitle.setTextSize(12f);
        ccTitle.setTypeface(Typeface.DEFAULT_BOLD);
        ccHead.addView(ccTitle, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        if (!orderCalls.isEmpty()) {
            TextView ccCount = new TextView(this);
            ccCount.setText((view.orderActive ? "本单 " : "已呼 ") + orderCalls.size() + " 次");
            ccCount.setTextColor(C_GOLD_HI);
            ccCount.setTextSize(12f);
            ccCount.setTypeface(Typeface.DEFAULT_BOLD);
            ccCount.setPadding(dp(7), dp(2), dp(7), dp(2));
            ccCount.setBackground(roundRect(C_BG_CARD_HI, dp(99), dp(1), C_LINE));
            ccHead.addView(ccCount);
        }
        callCard.addView(ccHead, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView ccBody = new TextView(this);
        if (latestCall != null) {
            ccBody.setText("● " + latestCall.statusLabel() + "\n" + PanelLogic.formatStoreTime(latestCall.createdAtMs, false) + " 已推送康美弹窗");
            ccBody.setTextColor(latestCall.isPending() ? C_GOLD_HI : C_INK_2);
        } else {
            ccBody.setText("点击上方按钮，0.5 秒内弹窗并响铃通知康美与前台。");
            ccBody.setTextColor(C_INK_3);
        }
        ccBody.setTextSize(12.5f);
        ccBody.setLineSpacing(dp(3), 1f);
        LinearLayout.LayoutParams cbLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cbLp.topMargin = dp(6);
        callCard.addView(ccBody, cbLp);

        if (latestCall != null) {
            if (latestCall.isPending()) {
                Button btnCancelCall = makeButton("取消呼叫", false, 12.5f);
                btnCancelCall.setEnabled(!actionBusy);
                btnCancelCall.setOnClickListener(new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        executeCancelCall(latestCall.id);
                    }
                });
                LinearLayout.LayoutParams canLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(36));
                canLp.topMargin = dp(8);
                callCard.addView(btnCancelCall, canLp);
            } else {
                TextView donePill = new TextView(this);
                donePill.setText("完成");
                donePill.setTextColor(C_OK);
                donePill.setTextSize(13f);
                donePill.setTypeface(Typeface.DEFAULT_BOLD);
                donePill.setGravity(Gravity.CENTER);
                donePill.setBackground(roundRect(C_OK_BG, dp(10), dp(1), C_OK));
                LinearLayout.LayoutParams doneLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(36));
                doneLp.topMargin = dp(8);
                callCard.addView(donePill, doneLp);
            }

            if (orderCalls.size() > 1) {
                View sep = new View(this);
                sep.setBackgroundColor(C_LINE);
                LinearLayout.LayoutParams sepLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, dp(1)));
                sepLp.topMargin = dp(8);
                sepLp.bottomMargin = dp(6);
                callCard.addView(sep, sepLp);

                ScrollView histScroll = new ScrollView(this);
                LinearLayout histList = new LinearLayout(this);
                histList.setOrientation(LinearLayout.VERTICAL);
                for (int i = 0; i < orderCalls.size(); i++) {
                    TerminalModels.CallInfo item = orderCalls.get(i);
                    if (item.id == latestCall.id) continue;
                    int seq = orderCalls.size() - i;
                    LinearLayout row = new LinearLayout(this);
                    row.setOrientation(LinearLayout.HORIZONTAL);
                    row.setGravity(Gravity.CENTER_VERTICAL);
                    row.setPadding(0, dp(3), 0, dp(3));

                    TextView meta = new TextView(this);
                    StringBuilder msb = new StringBuilder();
                    msb.append("第").append(seq).append("次 · ").append(PanelLogic.formatStoreTime(item.createdAtMs, false));
                    if (item.ackedByName != null && !item.ackedByName.isEmpty()) {
                        msb.append(" · ").append(item.ackedByName);
                    }
                    meta.setText(msb.toString());
                    meta.setTextColor(C_INK_3);
                    meta.setTextSize(12f);
                    meta.setSingleLine(true);
                    row.addView(meta, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

                    TextView tag = new TextView(this);
                    tag.setText(item.isPending() ? "呼叫中" : "完成");
                    tag.setTextColor(C_OK);
                    tag.setTextSize(12f);
                    tag.setTypeface(Typeface.DEFAULT_BOLD);
                    row.addView(tag);

                    histList.addView(row, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                }
                histScroll.addView(histList);
                LinearLayout.LayoutParams hsLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(110));
                callCard.addView(histScroll, hsLp);
            }
        }
        rail.addView(callCard, ccLp);
        return rail;
    }

    private void updateLiveClockViews() {
        ClockMonitorService svc = ClockMonitorService.getInstance();
        long serverNow = svc != null ? svc.currentServerNowMs() : System.currentTimeMillis();
        if (tvServerClock != null) {
            tvServerClock.setText(PanelLogic.formatStoreTime(serverNow, true));
        }
        if (livePairCountdownView != null && latestSnapshot != null && latestSnapshot.deviceState != null && latestSnapshot.deviceState.isPending()) {
            int minsLeft = PanelLogic.pairCodeMinutesLeft(latestSnapshot.deviceState.expiresAtMs, serverNow);
            livePairCountdownView.setText("绑好后自动进入 · 约 " + minsLeft + " 分钟后自动换新码 · " + config.getServerOrigin());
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

    // ───────────────────────── 交互确认弹窗（加钟 / 下钟） ─────────────────────────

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
        ClockMonitorService.setUiUndoActive(true);
        forceRenderNativeBody();
        mainHandler.postDelayed(undoTickTask, 1000L);
    }

    private void clearUndoState() {
        mainHandler.removeCallbacks(undoTickTask);
        undoKind = "";
        undoSession = null;
        undoExtendOpt = null;
        undoSecondsLeft = 0;
        ClockMonitorService.setUiUndoActive(false);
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

    private void confirmResetPairing() {
        new AlertDialog.Builder(this)
                .setTitle("重新领取 6 位设备码")
                .setMessage("确认清除本机配对凭证并重新生成 6 位设备码？\n清除后需管理员在后台「包房终端」输入新码重新匹配房间。")
                .setPositiveButton("确认重新领码", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int w) {
                        ClockMonitorService svc = ClockMonitorService.getInstance();
                        if (svc != null) {
                            svc.resetPairingAndReenroll();
                        } else {
                            config.clearPanelDeviceKey();
                            config.clearLegacyAuth();
                        }
                        clearWebViewPanelCookie();
                        if (PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode) && webView != null) {
                            webView.clearCache(true);
                            String freshUrl = PanelLogic.appendCacheBustParam(config.getCloudWebUrl(), String.valueOf(System.currentTimeMillis()));
                            currentWebUrl = freshUrl;
                            webView.loadUrl(freshUrl);
                            Toast.makeText(MainActivity.this, "已清除本机配对，正在重新领取 6 位设备码…", Toast.LENGTH_SHORT).show();
                        } else {
                            showNotice("已清除本机配对，正在申请新的 6 位设备码…", C_WARN_BG, C_GOLD_HI);
                            forceRenderNativeBody();
                        }
                    }
                })
                .setNegativeButton("取消", null)
                .show();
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
                            String errMsg = res.displayError("未找到该工牌或工号对应的技师");
                            startError = errMsg;
                            if (res.isUncertain()) {
                                showActionFailureDialog("认技师未成功", errMsg + "。请稍后重新刷工牌或点「认技师」。", null, null);
                            }
                        }
                        forceRenderNativeBody();
                    }
                });
            }
        });
    }

    private void showActionFailureDialog(final String title, final String message, final String retryLabel, final Runnable retryAction) {
        if (isFinishing()) return;
        if (activeActionFailureDialog != null && activeActionFailureDialog.isShowing()) {
            try {
                activeActionFailureDialog.dismiss();
            } catch (Throwable ignored) {
            }
        }
        AlertDialog.Builder b = new AlertDialog.Builder(this)
                .setTitle(title)
                .setMessage(message)
                .setCancelable(false)
                .setNegativeButton("我知道了", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int w) {
                        activeActionFailureDialog = null;
                    }
                });
        if (retryLabel != null && !retryLabel.isEmpty() && retryAction != null) {
            b.setPositiveButton(retryLabel, new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface d, int w) {
                    activeActionFailureDialog = null;
                    retryAction.run();
                }
            });
        }
        activeActionFailureDialog = b.show();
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
                            boolean uncertain = res.isUncertain();
                            String errMsg = uncertain
                                    ? "上钟未收到门店系统回包，可能已经开始计时。请先点「立即刷新核对」确认，再决定是否重新上钟。"
                                    : res.displayError("上钟核对失败");
                            startError = errMsg;
                            showActionFailureDialog(
                                    uncertain ? "上钟结果未确认" : "上钟未成功",
                                    errMsg,
                                    uncertain ? "立即刷新核对" : null,
                                    uncertain ? new Runnable() {
                                        @Override
                                        public void run() {
                                            ClockMonitorService svc = ClockMonitorService.getInstance();
                                            if (svc != null) svc.triggerImmediateSync();
                                        }
                                    } : null
                            );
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
            final PendingOpStore.PendingOp existing = pendingStore.load(PendingOpStore.KIND_EXTEND, config.getServerOrigin());
            showActionFailureDialog(
                    "上一笔加钟结果待确认",
                    "上一笔加钟尚未确认是否生效，请先原样重新提交核对（同一编号不会重复记账）。",
                    existing != null ? "原样重新提交核对" : null,
                    existing != null ? new Runnable() {
                        @Override
                        public void run() {
                            retryPendingOp(existing);
                        }
                    } : null
            );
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
                            boolean uncertain = res.isUncertain();
                            String msg = uncertain
                                    ? "下钟未收到门店系统回包，可能已经下钟。请先点「立即刷新核对」；若仍在计时可再次点击下钟。"
                                    : res.displayError("下钟失败");
                            showActionFailureDialog(
                                    uncertain ? "下钟结果未确认" : "下钟未成功",
                                    msg,
                                    uncertain ? "立即刷新核对" : null,
                                    uncertain ? new Runnable() {
                                        @Override
                                        public void run() {
                                            ClockMonitorService svc = ClockMonitorService.getInstance();
                                            if (svc != null) svc.triggerImmediateSync();
                                        }
                                    } : null
                            );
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
            showActionFailureDialog("呼叫未发出", "本机无法保存呼叫编号，这一次没有发起呼叫，请稍后重试。", null, null);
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
                        } else if (res.status == 409 && "CALL_CLOSED".equals(res.errorCode)) {
                            ClockMonitorService svc = ClockMonitorService.getInstance();
                            if (svc != null) svc.triggerImmediateSync();
                            showNotice(res.displayError("康美已响应，无需取消"), C_BG_CARD_HI, C_GOLD_HI);
                        } else {
                            showActionFailureDialog("取消呼叫未成功", res.displayError("取消呼叫失败，请稍后重试。"), null, null);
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
                            ClockMonitorService svc = ClockMonitorService.getInstance();
                            if (res.isOk() && svc != null) {
                                svc.acceptFreshView(TerminalModels.TerminalView.fromJson(res.json));
                            } else if (svc != null) {
                                svc.triggerImmediateSync();
                            }
                            if (onSuccessExtra != null) onSuccessExtra.run();
                            showNotice(callAlreadyOpen ? "已呼叫服务（进行中）" : ("已生效：" + op.summary), C_OK_BG, C_OK);
                        } else if (res.isDefiniteRejection()) {
                            // 401/403/未绑定不清除待确认（后台重新绑定或恢复账号后仍可原样核对）；其余明确业务拒绝则清除
                            if (!res.isUnauthorized() && !res.isAccountOff() && !res.isNotBound() && res.status != 403) {
                                pendingStore.clearIfMatches(op.kind, op.key);
                            }
                            if (res.isUnauthorized() || res.isAccountOff() || res.isNotBound()) {
                                ClockMonitorService svc = ClockMonitorService.getInstance();
                                if (svc != null) svc.triggerImmediateSync();
                            }
                            showActionFailureDialog(
                                    PendingOpStore.KIND_EXTEND.equals(op.kind) ? "加钟未成功" : "呼叫服务未成功",
                                    res.displayError("操作被门店系统拒绝"),
                                    null,
                                    null
                            );
                        } else {
                            // 结果待确认：严格保留本地原编号与原请求，并弹纯弹窗提示
                            showActionFailureDialog(
                                    PendingOpStore.KIND_EXTEND.equals(op.kind) ? "加钟结果未确认" : "呼叫结果未确认",
                                    "「" + op.summary + "」未收到门店系统回包，可能已经生效。已保留在上方「结果待确认」，请点「原样重新提交核对」（同一编号不会重复记账）。",
                                    "原样重新提交核对",
                                    new Runnable() {
                                        @Override
                                        public void run() {
                                            submitPendingOpWithCallback(op, onSuccessExtra);
                                        }
                                    }
                            );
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

    // ───────────────────────── 按需轻量 WebView 容器（云端热页 · 60 秒空闲静默热刷） ─────────────────────────

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void initAndLoadWebView(final String url) {
        destroyWebViewQuietly();
        webLoadFailed = false;
        webLastError = "";
        currentWebUrl = url == null ? "" : url;
        try {
            webView = new WebView(this);
            webView.setBackgroundColor(C_BG_PANEL);
            webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
            WebSettings s = webView.getSettings();
            s.setJavaScriptEnabled(true);
            s.setDomStorageEnabled(true);
            s.setDatabaseEnabled(true);
            s.setAllowFileAccess(false);
            s.setAllowContentAccess(false);
            s.setUseWideViewPort(true);
            s.setLoadWithOverviewMode(true);
            s.setMediaPlaybackRequiresUserGesture(false);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                s.setMixedContentMode(PanelLogic.isHttpsOrigin(config.getServerOrigin())
                        ? WebSettings.MIXED_CONTENT_NEVER_ALLOW
                        : WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
            }
            // 将原生持久化 Cookie 同步注入给云端热页 WebView，确保升级或切模式不掉房号绑定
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
                @SuppressWarnings("deprecation")
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, String targetUrl) {
                    return !PanelLogic.isSameOriginUrl(config.getServerOrigin(), targetUrl);
                }

                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    String targetUrl = (request != null && request.getUrl() != null) ? request.getUrl().toString() : "";
                    return !PanelLogic.isSameOriginUrl(config.getServerOrigin(), targetUrl);
                }

                @Override
                public void onPageStarted(WebView view, String u, Bitmap favicon) {
                    webLoadFailed = false;
                    currentWebUrl = u != null ? u : currentWebUrl;
                    mainHandler.removeCallbacks(webTimeoutTask);
                    mainHandler.removeCallbacks(webWhiteScreenTask);
                    if (PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) {
                        mainHandler.postDelayed(webTimeoutTask, WEB_LOAD_TIMEOUT_MS);
                    }
                }

                @Override
                public void onPageFinished(WebView view, String u) {
                    mainHandler.removeCallbacks(webTimeoutTask);
                    syncCookiesFromWebView();
                    pushConfigToWebView();
                    if (!webLoadFailed && PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) {
                        mainHandler.removeCallbacks(webWhiteScreenTask);
                        mainHandler.postDelayed(webWhiteScreenTask, WEB_WHITE_CHECK_MS);
                    }
                }

                @SuppressWarnings("deprecation")
                @Override
                public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M && PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) {
                        webLoadFailed = true;
                        fallbackFromWebToNative("云端热页加载失败，已暂时切回原生兜底");
                    }
                }

                @Override
                public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                    if (req != null && req.isForMainFrame() && PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) {
                        webLoadFailed = true;
                        fallbackFromWebToNative("云端热页加载失败，已暂时切回原生兜底");
                    }
                }

                @Override
                public void onReceivedHttpError(WebView view, WebResourceRequest req, WebResourceResponse resp) {
                    if (req != null && req.isForMainFrame() && resp != null && resp.getStatusCode() >= 400
                            && PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) {
                        webLoadFailed = true;
                        fallbackFromWebToNative("云端热页返回 HTTP " + resp.getStatusCode() + "，已暂时切回原生兜底");
                    }
                }

                @Override
                public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                    handler.cancel();
                    if (PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) {
                        webLoadFailed = true;
                        fallbackFromWebToNative("安全证书校验未通过，已切回原生兜底");
                    }
                }

                @Override
                public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                    fallbackFromWebToNative("WebView 进程被回收，已暂时切回原生兜底");
                    return true;
                }
            });
            webHost.removeAllViews();
            webHost.addView(webView, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            webView.loadUrl(currentWebUrl);
        } catch (Throwable t) {
            fallbackFromWebToNative("本机 WebView 不可用，已切回原生兜底");
        }
    }

    private void deferWebHotSync(final String label) {
        pendingHotSyncLabel = label;
        mainHandler.removeCallbacks(deferredWebSyncTask);
        mainHandler.postDelayed(deferredWebSyncTask, WEB_DEFERRED_SYNC_MS);
    }

    private void reloadCloudWebNow(final String label) {
        if (isFinishing() || webView == null || !PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) return;
        syncCookiesFromWebView();
        syncCookiesToWebView();
        try {
            webView.clearCache(true);
            String bustUrl = PanelLogic.appendCacheBustParam(
                    config.getCloudWebUrl(),
                    String.valueOf(System.currentTimeMillis())
            );
            currentWebUrl = bustUrl;
            webView.loadUrl(bustUrl);
            Toast.makeText(MainActivity.this, "云端已自动静默同步（" + label + "）", Toast.LENGTH_SHORT).show();
        } catch (Throwable ignored) {
        }
    }

    private void evaluateWebIdleThen(final String label, final Runnable onIdle) {
        if (isFinishing() || webView == null || !PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) return;
        if (activeAdminDialog != null && activeAdminDialog.isShowing()) {
            deferWebHotSync(label);
            return;
        }
        try {
            webView.evaluateJavascript(
                    "(function(){try{return (window.__tangqiPanelBusy&&window.__tangqiPanelBusy())?'BUSY':'IDLE';}catch(e){return 'BUSY';}})()",
                    new ValueCallback<String>() {
                        @Override
                        public void onReceiveValue(String value) {
                            if (isFinishing() || webView == null || !PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) return;
                            String clean = value == null ? "BUSY" : value.replace("\"", "").trim();
                            boolean adminOpen = activeAdminDialog != null && activeAdminDialog.isShowing();
                            if (adminOpen || !"IDLE".equals(clean)) {
                                deferWebHotSync(label);
                            } else {
                                onIdle.run();
                            }
                        }
                    }
            );
        } catch (Throwable ignored) {
            deferWebHotSync(label);
        }
    }

    private void requestWebIdleCheckAndHotSync(final String label) {
        if (isFinishing() || webView == null || !PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) return;
        pendingHotSyncLabel = label;
        evaluateWebIdleThen(label, new Runnable() {
            @Override
            public void run() {
                performWebHotSync(label, true);
            }
        });
    }

    private void performWebHotSync(final String label, final boolean requireIdle) {
        if (isFinishing() || webView == null || !PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) return;
        if (webHotSyncProbing) {
            if (requireIdle) pendingHotSyncLabel = label;
            return;
        }
        pendingHotSyncLabel = "";
        mainHandler.removeCallbacks(deferredWebSyncTask);
        webHotSyncProbing = true;
        // 先探活确认门店系统当前可达再清缓存重载，避免网络瞬时抖动把正在正常使用的热页刷白；
        // 自动热刷探活回来后再次核对页面是否仍空闲，避免探活期间开始 5 秒下钟/加钟倒计时被误刷丢掉。
        actionExecutor.execute(new Runnable() {
            @Override
            public void run() {
                final RoomApiClient.ApiResponse pingRes = apiClient().ping();
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        webHotSyncProbing = false;
                        if (isFinishing() || webView == null || !PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) return;
                        if (!pingRes.isOk()) {
                            if (requireIdle) {
                                deferWebHotSync(label);
                            } else {
                                Toast.makeText(MainActivity.this, "门店系统暂不可达，已保留当前页面", Toast.LENGTH_SHORT).show();
                            }
                            return;
                        }
                        if (requireIdle) {
                            evaluateWebIdleThen(label, new Runnable() {
                                @Override
                                public void run() {
                                    reloadCloudWebNow(label);
                                }
                            });
                        } else {
                            reloadCloudWebNow(label);
                        }
                    }
                });
            }
        });
    }

    private void pushConfigToWebView() {
        if (webView == null || !PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)) return;
        String quoted = JSONObject.quote(config.buildWebConfigSnapshot().toString());
        evalJsSafe("(function(){if(window.__tangqiApplyConfig){window.__tangqiApplyConfig(" + quoted + ");}})();");
    }

    private void syncCookiesToWebView() {
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            String origin = config.getServerOrigin();
            String apiUrl = origin + "/api/room-terminal";
            boolean secure = PanelLogic.isHttpsOrigin(origin);
            String panelKey = config.getPanelDeviceKey();
            if (!panelKey.isEmpty()) {
                cm.setCookie(apiUrl, PanelLogic.buildCookieSetHeader("yuzu_panel_device", panelKey, "/api/room-terminal", secure, 365L * 86400L));
            }
            String sid = config.getSessionToken();
            if (!sid.isEmpty()) {
                cm.setCookie(origin, PanelLogic.buildCookieSetHeader("yuzu_sid", sid, "/", secure, 30L * 86400L));
            }
            String dev = config.getDeviceKey();
            if (!dev.isEmpty()) {
                cm.setCookie(apiUrl, PanelLogic.buildCookieSetHeader("yuzu_room_terminal", dev, "/api/room-terminal", secure, 365L * 86400L));
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                cm.flush();
            }
        } catch (Throwable ignored) {
        }
    }

    private void syncCookiesFromWebView() {
        try {
            CookieManager cm = CookieManager.getInstance();
            String apiUrl = config.getServerOrigin() + "/api/room-terminal";
            String raw = cm.getCookie(apiUrl);
            String webPanelKey = PanelLogic.extractCookieFromHeader(raw, "yuzu_panel_device");
            if (!webPanelKey.isEmpty() && PanelLogic.isValidDeviceKey(webPanelKey) && !webPanelKey.equals(config.getPanelDeviceKey())) {
                config.setPanelDeviceKey(webPanelKey);
                ClockMonitorService svc = ClockMonitorService.getInstance();
                if (svc != null) svc.triggerImmediateSync();
            }
        } catch (Throwable ignored) {
        }
    }

    private void clearWebViewPanelCookie() {
        try {
            CookieManager cm = CookieManager.getInstance();
            String origin = config.getServerOrigin();
            boolean secure = PanelLogic.isHttpsOrigin(origin);
            String apiUrl = origin + "/api/room-terminal";
            cm.setCookie(apiUrl, PanelLogic.buildCookieSetHeader("yuzu_panel_device", "", "/api/room-terminal", secure, 0L));
            cm.setCookie(apiUrl, PanelLogic.buildCookieSetHeader("yuzu_room_terminal", "", "/api/room-terminal", secure, 0L));
            cm.setCookie(origin, PanelLogic.buildCookieSetHeader("yuzu_sid", "", "/", secure, 0L));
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
                webFallbackActive = true;
                activeRenderMode = PanelConfig.MODE_NATIVE;
                ClockMonitorService.setCloudWebForeground(false);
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
        mainHandler.removeCallbacks(deferredWebSyncTask);
        pendingHotSyncLabel = "";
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
                if (activeAdminDialog != null && activeAdminDialog.isShowing()) return;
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
                String permText = updater.canRequestInstall() ? "已开启 ✓（支持云端直接升级外壳，无需厂商重装）" : "未开启（外壳升级需点下方「开启更新权限」一次性授权）";
                String pairSummary = "未配对";
                if (latestSnapshot != null && latestSnapshot.view != null && latestSnapshot.view.bound) {
                    pairSummary = "已免登绑定：" + latestSnapshot.view.roomLabel;
                } else if (latestSnapshot != null && latestSnapshot.deviceState != null && latestSnapshot.deviceState.isPending()) {
                    pairSummary = "待后台输码绑定：" + PanelLogic.formatPairCode(latestSnapshot.deviceState.code);
                } else if (latestSnapshot != null && latestSnapshot.deviceState != null && latestSnapshot.deviceState.isAccountOff()) {
                    pairSummary = "背后终端号账号已停用";
                }
                String cloudVer = svc != null ? svc.getLiveCloudVersion() : config.getLastCloudVersion();
                String engineLabel = PanelConfig.MODE_CLOUD_WEB.equals(activeRenderMode)
                        ? "cloud_web（轻量化云端热页 · 60 秒空闲免点击静默更新）"
                        : (webFallbackActive ? "native（云端热页暂不可用 · 原生自动兜底）" : "native（手动原生模式）");
                info.setText(
                        "外壳版本：包房钟控 v" + PanelConfig.APP_VERSION_NAME + " (code " + PanelConfig.APP_VERSION_CODE + ") · " + getPackageName() + "\n"
                                + "云端热页：" + (cloudVer.isEmpty() ? "等待同步" : ("v" + cloudVer)) + "（热配置：" + (config.getRemoteConfigVersion().isEmpty() ? "默认" : config.getRemoteConfigVersion()) + "）\n"
                                + "当前引擎：" + engineLabel + "\n"
                                + "配对状态：" + pairSummary + "（6 位设备码免登机制）\n"
                                + "设备系统：Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ") · 芯片架构 " + abi + "\n"
                                + "屏幕参数：" + dm.widthPixels + " × " + dm.heightPixels + " px (density=" + dm.density + ") · 内存约 " + usedMb + " MB\n"
                                + "后台守护：" + (svc != null ? "运行中（退回小为灯控/睡眠照常播报4节点语音）" : "启动中") + "\n"
                                + "更新权限：" + permText + "\n"
                                + "外壳静默：" + updater.getSilentUpdateSummary() + "\n"
                                + "外壳更新：" + updater.getStatusText() + "\n"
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

                final AlertDialog dlg = new AlertDialog.Builder(MainActivity.this)
                        .setTitle("包房钟控 v" + PanelConfig.APP_VERSION_NAME + " · 诊断与云端管理")
                        .setView(scroll)
                        .setPositiveButton("保存并同步云端", new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface d, int w) {
                                config.setServerOrigin(etOrigin.getText().toString());
                                config.setVoiceEnabled(cbVoice.isChecked());
                                config.setAutoUpdateEnabled(cbAutoOta.isChecked());
                                webFallbackActive = false;
                                ClockMonitorService s = ClockMonitorService.getInstance();
                                if (s != null) {
                                    s.triggerImmediateSync();
                                    s.triggerCloudBuildCheckNow(false);
                                    s.triggerRemoteConfigNow();
                                }
                                applyEffectiveRenderMode(false);
                            }
                        })
                        .setNeutralButton(updater.hasStagedUpdate() ? ("立即升级外壳 v" + updater.getStagedVersionName()) : "立即同步云端热页", new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface d, int w) {
                                PanelUpdater u = PanelUpdater.get(MainActivity.this);
                                if (u.hasStagedUpdate()) {
                                    if (!u.installNow()) {
                                        awaitingInstallPermForUpgrade = true;
                                        openUnknownAppsPermissionSettings();
                                    }
                                } else {
                                    webFallbackActive = false;
                                    u.checkIfDue(true);
                                    ClockMonitorService s = ClockMonitorService.getInstance();
                                    if (s != null) s.triggerCloudBuildCheckNow(true);
                                    Toast.makeText(MainActivity.this, "已触发云端热页静默同步与版本检查", Toast.LENGTH_SHORT).show();
                                }
                            }
                        })
                        .setNegativeButton("关闭", null)
                        .create();

                dlg.setOnDismissListener(new DialogInterface.OnDismissListener() {
                    @Override
                    public void onDismiss(DialogInterface dialog) {
                        if (activeAdminDialog == dlg) activeAdminDialog = null;
                    }
                });

                // 精简运维快捷行
                LinearLayout actionRow = new LinearLayout(MainActivity.this);
                actionRow.setOrientation(LinearLayout.HORIZONTAL);
                actionRow.setPadding(0, dp(10), 0, dp(4));
                addDialogMiniBtn(actionRow, "填正式服", new Runnable() {
                    @Override
                    public void run() {
                        etOrigin.setText(PanelConfig.PROD_ORIGIN);
                    }
                });
                addDialogMiniBtn(actionRow, "云端热页", new Runnable() {
                    @Override
                    public void run() {
                        dlg.dismiss();
                        webFallbackActive = false;
                        config.setLocalMode(PanelConfig.MODE_CLOUD_WEB);
                        applyEffectiveRenderMode(false);
                    }
                });
                addDialogMiniBtn(actionRow, "原生兜底", new Runnable() {
                    @Override
                    public void run() {
                        dlg.dismiss();
                        config.setLocalMode(PanelConfig.MODE_NATIVE);
                        applyEffectiveRenderMode(false);
                    }
                });
                addDialogMiniBtn(actionRow, "重新领码", new Runnable() {
                    @Override
                    public void run() {
                        dlg.dismiss();
                        confirmResetPairing();
                    }
                });
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !updater.canRequestInstall()) {
                    addDialogMiniBtn(actionRow, "更新权限", new Runnable() {
                        @Override
                        public void run() {
                            openUnknownAppsPermissionSettings();
                        }
                    });
                }
                box.addView(actionRow);

                activeAdminDialog = dlg;
                dlg.show();
            }
        });
    }

    private void addDialogMiniBtn(LinearLayout row, String label, final Runnable action) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(12.5f);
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
        public void announceStart(String techNo, String itemName, int minutes) {
            ClockMonitorService s = ClockMonitorService.getInstance();
            if (s != null) {
                s.announceStart(techNo == null ? "" : techNo, itemName == null ? "" : itemName, minutes);
            }
        }

        @JavascriptInterface
        public void announceExtend(String extendMode, String techNo, String itemName, int minutes) {
            ClockMonitorService s = ClockMonitorService.getInstance();
            if (s != null) {
                s.announceExtend(extendMode == null ? "single" : extendMode, techNo == null ? "" : techNo, itemName == null ? "" : itemName, minutes);
            }
        }

        @JavascriptInterface
        public void announceFinish(String techNo, String itemName) {
            ClockMonitorService s = ClockMonitorService.getInstance();
            if (s != null) {
                s.announceManualFinish(techNo == null ? "" : techNo, itemName == null ? "" : itemName);
            }
        }

        @JavascriptInterface
        public void syncDeviceCookie() {
            mainHandler.post(new Runnable() {
                @Override
                public void run() {
                    syncCookiesFromWebView();
                }
            });
        }

        @JavascriptInterface
        public void onTerminalMutated() {
            ClockMonitorService s = ClockMonitorService.getInstance();
            if (s != null) {
                s.triggerImmediateSync();
            }
        }

        @JavascriptInterface
        public void setWebUndoOrPending(boolean busy) {
            ClockMonitorService.setUiUndoActive(busy);
        }

        @JavascriptInterface
        public String getPanelConfigJson() {
            return config.buildWebConfigSnapshot().toString();
        }

        /** 与原生引擎共享同一个 PendingOpStore 同步落盘存储，防止切换引擎或升级后丢失待确认记录导致重复挂账 */
        @JavascriptInterface
        public String loadPendingOpJson(String kind) {
            if (!PendingOpStore.KIND_EXTEND.equals(kind) && !PendingOpStore.KIND_CALL.equals(kind)) {
                return "";
            }
            PendingOpStore.PendingOp op = pendingStore.load(kind, config.getServerOrigin());
            if (op == null) return "";
            JSONObject obj = new JSONObject();
            try {
                obj.put("kind", op.kind);
                obj.put("key", op.key);
                obj.put("origin", op.origin);
                obj.put("path", op.path);
                obj.put("bodyJson", op.bodyJson);
                obj.put("summary", op.summary);
                obj.put("createdAtMs", op.createdAtMs);
            } catch (Throwable ignored) {
                return "";
            }
            return obj.toString();
        }

        @JavascriptInterface
        public String savePendingOpJson(String kind, String key, String path, String bodyJson, String summary) {
            if (!PendingOpStore.KIND_EXTEND.equals(kind) && !PendingOpStore.KIND_CALL.equals(kind)) {
                return "";
            }
            if (!PanelLogic.isValidUuid(key) || !PanelLogic.isAllowedPendingOpPath(kind, path) || bodyJson == null) {
                return "";
            }
            String origin = config.getServerOrigin();
            if (PendingOpStore.KIND_EXTEND.equals(kind)) {
                PendingOpStore.PendingOp existing = pendingStore.load(PendingOpStore.KIND_EXTEND, origin);
                if (existing != null) {
                    return "";
                }
            }
            try {
                JSONObject parsedBody = new JSONObject(bodyJson);
                if (!key.equals(parsedBody.optString("clientKey", ""))) {
                    return "";
                }
                PendingOpStore.PendingOp saved = pendingStore.saveAndVerify(
                        kind,
                        key,
                        origin,
                        path,
                        parsedBody,
                        summary == null ? "" : summary
                );
                if (saved == null) return "";
                JSONObject out = new JSONObject();
                out.put("kind", saved.kind);
                out.put("key", saved.key);
                out.put("origin", saved.origin);
                out.put("path", saved.path);
                out.put("bodyJson", saved.bodyJson);
                out.put("summary", saved.summary);
                out.put("createdAtMs", saved.createdAtMs);
                return out.toString();
            } catch (Throwable ignored) {
                return "";
            }
        }

        @JavascriptInterface
        public boolean clearPendingOpIfMatch(String kind, String key) {
            if (!PendingOpStore.KIND_EXTEND.equals(kind) && !PendingOpStore.KIND_CALL.equals(kind)) {
                return false;
            }
            if (!PanelLogic.isValidUuid(key)) {
                return false;
            }
            pendingStore.clearIfMatches(kind, key);
            return true;
        }

        @JavascriptInterface
        public String getOrCreateAdoptClientKey() {
            return config.getOrCreateAdoptClientKey();
        }

        @JavascriptInterface
        public void clearAdoptClientKey() {
            config.clearAdoptClientKey();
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
                obj.put("cloudVersion", config.getLastCloudVersion());
                obj.put("configVersion", config.getRemoteConfigVersion());
                PanelUpdater updater = PanelUpdater.get(MainActivity.this);
                obj.put("isDeviceOwner", updater.isDeviceOwner());
                obj.put("installSource", updater.getInstallSourcePackage());
                obj.put("silentUpdateSummary", updater.getSilentUpdateSummary());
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
