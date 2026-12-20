package com.yuzu.store;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 机身打印机当「网口打印机」用（服务器直连，docs/HARDWARE.md 第 11.2 节）：在一个端口上收柚子发来的 ESC/POS，交给机身打印机。
 * 约定与 src/server/devices/usb-relay.ts 一一对应（tests/usb-relay.test.ts 测的是那边，这里照抄语义）：
 * · 一个连接一张：柚子发完半关闭；打印机打完正常关连接（柚子记打出），打不出复位连接（柚子记「发送中断」、不自动重发）；
 *   没等到半关闭就断了、30 秒没发完的不打。
 * · 只有状态查询（DLE EOT n、ESC ! ?）的连接是心跳：按机身打印机的状态马上回状态字节，不打印。
 * · 同一时间只打一张；只收允许的来源 IP（空 = 都收）。
 */
final class PrintRelay {
    static final int CONNECTION_TIMEOUT_MS = 30_000;
    private static final int MAX_JOB_BYTES = 4 * 1024 * 1024;
    static final String READY = "ready";
    static final String OFFLINE = "offline";
    static final String PAPER_OUT = "paper_out";
    static final String COVER_OPEN = "cover_open";

    /** 打印机：机身打印机（InnerPrinter），测试里换成假的（test/PrintRelayCheck.java） */
    interface Printer {
        /** ready / offline / paper_out / cover_open */
        String state();

        /** 打完返回 null，打不出返回原因；阻塞 */
        String printRaw(byte[] data);
    }

    interface Log2 {
        void line(String text);
    }

    private final Printer printer;
    private final int port;
    private final Set<String> allow;
    private final Log2 log;
    private final ExecutorService printQueue = Executors.newSingleThreadExecutor();
    private final Set<Socket> sockets = Collections.synchronizedSet(new HashSet<Socket>());
    private ServerSocket server;
    private Thread acceptThread;
    volatile int printed = 0;
    volatile int failed = 0;
    volatile int probes = 0;
    volatile String lastLine = "";

    PrintRelay(Printer printer, int port, String allowCsv, Log2 log) {
        this.printer = printer;
        this.port = port;
        this.allow = new HashSet<>();
        if (allowCsv != null) {
            for (String s : allowCsv.split("[,;\\s]+")) {
                if (!s.trim().isEmpty()) allow.add(s.trim());
            }
        }
        this.log = log;
    }

    int port() {
        return server != null ? server.getLocalPort() : port;
    }

    void start() throws IOException {
        server = new ServerSocket();
        server.setReuseAddress(true);
        server.bind(new InetSocketAddress(port));
        acceptThread = new Thread(this::acceptLoop, "yuzu-print-relay");
        acceptThread.setDaemon(true);
        acceptThread.start();
        note("打印中继在端口 " + port() + " 上收单" + (allow.isEmpty() ? "（不限来源）" : "（只收 " + allow + "）"));
    }

    void stop() {
        try {
            if (server != null) server.close();
        } catch (IOException ignored) {
        }
        synchronized (sockets) {
            for (Socket s : sockets) closeQuietly(s);
            sockets.clear();
        }
        printQueue.shutdownNow();
    }

    private void note(String text) {
        lastLine = text;
        if (log != null) log.line(text);
    }

    private void acceptLoop() {
        while (!server.isClosed()) {
            final Socket s;
            try {
                s = server.accept();
            } catch (IOException e) {
                continue;
            }
            Thread t = new Thread(() -> handle(s), "yuzu-print-relay-conn");
            t.setDaemon(true);
            t.start();
        }
    }

    static boolean allows(Set<String> allow, InetAddress remote) {
        if (allow.isEmpty()) return true;
        if (remote == null) return false;
        String ip = remote.getHostAddress();
        if (ip.startsWith("::ffff:")) ip = ip.substring(7);
        return allow.contains(ip);
    }

