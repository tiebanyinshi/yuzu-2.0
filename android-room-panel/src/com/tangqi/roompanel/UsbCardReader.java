package com.tangqi.roompanel;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.KeyEvent;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;

/**
 * USB HID IC/ID 读卡器管理器（Android 11 全异常保护）：
 * 兼容带回车后缀与无回车后缀（180ms 自动提交）的 USB 键盘口 IC 读卡器，不干扰屏幕软键盘。
 */
public final class UsbCardReader {

    public interface Listener {
        void onCardRead(String uid, String deviceName);
    }

    private static final long MAX_CHAR_GAP_MS = 120L;
    private static final long NO_ENTER_FLUSH_MS = 180L;
    private static final int MIN_CARD_LEN = 2;
    private static final int MIN_NO_ENTER_LEN = 4;

    private final Context appContext;
    private final Listener listener;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final StringBuilder buffer = new StringBuilder();

    private long lastKeyTimeMs = 0L;
    private boolean sawHardwareBurst = false;
    private String lastKeyDeviceName = "USB-HID 读卡器";
    private String lastCardUid = "";
    private String detailedUsbSummary = "未检测到外接 USB 设备（插上 USB IC 读卡器即自动生效）";
    private boolean receiverRegistered = false;

    private final Runnable noEnterFlushTask = new Runnable() {
        @Override
        public void run() {
            if (sawHardwareBurst && buffer.length() >= MIN_NO_ENTER_LEN) {
                emitBufferedCard();
            } else {
                resetBuffer();
            }
        }
    };

    private final BroadcastReceiver usbReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            refreshUsbStatus();
        }
    };

    public UsbCardReader(Context ctx, Listener listener) {
        this.appContext = ctx.getApplicationContext();
        this.listener = listener;
    }

    public void start() {
        refreshUsbStatus();
        if (!receiverRegistered) {
            try {
                IntentFilter f = new IntentFilter();
                f.addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED);
                f.addAction(UsbManager.ACTION_USB_DEVICE_DETACHED);
                appContext.registerReceiver(usbReceiver, f);
                receiverRegistered = true;
            } catch (Throwable ignored) {
            }
        }
    }

    public void stop() {
        mainHandler.removeCallbacks(noEnterFlushTask);
        resetBuffer();
        if (receiverRegistered) {
            try {
                appContext.unregisterReceiver(usbReceiver);
            } catch (Throwable ignored) {
            }
            receiverRegistered = false;
        }
    }

    public String getUsbSummary() {
        return detailedUsbSummary;
    }

    public String getLastCardUid() {
        return lastCardUid;
    }

    public void refreshUsbStatus() {
        List<String> lines = new ArrayList<String>();
        try {
            UsbManager mgr = (UsbManager) appContext.getSystemService(Context.USB_SERVICE);
            if (mgr != null) {
                HashMap<String, UsbDevice> devices = mgr.getDeviceList();
                if (devices != null) {
                    for (UsbDevice d : devices.values()) {
                        if (d == null || d.getDeviceClass() == UsbConstants.USB_CLASS_HUB) continue;
                        String label = "";
                        try {
                            String prod = d.getProductName();
                            if (prod != null && !prod.trim().isEmpty()) label = prod.trim();
                        } catch (Throwable ignored) {
                        }
                        String vidPid = String.format(Locale.US, "%04X:%04X", d.getVendorId(), d.getProductId());
                        if (label.isEmpty()) label = "USB-" + vidPid;
                        lines.add(label + " [" + vidPid + " · " + describeProtocol(d) + "]");
                    }
                }
            }
        } catch (Throwable ignored) {
        }
        if (lines.isEmpty()) {
            detailedUsbSummary = "未检测到外接 USB 设备（插上 USB IC 读卡器即自动生效）";
        } else {
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < lines.size(); i++) {
                if (i > 0) sb.append("；");
                sb.append(lines.get(i));
            }
            detailedUsbSummary = sb.toString();
        }
    }

    private String describeProtocol(UsbDevice d) {
        try {
            int n = d.getInterfaceCount();
            for (int i = 0; i < n; i++) {
                UsbInterface iface = d.getInterface(i);
                if (iface == null) continue;
                int cls = iface.getInterfaceClass();
                if (cls == UsbConstants.USB_CLASS_HID) return "HID免驱";
                if (cls == UsbConstants.USB_CLASS_CDC_DATA || cls == UsbConstants.USB_CLASS_COMM) return "CDC串口";
                if (cls == 11) return "CCID智能卡";
            }
        } catch (Throwable ignored) {
        }
        return "USB设备";
    }

    public boolean handleKeyEvent(KeyEvent event) {
        if (event == null) return false;
        try {
            int deviceId = event.getDeviceId();
            InputDevice device = event.getDevice();
            if (deviceId <= 0 || device == null || device.isVirtual()) return false;

            int keyCode = event.getKeyCode();
            if (keyCode == KeyEvent.KEYCODE_BACK
                    || keyCode == KeyEvent.KEYCODE_HOME
                    || keyCode == KeyEvent.KEYCODE_MENU
                    || keyCode == KeyEvent.KEYCODE_VOLUME_UP
                    || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN
                    || keyCode == KeyEvent.KEYCODE_POWER) {
                return false;
            }
            if (event.getAction() != KeyEvent.ACTION_DOWN) return false;

            long now = SystemClock.uptimeMillis();
            if (lastKeyTimeMs > 0 && (now - lastKeyTimeMs) > MAX_CHAR_GAP_MS) {
                resetBuffer();
            }

            if (keyCode == KeyEvent.KEYCODE_ENTER || keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER) {
                if (buffer.length() >= MIN_CARD_LEN) {
                    emitBufferedCard();
                    return true;
                }
                resetBuffer();
                return false;
            }

            int unicode = event.getUnicodeChar();
            if (unicode > 0) {
                char ch = (char) unicode;
                if ((ch >= '0' && ch <= '9')
                        || (ch >= 'a' && ch <= 'z')
                        || (ch >= 'A' && ch <= 'Z')
                        || ch == ':' || ch == '-' || ch == '_') {
                    boolean isBurst = (lastKeyTimeMs > 0 && (now - lastKeyTimeMs) <= MAX_CHAR_GAP_MS);
                    if (isBurst) sawHardwareBurst = true;
                    buffer.append(ch);
                    lastKeyTimeMs = now;
                    String n = device.getName();
                    if (n != null && !n.trim().isEmpty()) lastKeyDeviceName = n.trim();
                    mainHandler.removeCallbacks(noEnterFlushTask);
                    if (sawHardwareBurst && buffer.length() >= MIN_NO_ENTER_LEN) {
                        mainHandler.postDelayed(noEnterFlushTask, NO_ENTER_FLUSH_MS);
                    }
                    return isBurst && buffer.length() >= 2;
                }
            }
        } catch (Throwable ignored) {
        }
        return false;
    }

    private void emitBufferedCard() {
        mainHandler.removeCallbacks(noEnterFlushTask);
        final String uid = buffer.toString().trim();
        final String dev = lastKeyDeviceName;
        resetBuffer();
        if (uid.length() < MIN_CARD_LEN) return;
        lastCardUid = uid;
        if (listener != null) {
            mainHandler.post(new Runnable() {
                @Override
                public void run() {
                    listener.onCardRead(uid, dev);
                }
            });
        }
    }

    private void resetBuffer() {
        buffer.setLength(0);
        lastKeyTimeMs = 0L;
        sawHardwareBurst = false;
    }
}
