package com.tangqi.roompanel;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 极轻后台钟控守护与语音播报服务（Foreground Service · ~15MB RAM）：
 * 1. 当小为面板退回原厂灯光/空调桌面或进入睡眠屏保时，本服务持续在后台低功耗运行；
 * 2. 前台每 5 秒、后台每 20 秒静默同步 GET /api/room-terminal：
 *    - 实时同步康美/钟房的派钟、加钟、暂停、提前下钟变动；
 *    - 自动滑动续期 yuzu_sid 会话与终端在线心跳（不因后台静置 12 小时掉登录）；
 * 3. 每秒检查所有上钟中的钟单：
 *    - 距离下钟 5 分钟（可由云端热配置调整）：每张钟同一计划下钟时刻严格只提醒一次；
 *    - 到点下钟：倒计时归零时准时播报一次（即使面板停在小为睡眠屏保也能清晰出声）；
 * 4. 每 60 秒静默巡检云端热配置 /apps/room-panel/config.json，按云端周期（默认 15 分钟）巡检 OTA 在线更新。
 */
public final class ClockMonitorService extends Service {

    private static final String CHANNEL_ID = "tangqi_clock_monitor";
    private static final int NOTIFY_ID = 2001;

    private static final long POLL_FOREGROUND_MS = 5_000L;
    private static final long POLL_BACKGROUND_MS = 20_000L;
    private static final long REMOTE_CFG_INTERVAL_MS = 60_000L;
    private static final long TICK_MS = 1_000L;

    public interface StateListener {
        void onStateUpdated(Snapshot snapshot);
        void onRemoteConfigChanged();
        void onVoiceAnnounced(String summary);
    }

    public static final class Snapshot {
        public final TerminalModels.TerminalView view;
        public final boolean unauthorized;
        public final boolean offline;
        public final String lastError;
        public final long lastSyncSuccessMs;
        public final long serverNowMs;
        public final String lastVoiceLog;

        public Snapshot(
                TerminalModels.TerminalView view,
                boolean unauthorized,
                boolean offline,
                String lastError,
                long lastSyncSuccessMs,
                long serverNowMs,
                String lastVoiceLog) {
            this.view = view;
            this.unauthorized = unauthorized;
            this.offline = offline;
            this.lastError = lastError;
            this.lastSyncSuccessMs = lastSyncSuccessMs;
            this.serverNowMs = serverNowMs;
            this.lastVoiceLog = lastVoiceLog;
        }
    }

    private static volatile ClockMonitorService sInstance;
    private static volatile boolean sUiForeground = false;
    private static volatile StateListener sListener;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService netExecutor = Executors.newSingleThreadExecutor();

    private PanelConfig config;
    private RoomApiClient api;
    private VoicePlayer voicePlayer;
    private PanelUpdater updater;

    private volatile TerminalModels.TerminalView latestView;
    private volatile boolean latestUnauthorized = false;
    private volatile boolean latestOffline = false;
    private volatile String latestError = "";
    private volatile long lastSyncSuccessMs = 0L;
    private volatile String lastVoiceLog = "等待播报";
    private volatile long lastPollAtMs = 0L;
    private volatile long lastRemoteCfgAtMs = 0L;
    private volatile boolean pollInFlight = false;

    private final Runnable secondTicker = new Runnable() {
        @Override
        public void run() {
            onSecondTick();
            mainHandler.postDelayed(this, TICK_MS);
        }
    };

    public static void ensureStarted(Context ctx) {
        if (ctx == null) return;
        try {
            Intent intent = new Intent(ctx.getApplicationContext(), ClockMonitorService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.getApplicationContext().startForegroundService(intent);
            } else {
                ctx.getApplicationContext().startService(intent);
            }
        } catch (Throwable ignored) {
        }
    }

    public static void setUiForeground(boolean foreground) {
        sUiForeground = foreground;
        ClockMonitorService inst = sInstance;
        if (inst != null && foreground) {
            inst.triggerImmediateSync();
        }
    }

    public static void setListener(StateListener listener) {
        sListener = listener;
        ClockMonitorService inst = sInstance;
        if (inst != null && listener != null) {
            inst.dispatchSnapshot();
        }
    }

