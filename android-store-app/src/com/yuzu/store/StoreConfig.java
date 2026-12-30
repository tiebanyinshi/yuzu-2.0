package com.yuzu.store;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;

import java.util.Locale;

/**
 * 这台设备上的外壳设置（记在本机，不进页面、不上传）。门店系统地址与它是哪套实例在第一次打开时填并核对（见 MainActivity）。
 */
final class StoreConfig {
    static final String PREFS = "yuzu_store";
    static final int DEFAULT_BRIDGE_PORT = 17890;
    static final int DEFAULT_RELAY_PORT = 9100;

    private final SharedPreferences p;

    StoreConfig(Context context) {
        p = context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** 门店系统的地址（只到源：协议 + 主机 + 端口）；空 = 还没设 */
    String serverOrigin() {
        String saved = p.getString("server", null);
        if (saved != null) return saved;
        String fromBuild = originOf(BuildConfig.DEFAULT_SERVER_URL);
        return fromBuild == null ? "" : fromBuild;
    }

    /** 第一次核对时看到的实例（prod、test、demo…）；之后每次打开都要对得上 */
    String expectedInstance() {
        return p.getString("instance", "");
    }

    /** 核对过实例的门店系统地址；还没核对（第一次打开、打包时写的默认地址还没确认）返回空。桥、更新、权限都只认这个 */
    String confirmedOrigin() {
        return expectedInstance().isEmpty() ? "" : serverOrigin();
    }

    void setServer(String origin, String instance) {
        p.edit().putString("server", origin).putString("instance", instance).remove("mismatch_instance").apply();
    }

    /** 上次核对时读到、和记下的对不上的实例；空 = 没挡着。重开外壳、断网都不清，读到对上的实例或人重新核对才清 */
    String mismatchInstance() {
        return p.getString("mismatch_instance", "");
    }

    void setMismatch(String actual) {
        p.edit().putString("mismatch_instance", actual == null ? "" : actual).apply();
    }

    void clearMismatch() {
        p.edit().remove("mismatch_instance").apply();
    }

    String terminalName() {
        String saved = p.getString("terminal", "");
        if (!saved.isEmpty()) return saved;
        String model = (Build.MODEL == null ? "ANDROID" : Build.MODEL).replaceAll("[^A-Za-z0-9_-]", "");
        String name = "AND-" + (model.isEmpty() ? "DEVICE" : model.toUpperCase(Locale.ROOT));
        return name.length() > 32 ? name.substring(0, 32) : name;
    }

    String readerKey() {
        String k = p.getString("reader_key", "rc300");
        return k.isEmpty() ? "rc300" : k;
    }

    int baud() {
        return p.getInt("baud", 9600);
    }

    /** 读卡器报文的卡号格式：auto / text / hex（src/shared/card-frames.ts） */
    String cardFormat() {
        return p.getString("card_format", "auto");
    }

    int bridgePort() {
        return p.getInt("bridge_port", DEFAULT_BRIDGE_PORT);
    }

    /** 页面上点「打印」时，窄单据（小票、标签）直接打到机身打印机，不弹系统打印 */
    boolean silentPrint() {
        return p.getBoolean("silent_print", true);
    }

    /** 机身打印机当网口打印机用（服务器直连）：默认关，要在设置里打开并登记到后台 */
    boolean relayEnabled() {
        return p.getBoolean("relay", false);
    }

    int relayPort() {
        return p.getInt("relay_port", DEFAULT_RELAY_PORT);
    }

    /** 中继只收这些来源 IP（逗号隔开）；空 = 都收（与 usb-print-relay 一样） */
    String relayAllow() {
        return p.getString("relay_allow", "");
    }

    /** 多台打印机固定端口映射（如 9100=04B8:0E28;9101=0FE6:811E）；空 = 从中继起始端口起自动分配 */
    String relayMap() {
        return p.getString("relay_map", "");
    }

    boolean autostart() {
        return p.getBoolean("autostart", true);
    }

    boolean keepScreenOn() {
        return p.getBoolean("keep_screen_on", true);
    }

    boolean fullscreen() {
        return p.getBoolean("fullscreen", false);
    }

    boolean autoUpdate() {
        return p.getBoolean("auto_update", true);
    }

    SharedPreferences.Editor edit() {
        return p.edit();
    }

    SharedPreferences prefs() {
        return p;
    }

    /** "https://a.b:8443/x?y" → "https://a.b:8443"；不是 http(s) 的返回 null */
    static String originOf(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.isEmpty()) return null;
        if (!s.contains("://")) s = "https://" + s;
        Uri u = Uri.parse(s);
        String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
        String host = u.getHost();
        if (!("http".equals(scheme) || "https".equals(scheme)) || host == null || host.isEmpty()) return null;
        int port = u.getPort();
        boolean defaultPort = port < 0 || ("https".equals(scheme) && port == 443) || ("http".equals(scheme) && port == 80);
        return scheme + "://" + host.toLowerCase(Locale.ROOT) + (defaultPort ? "" : ":" + port);
    }

    /** 两个地址是不是同一个源 */
    static boolean sameOrigin(String a, String b) {
        String oa = originOf(a);
        return oa != null && oa.equals(originOf(b));
    }
}
