package com.yuzu.store;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.pdf.PdfRenderer;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.util.Log;
import android.widget.Toast;

import org.mozilla.geckoview.GeckoResult;
import org.mozilla.geckoview.GeckoSession;
import org.mozilla.geckoview.GeckoViewPrintDocumentAdapter;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * 页面上点「打印」（window.print，含 ?auto=1 自动打印的弹出窗口）：Gecko 把页面排成 PDF 交给这里。
 * · 窄单据（内容不超过 82 毫米宽：结账单、交班表、杯贴、标签）且这台有机身打印机、设置里开着「静默打印」：按 203 dpi 画成图，
 *   去掉上下空白，按纸宽（58mm 384 点 / 80mm 576 点）缩放后直接打到机身打印机，不弹对话框；
 * · 其余（A4 单据、没有机身打印机）：弹系统打印（选打印服务或存成 PDF）。
 * 打完（或取消）告诉页面，页面收到 afterprint 后自己关窗口。机身打印机没打出（缺纸等）时提示原因，不自动改弹系统打印，免得打两张。
 */
final class Printing implements GeckoSession.PrintDelegate {
    private static final String TAG = "YuzuPrinting";
    /** 203 dpi ≈ 每毫米 8 点 */
    private static final float DOTS_PER_MM = 8f;
    private static final float THERMAL_MAX_MM = 82f;

    private final MainActivity activity;
    private final StoreConfig config;
    private final Handler main = new Handler(Looper.getMainLooper());

    Printing(MainActivity activity, StoreConfig config) {
        this.activity = activity;
        this.config = config;
    }

    @Override
    public GeckoResult<Boolean> onPrintWithStatus(InputStream pdf) {
        GeckoResult<Boolean> result = new GeckoResult<>();
        new Thread(() -> {
            File file;
            try {
                file = save(activity, pdf);
            } catch (IOException e) {
                toast("打印失败：没拿到页面内容（" + e.getMessage() + "）");
                result.complete(false);
                return;
            }
            Hardware hw = Hardware.get(activity);
            InnerPrinter printer = hw.printer();
            UsbPrinters usbPrinters = hw.usbPrinters();
            boolean useInner = config.silentPrint() && printer.available();
            boolean useUsb = config.silentPrint() && !useInner && usbPrinters != null && usbPrinters.hasAnyPermitted();
            if (useInner || useUsb) {
                int dots = useInner ? printer.paperDots() : 576;
                List<Bitmap> pages = null;
                try {
                    pages = thermalPages(file, dots);
                } catch (Throwable e) {
                    Log.w(TAG, "render", e);
                }
                if (pages != null) {
                    if (pages.isEmpty()) {
                        toast("这一页是空白的，没有打印");
                        result.complete(false);
                    } else {
                        String err = useInner ? printer.printBitmaps(pages) : usbPrinters.printBitmapsToFirstUsb(pages, dots);
                        for (Bitmap b : pages) b.recycle();
                        if (err != null) toast((useInner ? "机身打印机没打出：" : "外接 USB 打印机没打出：") + err);
                        result.complete(err == null);
                    }
                    file.delete();
                    return;
                }
            }
            main.post(() -> systemDialog(file, result));
        }, "yuzu-print").start();
        return result;
    }

    private void toast(String text) {
        main.post(() -> Toast.makeText(activity, text, Toast.LENGTH_LONG).show());
    }

