package com.yuzu.store;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.DatePickerDialog;
import android.app.TimePickerDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.provider.MediaStore;
import android.text.InputType;
import android.widget.EditText;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import org.mozilla.geckoview.AllowOrDeny;
import org.mozilla.geckoview.GeckoResult;
import org.mozilla.geckoview.GeckoSession;
import org.mozilla.geckoview.GeckoSession.PromptDelegate;

import java.io.File;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 页面里的对话框：alert / confirm / prompt、下拉框、日期时间、上传文件（含拍照）、离开页面确认、弹出窗口。
 * GeckoView 不自带这些界面，外壳不接的话下拉框点不开、日期选不了。
 */
final class Prompts implements PromptDelegate {
    static final int REQUEST_FILE = 41;
    static final int REQUEST_CAMERA = 42;

    private final MainActivity activity;
    private FilePrompt pendingFile;
    private Reply pendingFileResult;
    private Uri pendingCameraUri;

    Prompts(MainActivity activity) {
        this.activity = activity;
    }

    /** 一个对话框只回一次（点按钮后对话框关闭还会触发取消回调；GeckoResult 回两次会抛错） */
    private static final class Reply {
        final GeckoResult<PromptResponse> result = new GeckoResult<>();
        private final AtomicBoolean done = new AtomicBoolean(false);

        void send(PromptResponse r) {
            if (done.compareAndSet(false, true)) result.complete(r);
        }
    }

    private AlertDialog.Builder builder() {
        return new AlertDialog.Builder(activity, android.R.style.Theme_Material_Light_Dialog_Alert);
    }

    private static boolean has(String s) {
        return s != null && !s.isEmpty();
    }

    @Override
    public GeckoResult<PromptResponse> onAlertPrompt(GeckoSession session, AlertPrompt prompt) {
        Reply res = new Reply();
        AlertDialog.Builder b = builder().setMessage(prompt.message).setPositiveButton("好", (d, w) -> res.send(prompt.dismiss()));
        if (has(prompt.title)) b.setTitle(prompt.title);
        b.setOnCancelListener(d -> res.send(prompt.dismiss()));
        b.show();
        return res.result;
    }

    @Override
    public GeckoResult<PromptResponse> onButtonPrompt(GeckoSession session, ButtonPrompt prompt) {
        Reply res = new Reply();
        AlertDialog.Builder b = builder().setMessage(prompt.message)
                .setPositiveButton("确定", (d, w) -> res.send(prompt.confirm(ButtonPrompt.Type.POSITIVE)))
                .setNegativeButton("取消", (d, w) -> res.send(prompt.confirm(ButtonPrompt.Type.NEGATIVE)));
        if (has(prompt.title)) b.setTitle(prompt.title);
        b.setOnCancelListener(d -> res.send(prompt.dismiss()));
        b.show();
        return res.result;
    }

    @Override
    public GeckoResult<PromptResponse> onTextPrompt(GeckoSession session, TextPrompt prompt) {
        Reply res = new Reply();
        EditText input = new EditText(activity);
        input.setSingleLine(true);
        if (prompt.defaultValue != null) input.setText(prompt.defaultValue);
        AlertDialog.Builder b = builder().setMessage(prompt.message).setView(input)
                .setPositiveButton("确定", (d, w) -> res.send(prompt.confirm(input.getText().toString())))
                .setNegativeButton("取消", (d, w) -> res.send(prompt.dismiss()));
        if (has(prompt.title)) b.setTitle(prompt.title);
        b.setOnCancelListener(d -> res.send(prompt.dismiss()));
        b.show();
        return res.result;
    }

