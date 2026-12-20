package com.yuzu.store;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.webkit.MimeTypeMap;
import android.widget.Toast;

import org.mozilla.geckoview.WebResponse;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URLDecoder;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 页面上的下载（导出表格、凭证 PDF）：存进系统「下载」，存好后提示并试着打开 */
final class Downloads {
    private static final Pattern FILENAME_STAR = Pattern.compile("filename\\*\\s*=\\s*(?:UTF-8|utf-8)''([^;]+)");
    private static final Pattern FILENAME = Pattern.compile("filename\\s*=\\s*\"?([^\";]+)\"?");

    private Downloads() {
    }

    static void save(Context context, WebResponse response) {
        final Context app = context.getApplicationContext();
        final Handler main = new Handler(Looper.getMainLooper());
        new Thread(() -> {
            String name = fileName(response);
            String mime = header(response, "content-type");
            if (mime != null && mime.contains(";")) mime = mime.substring(0, mime.indexOf(';')).trim();
            if (mime == null || mime.isEmpty()) {
                String ext = MimeTypeMap.getFileExtensionFromUrl(name);
                mime = ext == null ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase(Locale.ROOT));
            }
            if (mime == null) mime = "application/octet-stream";
            try (InputStream in = response.body) {
                if (in == null) throw new IllegalStateException("没有内容");
                Uri uri = write(app, name, mime, in);
                final String m = mime;
                main.post(() -> {
                    Toast.makeText(app, "已存到「下载」：" + name, Toast.LENGTH_LONG).show();
                    try {
                        Intent view = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, m)
                                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        app.startActivity(view);
                    } catch (Throwable ignored) {
                        // 没有能打开的程序：文件已经在「下载」里
                    }
                });
            } catch (Throwable e) {
                main.post(() -> Toast.makeText(app, "下载失败：" + e.getMessage(), Toast.LENGTH_LONG).show());
            }
        }, "yuzu-download").start();
    }

    private static String header(WebResponse r, String name) {
        if (r.headers == null) return null;
        for (java.util.Map.Entry<String, String> e : r.headers.entrySet()) {
            if (e.getKey() != null && e.getKey().equalsIgnoreCase(name)) return e.getValue();
        }
        return null;
    }

    static String fileName(WebResponse r) {
        String cd = header(r, "content-disposition");
        String name = null;
        if (cd != null) {
            Matcher m = FILENAME_STAR.matcher(cd);
            if (m.find()) {
                try {
                    name = URLDecoder.decode(m.group(1).trim(), "UTF-8");
                } catch (Exception ignored) {
                }
            }
            if (name == null) {
                m = FILENAME.matcher(cd);
                if (m.find()) name = m.group(1).trim();
            }
        }
        if (name == null || name.isEmpty()) {
            String path = Uri.parse(r.uri).getLastPathSegment();
            name = path == null || path.isEmpty() ? "下载-" + System.currentTimeMillis() : path;
        }
        return name.replaceAll("[\\\\/:*?\"<>|]", "_");
    }

    private static Uri write(Context ctx, String name, String mime, InputStream in) throws Exception {
        if (Build.VERSION.SDK_INT >= 29) {
            ContentResolver cr = ctx.getContentResolver();
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            Uri uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            if (uri == null) throw new IllegalStateException("系统不让存");
            try (OutputStream out = cr.openOutputStream(uri)) {
                copy(in, out);
            }
            return uri;
        }
        File dir = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (dir == null) dir = new File(ctx.getFilesDir(), "downloads");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IllegalStateException("没法建下载目录");
        File f = new File(dir, name);
        try (OutputStream out = new FileOutputStream(f)) {
            copy(in, out);
        }
        return Uri.fromFile(f);
    }

    private static void copy(InputStream in, OutputStream out) throws Exception {
        if (out == null) throw new IllegalStateException("打不开文件");
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) >= 0) out.write(buf, 0, n);
    }
}
