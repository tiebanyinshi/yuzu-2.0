package com.yuzu.store;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Bitmap;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.text.TextUtils;
import android.util.Log;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 外接 USB 打印机（商米 D3 Pro 等台式终端 USB 直连的小票出单机、热敏标签机，USB Printer Class 0x07）：
 * · 自动枚举所有带 USB_CLASS_PRINTER 接口和 Bulk OUT 端点的外接打印机（爱普生 TM-T83III / TM-L100、芯烨 XP-C260M / XP-246B、得力 GE231 等）；
 * · 插上自动申请 Android USB 权限（配合 res/xml/usb_serial_devices.xml 的 class=7，勾选默认后重启永久免授权）；
 * · 支持服务器直连打印中继（ESC/POS 与 TSPL 原样 RAW 分块 bulkTransfer 发送）及 IEEE-1284 GET_PORT_STATUS 缺纸/故障探测；
 * · 支持动态槽位（slotPrinter）与固定选择器（selectorPrinter），热插拔或先开商米后开打印机无需重启中继端口。
 */
final class UsbPrinters {
    private static final String TAG = "YuzuUsbPrinters";
    private static final String ACTION_PERMISSION = "com.yuzu.store.USB_PRINTER_PERMISSION";
    private static final int CHUNK_BYTES = 16 * 1024;
    private static final int WRITE_TIMEOUT_MS = 15_000;
    private static final int STATUS_TIMEOUT_MS = 800;

    interface Listener {
        void onPrintersChanged();
    }

    static final class Entry {
        final String deviceName;
        final UsbDevice device;
        final UsbInterface usbInterface;
        final UsbEndpoint outEndpoint;
        final UsbRelayPlanner.PrinterItem info;
        final Object ioLock = new Object();
        volatile boolean permitted;

        Entry(UsbDevice device, UsbInterface usbInterface, UsbEndpoint outEndpoint, UsbRelayPlanner.PrinterItem info, boolean permitted) {
            this.deviceName = device.getDeviceName();
            this.device = device;
            this.usbInterface = usbInterface;
            this.outEndpoint = outEndpoint;
            this.info = info;
            this.permitted = permitted;
        }
    }

