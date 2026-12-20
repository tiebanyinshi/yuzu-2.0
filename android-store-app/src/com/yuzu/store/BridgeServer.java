package com.yuzu.store;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.regex.Pattern;

/**
 * 本机设备服务（「桥」，docs/HARDWARE.md 第 3 节、src/shared/devices.ts 的 parseBridgeMessage）：在 ws://127.0.0.1:17890 上给门店页面发
 * hello / status / card / error，收 ping 回 pong。与主线浏览器测通的模拟桥（src/server/devices/mock-bridge.ts）同一套报文。
 *
 * 只听本机回环地址；只接门店系统那个源的页面（Origin 对不上、Host 不是本机的一律 403），别的网页连不上来读卡号。
 * 不依赖 Android 类与 org.json（报文自己拼），test/BridgeCheck.java 在普通 JVM 上测握手与报文。
 */
final class BridgeServer {
    private static final String GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    private static final int MAX_HEADER = 8192;
    private static final int MAX_FRAME = 64 * 1024;
    private static final Pattern PING = Pattern.compile("\"type\"\\s*:\\s*\"ping\"");

    /** 桥报给页面的一台设备 */
    static final class Device {
        final String key;
        final String kind;
        final String status;
        final String code;

        Device(String key, String kind, String status, String code) {
            this.key = key;
            this.kind = kind;
            this.status = status;
            this.code = code;
        }
    }

    interface DeviceSource {
        List<Device> devices();
    }

    private final int port;
    private final String allowedOrigin;
    private final String terminal;
    private final String version;
    private final DeviceSource source;
    private final List<Client> clients = new CopyOnWriteArrayList<>();
    private ServerSocket server;
    volatile String lastRejected = "";

    BridgeServer(int port, String allowedOrigin, String terminal, String version, DeviceSource source) {
        this.port = port;
        this.allowedOrigin = allowedOrigin;
        this.terminal = terminal.length() > 32 ? terminal.substring(0, 32) : terminal;
        this.version = version;
        this.source = source;
    }

    int port() {
        return server != null ? server.getLocalPort() : port;
    }

    int clientCount() {
        return clients.size();
    }

