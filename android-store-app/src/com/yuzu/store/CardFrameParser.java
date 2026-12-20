package com.yuzu.store;

import java.util.ArrayList;
import java.util.List;

/**
 * 串口读卡器的报文 → 卡号。与 src/shared/card-frames.ts（Windows 外壳）逐条对应，两边共用 tests/fixtures/card-frames.txt 的样例
 * （test/CardFrameCheck.java 在普通 JVM 上跑）。不依赖 Android 类。
 *
 * 认三种：文字加回车或换行；STX(0x02)…ETX(0x03) 包着；什么结尾都没有时静默 80 毫秒算一张（全是可见字符当文字，否则按十六进制）。
 * 同一张卡 1 秒内重复报只算一次（贴着不动一直顺延）。format 为 "hex" 时不认结尾符、只按静默分帧。
 */
final class CardFrameParser {
    static final long IDLE_MS = 80;
    static final long DEBOUNCE_MS = 1000;
    static final int MIN_TEXT = 4;
    static final int MIN_BYTES = 4;
    static final int MAX_BYTES = 32;
    private static final int MAX_FRAME = 256;

    private final String format;
    private final long idleMs;
    private final long debounceMs;
    private final byte[] buf = new byte[MAX_FRAME];
    private int len = 0;
    private boolean framed = false;
    private boolean overflow = false;
    private long lastByteAt = Long.MIN_VALUE / 2;
    private String lastCard = "";
    private long lastCardAt = Long.MIN_VALUE / 2;

    CardFrameParser(String format) {
        this(format, IDLE_MS, DEBOUNCE_MS);
    }

    CardFrameParser(String format, long idleMs, long debounceMs) {
        this.format = ("text".equals(format) || "hex".equals(format)) ? format : "auto";
        this.idleMs = idleMs;
        this.debounceMs = debounceMs;
    }

    synchronized List<String> feed(byte[] bytes, int count, long at) {
        List<String> out = new ArrayList<>();
        boolean hexMode = "hex".equals(format);
        for (int i = 0; i < count; i++) {
            int b = bytes[i] & 0xff;
            if (!hexMode) {
                if (b == 0x02) {
                    len = 0;
                    overflow = false;
                    framed = true;
                    continue;
                }
                if (b == 0x03 && framed) {
                    take(at, out);
                    continue;
                }
                if ((b == 0x0d || b == 0x0a) && !framed) {
                    take(at, out);
                    continue;
                }
            }
            if (len >= MAX_FRAME) overflow = true;
            else buf[len++] = (byte) b;
        }
        lastByteAt = at;
        return out;
    }

    synchronized List<String> idle(long at) {
        List<String> out = new ArrayList<>();
        if ((len > 0 || overflow) && at - lastByteAt >= idleMs) take(at, out);
        return out;
    }

    synchronized boolean hasPending() {
        return len > 0 || overflow;
    }

    synchronized void reset() {
        len = 0;
        framed = false;
        overflow = false;
        lastByteAt = Long.MIN_VALUE / 2;
        lastCard = "";
        lastCardAt = Long.MIN_VALUE / 2;
    }

    private void take(long at, List<String> out) {
        int n = len;
        boolean dropped = overflow;
        len = 0;
        framed = false;
        overflow = false;
        if (dropped || n == 0) return;
        String card = cardFromFrame(buf, n, format);
        if (card == null) return;
        boolean repeat = card.equals(lastCard) && at - lastCardAt < debounceMs;
        lastCard = card;
        lastCardAt = at;
        if (!repeat) out.add(card);
    }

    static String cardFromFrame(byte[] frame, int n, String format) {
        if ("hex".equals(format)) return asHex(frame, n);
        boolean printable = n > 0;
        for (int i = 0; i < n && printable; i++) {
            int b = frame[i] & 0xff;
            if (b < 0x20 || b > 0x7e) printable = false;
        }
        if (printable) {
            StringBuilder sb = new StringBuilder(n);
            for (int i = 0; i < n; i++) {
                char c = (char) (frame[i] & 0xff);
                if (c != ' ') sb.append(c);
            }
            int l = sb.length();
            return l >= MIN_TEXT && l <= 64 ? sb.toString() : null;
        }
        return "auto".equals(format) ? asHex(frame, n) : null;
    }

    private static String asHex(byte[] frame, int n) {
        if (n < MIN_BYTES || n > MAX_BYTES) return null;
        boolean allZero = true;
        boolean allFf = true;
        StringBuilder sb = new StringBuilder(n * 2);
        for (int i = 0; i < n; i++) {
            int b = frame[i] & 0xff;
            if (b != 0x00) allZero = false;
            if (b != 0xff) allFf = false;
            sb.append(Character.toUpperCase(Character.forDigit(b >> 4, 16)));
            sb.append(Character.toUpperCase(Character.forDigit(b & 0xf, 16)));
        }
        return allZero || allFf ? null : sb.toString();
    }
}
