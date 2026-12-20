package com.yuzu.store;

import android.content.Context;
import android.graphics.Bitmap;
import android.os.RemoteException;
import android.util.Log;

import com.sunmi.peripheral.printer.InnerPrinterCallback;
import com.sunmi.peripheral.printer.InnerPrinterManager;
import com.sunmi.peripheral.printer.InnerResultCallback;
import com.sunmi.peripheral.printer.SunmiPrinterService;

import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/**
 * 机身打印机（商米 V2 / T2 / D2 等，经商米打印服务 woyou.aidlservice.jiuiv5）。不是商米机器或没有打印机时 available() 一直是 false，别的功能照常。
 *
 * 打印都用商米的「事务打印」：进缓冲 → 发内容 → 提交并等 onPrintResult，打印机真的打完（或出错）才算结果；
 * 30 秒没结果按失败算（调用方不重发，与服务器直连「发送中断」一样，免得打两张）。
 */
final class InnerPrinter implements PrintRelay.Printer {
    private static final String TAG = "YuzuInnerPrinter";
    static final long PRINT_TIMEOUT_MS = 30_000;

    /** 与 src/server/devices/usb-relay.ts 的 RelayPrinterState 一致 */
    static final String READY = PrintRelay.READY;
    static final String OFFLINE = PrintRelay.OFFLINE;
    static final String PAPER_OUT = PrintRelay.PAPER_OUT;
    static final String COVER_OPEN = PrintRelay.COVER_OPEN;

    private static InnerPrinter sInstance;

    private volatile SunmiPrinterService service;
    private volatile boolean bound = false;
    private volatile String lastError = "";

    private final InnerPrinterCallback callback = new InnerPrinterCallback() {
        @Override
        protected void onConnected(SunmiPrinterService s) {
            try {
                if (InnerPrinterManager.getInstance().hasPrinter(s)) {
                    service = s;
                    lastError = "";
                } else {
                    service = null;
                    lastError = "这台商米机器没有打印机";
                }
            } catch (Throwable e) {
                service = null;
                lastError = "打印服务回应异常：" + e.getMessage();
            }
        }

        @Override
        protected void onDisconnected() {
            service = null;
            lastError = "打印服务断开";
        }
    };

    static synchronized InnerPrinter get() {
        if (sInstance == null) sInstance = new InnerPrinter();
        return sInstance;
    }

    synchronized void bind(Context context) {
        if (bound) return;
        try {
            bound = InnerPrinterManager.getInstance().bindService(context.getApplicationContext(), callback);
            if (!bound) lastError = "不是商米机器（没有商米打印服务）";
        } catch (Throwable e) {
            bound = false;
            lastError = "不是商米机器（" + e.getMessage() + "）";
        }
    }

    boolean available() {
        return service != null;
    }

    String lastError() {
        return lastError;
    }

    /**
     * 商米 updatePrinterState：1 正常、2 准备中、3 通信异常、4 缺纸、5 过热、6 开盖、7 切刀异常、8 切刀恢复中、9 没检测到黑标、505 没有打印机、507 固件升级失败。
     */
    @Override
    public String state() {
        SunmiPrinterService s = service;
        if (s == null) return OFFLINE;
        try {
            int code = s.updatePrinterState();
            switch (code) {
                case 1:
                    return READY;
                case 4:
                    return PAPER_OUT;
                case 6:
                    return COVER_OPEN;
                default:
                    return OFFLINE;
            }
        } catch (Throwable e) {
            return OFFLINE;
        }
    }

    static String stateLabel(String state) {
        switch (state) {
            case READY:
                return "正常";
            case PAPER_OUT:
                return "缺纸";
            case COVER_OPEN:
                return "开盖";
            default:
                return "不能打（脱机或故障）";
        }
    }

    /** 纸宽对应的点数：58mm 纸 384 点、80mm 纸 576 点（203 dpi，每毫米 8 点） */
    int paperDots() {
        SunmiPrinterService s = service;
        if (s == null) return 384;
        try {
            return s.getPrinterPaper() == 2 ? 576 : 384;
        } catch (Throwable e) {
            return 384;
        }
    }

    String describe() {
        SunmiPrinterService s = service;
        if (s == null) return lastError.isEmpty() ? "没连上" : lastError;
        String model = "";
        try {
            model = s.getPrinterModal();
        } catch (Throwable ignored) {
        }
        return (model == null || model.isEmpty() ? "机身打印机" : model) + " · " + (paperDots() == 576 ? "80mm" : "58mm") + " · " + stateLabel(state());
    }

    /** 原样（ESC/POS）打印一段内容；打完返回 null，失败返回原因。阻塞，不要在主线程调 */
    @Override
    public String printRaw(byte[] data) {
        SunmiPrinterService s = service;
        if (s == null) return "没有机身打印机";
        return transaction(s, svc -> svc.sendRAWData(data, null));
    }

    /** 打印几张图（每张已按纸宽排好），打完走纸、有切刀的切纸 */
    String printBitmaps(List<Bitmap> pages) {
        SunmiPrinterService s = service;
        if (s == null) return "没有机身打印机";
        return transaction(s, svc -> {
            for (Bitmap b : pages) svc.printBitmap(b, null);
            svc.lineWrap(4, null);
            try {
                svc.cutPaper(null);
            } catch (Throwable ignored) {
                // 没有切刀的机型不支持，走纸就够了
            }
        });
    }

    private interface Job {
        void run(SunmiPrinterService s) throws RemoteException;
    }

    private String transaction(SunmiPrinterService s, Job job) {
        synchronized (this) {
            String st = state();
            if (!READY.equals(st)) return "机身打印机" + stateLabel(st);
            CountDownLatch done = new CountDownLatch(1);
            AtomicReference<String> error = new AtomicReference<>(null);
            AtomicBoolean ok = new AtomicBoolean(false);
            InnerResultCallback result = new InnerResultCallback() {
                @Override
                public void onRunResult(boolean isSuccess) {
                    // 事务模式下以 onPrintResult 为准
                }

                @Override
                public void onReturnString(String value) {
                }

                @Override
                public void onRaiseException(int code, String msg) {
                    error.set("打印机报错 " + code + "：" + msg);
                    done.countDown();
                }

                @Override
                public void onPrintResult(int code, String msg) {
                    if (code == 0) ok.set(true);
                    else error.set("打印机没打完（" + code + (msg == null ? "" : "：" + msg) + "）");
                    done.countDown();
                }
            };
            try {
                s.enterPrinterBuffer(true);
                job.run(s);
                s.exitPrinterBufferWithCallback(true, result);
            } catch (Throwable e) {
                Log.w(TAG, "print failed", e);
                try {
                    s.exitPrinterBuffer(false);
                } catch (Throwable ignored) {
                }
                return "打印服务调用失败：" + e.getMessage();
            }
            try {
                if (!done.await(PRINT_TIMEOUT_MS, TimeUnit.MILLISECONDS)) return "30 秒没等到打印机回报";
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return "打印被中断";
            }
            return ok.get() ? null : (error.get() == null ? "打印机没回报结果" : error.get());
        }
    }
}
