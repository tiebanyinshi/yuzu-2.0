package com.yuzu.store;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.SystemClock;
import android.text.TextUtils;
import android.util.Log;

import com.hoho.android.usbserial.driver.UsbSerialDriver;
import com.hoho.android.usbserial.driver.UsbSerialPort;
import com.hoho.android.usbserial.driver.UsbSerialProber;
import com.hoho.android.usbserial.util.SerialInputOutputManager;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * USB 串口读卡器（RC300 串口模式等，经 CH34x / CP210x / FTDI / PL2303 / CDC 芯片）：插上就开，读到卡号经桥发给页面。
 * 第一台的设备键是设置里的「读卡器设备键」（默认 rc300，与后台登记的设备键对上），第二台起加 -2、-3。
 * 拔掉、出错记离线，2 秒后重新找。没有读卡器、没给 USB 权限时别的功能照常。
 */
final class SerialCardReaders {
    private static final String TAG = "YuzuSerialReaders";
    private static final String ACTION_PERMISSION = "com.yuzu.store.USB_PERMISSION";

    interface Listener {
        void onCard(String key, String cardNo);

        void onStatus(String key, boolean online, String detail);
    }

    private final class Reader {
        final String key;
        final UsbDevice device;
        UsbSerialPort port;
        UsbDeviceConnection connection;
        SerialInputOutputManager io;
        CardFrameParser parser;
        String detail = "";
        boolean online = false;

        Reader(String key, UsbDevice device) {
            this.key = key;
            this.device = device;
        }
    }