    private static File save(Context ctx, InputStream in) throws IOException {
        File dir = new File(ctx.getCacheDir(), "print");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("没法建临时目录");
        // 弹系统打印的那份要等对话框用完，不能马上删；下次打印时清掉一小时前的
        File[] old = dir.listFiles();
        if (old != null) {
            long cutoff = System.currentTimeMillis() - 3_600_000L;
            for (File f : old) if (f.lastModified() < cutoff) f.delete();
        }
        File f = new File(dir, "page-" + System.currentTimeMillis() + ".pdf");
        try (InputStream src = in; OutputStream out = new FileOutputStream(f)) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = src.read(buf)) >= 0) out.write(buf, 0, n);
        }
        return f;
    }

    private void systemDialog(File file, GeckoResult<Boolean> result) {
        try {
            PrintManager pm = (PrintManager) activity.getSystemService(Context.PRINT_SERVICE);
            GeckoViewPrintDocumentAdapter adapter = new GeckoViewPrintDocumentAdapter(new FileInputStream(file), activity, result);
            pm.print("柚子", adapter, new PrintAttributes.Builder().build());
        } catch (Throwable e) {
            Toast.makeText(activity, "打不开系统打印：" + e.getMessage(), Toast.LENGTH_LONG).show();
            result.complete(false);
        }
    }

    /**
     * PDF 的每一页按 8 点/毫米画出来、找出有内容的范围。任何一页的内容宽过 82 毫米就不是小票，返回 null（改弹系统打印）。
     * 否则每页裁掉四周空白（上下各留 2 毫米、左右 1 毫米），宽过纸的按纸宽缩小，返回要打的图（空白页不打）。
     */
    static List<Bitmap> thermalPages(File pdf, int paperDots) throws IOException {
        List<Bitmap> out = new ArrayList<>();
        try (ParcelFileDescriptor fd = ParcelFileDescriptor.open(pdf, ParcelFileDescriptor.MODE_READ_ONLY);
             PdfRenderer renderer = new PdfRenderer(fd)) {
            for (int i = 0; i < renderer.getPageCount(); i++) {
                Bitmap full;
                try (PdfRenderer.Page page = renderer.openPage(i)) {
                    // 页面尺寸是 1/72 英寸
                    float scale = DOTS_PER_MM * 25.4f / 72f;
                    int w = Math.max(1, Math.round(page.getWidth() * scale));
                    int h = Math.max(1, Math.round(page.getHeight() * scale));
                    // 一页最多 1600 万点（64MB）：再大的不是小票，交给系统打印，免得收银机内存不够
                    if ((long) w * h > 16_000_000L) {
                        recycle(out);
                        return null;
                    }
                    full = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                    full.eraseColor(Color.WHITE);
                    Matrix m = new Matrix();
                    m.setScale(scale, scale);
                    page.render(full, null, m, PdfRenderer.Page.RENDER_MODE_FOR_PRINT);
                }
                int[] box = contentBox(full);
                if (box == null) {
                    full.recycle();
                    continue;
                }
                int contentW = box[2] - box[0];
                if (contentW / DOTS_PER_MM > THERMAL_MAX_MM) {
                    full.recycle();
                    recycle(out);
                    return null;
                }
                int pad = Math.round(2 * DOTS_PER_MM);
                int top = Math.max(0, box[1] - pad);
                int bottom = Math.min(full.getHeight(), box[3] + pad);
                // 左右裁到内容外 1 毫米（小票在 A4 页面里是居中排的）
                int left = Math.max(0, box[0] - Math.round(DOTS_PER_MM));
                int right = Math.min(full.getWidth(), box[2] + Math.round(DOTS_PER_MM));
                Bitmap crop = Bitmap.createBitmap(full, left, top, right - left, bottom - top);
                if (crop != full) full.recycle();
                Bitmap fit = crop;
                if (crop.getWidth() > paperDots) {
                    int fh = Math.max(1, Math.round(crop.getHeight() * (paperDots / (float) crop.getWidth())));
                    fit = Bitmap.createScaledBitmap(crop, paperDots, fh, true);
                    crop.recycle();
                }
                out.add(flatten(fit));
            }
        }
        return out;
    }

    private static void recycle(List<Bitmap> list) {
        for (Bitmap b : list) b.recycle();
        list.clear();
    }

    /** 透明处垫白（打印服务把透明当黑） */
    private static Bitmap flatten(Bitmap src) {
        Bitmap b = Bitmap.createBitmap(src.getWidth(), src.getHeight(), Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(b);
        c.drawColor(Color.WHITE);
        c.drawBitmap(src, 0, 0, null);
        src.recycle();
        return b;
    }

    /** 不是白色（亮度 < 230）的像素的范围 {left, top, right, bottom}；整页空白返回 null */
    static int[] contentBox(Bitmap b) {
        int w = b.getWidth();
        int h = b.getHeight();
        int left = w, top = h, right = -1, bottom = -1;
        int[] row = new int[w];
        for (int y = 0; y < h; y++) {
            b.getPixels(row, 0, w, 0, y, w, 1);
            for (int x = 0; x < w; x++) {
                int p = row[x];
                int lum = (Color.red(p) * 299 + Color.green(p) * 587 + Color.blue(p) * 114) / 1000;
                if (Color.alpha(p) > 16 && lum < 230) {
                    if (x < left) left = x;
                    if (x > right) right = x;
                    if (y < top) top = y;
                    if (y > bottom) bottom = y;
                }
            }
        }
        return right < 0 ? null : new int[]{left, top, right + 1, bottom + 1};
    }
}
