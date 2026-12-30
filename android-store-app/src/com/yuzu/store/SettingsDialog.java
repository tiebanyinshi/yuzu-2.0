package com.yuzu.store;

import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.text.InputType;
import android.util.TypedValue;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.nio.charset.Charset;
import java.util.List;

/**
 * 外壳设置（左上角连点 5 下或按菜单键）：看状态、改这台设备的硬件设置（含商米 D3 外接 USB 打印机与自动出单中继）、检查更新。
 * 门店系统地址改走 MainActivity.showSetup（要重新核对实例）。只改这台设备，不碰门店系统里的任何数据。
 */
final class SettingsDialog {
    private SettingsDialog() {
    }

    static void show(MainActivity a) {
        StoreConfig c = new StoreConfig(a);
        Hardware hw = Hardware.get(a);
        ShellUpdater up = ShellUpdater.get(a);

        LinearLayout box = new LinearLayout(a);
        box.setOrientation(LinearLayout.VERTICAL);
        int pad = a.dp(20);
        box.setPadding(pad, a.dp(8), pad, a.dp(8));

        String inst = c.expectedInstance();
        box.addView(label(a, "柚子门店 " + BuildConfig.VERSION_NAME + "（" + BuildConfig.VERSION_CODE + " · " + BuildConfig.ABI + " · GeckoView " + BuildConfig.GECKOVIEW_VERSION + "）\n门店系统："
                + (c.serverOrigin().isEmpty() ? "还没设" : c.serverOrigin()) + (inst.isEmpty() ? "" : "（" + Engine.instanceLabel(inst) + "）")));
        TextView status = label(a, hw.statusText() + "\n外壳更新：" + up.status());
        status.setTextIsSelectable(true);
        box.addView(status);

        box.addView(section(a, "读卡器（USB 串口）"));
        EditText terminal = field(a, box, "这台终端的名字（报给页面，只显示用）", c.terminalName(), false);
        EditText readerKey = field(a, box, "读卡器设备键（与后台「设备」登记的设备键一致）", c.readerKey(), false);
        EditText baud = field(a, box, "波特率", String.valueOf(c.baud()), true);
        EditText format = field(a, box, "卡号格式：auto 自动 / text 原样文字 / hex 十六进制", c.cardFormat(), false);
        EditText bridgePort = field(a, box, "设备服务端口（页面「本机终端」里的地址要一致）", String.valueOf(c.bridgePort()), true);

        box.addView(section(a, "打印机与自动出单中继（机身 / 商米 D3 外接 USB）"));
        CheckBox silent = check(a, box, "页面上点打印时，小票、标签直接静默打到机身或外接 USB 小票机（A4 照旧弹系统打印）", c.silentPrint());
        CheckBox relay = check(a, box, "开启打印中继（系统下单自动出单）：把机身或外接 USB 打印机转为网口打印机，后台「设备」填本机局域网 IP + 端口", c.relayEnabled());
        EditText relayPort = field(a, box, "中继起始端口（默认 9100；同一台接多台 USB 打印机时依次 9100、9101…）", String.valueOf(c.relayPort()), true);
        EditText relayMap = field(a, box, "固定端口映射（选填，防多台 USB 打印机重启对调，例 9100=04B8:0E28;9101=0FE6:811E，空 = 自动分配）", c.relayMap(), false);
        EditText relayAllow = field(a, box, "只收这些服务器 IP（逗号隔开，空 = 不限）", c.relayAllow(), false);

        box.addView(action(a, "一键固定当前已连接打印机的端口分配", () -> {
            int base = parseInt(relayPort, StoreConfig.DEFAULT_RELAY_PORT, 65535);
            String suggested = hw.buildCurrentRelayMap(base);
            if (suggested.isEmpty()) {
                Toast.makeText(a, "当前还没检测到机身或外接 USB 打印机，请插好开机后再点", Toast.LENGTH_LONG).show();
            } else {
                relayMap.setText(suggested);
                Toast.makeText(a, "已填入固定映射：" + suggested + "（点右下角「保存」生效）", Toast.LENGTH_LONG).show();
            }
        }));
        box.addView(action(a, "重新扫描 / 申请外接 USB 打印机权限", () -> {
            UsbPrinters up2 = hw.usbPrinters();
            if (up2 != null) up2.rescan(true);
            a.getWindow().getDecorView().postDelayed(() -> status.setText(hw.statusText() + "\n外壳更新：" + up.status()), 600);
            Toast.makeText(a, "已触发 USB 打印机扫描，若弹出系统授权请勾选「默认」并点允许", Toast.LENGTH_LONG).show();
        }));
        if (hw.printer().available()) {
            box.addView(action(a, "机身打印机打一张测试单", () -> new Thread(() -> {
                String err = hw.printer().printRaw(testSlip(c, "机身打印机"));
                a.runOnUiThread(() -> Toast.makeText(a, err == null ? "机身测试单已打出" : "没打出：" + err, Toast.LENGTH_LONG).show());
            }, "yuzu-test-inner-print").start()));
        }
        UsbPrinters usbList = hw.usbPrinters();
        List<UsbPrinters.Entry> entries = usbList == null ? null : usbList.listEntries();
        if (entries != null) {
            for (final UsbPrinters.Entry entry : entries) {
                box.addView(action(a, "外接测试打印：" + entry.info.label, () -> new Thread(() -> {
                    String err = usbList.printRawTo(entry, testSlip(c, entry.info.label));
                    a.runOnUiThread(() -> Toast.makeText(a, err == null ? "测试单已发往 " + entry.info.label : "没打出：" + err, Toast.LENGTH_LONG).show());
                }, "yuzu-test-usb-print").start()));
            }
        }

        box.addView(section(a, "这台设备"));
        CheckBox autostart = check(a, box, "开机自动打开", c.autostart());
        CheckBox screenOn = check(a, box, "屏幕常亮", c.keepScreenOn());
        CheckBox fullscreen = check(a, box, "全屏（隐藏状态栏和导航栏）", c.fullscreen());
        CheckBox autoUpdate = check(a, box, "自动更新外壳（没人用时安装）", c.autoUpdate());

        box.addView(section(a, "操作"));
        AlertDialog[] holder = new AlertDialog[1];
        box.addView(action(a, "改门店系统地址（要重新核对实例）", () -> {
            holder[0].dismiss();
            a.showSetup(c.serverOrigin());
        }));
        box.addView(action(a, "重新加载页面", () -> {
            holder[0].dismiss();
            a.reloadPage();
        }));
        box.addView(action(a, "检查外壳更新", () -> {
            up.checkIfDue(true);
            Toast.makeText(a, "正在检查，过一会儿再打开设置看结果", Toast.LENGTH_SHORT).show();
        }));
        if (up.hasReady()) {
            box.addView(action(a, "立即安装已下载的新版", () -> {
                holder[0].dismiss();
                up.installNow();
                Toast.makeText(a, "正在安装，装好后自己重开", Toast.LENGTH_SHORT).show();
            }));
        }
        if (!up.canInstall() && Build.VERSION.SDK_INT >= 26) {
            box.addView(action(a, "允许柚子门店安装更新（系统设置）", () -> open(a, new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + a.getPackageName())))));
        }
        if (Build.VERSION.SDK_INT >= 29 && !Settings.canDrawOverlays(a)) {
            box.addView(action(a, "允许开机、更新后自动打开（显示在其他应用上层）", () -> open(a, new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + a.getPackageName())))));
        }

        ScrollView scroll = new ScrollView(a);
        scroll.addView(box);
        holder[0] = new AlertDialog.Builder(a, android.R.style.Theme_Material_Light_Dialog_Alert)
                .setTitle("外壳设置")
                .setView(scroll)
                .setPositiveButton("保存", (d, w) -> {
                    c.edit()
                            .putString("terminal", terminal.getText().toString().trim())
                            .putString("reader_key", readerKey.getText().toString().trim().replaceAll("[^A-Za-z0-9_-]", ""))
                            .putInt("baud", parseInt(baud, 9600, 4_000_000))
                            .putString("card_format", normalizeFormat(format.getText().toString()))
                            .putInt("bridge_port", parseInt(bridgePort, StoreConfig.DEFAULT_BRIDGE_PORT, 65535))
                            .putBoolean("silent_print", silent.isChecked())
                            .putBoolean("relay", relay.isChecked())
                            .putInt("relay_port", parseInt(relayPort, StoreConfig.DEFAULT_RELAY_PORT, 65535))
                            .putString("relay_map", relayMap.getText().toString().trim())
                            .putString("relay_allow", relayAllow.getText().toString().trim())
                            .putBoolean("autostart", autostart.isChecked())
                            .putBoolean("keep_screen_on", screenOn.isChecked())
                            .putBoolean("fullscreen", fullscreen.isChecked())
                            .putBoolean("auto_update", autoUpdate.isChecked())
                            .apply();
                    hw.restart(c);
                    a.applyWindowFlags();
                    Toast.makeText(a, "已保存", Toast.LENGTH_SHORT).show();
                })
                .setNegativeButton("关闭", null)
                .show();
    }

    private static String normalizeFormat(String s) {
        String v = s.trim().toLowerCase(java.util.Locale.ROOT);
        return "text".equals(v) || "hex".equals(v) ? v : "auto";
    }

    private static int parseInt(EditText e, int fallback, int max) {
        try {
            int v = Integer.parseInt(e.getText().toString().trim());
            return v > 0 && v <= max ? v : fallback;
        } catch (NumberFormatException ex) {
            return fallback;
        }
    }

    private static void open(MainActivity a, Intent i) {
        try {
            a.startActivity(i);
        } catch (Throwable e) {
            Toast.makeText(a, "这台设备打不开这个设置页", Toast.LENGTH_LONG).show();
        }
    }

    /** 测试单：ESC/POS，GB18030 汉字 + 切刀 */
    static byte[] testSlip(StoreConfig c, String targetLabel) {
        String text = "柚子门店 测试单\n外壳 " + BuildConfig.VERSION_NAME + "\n终端 " + c.terminalName()
                + "\n打印机 " + targetLabel + "\n" + BridgeServer.isoNow() + "\n\n\n\n";
        byte[] body = text.getBytes(Charset.forName("GB18030"));
        byte[] out = new byte[body.length + 6];
        out[0] = 0x1b;
        out[1] = 0x40;
        System.arraycopy(body, 0, out, 2, body.length);
        out[out.length - 4] = 0x1d;
        out[out.length - 3] = 0x56;
        out[out.length - 2] = 0x42;
        out[out.length - 1] = 0x00;
        return out;
    }

    private static TextView label(MainActivity a, String s) {
        TextView t = new TextView(a);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        t.setPadding(0, a.dp(6), 0, a.dp(6));
        return t;
    }

    private static TextView section(MainActivity a, String s) {
        TextView t = label(a, s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        t.setTextColor(0xFF24493A);
        t.setPadding(0, a.dp(16), 0, a.dp(4));
        return t;
    }

    private static EditText field(MainActivity a, LinearLayout box, String hint, String value, boolean number) {
        box.addView(label(a, hint));
        EditText e = Prompts.field(a, value, number);
        if (number) e.setInputType(InputType.TYPE_CLASS_NUMBER);
        box.addView(e);
        return e;
    }

    private static CheckBox check(MainActivity a, LinearLayout box, String text, boolean value) {
        CheckBox cb = new CheckBox(a);
        cb.setText(text);
        cb.setChecked(value);
        cb.setMinHeight(a.dp(48));
        box.addView(cb);
        return cb;
    }

    private static Button action(MainActivity a, String text, Runnable r) {
        Button b = new Button(a);
        b.setText(text);
        b.setAllCaps(false);
        b.setOnClickListener(v -> r.run());
        return b;
    }
}