    void start() throws IOException {
        server = new ServerSocket();
        server.setReuseAddress(true);
        server.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), port));
        Thread t = new Thread(this::acceptLoop, "yuzu-bridge");
        t.setDaemon(true);
        t.start();
    }

    void stop() {
        try {
            if (server != null) server.close();
        } catch (IOException ignored) {
        }
        for (Client c : clients) c.close();
        clients.clear();
    }

    private void acceptLoop() {
        while (!server.isClosed()) {
            try {
                Socket s = server.accept();
                Thread t = new Thread(() -> serve(s), "yuzu-bridge-conn");
                t.setDaemon(true);
                t.start();
            } catch (IOException ignored) {
                // 关掉了或一次接收失败：循环条件会判断
            }
        }
    }

    // ── 发给页面的报文 ──

    static String isoNow() {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(new Date());
    }

    /** JSON 字符串字面量 */
    static String q(String v) {
        StringBuilder sb = new StringBuilder(v.length() + 2).append('"');
        for (int i = 0; i < v.length(); i++) {
            char c = v.charAt(i);
            if (c == '"' || c == '\\') sb.append('\\').append(c);
            else if (c < 0x20) sb.append(String.format(Locale.ROOT, "\\u%04x", (int) c));
            else sb.append(c);
        }
        return sb.append('"').toString();
    }

    String helloJson() {
        StringBuilder devices = new StringBuilder();
        for (Device d : source.devices()) {
            if (devices.length() > 0) devices.append(',');
            devices.append("{\"key\":").append(q(d.key)).append(",\"kind\":").append(q(d.kind)).append(",\"status\":").append(q(d.status));
            if (d.code != null) devices.append(",\"code\":").append(q(d.code));
            devices.append('}');
        }
        return "{\"v\":1,\"type\":\"hello\",\"bridge\":{\"terminal\":" + q(terminal) + ",\"version\":" + q(version) + "},\"devices\":[" + devices + "]}";
    }

    void sendStatus(String key, String status, String code) {
        broadcast("{\"v\":1,\"type\":\"status\",\"key\":" + q(key) + ",\"status\":" + q(status) + (code != null ? ",\"code\":" + q(code) : "") + "}");
    }

    void sendCard(String key, String cardNo) {
        broadcast("{\"v\":1,\"type\":\"card\",\"key\":" + q(key) + ",\"cardNo\":" + q(cardNo) + ",\"at\":" + q(isoNow()) + "}");
    }

    void sendError(String key, String code, String message) {
        String m = message.length() > 200 ? message.substring(0, 200) : message;
        broadcast("{\"v\":1,\"type\":\"error\"" + (key != null ? ",\"key\":" + q(key) : "") + ",\"code\":" + q(code) + ",\"message\":" + q(m) + ",\"at\":" + q(isoNow()) + "}");
    }

    void broadcast(String text) {
        for (Client c : clients) c.sendText(text);
    }

    // ── 握手与帧 ──

    private final class Client {
        final Socket socket;
        final OutputStream out;

        Client(Socket socket, OutputStream out) {
            this.socket = socket;
            this.out = out;
        }

        synchronized void sendText(String text) {
            try {
                out.write(frame(0x1, text.getBytes(StandardCharsets.UTF_8)));
                out.flush();
            } catch (IOException e) {
                close();
            }
        }

        synchronized void sendFrame(int opcode, byte[] payload) {
            try {
                out.write(frame(opcode, payload));
                out.flush();
            } catch (IOException e) {
                close();
            }
        }

        void close() {
            clients.remove(this);
            try {
                socket.close();
            } catch (IOException ignored) {
            }
        }
    }

    /** 读 HTTP 请求头（到空行为止），超长或断开返回 null */
    private static String readHeaders(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int state = 0;
        while (buf.size() < MAX_HEADER) {
            int b = in.read();
            if (b < 0) return null;
            buf.write(b);
            if (b == '\r' && (state == 0 || state == 2)) state++;
            else if (b == '\n' && (state == 1 || state == 3)) state++;
            else state = 0;
            if (state == 4) return new String(buf.toByteArray(), StandardCharsets.ISO_8859_1);
        }
        return null;
    }

    static String header(String headers, String name) {
        for (String line : headers.split("\r\n")) {
            int i = line.indexOf(':');
            if (i > 0 && line.substring(0, i).trim().equalsIgnoreCase(name)) return line.substring(i + 1).trim();
        }
        return null;
    }

    /** Host 只认本机（防 DNS 重绑定：别的域名解析到 127.0.0.1 也连不上） */
    static boolean localHost(String host, int port) {
        if (host == null) return false;
        String h = host.toLowerCase(Locale.ROOT);
        return h.equals("127.0.0.1:" + port) || h.equals("localhost:" + port) || h.equals("127.0.0.1") || h.equals("localhost");
    }

    private void serve(Socket s) {
        try {
            s.setSoTimeout(10_000);
            InputStream in = s.getInputStream();
            OutputStream out = s.getOutputStream();
            String headers = readHeaders(in);
            if (headers == null || !headers.startsWith("GET ")) {
                s.close();
                return;
            }
            String origin = header(headers, "Origin");
            String host = header(headers, "Host");
            String key = header(headers, "Sec-WebSocket-Key");
            String upgrade = header(headers, "Upgrade");
            boolean originOk = origin != null && allowedOrigin != null && !allowedOrigin.isEmpty() && originMatches(origin, allowedOrigin);
            if (!originOk || !localHost(host, port())) {
                lastRejected = "拒绝了来源 " + (origin == null ? "（没有 Origin）" : origin) + " 的连接";
                out.write(("HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\n只接门店系统的页面").getBytes(StandardCharsets.UTF_8));
                out.flush();
                s.close();
                return;
            }
            if (key == null || upgrade == null || !upgrade.equalsIgnoreCase("websocket")) {
                out.write(("HTTP/1.1 426 Upgrade Required\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\n设备服务只接 WebSocket").getBytes(StandardCharsets.UTF_8));
                out.flush();
                s.close();
                return;
            }
            String accept = base64(MessageDigest.getInstance("SHA-1").digest((key + GUID).getBytes(StandardCharsets.ISO_8859_1)));
            out.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
            out.flush();
            s.setSoTimeout(0);
            Client c = new Client(s, out);
            clients.add(c);
            c.sendText(helloJson());
            readFrames(c, in);
        } catch (Exception e) {
            try {
                s.close();
            } catch (IOException ignored) {
            }
        }
    }

    static boolean originMatches(String origin, String allowed) {
        return normalizeOrigin(origin).equals(normalizeOrigin(allowed));
    }

    /** 去掉默认端口、小写：https://A.b:443 → https://a.b */
    static String normalizeOrigin(String o) {
        String s = o.trim().toLowerCase(Locale.ROOT);
        while (s.endsWith("/")) s = s.substring(0, s.length() - 1);
        if (s.startsWith("https://") && s.endsWith(":443")) s = s.substring(0, s.length() - 4);
        if (s.startsWith("http://") && s.endsWith(":80")) s = s.substring(0, s.length() - 3);
        return s;
    }

    private void readFrames(Client c, InputStream in) throws IOException {
        try {
            while (true) {
                int b0 = in.read();
                int b1 = in.read();
                if (b0 < 0 || b1 < 0) break;
                int opcode = b0 & 0x0f;
                boolean masked = (b1 & 0x80) != 0;
                long len = b1 & 0x7f;
                if (len == 126) len = ((long) readByte(in) << 8) | readByte(in);
                else if (len == 127) {
                    len = 0;
                    for (int i = 0; i < 8; i++) len = (len << 8) | readByte(in);
                }
                if (!masked || len > MAX_FRAME) break; // 页面发的帧必须带掩码；太大的不收
                byte[] mask = new byte[4];
                readFully(in, mask);
                byte[] payload = new byte[(int) len];
                readFully(in, payload);
                for (int i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
                if (opcode == 0x8) {
                    c.sendFrame(0x8, new byte[0]);
                    break;
                }
                if (opcode == 0x9) {
                    c.sendFrame(0xa, payload);
                    continue;
                }
                if (opcode != 0x1) continue;
                // 页面只发 hello 与 ping；ping 回 pong，别的不理
                if (PING.matcher(new String(payload, StandardCharsets.UTF_8)).find()) c.sendText("{\"v\":1,\"type\":\"pong\"}");
            }
        } finally {
            c.close();
        }
    }

    private static int readByte(InputStream in) throws IOException {
        int b = in.read();
        if (b < 0) throw new IOException("closed");
        return b;
    }

    private static void readFully(InputStream in, byte[] buf) throws IOException {
        int off = 0;
        while (off < buf.length) {
            int n = in.read(buf, off, buf.length - off);
            if (n < 0) throw new IOException("closed");
            off += n;
        }
    }

    static byte[] frame(int opcode, byte[] payload) {
        int len = payload.length;
        byte[] head;
        if (len < 126) head = new byte[]{(byte) (0x80 | opcode), (byte) len};
        else if (len < 65536) head = new byte[]{(byte) (0x80 | opcode), 126, (byte) (len >> 8), (byte) len};
        else {
            head = new byte[10];
            head[0] = (byte) (0x80 | opcode);
            head[1] = 127;
            for (int i = 0; i < 8; i++) head[9 - i] = (byte) (((long) len) >> (8 * i));
        }
        byte[] out = new byte[head.length + len];
        System.arraycopy(head, 0, out, 0, head.length);
        System.arraycopy(payload, 0, out, head.length, len);
        return out;
    }

    private static final char[] B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".toCharArray();

    /** 不用 android.util.Base64，好在普通 JVM 上测 */
    static String base64(byte[] data) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < data.length; i += 3) {
            int b = (data[i] & 0xff) << 16;
            if (i + 1 < data.length) b |= (data[i + 1] & 0xff) << 8;
            if (i + 2 < data.length) b |= data[i + 2] & 0xff;
            sb.append(B64[(b >> 18) & 63]).append(B64[(b >> 12) & 63]);
            sb.append(i + 1 < data.length ? B64[(b >> 6) & 63] : '=');
            sb.append(i + 2 < data.length ? B64[b & 63] : '=');
        }
        return sb.toString();
    }

    /** 测试用：当前设备的简单列表 */
    static List<Device> listOf(Device... ds) {
        List<Device> l = new ArrayList<>();
        for (Device d : ds) l.add(d);
        return l;
    }
}
