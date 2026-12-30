package com.yuzu.store;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 打印中继端口规划与 USB 打印机状态字节解析（纯 Java 8，不引 Android 类，build-apk.sh --check 直接跑单测）：
 * · 商米 D3 Pro 等台式机没有机身内置打印机，外接 USB 小票机（及可选第二台 USB 标签机）直接插在商米 D3 的 USB 口上。
 * · 自动分配（relayMap 为空）：
 *     - 有机身内置打印机时：机身占起始端口（默认 9100），外接 USB 打印机依次占 9101、9102…
 *     - 无机身内置打印机时（商米 D3）：第 1 台外接 USB 打印机直接占起始端口（默认 9100，对齐服务器直连默认端口），
 *       第 2 台占 9101…；即使开机时 USB 打印机还没通电（0 台），也先把起始端口开起来（回报脱机状态，通电即打）。
 * · 固定映射（relayMap 非空，如 "9100=04B8:0E28;9101=0FE6:811E" 或 "9100=inner"）：
 *     - 按指定的「端口=选择器」固定绑定，防止同一台商米 D3 插两台 USB 打印机时重启后枚举顺序对调。
 */
final class UsbRelayPlanner {
    static final String TARGET_INNER = "inner";
    static final String KIND_INNER = "inner";
    static final String KIND_SLOT = "usb_slot";
    static final String KIND_SELECTOR = "usb_selector";
    static final int VID_EPSON = 0x04b8;
    static final int USB_CLASS_PRINTER = 0x07;
    static final int USB_CLASS_VENDOR_SPEC = 0xff;

    /**
     * 判断一个带 Bulk OUT 端点的 USB 接口是否属于外接小票机/标签机：
     * · 标准 USB Printer Class（0x07）：所有品牌的标准模式（爱普生、芯烨、得力 GE231 等）；
     * · 爱普生（VID 0x04B8）出厂默认 Vendor-Defined Class（0xFF）：TM-T83III-511 等开箱直插即认，无需进打印机按键菜单切 USB Class，
     *   且绝不命中 USB 串口读卡器芯片（CH34x 0x1A86 / CP210x 0x10C4 / FTDI 0x0403 / PL2303 0x067B）。
     */
    static boolean isSupportedPrinterInterface(int vendorId, int interfaceClass) {
        if (interfaceClass == USB_CLASS_PRINTER) return true;
        return (vendorId & 0xffff) == VID_EPSON && interfaceClass == USB_CLASS_VENDOR_SPEC;
    }

    /** 已识别的一台外接 USB 打印机摘要 */
    static final class PrinterItem {
        final String vidPid;
        final String serial;
        final String stableId;
        final String label;

        PrinterItem(int vendorId, int productId, String serial, String productName) {
            this.vidPid = formatVidPid(vendorId, productId);
            String cleanSerial = sanitizeSerial(serial);
            this.serial = cleanSerial;
            this.stableId = cleanSerial.isEmpty() ? this.vidPid : (this.vidPid + ":" + cleanSerial);
            String title = productName == null ? "" : productName.trim();
            this.label = (title.isEmpty() ? "USB 打印机" : title) + " (" + this.stableId + ")";
        }
    }

    /** 规划出的一个 TCP 中继监听项 */
    static final class Binding {
        final int port;
        /** KIND_INNER / KIND_SLOT / KIND_SELECTOR */
        final String kind;
        /** KIND_SLOT 时为从 0 开始的序号 */
        final int slot;
        /** KIND_SELECTOR 时为选择器原文（大写规整后） */
        final String selector;
        final String description;

        Binding(int port, String kind, int slot, String selector, String description) {
            this.port = port;
            this.kind = kind;
            this.slot = slot;
            this.selector = selector;
            this.description = description;
        }
    }

    static final class PlanResult {
        final List<Binding> bindings;
        final List<String> warnings;

        PlanResult(List<Binding> bindings, List<String> warnings) {
            this.bindings = Collections.unmodifiableList(bindings);
            this.warnings = Collections.unmodifiableList(warnings);
        }
    }

    private UsbRelayPlanner() {
    }

    static String formatVidPid(int vendorId, int productId) {
        return String.format(Locale.ROOT, "%04X:%04X", vendorId & 0xffff, productId & 0xffff);
    }

    static String sanitizeSerial(String raw) {
        if (raw == null) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < raw.length() && sb.length() < 48; i++) {
            char ch = raw.charAt(i);
            if ((ch >= '0' && ch <= '9') || (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch == '-' || ch == '_') {
                sb.append(ch);
            }
        }
        return sb.toString();
    }

    /** 选择器能否匹配这台外接 USB 打印机：优先认 VID:PID:SERIAL 或 VID:PID，也支持型号关键词 */
    static boolean matches(PrinterItem item, String rawSelector) {
        if (item == null || rawSelector == null) return false;
        String sel = rawSelector.trim();
        if (sel.isEmpty() || TARGET_INNER.equalsIgnoreCase(sel)) return false;
        if (item.stableId.equalsIgnoreCase(sel)) return true;
        if (item.vidPid.equalsIgnoreCase(sel)) return true;
        return item.label.toUpperCase(Locale.ROOT).contains(sel.toUpperCase(Locale.ROOT));
    }

