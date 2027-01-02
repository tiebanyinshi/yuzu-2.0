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
import android.os.SystemClock;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 极轻后台钟控守护与语音播报服务（Foreground Service · ~15MB RAM）：
 * 1. 当小为面板退回原厂灯光/空调桌面或进入睡眠屏保时，本服务持续在后台低功耗运行；
 * 2. 免账号登录 6 位设备码后台配对（v2.1.0+）：
 *    - 未绑定时前台每 4 秒轮询 GET /api/room-terminal/panel-device，自动领/续 6 位设备码，后台绑好后几秒内自动进入；
 *    - 覆盖升级自 v2.0.0 且旧终端号登录未过期时，首次自动调用 POST /api/room-terminal/panel-device/adopt 平滑转为 1 年期设备钥匙；
 *    - 绑定后前台每 5 秒、后台每 20 秒静默同步 GET /api/room-terminal，自动顺延 yuzu_panel_device 钥匙与终端在线心跳；
 * 3. 每秒检查所有上钟中的钟单：
 *    - 距离下钟 5 分钟（可由云端热配置调整）：每张钟同一计划下钟时刻严格只提醒一次；
 *    - 到点下钟：倒计时归零时准时播报一次（即使面板停在小为睡眠屏保也能清晰出声）；
 * 4. 每 60 秒静默巡检 /api/ping 云端版本与 /apps/room-panel/config.json 热配置，驱动云端热页在空闲时自动免点击静默热刷新；
 *    同时按云端周期（默认 15 分钟）巡检外壳 OTA 在线更新。
 */
public final class ClockMonitorService extends Service {

    private static final String CHANNEL_ID = "tangqi_clock_monitor";
    private static final int NOTIFY_ID = 2001;

    private static final long REMOTE_CFG_INTERVAL_MS = 60_000L;
    private static final long CLOUD_PING_INTERVAL_MS = 60_000L;
    private static final long TICK_MS = 1_000L;

    public interface StateListener {
        void onStateUpdated(Snapshot snapshot);
        void onRemoteConfigChanged();
        void onRemoteConfigDataUpdated();
        void onCloudBuildUpdated(String label, boolean changed, boolean manual);
        void onCloudHeartbeatOk(String label);
        void onVoiceAnnounced(String summary);
    }

    public static final class Snapshot {
        public final TerminalModels.TerminalView view;
        public final TerminalModels.PanelDeviceState deviceState;
        public final boolean offline;
        public final String lastError;
        public final long lastSyncSuccessMs;
        public final long serverNowMs;
        public final String lastVoiceLog;

        public Snapshot(
                TerminalModels.TerminalView view,
                TerminalModels.PanelDeviceState deviceState,
                boolean offline,
                String lastError,
                long lastSyncSuccessMs,
                long serverNowMs,
                String lastVoiceLog) {
            this.view = view;
            this.deviceState = deviceState;
            this.offline = offline;
            this.lastError = lastError;
            this.lastSyncSuccessMs = lastSyncSuccessMs;
            this.serverNowMs = serverNowMs;
            this.lastVoiceLog = lastVoiceLog;
        }
    }

    private static volatile ClockMonitorService sInstance;
    private static volatile boolean sUiForeground = false;
    private static volatile boolean sCloudWebForeground = false;
    private static volatile boolean sUiUndoActive = false;
    private static volatile long sLastUserInteractionElapsedMs = 0L;
    private static volatile StateListener sListener;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService netExecutor = Executors.newSingleThreadExecutor();

    private PanelConfig config;
    private PendingOpStore pendingOpStore;
    private RoomApiClient api;
    private VoicePlayer voicePlayer;
    private PanelUpdater updater;

