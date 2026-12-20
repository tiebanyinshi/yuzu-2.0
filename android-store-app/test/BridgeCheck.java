package com.yuzu.store;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.PrintWriter;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;

/**
 * 在普通 JVM 上起 BridgeServer，用原始套接字做 WebSocket 握手，核对：只接门店系统那个源、Host 只认本机、hello / pong / card 报文。
 * 传一个文件路径时把收到的报文一行一条写进去，scripts 里用 src/shared/devices.ts 的 parseBridgeMessage 再核对一遍（见 README）。
 */
public final class BridgeCheck {
    private BridgeCheck() {
    }

    private static int failed = 0;

    private static void check(boolean ok, String what) {
        System.out.println((ok ? "✓ " : "✗ ") + what);
        if (!ok) failed++;
    }

    static final class Conn {
        final Socket s;
        final InputStream in;
        final OutputStream out;
        final String status;

        Conn(Socket s, String status) throws IOException {
            this.s = s;
            this.in = s.getInputStream();
            this.out = s.getOutputStream();
            this.status = status;
        }

        String readText() throws IOException {
            int b0 = in.read();
            int b1 = in.read();
            if (b0 < 0 || b1 < 0) return null;
            int len = b1 & 0x7f;
            if (len == 126) len = (in.read() << 8) | in.read();
            byte[] p = new byte[len];
            int off = 0;
            while (off < len) off += in.read(p, off, len - off);
            return new String(p, StandardCharsets.UTF_8);
        }

        void sendText(String text) throws IOException {
            byte[] p = text.getBytes(StandardCharsets.UTF_8);
            byte[] mask = {1, 2, 3, 4};
            ByteArrayOutputStream f = new ByteArrayOutputStream();
            f.write(0x81);
            f.write(0x80 | p.length);
            f.write(mask);
            for (int i = 0; i < p.length; i++) f.write(p[i] ^ mask[i % 4]);
            out.write(f.toByteArray());
            out.flush();
        }
    }

    static Conn connect(int port, String origin, String host) throws Exception {
        Socket s = new Socket("127.0.0.1", port);
        s.setSoTimeout(3000);
        String key = "dGhlIHNhbXBsZSBub25jZQ==";
        StringBuilder req = new StringBuilder("GET / HTTP/1.1\r\nHost: " + host + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: " + key + "\r\nSec-WebSocket-Version: 13\r\n");
        if (origin != null) req.append("Origin: ").append(origin).append("\r\n");
        req.append("\r\n");
        s.getOutputStream().write(req.toString().getBytes(StandardCharsets.ISO_8859_1));
        InputStream in = s.getInputStream();
        ByteArrayOutputStream head = new ByteArrayOutputStream();
        while (!head.toString("ISO-8859-1").endsWith("\r\n\r\n")) {
            int b = in.read();
            if (b < 0) break;
            head.write(b);
        }
        String h = head.toString("ISO-8859-1");
        if (h.startsWith("HTTP/1.1 101")) {
            String expect = BridgeServer.base64(MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes(StandardCharsets.ISO_8859_1)));
            check(h.contains("Sec-WebSocket-Accept: " + expect), "握手回的 Sec-WebSocket-Accept 正确（RFC 6455 样例 s3pPLMBiTxaQ9kYGzzhZRbK+xOo=）");
        }
        return new Conn(s, h.split("\r\n")[0]);
    }

    public static void main(String[] args) throws Exception {
        List<BridgeServer.Device> devices = new ArrayList<>();
        devices.add(new BridgeServer.Device("rc300", "card_reader", "online", null));
        devices.add(new BridgeServer.Device("rc300-2", "card_reader", "offline", "DEVICE_OFFLINE"));
        BridgeServer bridge = new BridgeServer(0, "https://store.example", "AND-SUNMI \"T2\"", "1.0.0", () -> devices);
        bridge.start();
        int port = bridge.port();
        List<String> messages = new ArrayList<>();

        Conn c = connect(port, "https://store.example", "127.0.0.1:" + port);
        check(c.status.startsWith("HTTP/1.1 101"), "门店系统的页面能连上");
        String hello = c.readText();
        messages.add(hello);
        check(hello != null && hello.startsWith("{\"v\":1,\"type\":\"hello\"") && hello.contains("\"terminal\":\"AND-SUNMI \\\"T2\\\"\"") && hello.contains("\"code\":\"DEVICE_OFFLINE\""), "连上先收到 hello（带终端名与设备状态）");
        c.sendText("{\"v\":1,\"type\":\"hello\",\"page\":\"yuzu\"}");
        c.sendText("{\"v\":1,\"type\":\"ping\"}");
        String pong = c.readText();
        messages.add(pong);
        check("{\"v\":1,\"type\":\"pong\"}".equals(pong), "ping 回 pong（页面的 hello 不回）");
        Thread.sleep(50);
        check(bridge.clientCount() == 1, "连着的页面数 = 1");
        bridge.sendCard("rc300", "0012345678");
        String card = c.readText();
        messages.add(card);
        check(card != null && card.contains("\"type\":\"card\"") && card.contains("\"cardNo\":\"0012345678\"") && card.matches(".*\"at\":\"\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z\".*"), "读到卡发 card（at 精确到毫秒）");
        bridge.sendStatus("rc300", "offline", "DEVICE_OFFLINE");
        messages.add(c.readText());
        bridge.sendError("rc300", "READ_FAILED", "串口读卡器断开");
        String err = c.readText();
        messages.add(err);
        check(err != null && err.contains("\"code\":\"READ_FAILED\""), "出错发 error");

        Conn c443 = connect(port, "https://STORE.example:443", "localhost:" + port);
        check(c443.status.startsWith("HTTP/1.1 101"), "Origin 带默认端口、大小写不同也认");
        c443.s.close();

        Conn evil = connect(port, "https://evil.example", "127.0.0.1:" + port);
        check(evil.status.startsWith("HTTP/1.1 403"), "别的网站的页面连不上（403）");
        Conn none = connect(port, null, "127.0.0.1:" + port);
        check(none.status.startsWith("HTTP/1.1 403"), "没有 Origin 的连接连不上（403）");
        Conn rebind = connect(port, "https://store.example", "attacker.example:" + port);
        check(rebind.status.startsWith("HTTP/1.1 403"), "Host 不是本机（DNS 重绑定）连不上（403）");
        c.s.close();
        bridge.stop();

        if (args.length > 0) {
            try (PrintWriter w = new PrintWriter(args[0], "UTF-8")) {
                for (String m : messages) w.println(m);
            }
        }
        System.out.println(failed == 0 ? "设备服务核对通过" : failed + " 项不对");
        if (failed > 0) System.exit(1);
    }
}