    /**
     * 把当前连接着的打印机生成「一键固定端口」配置串（例如 "9100=04B8:0E28;9101=0FE6:811E"）：
     * 两台同 VID:PID 且读得到序列号时自动带上序列号区分。
     */
    static String buildSuggestedMap(int basePort, boolean hasInner, List<PrinterItem> usbPrinters) {
        int port = sanitizeBasePort(basePort);
        List<PrinterItem> list = usbPrinters == null ? Collections.<PrinterItem>emptyList() : usbPrinters;
        Map<String, Integer> vidPidCounts = new LinkedHashMap<>();
        for (PrinterItem p : list) {
            Integer n = vidPidCounts.get(p.vidPid);
            vidPidCounts.put(p.vidPid, n == null ? 1 : n + 1);
        }
        List<String> parts = new ArrayList<>();
        if (hasInner) {
            parts.add(port + "=" + TARGET_INNER);
            port++;
        }
        for (PrinterItem p : list) {
            if (port > 65535) break;
            boolean dup = vidPidCounts.get(p.vidPid) != null && vidPidCounts.get(p.vidPid) > 1;
            String key = (dup && !p.serial.isEmpty()) ? p.stableId : (!p.serial.isEmpty() ? p.stableId : p.vidPid);
            parts.add(port + "=" + key);
            port++;
        }
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < parts.size(); i++) {
            if (i > 0) sb.append(';');
            sb.append(parts.get(i));
        }
        return sb.toString();
    }

    static int sanitizeBasePort(int basePort) {
        return (basePort > 0 && basePort <= 65535) ? basePort : StoreConfig.DEFAULT_RELAY_PORT;
    }

    /**
     * 规划要监听的中继端口列表。
     */
    static PlanResult plan(int basePort, String relayMap, boolean hasInner, List<PrinterItem> usbPrinters) {
        int startPort = sanitizeBasePort(basePort);
        List<PrinterItem> list = usbPrinters == null ? Collections.<PrinterItem>emptyList() : usbPrinters;
        String spec = relayMap == null ? "" : relayMap.trim();
        List<Binding> out = new ArrayList<>();
        List<String> warnings = new ArrayList<>();

        if (!spec.isEmpty()) {
            Set<Integer> usedPorts = new LinkedHashSet<>();
            String[] entries = spec.split("[;,\\n]+");
            for (String rawEntry : entries) {
                String entry = rawEntry.trim();
                if (entry.isEmpty()) continue;
                int eq = entry.indexOf('=');
                if (eq <= 0 || eq >= entry.length() - 1) {
                    warnings.add("映射格式不对（应为 端口=VID:PID）：" + entry);
                    continue;
                }
                String portStr = entry.substring(0, eq).trim();
                String selector = entry.substring(eq + 1).trim();
                int p;
                try {
                    p = Integer.parseInt(portStr);
                } catch (NumberFormatException e) {
                    warnings.add("端口号无效：" + portStr);
                    continue;
                }
                if (p < 1024 || p > 65535) {
                    warnings.add("端口号需在 1024–65535 之间：" + p);
                    continue;
                }
                if (!usedPorts.add(p)) {
                    warnings.add("端口重复映射，已忽略后一条：" + entry);
                    continue;
                }
                if (TARGET_INNER.equalsIgnoreCase(selector)) {
                    out.add(new Binding(p, KIND_INNER, -1, TARGET_INNER, "机身打印机"));
                } else {
                    PrinterItem hit = null;
                    for (PrinterItem item : list) {
                        if (matches(item, selector)) {
                            hit = item;
                            break;
                        }
                    }
                    String desc = hit != null ? hit.label : ("USB 打印机 [" + selector + "]（未连接）");
                    out.add(new Binding(p, KIND_SELECTOR, -1, selector, desc));
                }
            }
            if (!out.isEmpty()) return new PlanResult(out, warnings);
            warnings.add("自定义端口映射均未生效，回退为自动分配");
        }

        int port = startPort;
        if (hasInner) {
            out.add(new Binding(port, KIND_INNER, -1, TARGET_INNER, "机身打印机"));
            port++;
        }
        int usbSlots = list.size();
        // 商米 D3 等无内置打印机的终端：即使当前 0 台 USB 打印机在线，也先把起始端口（默认 9100）监听起来，插上/开机即通
        if (!hasInner && usbSlots == 0) usbSlots = 1;
        for (int i = 0; i < usbSlots && port <= 65535; i++) {
            String desc = i < list.size() ? list.get(i).label : "等待外接 USB 打印机接入";
            out.add(new Binding(port, KIND_SLOT, i, "", desc));
            port++;
        }
        return new PlanResult(out, warnings);
    }

    /**
     * 解析 USB Printer Class 标准 GET_PORT_STATUS（bmRequestType=0xA1, bRequest=0x01）返回的 IEEE-1284 1 字节状态：
     * · neg / 不支持（statusByte < 0）：设备不支持控制查询，按在线（ready）处理；
     * · bit 5 (0x20) Paper Empty = 1 → paper_out（缺纸）；
     * · bit 3 (0x08) Not Error = 0 → offline（故障 / 开盖 / 报错）；
     * · 其余 → ready。
     * 注：部分兼容芯烨/得力芯片 GET_PORT_STATUS 全 0（0x00）代表不实现该寄存器，0x00 按 ready 处理以免误判常驻故障。
     */
    static String parseUsbPortStatus(int statusByte) {
        if (statusByte < 0) return PrintRelay.READY;
        int b = statusByte & 0xff;
        if (b == 0x00 || b == 0xff) return PrintRelay.READY;
        if ((b & 0x20) != 0) return PrintRelay.PAPER_OUT;
        if ((b & 0x08) == 0) return PrintRelay.OFFLINE;
        return PrintRelay.READY;
    }
}
