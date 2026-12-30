package com.yuzu.store;

import android.content.Context;
import android.net.wifi.WifiManager;
import android.util.Log;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * 外壳里的硬件（整个进程一份）：本机设备服务（桥）、USB 串口读卡器、机身打印机、外接 USB 打印机（商米 D3 等）、多端口打印中继。
 * MainActivity 打开时 start（可重复调用：已经开着的不再开第二份），设置改了、核对了新地址 restart。各部分互不影响：哪一样起不来只记原因，别的照常。
 * 桥只在门店系统地址核对过实例以后才开（StoreConfig.confirmedOrigin），只给那个源的页面。
 */
final class Hardware {
    private static final String TAG = "YuzuHardware";
    private static Hardware sInstance;

    static final class ActiveRelay {
        final UsbRelayPlanner.Binding binding;
        final PrintRelay relay;

        ActiveRelay(UsbRelayPlanner.Binding binding, PrintRelay relay) {
            this.binding = binding;
            this.relay = relay;
        }
    }

    private final Context context;
    private StoreConfig config;
    private volatile BridgeServer bridge;
    private volatile SerialCardReaders readers;
    private volatile UsbPrinters usbPrinters;
    private final Map<Integer, ActiveRelay> relays = new LinkedHashMap<>();
    private final List<String> relayWarnings = new ArrayList<>();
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

    UsbPrinters usbPrinters() {
        return usbPrinters;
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
        if (usbPrinters == null) {
            usbPrinters = new UsbPrinters(context, () -> {
                synchronized (Hardware.this) {
                    if (config != null && config.relayEnabled()) syncRelays();
                }
            });
            usbPrinters.start();
        }
        startBridge();
        syncRelays();
    }

    /** 设置改了：桥、中继按新设置重开（读卡器的设备键、波特率改了也重开；外接 USB 打印机重新扫描） */
    synchronized void restart(StoreConfig cfg) {
        stopBridge();
        stopRelays();
        if (readers != null) {
            readers.stop();
            readers = null;
        }
        if (usbPrinters != null) {
            usbPrinters.rescan(false);
        }
        start(cfg);
    }

    void usbAttached() {
        SerialCardReaders r = readers;
        if (r != null) r.rescan();
        UsbPrinters up = usbPrinters;
        if (up != null) up.rescan(false);
    }

    private void startBridge() {
        if (bridge != null) return;
        String origin = config.confirmedOrigin();
        if (origin.isEmpty()) {
            bridgeError = "还没核对门店系统地址";
            return;
        }
        BridgeServer b = new BridgeServer(config.bridgePort(), origin, config.terminalName(), BuildConfig.VERSION_NAME, () -> {
            SerialCardReaders r = readers;
            return r == null ? Collections.<BridgeServer.Device>emptyList() : r.bridgeDevices();
        });
        try {
            b.start();
            bridge = b;
            bridgeError = "";
        } catch (Throwable e) {
            b.stop();
            bridgeError = "端口 " + config.bridgePort() + " 开不了：" + e.getMessage();
            Log.w(TAG, "bridge", e);
        }
    }

    private void stopBridge() {
        if (bridge != null) bridge.stop();
        bridge = null;
    }

    private PrintRelay.Printer printerFor(UsbRelayPlanner.Binding b) {
        if (UsbRelayPlanner.KIND_INNER.equals(b.kind)) return printer;
        UsbPrinters up = usbPrinters;
        if (up == null) {
            return new PrintRelay.Printer() {
                @Override
                public String state() {
                    return PrintRelay.OFFLINE;
                }

                @Override
                public String printRaw(byte[] data) {
                    return "USB 打印服务尚未初始化";
                }
            };
        }
        if (UsbRelayPlanner.KIND_SELECTOR.equals(b.kind)) return up.selectorPrinter(b.selector);
        return up.slotPrinter(b.slot);
    }

    private static boolean sameBinding(UsbRelayPlanner.Binding a, UsbRelayPlanner.Binding b) {
        return a.port == b.port && a.kind.equals(b.kind) && a.slot == b.slot && a.selector.equals(b.selector);
    }