    private final Context context;
    private final UsbManager usb;
    private final Listener listener;
    private final HandlerThread thread = new HandlerThread("yuzu-usb-printers");
    private final Handler handler;
    private final Map<String, Entry> entries = new LinkedHashMap<>();
    private final Set<String> askedPermission = new HashSet<>();
    private boolean registered = false;
    private volatile boolean stopped = false;
    private volatile String summary = "没插外接 USB 打印机";

    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context c, Intent intent) {
            if (stopped || intent == null) return;
            String action = intent.getAction();
            if (UsbManager.ACTION_USB_DEVICE_DETACHED.equals(action)) {
                UsbDevice d = intent.getParcelableExtra(UsbManager.EXTRA_DEVICE);
                if (d != null) askedPermission.remove(d.getDeviceName());
                handler.post(UsbPrinters.this::scan);
            } else if (UsbManager.ACTION_USB_DEVICE_ATTACHED.equals(action) || ACTION_PERMISSION.equals(action)) {
                handler.postDelayed(UsbPrinters.this::scan, 250);
            }
        }
    };

    UsbPrinters(Context context, Listener listener) {
        this.context = context.getApplicationContext();
        this.usb = (UsbManager) this.context.getSystemService(Context.USB_SERVICE);
        this.listener = listener;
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
        stopped = true;
        if (registered) {
            try {
                context.unregisterReceiver(receiver);
            } catch (Throwable ignored) {
            }
            registered = false;
        }
        handler.removeCallbacksAndMessages(null);
        synchronized (entries) {
            entries.clear();
        }
        thread.quitSafely();
    }

    /** 插上新 USB 设备或用户在设置页点「重新扫描 USB 打印机」 */
    void rescan(boolean askAgain) {
        if (stopped) return;
        handler.post(() -> {
            if (askAgain) askedPermission.clear();
            scan();
        });
    }

    String summary() {
        return summary;
    }

    List<Entry> listEntries() {
        synchronized (entries) {
            return new ArrayList<>(entries.values());
        }
    }

    List<UsbRelayPlanner.PrinterItem> plannerItems() {
        List<UsbRelayPlanner.PrinterItem> out = new ArrayList<>();
        synchronized (entries) {
            for (Entry e : entries.values()) out.add(e.info);
        }
        return out;
    }

    boolean hasAnyPermitted() {
        synchronized (entries) {
            for (Entry e : entries.values()) {
                if (e.permitted) return true;
            }
        }
        return false;
    }

    /** 按序号绑定的动态中继打印机（自动分配端口用） */
    PrintRelay.Printer slotPrinter(final int slot) {
        return new PrintRelay.Printer() {
            @Override
            public String state() {
                Entry e = entryAt(slot);
                return e == null ? PrintRelay.OFFLINE : queryState(e);
            }

            @Override
            public String printRaw(byte[] data) {
                Entry e = entryAt(slot);
                if (e == null) return "未检测到第 " + (slot + 1) + " 台外接 USB 打印机（请检查电源与 USB 线）";
                return sendRaw(e, data);
            }
        };
    }

    /** 按固定选择器（VID:PID[:SERIAL] 或名称关键词）绑定的动态中继打印机 */
    PrintRelay.Printer selectorPrinter(final String selector) {
        return new PrintRelay.Printer() {
            @Override
            public String state() {
                Entry e = entryMatching(selector);
                return e == null ? PrintRelay.OFFLINE : queryState(e);
            }

            @Override
            public String printRaw(byte[] data) {
                Entry e = entryMatching(selector);
                if (e == null) return "未找到外接 USB 打印机 [" + selector + "]（请检查电源与 USB 线）";
                return sendRaw(e, data);
            }
        };
    }

    /** 页面点本地打印时的兜底：打到第一台已授权的 USB 打印机（576 点宽 80mm ESC/POS 光栅 + 半切） */
    String printBitmapsToFirstUsb(List<Bitmap> pages, int paperDots) {
        Entry e = firstPermittedEntry();
        if (e == null) return "没有已授权的外接 USB 打印机";
        for (Bitmap page : pages) {
            byte[] packed = packMonoBitmap(page, paperDots);
            byte[] cmd = EscPosRaster.encode(Math.min(page.getWidth(), paperDots), page.getHeight(), packed, true);
            String err = sendRaw(e, cmd);
            if (err != null) return err;
        }
        return null;
    }

    /** 指定一台 USB 打印机直接发 RAW 字节（设置页「打测试单」用） */
    String printRawTo(Entry e, byte[] data) {
        if (e == null) return "USB 打印机已断开";
        return sendRaw(e, data);
    }

    private Entry entryAt(int slot) {
        synchronized (entries) {
            if (slot < 0 || slot >= entries.size()) return null;
            int i = 0;
            for (Entry e : entries.values()) {
                if (i == slot) return e;
                i++;
            }
            return null;
        }
    }

    private Entry entryMatching(String selector) {
        synchronized (entries) {
            for (Entry e : entries.values()) {
                if (UsbRelayPlanner.matches(e.info, selector)) return e;
            }
            return null;
        }
    }

    private Entry firstPermittedEntry() {
        synchronized (entries) {
            for (Entry e : entries.values()) {
                if (e.permitted) return e;
            }
            return null;
        }
    }

    private void scan() {
        if (stopped) return;
        if (usb == null) {
            summary = "这台设备不支持 USB Host";
            return;
        }
        Map<String, UsbDevice> rawMap;
        try {
            rawMap = usb.getDeviceList();
        } catch (Throwable e) {
            summary = "读取 USB 设备列表失败：" + e.getMessage();
            return;
        }
        List<UsbDevice> devices = new ArrayList<>(rawMap == null ? Collections.<UsbDevice>emptyList() : rawMap.values());
        // 按 VID:PID 与设备路径稳定排序，减少无固定映射时的枚举抖动
        Collections.sort(devices, new Comparator<UsbDevice>() {
            @Override
            public int compare(UsbDevice a, UsbDevice b) {
                String ka = UsbRelayPlanner.formatVidPid(a.getVendorId(), a.getProductId()) + ":" + a.getDeviceName();
                String kb = UsbRelayPlanner.formatVidPid(b.getVendorId(), b.getProductId()) + ":" + b.getDeviceName();
                return ka.compareTo(kb);
            }
        });

        Map<String, Entry> next = new LinkedHashMap<>();
        List<String> lines = new ArrayList<>();
        for (UsbDevice d : devices) {
            UsbInterface intf = null;
            UsbEndpoint outEp = null;
            UsbInterface vendorFallbackIntf = null;
            UsbEndpoint vendorFallbackEp = null;
            int ifCount = d.getInterfaceCount();
            for (int i = 0; i < ifCount; i++) {
                UsbInterface candidate = d.getInterface(i);
                int cls = candidate.getInterfaceClass();
                if (!UsbRelayPlanner.isSupportedPrinterInterface(d.getVendorId(), cls)) continue;
                UsbEndpoint ep = findBulkOut(candidate);
                if (ep == null) continue;
                if (cls == UsbConstants.USB_CLASS_PRINTER) {
                    intf = candidate;
                    outEp = ep;
                    break;
                }
                if (vendorFallbackIntf == null) {
                    vendorFallbackIntf = candidate;
                    vendorFallbackEp = ep;
                }
            }
            if (intf == null) {
                intf = vendorFallbackIntf;
                outEp = vendorFallbackEp;
            }
            if (intf == null || outEp == null) continue;

            boolean hasPerm = false;
            try {
                hasPerm = usb.hasPermission(d);
            } catch (Throwable ignored) {
            }
            String serial = "";
            if (hasPerm && Build.VERSION.SDK_INT >= 21) {
                try {
                    serial = d.getSerialNumber();
                } catch (Throwable ignored) {
                    // Android 10+ 未获权限或设备无序列号描述符时可能抛 SecurityException，静默忽略
                }
            }
            String prodName = "";
            if (Build.VERSION.SDK_INT >= 21) {
                try {
                    String mfg = d.getManufacturerName();
                    String prod = d.getProductName();
                    if (prod != null && !prod.trim().isEmpty()) {
                        prodName = (mfg != null && !mfg.trim().isEmpty() && !prod.toLowerCase().startsWith(mfg.trim().toLowerCase()))
                                ? (mfg.trim() + " " + prod.trim())
                                : prod.trim();
                    }
                } catch (Throwable ignored) {
                }
            }
            UsbRelayPlanner.PrinterItem info = new UsbRelayPlanner.PrinterItem(d.getVendorId(), d.getProductId(), serial, prodName);
            Entry prev;
            synchronized (entries) {
                prev = entries.get(d.getDeviceName());
            }
            Entry entry = (prev != null && prev.info.stableId.equals(info.stableId)) ? prev : new Entry(d, intf, outEp, info, hasPerm);
            entry.permitted = hasPerm;
            next.put(d.getDeviceName(), entry);

            if (!hasPerm) {
                lines.add(info.label + " · 等待点「允许」授予 USB 权限");
                if (askedPermission.add(d.getDeviceName())) requestPermission(d);
            } else {
                String st = InnerPrinter.stateLabel(queryState(entry));
                lines.add(info.label + " · " + st);
            }
        }

        boolean changed;
        synchronized (entries) {
            changed = !sameKeysAndPerm(entries, next);
            entries.clear();
            entries.putAll(next);
        }
        summary = lines.isEmpty() ? "未检测到外接 USB 打印机" : TextUtils.join("；", lines);
        if (changed && listener != null) listener.onPrintersChanged();
    }

    private static boolean sameKeysAndPerm(Map<String, Entry> a, Map<String, Entry> b) {
        if (a.size() != b.size()) return false;
        for (Map.Entry<String, Entry> kv : a.entrySet()) {
            Entry other = b.get(kv.getKey());
            if (other == null) return false;
            if (kv.getValue().permitted != other.permitted) return false;
            if (!kv.getValue().info.stableId.equals(other.info.stableId)) return false;
        }
        return true;
    }

    private static UsbEndpoint findBulkOut(UsbInterface intf) {
        int count = intf.getEndpointCount();
        for (int i = 0; i < count; i++) {
            UsbEndpoint ep = intf.getEndpoint(i);
            if (ep.getType() == UsbConstants.USB_ENDPOINT_XFER_BULK && ep.getDirection() == UsbConstants.USB_DIR_OUT) {
                return ep;
            }
        }
        return null;
    }

    private void requestPermission(UsbDevice d) {
        try {
            Intent i = new Intent(ACTION_PERMISSION).setPackage(context.getPackageName());
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 31) flags |= 1 << 25; /* FLAG_MUTABLE */
            PendingIntent pi = PendingIntent.getBroadcast(context, 0, i, flags);
            usb.requestPermission(d, pi);
        } catch (Throwable e) {
            Log.w(TAG, "requestPermission", e);
        }
    }

    private String queryState(Entry e) {
        if (usb == null) return PrintRelay.OFFLINE;
        boolean hasPerm;
        try {
            hasPerm = usb.hasPermission(e.device);
        } catch (Throwable t) {
            return PrintRelay.OFFLINE;
        }
        e.permitted = hasPerm;
        if (!hasPerm) return PrintRelay.OFFLINE;

        synchronized (e.ioLock) {
            UsbDeviceConnection conn = null;
            boolean claimed = false;
            try {
                conn = usb.openDevice(e.device);
                if (conn == null) return PrintRelay.OFFLINE;
                claimed = conn.claimInterface(e.usbInterface, true);
                if (!claimed) return PrintRelay.OFFLINE;
                if (e.usbInterface.getInterfaceClass() != UsbConstants.USB_CLASS_PRINTER) {
                    return PrintRelay.READY;
                }
                byte[] buf = new byte[1];
                // USB Printer Class 1.1 GET_PORT_STATUS: bmRequestType=0xA1 (Dir=IN, Type=Class, Recipient=Interface), bRequest=0x01
                int n = conn.controlTransfer(0xA1, 0x01, 0, e.usbInterface.getId(), buf, 1, STATUS_TIMEOUT_MS);
                return UsbRelayPlanner.parseUsbPortStatus(n == 1 ? (buf[0] & 0xff) : -1);
            } catch (Throwable t) {
                return PrintRelay.OFFLINE;
            } finally {
                if (conn != null) {
                    if (claimed) {
                        try {
                            conn.releaseInterface(e.usbInterface);
                        } catch (Throwable ignored) {
                        }
                    }
                    try {
                        conn.close();
                    } catch (Throwable ignored) {
                    }
                }
            }
        }
    }

    private String sendRaw(Entry e, byte[] data) {
        if (data == null || data.length == 0) return null;
        if (usb == null) return "系统不支持 USB Host";
        boolean hasPerm;
        try {
            hasPerm = usb.hasPermission(e.device);
        } catch (Throwable t) {
            return "USB 设备已断开";
        }
        e.permitted = hasPerm;
        if (!hasPerm) {
            handler.post(() -> requestPermission(e.device));
            return "尚未授予该 USB 打印机访问权限（请在商米屏幕弹窗点允许）";
        }

        synchronized (e.ioLock) {
            UsbDeviceConnection conn = null;
            boolean claimed = false;
            try {
                conn = usb.openDevice(e.device);
                if (conn == null) return "无法打开 USB 打印机（可能已拔掉或断电）";
                claimed = conn.claimInterface(e.usbInterface, true);
                if (!claimed) return "无法占用 USB 打印机接口";

                // 标准 USB Printer Class (0x07) 发送前若设备明确回报缺纸，直接拒发以便服务端按缺纸排队等换纸后补打；
                // 爱普生 Vendor Class (0xFF) 接口不发 0xA1/0x01 类控制传输，避免固件 STALL 影响后续 Bulk OUT。
                if (e.usbInterface.getInterfaceClass() == UsbConstants.USB_CLASS_PRINTER) {
                    byte[] stBuf = new byte[1];
                    int stLen = conn.controlTransfer(0xA1, 0x01, 0, e.usbInterface.getId(), stBuf, 1, STATUS_TIMEOUT_MS);
                    if (stLen == 1 && PrintRelay.PAPER_OUT.equals(UsbRelayPlanner.parseUsbPortStatus(stBuf[0] & 0xff))) {
                        return "USB 打印机缺纸";
                    }
                }

                int offset = 0;
                byte[] chunk = new byte[Math.min(CHUNK_BYTES, data.length)];
                while (offset < data.length) {
                    int len = Math.min(CHUNK_BYTES, data.length - offset);
                    if (chunk.length < len) chunk = new byte[len];
                    System.arraycopy(data, offset, chunk, 0, len);
                    int written = conn.bulkTransfer(e.outEndpoint, chunk, len, WRITE_TIMEOUT_MS);
                    if (written <= 0) {
                        return "USB 传输中断（已发 " + offset + "/" + data.length + " 字节，请检查打印机是否缺纸或关机）";
                    }
                    offset += written;
                }
                return null;
            } catch (Throwable t) {
                Log.w(TAG, "sendRaw failed", t);
                return "USB 打印出错：" + (t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage());
            } finally {
                if (conn != null) {
                    if (claimed) {
                        try {
                            conn.releaseInterface(e.usbInterface);
                        } catch (Throwable ignored) {
                        }
                    }
                    try {
                        conn.close();
                    } catch (Throwable ignored) {
                    }
                }
            }
        }
    }

    private static byte[] packMonoBitmap(Bitmap bmp, int maxDots) {
        int w = Math.min(bmp.getWidth(), maxDots);
        int h = bmp.getHeight();
        int bytesPerRow = (w + 7) / 8;
        byte[] out = new byte[bytesPerRow * h];
        int[] row = new int[w];
        for (int y = 0; y < h; y++) {
            bmp.getPixels(row, 0, w, 0, y, w, 1);
            int rowBase = y * bytesPerRow;
            for (int x = 0; x < w; x++) {
                int p = row[x];
                int a = (p >>> 24) & 0xff;
                int r = (p >>> 16) & 0xff;
                int g = (p >>> 8) & 0xff;
                int b = p & 0xff;
                int lum = (r * 299 + g * 587 + b * 114) / 1000;
                if (a > 128 && lum < 175) {
                    out[rowBase + (x >> 3)] |= (byte) (0x80 >> (x & 7));
                }
            }
        }
        return out;
    }
}
