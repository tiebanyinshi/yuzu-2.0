package com.yuzu.store;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Socket;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * 在普通 JVM 上核对商米 D3 外接 USB 打印机中继规划、IEEE-1284 状态字节解析、ESC/POS 1-bit 光栅分带切纸与多端口并行收单：
 * · 无内置机身打印机（商米 D3）接 0 / 1 / 2 台外接 USB 打印机时的端口自动分配；
 * · 有内置机身打印机 + 外接 USB 打印机并存时的端口递增；
 * · 固定端口映射（9100=04B8:0E28;9101=0FE6:811E）防重启顺序对调，以及一键生成固定映射串；
 * · USB Printer Class GET_PORT_STATUS 状态字节（正常 / 缺纸 / 报错 / 不支持）；
 * · EscPosRaster GS v 0 光栅 + ESC J 空白跳行 + GS V B 0 半切指令字节；
 * · 两台模拟 USB 打印机分别监听两个 TCP 中继端口并独立收单、独立回报缺纸状态。
 */
public final class UsbRelayPlanCheck {
    private static int failed = 0;

    private UsbRelayPlanCheck() {
    }

    private static void check(boolean ok, String what) {
        System.out.println((ok ? "✓ " : "✗ ") + what);
        if (!ok) failed++;
    }

    private static byte[] sendJob(int port, byte[] payload, boolean halfClose) throws IOException {
        try (Socket s = new Socket("127.0.0.1", port)) {
            s.setSoTimeout(5000);
            s.getOutputStream().write(payload);
            s.getOutputStream().flush();
            if (halfClose) s.shutdownOutput();
            InputStream in = s.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[64];
            if (!halfClose) {
                int n = in.read(buf);
                if (n > 0) out.write(buf, 0, n);
            } else {
                int n;
                while ((n = in.read(buf)) >= 0) out.write(buf, 0, n);
            }
            return out.toByteArray();
        }
    }