    /** 按当前机身打印机 + 外接 USB 打印机同步中继监听端口：已开且绑定目标未变的端口保持不动，不打断正在收的单 */
    private void syncRelays() {
        relayWarnings.clear();
        if (config == null || !config.relayEnabled()) {
            stopRelays();
            relayError = "";
            return;
        }
        List<UsbRelayPlanner.PrinterItem> usbItems = usbPrinters == null
                ? Collections.<UsbRelayPlanner.PrinterItem>emptyList()
                : usbPrinters.plannerItems();
        UsbRelayPlanner.PlanResult plan = UsbRelayPlanner.plan(config.relayPort(), config.relayMap(), printer.available(), usbItems);
        relayWarnings.addAll(plan.warnings);

        Map<Integer, UsbRelayPlanner.Binding> wanted = new LinkedHashMap<>();
        for (UsbRelayPlanner.Binding b : plan.bindings) wanted.put(b.port, b);

        // 停掉不再需要或绑定目标已变更的端口
        List<Integer> currentPorts = new ArrayList<>(relays.keySet());
        for (Integer port : currentPorts) {
            ActiveRelay cur = relays.get(port);
            UsbRelayPlanner.Binding next = wanted.get(port);
            if (next == null || !sameBinding(cur.binding, next)) {
                cur.relay.stop();
                relays.remove(port);
            } else {
                // 更新可读描述（如之前写「等待接入」，插上后显示型号）
                relays.put(port, new ActiveRelay(next, cur.relay));
            }
        }

        List<String> errors = new ArrayList<>();
        for (UsbRelayPlanner.Binding b : plan.bindings) {
            if (relays.containsKey(b.port)) continue;
            PrintRelay r = new PrintRelay(printerFor(b), b.port, config.relayAllow(), line -> Log.i(TAG, "[" + b.port + "] " + line));
            try {
                r.start();
                relays.put(b.port, new ActiveRelay(b, r));
            } catch (Throwable e) {
                r.stop();
                errors.add("端口 " + b.port + " 开不了：" + e.getMessage());
            }
        }
        StringBuilder errText = new StringBuilder();
        for (String e : errors) {
            if (errText.length() > 0) errText.append("；");
            errText.append(e);
        }
        relayError = errText.toString();
    }

    private void stopRelays() {
        for (ActiveRelay ar : relays.values()) ar.relay.stop();
        relays.clear();
        relayWarnings.clear();
    }

    /** 机身打印机连上得晚（商米服务异步回调）或 USB 刚插上：定期核对中继端口是否对齐 */
    synchronized void retryRelayIfNeeded() {
        if (config != null && config.relayEnabled()) syncRelays();
    }

    /** 一键生成固定端口映射串（供设置页填入） */
    synchronized String buildCurrentRelayMap(int basePort) {
        List<UsbRelayPlanner.PrinterItem> usbItems = usbPrinters == null
                ? Collections.<UsbRelayPlanner.PrinterItem>emptyList()
                : usbPrinters.plannerItems();
        return UsbRelayPlanner.buildSuggestedMap(basePort, printer.available(), usbItems);
    }

    /** 设置页上看的状态 */
    synchronized String statusText() {
        String ip = localIp();
        StringBuilder sb = new StringBuilder();
        sb.append("本机局域网 IP：").append(ip);
        sb.append("\n设备服务（桥）：");
        if (bridge != null) sb.append("ws://127.0.0.1:").append(bridge.port()).append(" · 连着 ").append(bridge.clientCount()).append(" 个页面");
        else sb.append("没开 · ").append(bridgeError);
        if (bridge != null && !bridge.lastRejected.isEmpty()) sb.append(" · ").append(bridge.lastRejected);
        sb.append("\n读卡器：").append(readers == null ? "没开" : readers.summary());
        if (!lastCard.isEmpty()) sb.append("\n最近一次读卡：").append(lastCard);
        sb.append("\n机身打印机：").append(printer.describe());
        sb.append("\n外接 USB 打印机：").append(usbPrinters == null ? "没开" : usbPrinters.summary());
        sb.append("\n自动出单中继：");
        if (!relays.isEmpty()) {
            for (ActiveRelay ar : relays.values()) {
                sb.append("\n  · ").append(ip).append(':').append(ar.relay.port())
                        .append(" → ").append(ar.binding.description)
                        .append("（打出 ").append(ar.relay.printed).append(" 张、失败 ").append(ar.relay.failed).append(" 张）");
                if (!ar.relay.lastLine.isEmpty()) sb.append("\n    ").append(ar.relay.lastLine);
            }
            if (!relayError.isEmpty()) sb.append("\n  ⚠ ").append(relayError);
        } else if (config != null && config.relayEnabled()) {
            sb.append("没开 · ").append(relayError.isEmpty() ? "正在初始化" : relayError);
        } else {
            sb.append("未开启（勾选下方「开启打印中继」即可让柚子系统下单自动出单）");
        }
        for (String w : relayWarnings) sb.append("\n  提示：").append(w);
        return sb.toString();
    }

    /** 本机局域网 IP（后台登记打印中继时填；优先有线以太网 eth* 再看 wlan*） */
    String localIp() {
        String fallback = null;
        try {
            for (NetworkInterface nif : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!nif.isUp() || nif.isLoopback()) continue;
                String name = nif.getName() == null ? "" : nif.getName().toLowerCase(Locale.ROOT);
                List<InetAddress> addrs = Collections.list(nif.getInetAddresses());
                for (InetAddress a : addrs) {
                    if (a instanceof Inet4Address && !a.isLoopbackAddress()) {
                        if (name.startsWith("eth")) return a.getHostAddress();
                        if (fallback == null) fallback = a.getHostAddress();
                    }
                }
            }
        } catch (Throwable ignored) {
        }
        if (fallback != null) return fallback;
        try {
            WifiManager wm = (WifiManager) context.getSystemService(Context.WIFI_SERVICE);
            int ip = wm == null ? 0 : wm.getConnectionInfo().getIpAddress();
            if (ip != 0) return String.format(Locale.ROOT, "%d.%d.%d.%d", ip & 0xff, (ip >> 8) & 0xff, (ip >> 16) & 0xff, (ip >> 24) & 0xff);
        } catch (Throwable ignored) {
        }
        return "（没联网）";
    }
}
