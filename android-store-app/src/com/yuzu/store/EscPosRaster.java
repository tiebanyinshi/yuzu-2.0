package com.yuzu.store;

import java.io.ByteArrayOutputStream;

/**
 * 1-bit 黑白光栅转标准 ESC/POS 位图指令（纯 Java 8，不引 Android 类，build-apk.sh --check 直接测）：
 * 用于商米 D3 等无内置机身打印机、但接了外接 USB 小票机时，页面点本地打印（Printing.java）静默输出并切纸。
 * 协议与 Mac 端 PyUSB 直连（docs/HARDWARE.md 第 11.5 节）一致：
 *   ESC @（1B 40 初始化）→ 分带 GS v 0（每带最多 255 行，全白行用 ESC J 走纸省带宽）→ GS V B 0（1D 56 42 00 走到切刀位半切）。
 */
final class EscPosRaster {
    static final int MAX_BAND_ROWS = 240;

    private EscPosRaster() {
    }

    /**
     * packedRows：按行紧凑排列的 1-bit 数据（每行 bytesPerRow = (widthDots + 7) / 8 字节，高位在前，1 = 黑点、0 = 白底）。
     */
    static byte[] encode(int widthDots, int heightDots, byte[] packedRows, boolean cutPaper) {
        if (widthDots <= 0 || heightDots <= 0) return new byte[0];
        int bytesPerRow = (widthDots + 7) / 8;
        if (packedRows == null || packedRows.length < bytesPerRow * heightDots) {
            throw new IllegalArgumentException("位图字节长度不足");
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream(Math.min(packedRows.length + 64, 512 * 1024));
        // ESC @ 初始化
        out.write(0x1b);
        out.write(0x40);

        int y = 0;
        while (y < heightDots) {
            // 跳过连续全白行，用 ESC J n（每次最多 255 点）快速走纸
            int white = 0;
            while (y + white < heightDots && isRowBlank(packedRows, (y + white) * bytesPerRow, bytesPerRow)) {
                white++;
            }
            if (white > 0) {
                int rem = white;
                while (rem > 0) {
                    int step = Math.min(255, rem);
                    out.write(0x1b);
                    out.write(0x4a);
                    out.write(step & 0xff);
                    rem -= step;
                }
                y += white;
                continue;
            }
            // 取一段非全白带（最多 MAX_BAND_ROWS 行，若遇到连续 24 行以上全白则提前截断改走纸）
            int bandEnd = Math.min(heightDots, y + MAX_BAND_ROWS);
            int rows = 0;
            int trailingWhite = 0;
            for (int r = y; r < bandEnd; r++) {
                rows++;
                if (isRowBlank(packedRows, r * bytesPerRow, bytesPerRow)) {
                    trailingWhite++;
                    if (trailingWhite >= 24) {
                        rows -= trailingWhite;
                        break;
                    }
                } else {
                    trailingWhite = 0;
                }
            }
            if (rows <= 0) rows = 1;
            // GS v 0 m xL xH yL yH d1..dk
            out.write(0x1d);
            out.write(0x76);
            out.write(0x30);
            out.write(0x00);
            out.write(bytesPerRow & 0xff);
            out.write((bytesPerRow >> 8) & 0xff);
            out.write(rows & 0xff);
            out.write((rows >> 8) & 0xff);
            out.write(packedRows, y * bytesPerRow, rows * bytesPerRow);
            y += rows;
        }

        if (cutPaper) {
            // GS V B 0：走纸到切刀位并半切（兼容爱普生 TM-T83III、芯烨 80mm 等全系列 ESC/POS 小票机）
            out.write(0x1d);
            out.write(0x56);
            out.write(0x42);
            out.write(0x00);
        } else {
            // ESC d 3：不切纸时走 3 行
            out.write(0x1b);
            out.write(0x64);
            out.write(0x03);
        }
        return out.toByteArray();
    }

    private static boolean isRowBlank(byte[] buf, int offset, int len) {
        for (int i = 0; i < len; i++) {
            if (buf[offset + i] != 0) return false;
        }
        return true;
    }
}