    /** 下拉框：分组摊平，分组名与分隔线不能选 */
    @Override
    public GeckoResult<PromptResponse> onChoicePrompt(GeckoSession session, ChoicePrompt prompt) {
        Reply res = new Reply();
        List<ChoicePrompt.Choice> flat = new ArrayList<>();
        flatten(prompt.choices, flat);
        List<ChoicePrompt.Choice> selectable = new ArrayList<>();
        List<String> labels = new ArrayList<>();
        for (ChoicePrompt.Choice c : flat) {
            if (c.separator || c.disabled || c.items != null) continue;
            selectable.add(c);
            labels.add(c.label == null ? "" : c.label);
        }
        String[] items = labels.toArray(new String[0]);
        AlertDialog.Builder b = builder();
        if (has(prompt.title)) b.setTitle(prompt.title);
        if (prompt.type == ChoicePrompt.Type.MULTIPLE) {
            boolean[] checked = new boolean[selectable.size()];
            for (int i = 0; i < checked.length; i++) checked[i] = selectable.get(i).selected;
            b.setMultiChoiceItems(items, checked, (d, which, isChecked) -> checked[which] = isChecked)
                    .setPositiveButton("确定", (d, w) -> {
                        List<String> ids = new ArrayList<>();
                        for (int i = 0; i < checked.length; i++) if (checked[i]) ids.add(selectable.get(i).id);
                        res.send(prompt.confirm(ids.toArray(new String[0])));
                    })
                    .setNegativeButton("取消", (d, w) -> res.send(prompt.dismiss()));
        } else {
            int current = -1;
            for (int i = 0; i < selectable.size(); i++) if (selectable.get(i).selected) current = i;
            b.setSingleChoiceItems(items, current, (d, which) -> {
                res.send(prompt.confirm(selectable.get(which)));
                d.dismiss();
            });
        }
        b.setOnCancelListener(d -> {
            res.send(prompt.dismiss());
        });
        b.show();
        return res.result;
    }

    private static void flatten(ChoicePrompt.Choice[] choices, List<ChoicePrompt.Choice> out) {
        if (choices == null) return;
        for (ChoicePrompt.Choice c : choices) {
            out.add(c);
            if (c.items != null) flatten(c.items, out);
        }
    }

    /** 日期时间：值按 HTML 的格式回（yyyy-MM-dd、yyyy-MM、HH:mm、yyyy-MM-ddTHH:mm），「清除」回空 */
    @Override
    public GeckoResult<PromptResponse> onDateTimePrompt(GeckoSession session, DateTimePrompt prompt) {
        Reply res = new Reply();
        final int type = prompt.type;
        Calendar cal = Calendar.getInstance();
        String v = prompt.defaultValue == null ? "" : prompt.defaultValue;
        try {
            if (type == DateTimePrompt.Type.TIME && v.length() >= 5) {
                cal.set(Calendar.HOUR_OF_DAY, Integer.parseInt(v.substring(0, 2)));
                cal.set(Calendar.MINUTE, Integer.parseInt(v.substring(3, 5)));
            } else if (v.length() >= 7) {
                cal.set(Calendar.YEAR, Integer.parseInt(v.substring(0, 4)));
                cal.set(Calendar.MONTH, Integer.parseInt(v.substring(5, 7)) - 1);
                if (v.length() >= 10 && v.charAt(7) == '-') cal.set(Calendar.DAY_OF_MONTH, Integer.parseInt(v.substring(8, 10)));
                if (v.length() >= 16 && v.charAt(10) == 'T') {
                    cal.set(Calendar.HOUR_OF_DAY, Integer.parseInt(v.substring(11, 13)));
                    cal.set(Calendar.MINUTE, Integer.parseInt(v.substring(14, 16)));
                }
            }
        } catch (RuntimeException ignored) {
            // 默认值格式不认识：从今天开始选
        }
        if (type == DateTimePrompt.Type.TIME) {
            TimePickerDialog t = new TimePickerDialog(activity, android.R.style.Theme_Material_Light_Dialog_Alert,
                    (view, h, m) -> res.send(prompt.confirm(String.format(Locale.ROOT, "%02d:%02d", h, m))),
                    cal.get(Calendar.HOUR_OF_DAY), cal.get(Calendar.MINUTE), true);
            t.setButton(TimePickerDialog.BUTTON_NEUTRAL, "清除", (d, w) -> res.send(prompt.confirm("")));
            t.setOnCancelListener(d -> {
                res.send(prompt.dismiss());
            });
            t.show();
            return res.result;
        }
        DatePickerDialog dp = new DatePickerDialog(activity, android.R.style.Theme_Material_Light_Dialog_Alert, (view, y, mo, day) -> {
            if (type == DateTimePrompt.Type.MONTH) {
                res.send(prompt.confirm(String.format(Locale.ROOT, "%04d-%02d", y, mo + 1)));
            } else if (type == DateTimePrompt.Type.WEEK) {
                Calendar c = Calendar.getInstance(Locale.ROOT);
                c.setMinimalDaysInFirstWeek(4);
                c.setFirstDayOfWeek(Calendar.MONDAY);
                c.set(y, mo, day);
                res.send(prompt.confirm(String.format(Locale.ROOT, "%04d-W%02d", c.getWeekYear(), c.get(Calendar.WEEK_OF_YEAR))));
            } else if (type == DateTimePrompt.Type.DATETIME_LOCAL) {
                TimePickerDialog t = new TimePickerDialog(activity, android.R.style.Theme_Material_Light_Dialog_Alert,
                        (v2, h, m) -> res.send(prompt.confirm(String.format(Locale.ROOT, "%04d-%02d-%02dT%02d:%02d", y, mo + 1, day, h, m))),
                        cal.get(Calendar.HOUR_OF_DAY), cal.get(Calendar.MINUTE), true);
                t.setOnCancelListener(d -> {
                    res.send(prompt.dismiss());
                });
                t.show();
            } else {
                res.send(prompt.confirm(String.format(Locale.ROOT, "%04d-%02d-%02d", y, mo + 1, day)));
            }
        }, cal.get(Calendar.YEAR), cal.get(Calendar.MONTH), cal.get(Calendar.DAY_OF_MONTH));
        dp.setButton(DatePickerDialog.BUTTON_NEUTRAL, "清除", (d, w) -> res.send(prompt.confirm("")));
        dp.setOnCancelListener(d -> {
            res.send(prompt.dismiss());
        });
        dp.show();
        return res.result;
    }

