package com.yuzu.store;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Socket;
import java.net.SocketException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * 在普通 JVM 上把 PrintRelay 真的起起来、用假打印机核对约定（与 tests/usb-relay.test.ts 测服务器那边的同一套）：
 * 心跳只回状态不打印；发完半关闭才打、打完正常关；打不出复位连接；发到一半断开不打；白名单外不打。
 */
public final class PrintRelayCheck {
    private PrintRelayCheck() {
    }

    static final class FakePrinter implements PrintRelay.Printer {
        volatile String state = PrintRelay.READY;
        volatile String failWith = null;
        final List<byte[]> jobs = new ArrayList<>();

        @Override
        public String state() {
            return state;
        }

        @Override
        public synchronized String printRaw(byte[] data) {
            if (failWith != null) return failWith;
            jobs.add(data);
            return null;
        }
    }

    private static int failed = 0;

    private static void check(boolean ok, String what) {
        System.out.println((ok ? "✓ " : "✗ ") + what);
        if (!ok) failed++;
    }

    /** 发内容；half=true 时发完半关闭。返回 {收到的字节, 是否被复位} */
    private static Object[] send(int port, byte[] data, boolean half, boolean waitReply) throws IOException {
        try (Socket s = new Socket("127.0.0.1", port)) {
            s.setSoTimeout(5000);
            s.getOutputStream().write(data);
            s.getOutputStream().flush();
            if (half) s.shutdownOutput();
            ByteArrayOutputStream got = new ByteArrayOutputStream();
            if (!half && !waitReply) return new Object[]{got.toByteArray(), false};
            InputStream in = s.getInputStream();
            byte[] buf = new byte[256];
            try {
                if (!half) {
                    int n = in.read(buf);
                    if (n > 0) got.write(buf, 0, n);
                    return new Object[]{got.toByteArray(), false};
                }
                int n;
                while ((n = in.read(buf)) >= 0) got.write(buf, 0, n);
                return new Object[]{got.toByteArray(), false};
            } catch (SocketException e) {
                return new Object[]{got.toByteArray(), true};
            }
        }
    }

    public static void main(String[] args) throws Exception {
        FakePrinter printer = new FakePrinter();
        PrintRelay relay = new PrintRelay(printer, 0, "", null);
        relay.start();
        int port = relay.port();

        Object[] r = send(port, new byte[]{0x10, 0x04, 0x01}, false, true);
        check(Arrays.equals((byte[]) r[0], new byte[]{0x16}), "心跳 DLE EOT 1：正常回 0x16");
        printer.state = PrintRelay.PAPER_OUT;
        r = send(port, new byte[]{0x10, 0x04, 0x04}, false, true);
        check(Arrays.equals((byte[]) r[0], new byte[]{0x72}), "心跳 DLE EOT 4：缺纸回 0x72");
        r = send(port, new byte[]{0x1b, 0x21, 0x3f}, false, true);
        check(Arrays.equals((byte[]) r[0], new byte[]{0x04}), "心跳 TSPL ESC ! ?：缺纸回 0x04");
        printer.state = PrintRelay.READY;
        r = send(port, new byte[]{0x10, 0x04, 0x02}, true, false);
        check(!(Boolean) r[1] && printer.jobs.isEmpty(), "心跳发完半关闭：正常关、不打印");

        byte[] job = "\u001b@HELLO\n\u001dV\u0001".getBytes("ISO-8859-1");
        r = send(port, job, true, false);
        Thread.sleep(100);
        check(!(Boolean) r[1] && printer.jobs.size() == 1 && Arrays.equals(printer.jobs.get(0), job), "打印内容发完半关闭：逐字节交给打印机、正常关连接");

        byte[] mixed = new byte[]{0x10, 0x04, 0x01, 0x41, 0x42, 0x0a};
        r = send(port, mixed, true, false);
        Thread.sleep(100);
        check(printer.jobs.size() == 2 && Arrays.equals(printer.jobs.get(1), mixed), "内容里夹着状态查询的字节：原样打印、不剥");

        printer.failWith = "缺纸";
        r = send(port, job, true, false);
        check((Boolean) r[1] && printer.jobs.size() == 2, "打印机打不出：复位连接（柚子记发送中断）");
        printer.failWith = null;

        try (Socket s = new Socket("127.0.0.1", port)) {
            s.getOutputStream().write(job);
            s.getOutputStream().flush();
            s.setSoLinger(true, 0);
        }
        Thread.sleep(300);
        check(printer.jobs.size() == 2, "发到一半复位断开：不打印");
        relay.stop();

        FakePrinter p2 = new FakePrinter();
        PrintRelay strict = new PrintRelay(p2, 0, "10.9.9.9", null);
        strict.start();
        r = send(strict.port(), job, true, false);
        check((Boolean) r[1] && p2.jobs.isEmpty(), "不在允许地址里的来源：复位、不打印");
        strict.stop();

        System.out.println(failed == 0 ? "打印中继核对通过" : failed + " 项不对");
        if (failed > 0) System.exit(1);
    }
}