    private final Context context;
    private final StoreConfig config;
    private final Listener listener;
    private final UsbManager usb;
    private final HandlerThread thread = new HandlerThread("yuzu-serial");
    private final Handler handler;
    private final Map<String, Reader> readers = new LinkedHashMap<>();
    private final Set<String> askedPermission = new HashSet<>();
    private boolean registered = false;
    private volatile String summary = "没插串口读卡器";

    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context c, Intent intent) {
            String action = intent == null ? null : intent.getAction();
            if (UsbManager.ACTION_USB_DEVICE_DETACHED.equals(action)) {
                UsbDevice d = intent.getParcelableExtra(UsbManager.EXTRA_DEVICE);
                handler.post(() -> detached(d));
            } else if (UsbManager.ACTION_USB_DEVICE_ATTACHED.equals(action) || ACTION_PERMISSION.equals(action)) {
                handler.postDelayed(SerialCardReaders.this::scan, 300);
            }
        }
    };

    SerialCardReaders(Context context, StoreConfig config, Listener listener) {
        this.context = context.getApplicationContext();
        this.config = config;
        this.listener = listener;
        this.usb = (UsbManager) this.context.getSystemService(Context.USB_SERVICE);
        thread.start();
        handler = new Handler(thread.getLooper());
    }

    void start() {
        if (!registered) {
            IntentFilter f = new IntentFilter();
            f.addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED);
            f.addAction(UsbManager.ACTION_USB_DEVICE_DETACHED);
            f.addAction(ACTION_PERMISSION);
            try {
                if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(receiver, f, 0x4 /* RECEIVER_NOT_EXPORTED */);
                else context.registerReceiver(receiver, f);
                registered = true;
            } catch (Throwable e) {
                Log.w(TAG, "register", e);
            }
        }
        handler.post(this::scan);
    }

    void stop() {
        if (registered) {
            try {
                context.unregisterReceiver(receiver);
            } catch (Throwable ignored) {
            }
            registered = false;
        }
        handler.post(() -> {
            for (Reader r : new ArrayList<>(readers.values())) close(r, "已停止");
            readers.clear();
        });
    }

    /** 插上 USB 设备（MainActivity 收到 USB_DEVICE_ATTACHED 时也调一次） */
    void rescan() {
        handler.postDelayed(this::scan, 300);
    }

    String summary() {
        return summary;
    }

    /** 桥 hello 里要报的设备：至少报一台设置里的读卡器（没插就是离线） */
    List<BridgeServer.Device> bridgeDevices() {
        List<BridgeServer.Device> list = new ArrayList<>();
        synchronized (readers) {
            for (Reader r : readers.values()) {
                list.add(new BridgeServer.Device(r.key, "card_reader", r.online ? "online" : "offline", r.online ? null : "DEVICE_OFFLINE"));
            }
        }
        if (list.isEmpty()) list.add(new BridgeServer.Device(config.readerKey(), "card_reader", "offline", "DEVICE_OFFLINE"));
        return list;
    }

    private String keyFor(int index) {
        return index == 0 ? config.readerKey() : config.readerKey() + "-" + (index + 1);
    }

    private static String id(UsbDevice d) {
        return d.getDeviceName();
    }

    private void scan() {
        if (usb == null) {
            summary = "这台设备不支持 USB 外接设备";
            return;
        }
        List<UsbSerialDriver> drivers;
        try {
            drivers = UsbSerialProber.getDefaultProber().findAllDrivers(usb);
        } catch (Throwable e) {
            summary = "找串口设备失败：" + e.getMessage();
            return;
        }
        List<String> lines = new ArrayList<>();
        for (UsbSerialDriver driver : drivers) {
            UsbDevice d = driver.getDevice();
            String name = String.format(Locale.ROOT, "%04X:%04X %s", d.getVendorId(), d.getProductId(), driver.getClass().getSimpleName().replace("SerialDriver", ""));
            if (readers.containsKey(id(d)) && readers.get(id(d)).online) {
                lines.add(name + " 已连接");
                continue;
            }
            if (!usb.hasPermission(d)) {
                lines.add(name + " 等 USB 权限（在弹出的对话框里点允许）");
                if (askedPermission.add(id(d))) requestPermission(d);
                continue;
            }
            open(driver, name);
            Reader r = readers.get(id(d));
            lines.add(name + (r != null && r.online ? " 已连接" : " 打不开：" + (r == null ? "" : r.detail)));
        }
        summary = lines.isEmpty() ? "没插串口读卡器（键盘模式的读卡器不用这里，直接打进页面）" : TextUtils.join("；", lines);
    }

    private void requestPermission(UsbDevice d) {
        try {
            Intent i = new Intent(ACTION_PERMISSION).setPackage(context.getPackageName());
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            // Android 12 起系统要往这个 Intent 里填设备，要可变
            if (Build.VERSION.SDK_INT >= 31) flags |= 1 << 25; /* FLAG_MUTABLE */
            PendingIntent pi = PendingIntent.getBroadcast(context, 0, i, flags);
            usb.requestPermission(d, pi);
        } catch (Throwable e) {
            Log.w(TAG, "requestPermission", e);
        }
    }

    private void open(UsbSerialDriver driver, String name) {
        UsbDevice d = driver.getDevice();
        Reader r;
        synchronized (readers) {
            r = readers.get(id(d));
            if (r == null) {
                r = new Reader(keyFor(readers.size()), d);
                readers.put(id(d), r);
            }
        }
        try {
            r.connection = usb.openDevice(d);
            if (r.connection == null) throw new IllegalStateException("系统不给打开");
            r.port = driver.getPorts().get(0);
            r.port.open(r.connection);
            r.port.setParameters(config.baud(), 8, UsbSerialPort.STOPBITS_1, UsbSerialPort.PARITY_NONE);
            try {
                r.port.setDTR(true);
                r.port.setRTS(true);
            } catch (Throwable ignored) {
                // 有的芯片不支持，不影响收数据
            }
            r.parser = new CardFrameParser(config.cardFormat());
            final Reader reader = r;
            r.io = new SerialInputOutputManager(r.port, new SerialInputOutputManager.Listener() {
                @Override
                public void onNewData(byte[] data) {
                    final byte[] copy = data.clone();
                    final long at = SystemClock.elapsedRealtime();
                    handler.post(() -> received(reader, copy, at));
                }

                @Override
                public void onRunError(Exception e) {
                    handler.post(() -> {
                        close(reader, "串口断开：" + e.getMessage());
                        handler.postDelayed(SerialCardReaders.this::scan, 2000);
                    });
                }
            });
            r.io.start();
            r.online = true;
            r.detail = name + " · " + config.baud() + " 8N1";
            listener.onStatus(r.key, true, r.detail);
        } catch (Throwable e) {
            close(r, e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
        }
    }

    private void received(Reader r, byte[] data, long at) {
        if (r.parser == null) return;
        for (String card : r.parser.feed(data, data.length, at)) listener.onCard(r.key, card);
        if (r.parser.hasPending()) {
            handler.postDelayed(() -> {
                if (r.parser == null) return;
                for (String card : r.parser.idle(SystemClock.elapsedRealtime())) listener.onCard(r.key, card);
            }, CardFrameParser.IDLE_MS + 10);
        }
    }

    private void detached(UsbDevice d) {
        if (d == null) return;
        Reader r = readers.get(id(d));
        if (r != null) close(r, "拔掉了");
        synchronized (readers) {
            readers.remove(id(d));
        }
        askedPermission.remove(id(d));
        scan();
    }

    private void close(Reader r, String why) {
        boolean wasOnline = r.online;
        r.online = false;
        r.detail = why;
        r.parser = null;
        try {
            if (r.io != null) r.io.stop();
        } catch (Throwable ignored) {
        }
        try {
            if (r.port != null) r.port.close();
        } catch (Throwable ignored) {
        }
        try {
            if (r.connection != null) r.connection.close();
        } catch (Throwable ignored) {
        }
        r.io = null;
        r.port = null;
        r.connection = null;
        if (wasOnline) listener.onStatus(r.key, false, why);
    }
}