    /** 上传：带 capture 的图片输入直接开相机（拍照上传凭证、照片），否则让人选文件 */
    @Override
    public GeckoResult<PromptResponse> onFilePrompt(GeckoSession session, FilePrompt prompt) {
        if (pendingFileResult != null) return GeckoResult.fromValue(prompt.dismiss());
        Reply res = new Reply();
        pendingFile = prompt;
        pendingFileResult = res;
        boolean images = false;
        if (prompt.mimeTypes != null) {
            for (String m : prompt.mimeTypes) if (m != null && m.startsWith("image/")) images = true;
        }
        if (images && prompt.capture != FilePrompt.Capture.NONE) {
            activity.withCameraPermission(granted -> {
                if (granted) openCamera();
                else openPicker();
            });
        } else {
            openPicker();
        }
        return res.result;
    }

    private void openPicker() {
        FilePrompt prompt = pendingFile;
        if (prompt == null) return;
        Intent i = new Intent(Intent.ACTION_GET_CONTENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        String[] types = prompt.mimeTypes == null ? new String[0] : prompt.mimeTypes;
        List<String> mimes = new ArrayList<>();
        for (String t : types) if (t != null && t.contains("/")) mimes.add(t);
        i.setType(mimes.size() == 1 ? mimes.get(0) : "*/*");
        if (mimes.size() > 1) i.putExtra(Intent.EXTRA_MIME_TYPES, mimes.toArray(new String[0]));
        if (prompt.type == FilePrompt.Type.MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        try {
            activity.startActivityForResult(Intent.createChooser(i, "选择文件"), REQUEST_FILE);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(activity, "这台设备没有选文件的程序", Toast.LENGTH_LONG).show();
            finishFile(null);
        }
    }

    private void openCamera() {
        try {
            File dir = new File(activity.getCacheDir(), "camera");
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IllegalStateException("没法建照片目录");
            File photo = new File(dir, "photo-" + System.currentTimeMillis() + ".jpg");
            pendingCameraUri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".files", photo);
            Intent i = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            i.putExtra(MediaStore.EXTRA_OUTPUT, pendingCameraUri);
            i.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            activity.startActivityForResult(i, REQUEST_CAMERA);
        } catch (Throwable e) {
            pendingCameraUri = null;
            openPicker();
        }
    }

    /** MainActivity.onActivityResult 转过来 */
    boolean onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQUEST_CAMERA) {
            Uri photo = pendingCameraUri;
            pendingCameraUri = null;
            finishFile(resultCode == Activity.RESULT_OK && photo != null ? new Uri[]{photo} : null);
            return true;
        }
        if (requestCode != REQUEST_FILE) return false;
        Uri[] uris = null;
        if (resultCode == Activity.RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                uris = new Uri[data.getClipData().getItemCount()];
                for (int i = 0; i < uris.length; i++) uris[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) {
                uris = new Uri[]{data.getData()};
            }
        }
        finishFile(uris);
        return true;
    }

    private void finishFile(Uri[] uris) {
        FilePrompt prompt = pendingFile;
        Reply res = pendingFileResult;
        pendingFile = null;
        pendingFileResult = null;
        if (prompt == null || res == null) return;
        try {
            if (uris == null || uris.length == 0) res.send(prompt.dismiss());
            else if (uris.length == 1 || prompt.type != FilePrompt.Type.MULTIPLE) res.send(prompt.confirm(activity, uris[0]));
            else res.send(prompt.confirm(activity, uris));
        } catch (Throwable e) {
            Toast.makeText(activity, "读不了选的文件：" + e.getMessage(), Toast.LENGTH_LONG).show();
            res.send(prompt.dismiss());
        }
    }

    /** 门店系统自己的弹出窗口（打印页、F7 杯贴）都放行；别的网站的弹窗不放 */
    @Override
    public GeckoResult<PromptResponse> onPopupPrompt(GeckoSession session, PopupPrompt prompt) {
        boolean ours = prompt.targetUri == null || prompt.targetUri.isEmpty() || prompt.targetUri.startsWith("about:")
                || StoreConfig.sameOrigin(prompt.targetUri, activity.serverOrigin());
        return GeckoResult.fromValue(prompt.confirm(ours ? AllowOrDeny.ALLOW : AllowOrDeny.DENY));
    }

    @Override
    public GeckoResult<PromptResponse> onBeforeUnloadPrompt(GeckoSession session, BeforeUnloadPrompt prompt) {
        Reply res = new Reply();
        builder().setTitle("离开这一页？").setMessage("还没提交的内容会丢。")
                .setPositiveButton("离开", (d, w) -> res.send(prompt.confirm(AllowOrDeny.ALLOW)))
                .setNegativeButton("留下", (d, w) -> res.send(prompt.confirm(AllowOrDeny.DENY)))
                .setOnCancelListener(d -> res.send(prompt.confirm(AllowOrDeny.DENY)))
                .show();
        return res.result;
    }

    @Override
    public GeckoResult<PromptResponse> onRepostConfirmPrompt(GeckoSession session, RepostConfirmPrompt prompt) {
        Reply res = new Reply();
        builder().setTitle("重新提交？").setMessage("刷新这一页会把刚才的表单再提交一次。")
                .setPositiveButton("重新提交", (d, w) -> res.send(prompt.confirm(AllowOrDeny.ALLOW)))
                .setNegativeButton("不要", (d, w) -> res.send(prompt.confirm(AllowOrDeny.DENY)))
                .setOnCancelListener(d -> res.send(prompt.confirm(AllowOrDeny.DENY)))
                .show();
        return res.result;
    }

    /** 输入框要数字键盘之类不在这里；留一个文字输入的工具给设置页用 */
    static EditText field(Activity a, String value, boolean number) {
        EditText e = new EditText(a);
        e.setSingleLine(true);
        e.setText(value);
        if (number) e.setInputType(InputType.TYPE_CLASS_NUMBER);
        return e;
    }
}