    private volatile TerminalModels.TerminalView latestView;
    private volatile TerminalModels.PanelDeviceState latestDeviceState;
    private volatile boolean latestOffline = false;
    private volatile long offlineSinceElapsedMs = 0L;
    private volatile String latestError = "";
    private volatile long lastSyncSuccessMs = 0L;
    private volatile String lastVoiceLog = "等待播报";
    private volatile long lastPollAtMs = 0L;
    private volatile long lastRemoteCfgAtMs = 0L;
    private volatile long lastCloudPingAtMs = 0L;
    private volatile String liveCloudVersion = "";
    private volatile String pendingCloudSyncLabel = "";
    private volatile boolean pendingRemoteConfigChanged = false;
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
        if (foreground) {
            noteUserInteraction();
        }
        ClockMonitorService inst = sInstance;
        if (inst != null && foreground) {
            inst.triggerImmediateSync();
        }
    }

    public static void setCloudWebForeground(boolean active) {
        sCloudWebForeground = active;
    }

    public static boolean isUiForeground() {
        return sUiForeground;
    }

    public static void setUiUndoActive(boolean active) {
        sUiUndoActive = active;
    }

    public static void noteUserInteraction() {
        sLastUserInteractionElapsedMs = SystemClock.elapsedRealtime();
    }

    public static long getForegroundIdleMs() {
        long last = sLastUserInteractionElapsedMs;
        if (last <= 0L) return 0L;
        return Math.max(0L, SystemClock.elapsedRealtime() - last);
    }

    public static void setListener(StateListener listener) {
        sListener = listener;
        ClockMonitorService inst = sInstance;
        if (inst != null && listener != null) {
            inst.dispatchSnapshot();
            inst.flushPendingUiNotifications();
        }
    }

    private void flushPendingUiNotifications() {
        final boolean cfgChanged = pendingRemoteConfigChanged;
        final String syncLabel = pendingCloudSyncLabel;
        pendingRemoteConfigChanged = false;
        pendingCloudSyncLabel = "";
        if (!cfgChanged && (syncLabel == null || syncLabel.isEmpty())) return;
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                StateListener l = sListener;
                if (l == null) {
                    if (cfgChanged) pendingRemoteConfigChanged = true;
                    if (syncLabel != null && !syncLabel.isEmpty()) pendingCloudSyncLabel = syncLabel;
                    return;
                }
                if (cfgChanged) {
                    l.onRemoteConfigChanged();
                } else if (syncLabel != null && !syncLabel.isEmpty()) {
                    l.onCloudBuildUpdated(syncLabel, true, false);
                }
            }
        });
    }

    public static ClockMonitorService getInstance() {
        return sInstance;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        sInstance = this;
        config = new PanelConfig(this);
        pendingOpStore = new PendingOpStore(this);
        api = new RoomApiClient(config);
        voicePlayer = new VoicePlayer(this, null);
        updater = PanelUpdater.get(this);

        startForegroundSafely(buildNotification("包房钟控已就绪 · 后台语音与康美/钟房同步守护中"));
        mainHandler.post(secondTicker);
        triggerImmediateSync();
        checkRemoteConfigAsync();
        checkCloudBuildAsync(false);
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
                latestDeviceState,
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
        clearOfflineState();
        lastSyncSuccessMs = System.currentTimeMillis();
        if (view.bound && !view.roomLabel.isEmpty()) {
            config.setLastRoomLabel(view.roomLabel);
        }
        updateNotificationSummary();
        dispatchSnapshot();
    }

    private void markOfflineState(String error) {
        latestOffline = true;
        if (offlineSinceElapsedMs <= 0L) {
            offlineSinceElapsedMs = SystemClock.elapsedRealtime();
        }
        latestError = error == null ? "" : error;
    }

    private void clearOfflineState() {
        latestOffline = false;
        offlineSinceElapsedMs = 0L;
        latestError = "";
    }

    public boolean isSustainedOffline() {
        return PanelLogic.shouldShowBoundOfflineNotice(latestOffline, offlineSinceElapsedMs, SystemClock.elapsedRealtime());
    }

    /** 管理员在诊断弹窗手动要求重新领 6 位设备码（清除本地配对凭证并立刻领新码） */
    public void resetPairingAndReenroll() {
        config.clearPanelDeviceKey();
        config.clearLegacyAuth();
        config.clearAdoptClientKey();
        config.setLastRoomLabel("");
        latestView = null;
        latestDeviceState = null;
        clearOfflineState();
        updateNotificationSummary();
        dispatchSnapshot();
        triggerImmediateSync();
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

    public void triggerCloudBuildCheckNow(boolean manual) {
        lastCloudPingAtMs = 0L;
        checkCloudBuildAsync(manual);
        if (manual) {
            triggerRemoteConfigNow();
        }
    }

    public String getLiveCloudVersion() {
        if (liveCloudVersion != null && !liveCloudVersion.isEmpty()) {
            return liveCloudVersion;
        }
        return config != null ? config.getLastCloudVersion() : "";
    }

    private void onSecondTick() {
        long nowWall = System.currentTimeMillis();
        boolean bound = latestView != null && latestView.bound;
        boolean hasPanelKey = config != null && !config.getPanelDeviceKey().isEmpty();
        long pollInterval = PanelLogic.effectivePollIntervalMs(sUiForeground, sCloudWebForeground, hasPanelKey, bound);
        if ((nowWall - lastPollAtMs) >= pollInterval) {
            syncTerminalAsync();
        }
        if ((nowWall - lastRemoteCfgAtMs) >= REMOTE_CFG_INTERVAL_MS) {
            checkRemoteConfigAsync();
        }
        if ((nowWall - lastCloudPingAtMs) >= CLOUD_PING_INTERVAL_MS) {
            checkCloudBuildAsync(false);
        }
        evaluateScheduledVoices();
        if (updater != null) {
            updater.checkIfDue(false);
            if (!hasServingSession() && !sUiUndoActive && !hasPendingCriticalOp()) {
                updater.maybeInstall(!sUiForeground, getForegroundIdleMs());
            }
        }
    }

    private boolean hasPendingCriticalOp() {
        if (pendingOpStore == null || config == null) return false;
        String origin = config.getServerOrigin();
        return pendingOpStore.load(PendingOpStore.KIND_EXTEND, origin) != null
                || pendingOpStore.load(PendingOpStore.KIND_CALL, origin) != null;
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
        pollInFlight = true;
        lastPollAtMs = System.currentTimeMillis();
        netExecutor.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    boolean hasPanelKey = !config.getPanelDeviceKey().isEmpty();
                    boolean wasBound = latestView != null && latestView.bound;
                    if (!hasPanelKey && sUiForeground && sCloudWebForeground) {
                        // 前台云端热页正在自主处理首次 6 位设备码领码，等待其通过 TangqiNative.syncDeviceCookie() 同步钥匙，避免双端并发重复领码
                        return;
                    }
                    if (hasPanelKey && (wasBound || latestDeviceState == null || latestDeviceState.isBound())) {
                        RoomApiClient.ApiResponse res = api.fetchTerminalView();
                        if (res.isOk()) {
                            TerminalModels.TerminalView view = TerminalModels.TerminalView.fromJson(res.json);
                            if (view.bound) {
                                latestView = view;
                                latestDeviceState = new TerminalModels.PanelDeviceState("bound", "panel", "", -1L, view.serverTimeMs, 0, view.roomLabel, "");
                                clearOfflineState();
                                lastSyncSuccessMs = System.currentTimeMillis();
                                if (!view.roomLabel.isEmpty()) {
                                    config.setLastRoomLabel(view.roomLabel);
                                }
                                updateNotificationSummary();
                                dispatchSnapshot();
                                return;
                            }
                            latestView = null;
                            syncPairingStateLocked();
                        } else if (res.isNotBound() || res.isUnauthorized() || res.isAccountOff()) {
                            latestView = null;
                            syncPairingStateLocked();
                        } else {
                            markOfflineState(res.displayError("同步门店系统失败"));
                        }
                    } else {
                        syncPairingStateLocked();
                    }
                    updateNotificationSummary();
                    dispatchSnapshot();
                } catch (Throwable t) {
                    markOfflineState(t.getMessage() != null ? t.getMessage() : "同步异常");
                    dispatchSnapshot();
                } finally {
                    pollInFlight = false;
                }
            }
        });
    }

    /** 免登 6 位设备码配对状态机（运行在 netExecutor 线程内） */
    private void syncPairingStateLocked() {
        RoomApiClient.ApiResponse stRes = api.fetchPanelDeviceState();
        if (!stRes.isOk()) {
            markOfflineState(stRes.displayError("连接门店系统获取 6 位设备码失败"));
            return;
        }
        TerminalModels.PanelDeviceState st = TerminalModels.PanelDeviceState.fromJson(stRes.json);

        // v2.0.0 升级平滑迁移：旧终端号登录尚有效且已绑房时，携带持久化 clientKey 自动转为 1 年期设备钥匙；
        // 结果待确认（断网/超时/5xx/丢失 Set-Cookie）时绝不清空旧凭证也不转去领新号，下一轮用同一 clientKey 原样重提即可恢复
        if (st.isLegacy()) {
            String adoptKey = config.getOrCreateAdoptClientKey();
            if (adoptKey.isEmpty()) {
                markOfflineState("无法写入本机迁移编号，已保留原绑定状态，请检查存储后重试");
                return;
            }
            RoomApiClient.ApiResponse adoptRes = api.adoptPanelDevice(adoptKey);
            TerminalModels.PanelDeviceState adopted = adoptRes.json != null
                    ? TerminalModels.PanelDeviceState.fromJson(adoptRes.json)
                    : null;
            String adoptedState = adopted != null ? adopted.state : "";
            boolean savedNewKey = !config.getPanelDeviceKey().isEmpty();
            PanelLogic.AdoptOutcome outcome = PanelLogic.classifyAdoptResult(
                    adoptRes.status, adoptRes.networkError, adoptRes.errorCode, savedNewKey, adoptedState);
            if (outcome == PanelLogic.AdoptOutcome.CONFIRMED && adopted != null) {
                config.clearLegacyAuth();
                config.clearAdoptClientKey();
                st = adopted;
            } else if (outcome == PanelLogic.AdoptOutcome.RETRY_KEEP_LEGACY) {
                markOfflineState(adoptRes.displayError("正在平滑升级免账号设备凭证，网络异常将保留原绑定并自动重试"));
                return;
            } else {
                // 明确 4xx 业务拒绝（旧登录失效或房间已被后台换绑其他面板）：清理旧凭证后转入 6 位设备码配对
                config.clearLegacyAuth();
                config.clearAdoptClientKey();
                RoomApiClient.ApiResponse enrollRes = api.enrollPanelDevice();
                if (!enrollRes.isOk()) {
                    markOfflineState(enrollRes.displayError("领取 6 位设备码失败"));
                    return;
                }
                st = TerminalModels.PanelDeviceState.fromJson(enrollRes.json);
            }
        }

        long serverNow = st.serverTimeMs > 0L ? st.serverTimeMs : currentServerNowMs();
        if (PanelLogic.shouldEnrollPairCode(st.state, st.expiresAtMs, serverNow)) {
            RoomApiClient.ApiResponse enrollRes = api.enrollPanelDevice();
            if (!enrollRes.isOk()) {
                markOfflineState(enrollRes.displayError("领取 6 位设备码失败"));
                return;
            }
            st = TerminalModels.PanelDeviceState.fromJson(enrollRes.json);
        }

        latestDeviceState = st;
        if (st.isBound()) {
            RoomApiClient.ApiResponse viewRes = api.fetchTerminalView();
            if (viewRes.isOk()) {
                TerminalModels.TerminalView view = TerminalModels.TerminalView.fromJson(viewRes.json);
                latestView = view;
                clearOfflineState();
                lastSyncSuccessMs = System.currentTimeMillis();
                if (view.bound && !view.roomLabel.isEmpty()) {
                    config.setLastRoomLabel(view.roomLabel);
                }
            } else {
                markOfflineState(viewRes.displayError("已绑定房间，正在同步本房钟单…"));
            }
            return;
        }

        latestView = null;
        clearOfflineState();
        lastSyncSuccessMs = System.currentTimeMillis();
    }

    private void checkRemoteConfigAsync() {
        lastRemoteCfgAtMs = System.currentTimeMillis();
        netExecutor.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    RoomApiClient.ApiResponse res = api.fetchRemoteConfig();
                    if (res.isOk() && res.json != null) {
                        final PanelConfig.RemoteConfigApplyResult applied = config.applyRemoteConfig(res.json);
                        if (applied.modeOrUrlChanged) {
                            mainHandler.post(new Runnable() {
                                @Override
                                public void run() {
                                    StateListener l = sListener;
                                    if (l != null) {
                                        l.onRemoteConfigChanged();
                                    } else {
                                        pendingRemoteConfigChanged = true;
                                    }
                                }
                            });
                        } else if (applied.revisionChanged) {
                            final String revLabel = "热配置 " + applied.configVersion;
                            mainHandler.post(new Runnable() {
                                @Override
                                public void run() {
                                    StateListener l = sListener;
                                    if (l != null) {
                                        l.onRemoteConfigDataUpdated();
                                        l.onCloudBuildUpdated(revLabel, true, false);
                                    } else {
                                        pendingCloudSyncLabel = revLabel;
                                    }
                                }
                            });
                        } else {
                            mainHandler.post(new Runnable() {
                                @Override
                                public void run() {
                                    StateListener l = sListener;
                                    if (l != null) l.onRemoteConfigDataUpdated();
                                }
                            });
                            dispatchSnapshot();
                        }
                    }
                } catch (Throwable ignored) {
                }
            }
        });
    }

    private void checkCloudBuildAsync(final boolean manual) {
        lastCloudPingAtMs = System.currentTimeMillis();
        netExecutor.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    RoomApiClient.ApiResponse res = api.ping();
                    if (!res.isOk() || res.json == null) return;
                    final String ver = res.json.optString("version", "").trim();
                    final String commit = res.json.optString("commit", "").trim();
                    final String client = res.json.optString("client", "").trim();
                    if (ver.isEmpty() && commit.isEmpty() && client.isEmpty()) return;

                    final boolean changed = PanelLogic.hasCloudBuildChanged(
                            config.getLastCloudVersion(),
                            config.getLastCloudCommit(),
                            config.getLastCloudClient(),
                            ver,
                            commit,
                            client
                    );
                    liveCloudVersion = ver;
                    config.saveCloudBuild(ver, commit, client);
                    final String label = !ver.isEmpty() ? ("v" + ver) : commit;
                    if (changed || manual) {
                        mainHandler.post(new Runnable() {
                            @Override
                            public void run() {
                                StateListener l = sListener;
                                if (l != null) {
                                    l.onCloudBuildUpdated(label, changed, manual);
                                } else if (changed) {
                                    pendingCloudSyncLabel = label;
                                }
                            }
                        });
                    } else {
                        mainHandler.post(new Runnable() {
                            @Override
                            public void run() {
                                StateListener l = sListener;
                                if (l != null) {
                                    l.onCloudHeartbeatOk(label);
                                }
                            }
                        });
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
