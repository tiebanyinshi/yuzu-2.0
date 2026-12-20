package com.yuzu.store;

import android.content.Context;
import android.net.wifi.WifiManager;
import android.util.Log;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

/**
 * 外壳里的硬件（整个进程一份）：本机设备服务（桥）、USB 串口读卡器、机身打印机、打印中继。
 * MainActivity 打开时 start，设置改了 restart。各部分互不影响：哪一样起不来只记原因，别的照常。
 */
final class Hardware {
    private static final String TAG = "YuzuHardware";
    private static Hardware sInstance;

    private final Context context;
    private StoreConfig config;
    private volatile BridgeServer bridge;
    private volatile SerialCardReaders readers;
    private volatile PrintRelay relay;
    private final InnerPrinter printer = InnerPrinter.get();
    private volatile String bridgeError = "";
    private volatile String relayError = "";
    private volatile String lastCard = "";

    private Hardware(Context context) {
        this.context = context.getApplicationContext();
    }

    static synchronized Hardware get(Context context) {
        if (sInstance == null) sInstance = new Hardware(context);
        return sInstance;
    }

    InnerPrinter printer() {
        return printer;
    }

    synchronized void start(StoreConfig cfg) {
        config = cfg;
        printer.bind(context);
        if (readers == null) {
            readers = new SerialCardReaders(context, cfg, new SerialCardReaders.Listener() {
                @Override
                public void onCard(String key, String cardNo) {
                    lastCard = key + "：" + cardNo;
                    BridgeServer b = bridge;
                    if (b != null) b.sendCard(key, cardNo);
                }

                @Override
                public void onStatus(String key, boolean online, String detail) {
                    BridgeServer b = bridge;
                    if (b != null) b.sendStatus(key, online ? "online" : "offline", online ? null : "DEVICE_OFFLINE");
                }
            });
            readers.start();
        }
        startBridge();
        startRelay();
    }

    /** 设置改了：桥、中继按新设置重开（读卡器的设备键、波特率改了也重开） */
    synchronized void restart(StoreConfig cfg) {
        stopBridge();
        stopRelay();
        if (readers != null) {
            readers.stop();
            readers = null;
        }
        start(cfg);
    }

    void usbAttached() {
        SerialCardReaders r = readers;
        if (r != null) r.rescan();
    }

    private void startBridge() {
        String origin = config.serverOrigin();
        if (origin.isEmpty()) {
            bridgeError = "还没设门店系统地址";
            return;
        }
        try {
            bridge = new BridgeServer(config.bridgePort(), origin, config.terminalName(), BuildConfig.VERSION_NAME, () -> {
                SerialCardReaders r = readers;
                return r == null ? Collections.<BridgeServer.Device>emptyList() : r.bridgeDevices();
            });
            bridge.start();
            bridgeError = "";
        } catch (Throwable e) {
            bridge = null;
            bridgeError = "端口 " + config.bridgePort() + " 开不了：" + e.getMessage();
            Log.w(TAG, "bridge", e);
        }
    }

    private void stopBridge() {
        if (bridge != null) bridge.stop();
        bridge = null;
    }

    private void startRelay() {
        if (!config.relayEnabled()) {
            relayError = "";
            return;
        }
        if (!printer.available()) {
            relayError = "没有机身打印机（" + printer.lastError() + "）";
            return;
        }
        try {
            relay = new PrintRelay(printer, config.relayPort(), config.relayAllow(), line -> Log.i(TAG, line));
            relay.start();
            relayError = "";
        } catch (Throwable e) {
            relay = null;
            relayError = "端口 " + config.relayPort() + " 开不了：" + e.getMessage();
        }
    }

    private void stopRelay() {
        if (relay != null) relay.stop();
        relay = null;
    }

    /** 机身打印机连上得晚（商米服务异步回调）：设置页、打开后 5 秒再试一次中继 */
    synchronized void retryRelayIfNeeded() {
        if (config != null && config.relayEnabled() && relay == null) startRelay();
    }

    /** 设置页上看的状态 */
    synchronized String statusText() {
        StringBuilder sb = new StringBuilder();
        sb.append("设备服务（桥）：");
        if (bridge != null) sb.append("ws://127.0.0.1:").append(bridge.port()).append(" · 连着 ").append(bridge.clientCount()).append(" 个页面");
        else sb.append("没开 · ").append(bridgeError);
        if (bridge != null && !bridge.lastRejected.isEmpty()) sb.append(" · ").append(bridge.lastRejected);
        sb.append("\n读卡器：").append(readers == null ? "没开" : readers.summary());
        if (!lastCard.isEmpty()) sb.append("\n最近一次读卡：").append(lastCard);
        sb.append("\n机身打印机：").append(printer.describe());
        sb.append("\n打印中继：");
        if (relay != null) {
            sb.append(localIp()).append(':').append(relay.port()).append(" · 打出 ").append(relay.printed).append(" 张、没打出 ").append(relay.failed).append(" 张");
            if (!relay.lastLine.isEmpty()) sb.append("\n  ").append(relay.lastLine);
        } else if (config != null && config.relayEnabled()) sb.append("没开 · ").append(relayError);
        else sb.append("没开（要服务器直连打到机身打印机时打开）");
        return sb.toString();
    }

    /** 本机局域网 IP（后台登记打印中继时填） */
    String localIp() {
        try {
            for (NetworkInterface nif : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!nif.isUp() || nif.isLoopback()) continue;
                List<InetAddress> addrs = Collections.list(nif.getInetAddresses());
                for (InetAddress a : addrs) {
                    if (a instanceof Inet4Address && !a.isLoopbackAddress()) return a.getHostAddress();
                }
            }
        } catch (Throwable ignored) {
        }
        try {
            WifiManager wm = (WifiManager) context.getSystemService(Context.WIFI_SERVICE);
            int ip = wm == null ? 0 : wm.getConnectionInfo().getIpAddress();
            if (ip != 0) return String.format(Locale.ROOT, "%d.%d.%d.%d", ip & 0xff, (ip >> 8) & 0xff, (ip >> 16) & 0xff, (ip >> 24) & 0xff);
        } catch (Throwable ignored) {
        }
        return "（没联网）";
    }
}