    public static void main(String[] args) throws Exception {
        UsbRelayPlanner.PrinterItem epson = new UsbRelayPlanner.PrinterItem(0x04b8, 0x0e28, "EP8801", "EPSON TM-T83III");
        UsbRelayPlanner.PrinterItem deli = new UsbRelayPlanner.PrinterItem(0x0fe6, 0x811e, "", "Deli GE231");

        // 1. 商米 D3（无内置打印机）刚开机、外接 USB 打印机还未通电：9100 照样先开起来等接入
        UsbRelayPlanner.PlanResult d3Idle = UsbRelayPlanner.plan(9100, "", false, Collections.<UsbRelayPlanner.PrinterItem>emptyList());
        check(d3Idle.bindings.size() == 1
                && d3Idle.bindings.get(0).port == 9100
                && UsbRelayPlanner.KIND_SLOT.equals(d3Idle.bindings.get(0).kind)
                && d3Idle.bindings.get(0).slot == 0, "商米 D3 无内置打印机、外接机未通电时：9100 预监听槽位 0");

        // 2. 商米 D3 插 1 台外接 USB 出单机 + 1 台外接 USB 标签机：自动分 9100、9101
        List<UsbRelayPlanner.PrinterItem> twoUsb = Arrays.asList(epson, deli);
        UsbRelayPlanner.PlanResult d3Two = UsbRelayPlanner.plan(9100, "", false, twoUsb);
        check(d3Two.bindings.size() == 2
                && d3Two.bindings.get(0).port == 9100 && d3Two.bindings.get(0).slot == 0
                && d3Two.bindings.get(1).port == 9101 && d3Two.bindings.get(1).slot == 1, "商米 D3 接 2 台 USB 打印机：自动分配 9100、9101");

        // 3. 带机身打印机的机型再外接 1 台 USB 标签机：机身 9100、外接 9101
        UsbRelayPlanner.PlanResult mixed = UsbRelayPlanner.plan(9100, "", true, Collections.singletonList(deli));
        check(mixed.bindings.size() == 2
                && UsbRelayPlanner.KIND_INNER.equals(mixed.bindings.get(0).kind) && mixed.bindings.get(0).port == 9100
                && UsbRelayPlanner.KIND_SLOT.equals(mixed.bindings.get(1).kind) && mixed.bindings.get(1).port == 9101, "机身 + 外接 USB：机身 9100，外接 9101");

        // 4. 一键生成固定映射串 + 固定映射匹配（即使枚举顺序反过来，端口仍严格认机器）
        String suggested = UsbRelayPlanner.buildSuggestedMap(9100, false, twoUsb);
        check("9100=04B8:0E28:EP8801;9101=0FE6:811E".equals(suggested), "一键生成固定端口映射：" + suggested);

        List<UsbRelayPlanner.PrinterItem> swapped = Arrays.asList(deli, epson);
        UsbRelayPlanner.PlanResult pinned = UsbRelayPlanner.plan(9100, suggested + ";9100=DUP;bad_rule", false, swapped);
        check(pinned.bindings.size() == 2
                && pinned.bindings.get(0).port == 9100 && UsbRelayPlanner.matches(epson, pinned.bindings.get(0).selector)
                && pinned.bindings.get(1).port == 9101 && UsbRelayPlanner.matches(deli, pinned.bindings.get(1).selector)
                && pinned.warnings.size() == 2, "固定端口映射：重启后 USB 顺序对调仍固定 9100→爱普生、9101→得力，并提示坏规则");

        // 5. USB 接口匹配与 IEEE-1284 GET_PORT_STATUS 状态字节解析（含 TM-T83III-511 出厂默认爱普生 Vendor Class 0xFF 兼容，不误认串口读卡器）
        check(UsbRelayPlanner.isSupportedPrinterInterface(0x0fe6, 0x07), "标准 USB Printer Class 0x07（得力/芯烨/爱普生）→ 识别");
        check(UsbRelayPlanner.isSupportedPrinterInterface(0x04b8, 0xff), "爱普生 TM-T83III-511 出厂默认 Vendor Class（0x04B8 / 0xFF）→ 开箱即识别");
        check(!UsbRelayPlanner.isSupportedPrinterInterface(0x1a86, 0xff) && !UsbRelayPlanner.isSupportedPrinterInterface(0x10c4, 0xff),
                "CH34x / CP210x 串口读卡器（Vendor Class 0xFF）→ 绝不误判为打印机");
        check(PrintRelay.READY.equals(UsbRelayPlanner.parseUsbPortStatus(-1)), "GET_PORT_STATUS 不支持（-1）→ ready");
        check(PrintRelay.READY.equals(UsbRelayPlanner.parseUsbPortStatus(0x18)), "GET_PORT_STATUS 0x18（联机无错有纸）→ ready");
        check(PrintRelay.PAPER_OUT.equals(UsbRelayPlanner.parseUsbPortStatus(0x38)), "GET_PORT_STATUS 0x38（Paper Empty）→ paper_out");
        check(PrintRelay.OFFLINE.equals(UsbRelayPlanner.parseUsbPortStatus(0x10)), "GET_PORT_STATUS 0x10（Not Error=0 报错/开盖）→ offline");

        // 6. EscPosRaster 1-bit 位图转 ESC/POS 分带与切纸
        byte[] rows = new byte[]{
                (byte) 0x00, // 第 0 行全白 → ESC J 1
                (byte) 0x81, // 第 1 行有黑点 → GS v 0
        };
        byte[] esc = EscPosRaster.encode(8, 2, rows, true);
        // 期望：1B 40 (ESC @) + 1B 4A 01 (ESC J 1) + 1D 76 30 00 01 00 01 00 81 (GS v 0) + 1D 56 42 00 (GS V B 0)
        byte[] expected = new byte[]{
                0x1b, 0x40,
                0x1b, 0x4a, 0x01,
                0x1d, 0x76, 0x30, 0x00, 0x01, 0x00, 0x01, 0x00, (byte) 0x81,
                0x1d, 0x56, 0x42, 0x00,
        };
        check(Arrays.equals(esc, expected), "EscPosRaster：空白行走纸 + GS v 0 光栅 + GS V B 0 半切字节逐位一致");

        // 7. 双端口中继同时在线：小票机与标签机独立收单、独立回状态
        PrintRelayCheck.FakePrinter receiptUsb = new PrintRelayCheck.FakePrinter();
        PrintRelayCheck.FakePrinter labelUsb = new PrintRelayCheck.FakePrinter();
        labelUsb.state = PrintRelay.PAPER_OUT;
        PrintRelay r1 = new PrintRelay(receiptUsb, 0, "", null);
        PrintRelay r2 = new PrintRelay(labelUsb, 0, "", null);
        r1.start();
        r2.start();
        try {
            byte[] st1 = sendJob(r1.port(), new byte[]{0x10, 0x04, 0x04}, false);
            byte[] st2 = sendJob(r2.port(), new byte[]{0x1b, 0x21, 0x3f}, false);
            check(Arrays.equals(st1, new byte[]{0x12}) && Arrays.equals(st2, new byte[]{0x04}), "双端口中继：小票口有纸、标签口缺纸状态互不干扰");
            byte[] slip = "RECEIPT".getBytes("ISO-8859-1");
            byte[] label = "SIZE 40 mm,30 mm\r\nPRINT 1,1\r\n".getBytes("ISO-8859-1");
            sendJob(r1.port(), slip, true);
            sendJob(r2.port(), label, true);
            labelUsb.state = PrintRelay.READY;
            sendJob(r2.port(), label, true);
            Thread.sleep(80);
            check(receiptUsb.jobs.size() == 1 && Arrays.equals(receiptUsb.jobs.get(0), slip)
                    && labelUsb.jobs.size() == 2 && Arrays.equals(labelUsb.jobs.get(0), label), "双端口中继：小票与标签各自投递到对应 USB 打印机");
        } finally {
            r1.stop();
            r2.stop();
        }

        System.out.println(failed == 0 ? "商米外接 USB 打印中继规划与光栅核对通过" : failed + " 项不对");
        if (failed > 0) System.exit(1);
    }
}