    public static ClockMonitorService getInstance() {
        return sInstance;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        sInstance = this;
        config = new PanelConfig(this);
        api = new RoomApiClient(config);
        voicePlayer = new VoicePlayer(this, null);
        updater = PanelUpdater.get(this);

        startForegroundSafely(buildNotification("包房钟控已就绪 · 后台语音与康美/钟房同步守护中"));
        mainHandler.post(secondTicker);
        triggerImmediateSync();
        checkRemoteConfigAsync();
        if (updater != null) {
            updater.checkIfDue(false);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        if (sInstance == this) {
            sInstance = null;
        }
        mainHandler.removeCallbacksAndMessages(null);
        netExecutor.shutdownNow();
        if (voicePlayer != null) {
            voicePlayer.release();
        }
        super.onDestroy();
    }

    public RoomApiClient getApiClient() {
        return api;
    }

    public VoicePlayer getVoicePlayer() {
        return voicePlayer;
    }

    public PanelUpdater getUpdater() {
        return updater;
    }

    public long currentServerNowMs() {
        return api != null ? api.currentServerNowMs() : System.currentTimeMillis();
    }

    public Snapshot currentSnapshot() {
        return new Snapshot(
                latestView,
                latestUnauthorized,
                latestOffline,
                latestError,
                lastSyncSuccessMs,
                currentServerNowMs(),
                lastVoiceLog
        );
    }

    public void acceptFreshView(TerminalModels.TerminalView view) {
        if (view == null) return;
        latestView = view;
        latestUnauthorized = false;
        latestOffline = false;
        latestError = "";
        lastSyncSuccessMs = System.currentTimeMillis();
        if (view.bound && !view.roomLabel.isEmpty()) {
            config.setLastRoomLabel(view.roomLabel);
        }
        updateNotificationSummary();
        dispatchSnapshot();
    }

    public void markLoggedOut() {
        latestView = null;
        latestUnauthorized = true;
        latestOffline = false;
        latestError = "";
        dispatchSnapshot();
    }

    public void announceStart(String techNo, String itemName, int minutes) {
        if (voicePlayer != null) {
            voicePlayer.announceStart(techNo, itemName, minutes, config);
            recordVoice("上钟播报 · " + techNo + "号 " + itemName);
        }
    }

    public void announceExtend(String extendMode, String techNo, String itemName, int minutes) {
        if (voicePlayer != null) {
            voicePlayer.announceExtend(extendMode, techNo, itemName, minutes, config);
            recordVoice(("double".equals(extendMode) ? "加双钟播报" : "加单钟播报") + " · +" + minutes + "分");
        }
    }

    public void announceManualFinish(String techNo, String itemName) {
        if (voicePlayer != null) {
            voicePlayer.announceTimeUp(techNo, itemName, config);
            recordVoice("下钟播报 · " + techNo + "号 " + itemName);
        }
    }

    public void triggerImmediateSync() {
        lastPollAtMs = 0L;
        syncTerminalAsync();
    }

    public void triggerRemoteConfigNow() {
        lastRemoteCfgAtMs = 0L;
        checkRemoteConfigAsync();
    }

    private void onSecondTick() {
        long nowWall = System.currentTimeMillis();
        long pollInterval = sUiForeground ? POLL_FOREGROUND_MS : POLL_BACKGROUND_MS;
        if (!PanelConfig.MODE_DEMO.equals(config.getEffectiveMode()) && (nowWall - lastPollAtMs) >= pollInterval) {
            syncTerminalAsync();
        }
        if ((nowWall - lastRemoteCfgAtMs) >= REMOTE_CFG_INTERVAL_MS) {
            checkRemoteConfigAsync();
        }
        evaluateScheduledVoices();
        if (updater != null) {
            updater.checkIfDue(false);
            boolean hasActiveSession = hasServingSession();
            if (!hasActiveSession) {
                updater.maybeInstall(!sUiForeground);
            }
        }
    }

    private boolean hasServingSession() {
        TerminalModels.TerminalView v = latestView;
        if (v == null || v.sessions == null) return false;
        for (TerminalModels.SessionInfo s : v.sessions) {
            if (s.isServing()) return true;
        }
        return false;
    }

    private void evaluateScheduledVoices() {
        TerminalModels.TerminalView v = latestView;
        if (v == null || !v.bound || v.sessions == null || v.sessions.isEmpty()) return;
        if (!config.isVoiceEnabled()) return;

        long serverNow = currentServerNowMs();
        int remindMin = config.getVoiceRemindMinutes();

        List<TerminalModels.SessionInfo> copy = new ArrayList<TerminalModels.SessionInfo>(v.sessions);
        for (TerminalModels.SessionInfo s : copy) {
            PanelLogic.TimerVoiceCue cue = PanelLogic.evaluateTimerCue(
                    s.isServing(),
                    s.isPaused(),
                    s.plannedEndMs,
                    serverNow,
                    remindMin
            );
            if (cue == PanelLogic.TimerVoiceCue.NONE) continue;
            String dedupKey = PanelLogic.voiceDedupKey(cue, s.id, s.plannedEndMs);
            if (!config.markVoiceFiredIfNew(dedupKey)) {
                continue;
            }
            if (cue == PanelLogic.TimerVoiceCue.REMIND_BEFORE_END) {
                if (voicePlayer != null) {
                    voicePlayer.announceRem5(s.techNo, s.itemName, remindMin, config);
                }
                recordVoice("距下钟" + remindMin + "分钟提醒（仅一次）· " + s.techNo + "号");
            } else if (cue == PanelLogic.TimerVoiceCue.TIME_UP) {
                if (voicePlayer != null) {
                    voicePlayer.announceTimeUp(s.techNo, s.itemName, config);
                }
                recordVoice("到点下钟播报 · " + s.techNo + "号 " + s.itemName);
            }
        }
    }

    private void syncTerminalAsync() {
        if (pollInFlight) return;
        if (config.getSessionToken().isEmpty()) {
            latestUnauthorized = true;
            latestOffline = false;
            dispatchSnapshot();
            return;
        }
        pollInFlight = true;
        lastPollAtMs = System.currentTimeMillis();
        netExecutor.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    RoomApiClient.ApiResponse res = api.fetchTerminalView();
                    if (res.isOk()) {
                        TerminalModels.TerminalView view = TerminalModels.TerminalView.fromJson(res.json);
                        latestView = view;
                        latestUnauthorized = false;
                        latestOffline = false;
                        latestError = "";
                        lastSyncSuccessMs = System.currentTimeMillis();
                        if (view.bound && !view.roomLabel.isEmpty()) {
                            config.setLastRoomLabel(view.roomLabel);
                        }
                    } else if (res.isUnauthorized()) {
                        latestUnauthorized = true;
                        latestOffline = false;
                        latestError = res.displayError("终端登录已失效");
                        config.clearSessionOnly();
                    } else {
                        latestOffline = true;
                        latestError = res.displayError("同步门店系统失败");
                    }
                    updateNotificationSummary();
                    dispatchSnapshot();
                } catch (Throwable t) {
                    latestOffline = true;
                    latestError = t.getMessage() != null ? t.getMessage() : "同步异常";
                    dispatchSnapshot();
                } finally {
                    pollInFlight = false;
                }
            }
        });
    }

    private void checkRemoteConfigAsync() {
        lastRemoteCfgAtMs = System.currentTimeMillis();
        netExecutor.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    RoomApiClient.ApiResponse res = api.fetchRemoteConfig();
                    if (res.isOk() && res.json != null) {
                        boolean modeChanged = config.applyRemoteConfig(res.json);
                        if (modeChanged) {
                            mainHandler.post(new Runnable() {
                                @Override
                                public void run() {
                                    StateListener l = sListener;
                                    if (l != null) l.onRemoteConfigChanged();
                                }
                            });
                        } else {
                            dispatchSnapshot();
                        }
                    }
                } catch (Throwable ignored) {
                }
            }
        });
    }

    private void recordVoice(final String summary) {
        lastVoiceLog = PanelLogic.formatStoreTime(currentServerNowMs(), false) + " " + summary;
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                StateListener l = sListener;
                if (l != null) {
                    l.onVoiceAnnounced(summary);
                    l.onStateUpdated(currentSnapshot());
                }
            }
        });
    }

    private void dispatchSnapshot() {
        final Snapshot snap = currentSnapshot();
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                StateListener l = sListener;
                if (l != null) {
                    l.onStateUpdated(snap);
                }
            }
        });
    }

    private void updateNotificationSummary() {
        TerminalModels.TerminalView v = latestView;
        String text;
        if (v != null && v.bound) {
            int serving = 0;
            for (TerminalModels.SessionInfo s : v.sessions) {
                if (s.isServing()) serving++;
            }
            text = v.roomLabel + (serving > 0 ? (" · " + serving + " 张钟计时中（后台语音守护）") : " · 已连云端（康美/钟房实时联动）");
        } else {
            String lastRoom = config.getLastRoomLabel();
            text = (lastRoom.isEmpty() ? "包房钟控" : lastRoom) + " · 后台同步守护中";
        }
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(NOTIFY_ID, buildNotification(text));
            }
        } catch (Throwable ignored) {
        }
    }

    private void startForegroundSafely(Notification notification) {
        try {
            startForeground(NOTIFY_ID, notification);
        } catch (Throwable ignored) {
        }
    }

    private Notification buildNotification(String text) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    NotificationChannel ch = new NotificationChannel(
                            CHANNEL_ID,
                            "包房钟控后台守护",
                            NotificationManager.IMPORTANCE_LOW
                    );
                    ch.setDescription("在小为灯光/睡眠界面后台同步钟单并准时播报到钟语音");
                    ch.setShowBadge(false);
                    nm.createNotificationChannel(ch);
                }
            } catch (Throwable ignored) {
            }
        }
        Intent launch = new Intent(this, MainActivity.class);
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pi = PendingIntent.getActivity(this, 0, launch, piFlags);
        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        return b.setSmallIcon(R.drawable.ic_stat_panel)
                .setContentTitle("包房钟控 · 汤崎")
                .setContentText(text)
                .setContentIntent(pi)
                .setOngoing(true)
                .build();
    }
}