    private void handle(Socket s) {
        InetAddress remote = s.getInetAddress();
        String who = remote == null ? "未知来源" : remote.getHostAddress();
        if (!allows(allow, remote)) {
            note("拒绝 " + who + "（不在允许的地址里）");
            reset(s);
            return;
        }
        sockets.add(s);
        long deadline = System.currentTimeMillis() + CONNECTION_TIMEOUT_MS;
        ByteArrayOutputStream data = new ByteArrayOutputStream();
        int answered = 0;
        try {
            s.setSoTimeout(1000);
            InputStream in = s.getInputStream();
            OutputStream out = s.getOutputStream();
            byte[] chunk = new byte[8192];
            boolean ended = false;
            while (!ended) {
                if (System.currentTimeMillis() > deadline) {
                    note(who + " 的连接 30 秒还没收完，丢掉不打");
                    reset(s);
                    return;
                }
                int n;
                try {
                    n = in.read(chunk);
                } catch (SocketTimeoutException e) {
                    continue;
                }
                if (n < 0) {
                    ended = true;
                    continue;
                }
                data.write(chunk, 0, n);
                if (data.size() > MAX_JOB_BYTES) {
                    note(who + " 发来的内容超过 4MB，丢掉不打");
                    reset(s);
                    return;
                }
                List<int[]> q = statusQueriesOf(data.toByteArray());
                if (q != null && q.size() > answered) {
                    String state = printer.state();
                    byte[] reply = new byte[q.size() - answered];
                    for (int i = answered; i < q.size(); i++) reply[i - answered] = (byte) statusReply(q.get(i), state);
                    answered = q.size();
                    out.write(reply);
                    out.flush();
                }
            }
            final byte[] job = data.toByteArray();
            List<int[]> q = statusQueriesOf(job);
            if (q != null) {
                if (!q.isEmpty()) probes++;
                closeGracefully(s);
                return;
            }
            printQueue.submit(() -> {
                String err = printer.printRaw(job);
                if (err == null) {
                    printed++;
                    note(who + " → 打印 " + job.length + " 字节");
                    closeGracefully(s);
                } else {
                    failed++;
                    note(who + " → 没打出（" + err + "），复位连接，柚子记「发送中断」");
                    reset(s);
                }
            });
        } catch (Throwable e) {
            // 对方没半关闭就断了（发到一半）：不打
            closeQuietly(s);
        }
    }

    private void closeGracefully(Socket s) {
        try {
            s.shutdownOutput();
        } catch (IOException ignored) {
        }
        closeQuietly(s);
    }

    private void reset(Socket s) {
        try {
            s.setSoLinger(true, 0);
        } catch (IOException ignored) {
        }
        closeQuietly(s);
    }

    private void closeQuietly(Socket s) {
        sockets.remove(s);
        try {
            s.close();
        } catch (IOException ignored) {
        }
    }

    /**
     * 整段是不是只有状态查询：是的话返回查询列表（{0, n} = DLE EOT n；{1, 0} = TSPL ESC ! ?；末尾没收全的一条先不算），不是返回 null。
     * 与 usb-relay.ts 的 statusQueriesOf 一致。
     */
    static List<int[]> statusQueriesOf(byte[] buf) {
        List<int[]> queries = new ArrayList<>();
        int i = 0;
        while (i < buf.length) {
            int b = buf[i] & 0xff;
            if (b != 0x10 && b != 0x1b) return null;
            if (i + 2 >= buf.length) {
                int rest = buf.length - i;
                boolean ok = rest < 2 || (b == 0x10 ? (buf[i + 1] & 0xff) == 0x04 : (buf[i + 1] & 0xff) == 0x21);
                return ok ? queries : null;
            }
            int c = buf[i + 1] & 0xff;
            int n = buf[i + 2] & 0xff;
            if (b == 0x10 && c == 0x04 && n >= 1 && n <= 4) queries.add(new int[]{0, n});
            else if (b == 0x1b && c == 0x21 && n == 0x3f) queries.add(new int[]{1, 0});
            else return null;
            i += 3;
        }
        return queries;
    }

    /** 与 usb-relay.ts 的 statusReply 一致 */
    static int statusReply(int[] q, String state) {
        if (q[0] == 1) {
            return COVER_OPEN.equals(state) ? 0x01 : PAPER_OUT.equals(state) ? 0x04 : OFFLINE.equals(state) ? 0x02 : 0x00;
        }
        boolean trouble = !READY.equals(state);
        int n = q[1];
        if (n == 1) return trouble ? 0x1e : 0x16;
        if (n == 2) {
            return COVER_OPEN.equals(state) ? 0x16 : PAPER_OUT.equals(state) ? 0x32 : OFFLINE.equals(state) ? 0x52 : 0x12;
        }
        if (n == 4) return PAPER_OUT.equals(state) ? 0x72 : 0x12;
        return 0x12;
    }
}
