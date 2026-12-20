package com.yuzu.store;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;

/**
 * 在普通 JVM 上跑 tests/fixtures/card-frames.txt 的样例（与 tests/card-frames.test.ts 同一份），核对 CardFrameParser 与 TS 版结果一致。
 * 用法：bash android-store-app/build-apk.sh --check（或手动 javac + java，见 README）。
 */
public final class CardFrameCheck {
    private CardFrameCheck() {
    }

    public static void main(String[] args) throws Exception {
        String path = args.length > 0 ? args[0] : "tests/fixtures/card-frames.txt";
        List<String> lines = Files.readAllLines(Paths.get(path), StandardCharsets.UTF_8);
        int cases = 0;
        int failed = 0;
        String name = null;
        String format = "auto";
        List<String[]> steps = new ArrayList<>();
        List<String> expected = new ArrayList<>();
        lines.add("== <end>");
        for (String raw : lines) {
            String line = raw.trim();
            if (line.isEmpty() || line.startsWith("#")) continue;
            if (line.startsWith("== ")) {
                if (name != null) {
                    cases++;
                    List<String> got = run(format, steps);
                    if (!got.equals(expected)) {
                        failed++;
                        System.out.println("✗ " + name + "：应为 " + expected + "，实为 " + got);
                    } else {
                        System.out.println("✓ " + name);
                    }
                }
                name = line.substring(3);
                format = "auto";
                steps = new ArrayList<>();
                expected = new ArrayList<>();
                continue;
            }
            if (line.startsWith("format ")) format = line.substring(7).trim();
            else if (line.startsWith("=>")) {
                String card = line.substring(2).trim();
                if (!card.isEmpty()) expected.add(card);
            } else if (line.startsWith("@")) steps.add(line.substring(1).split("\\s+"));
            else throw new IllegalStateException("认不出的样例行：" + line);
        }
        System.out.println(cases + " 段样例，" + failed + " 段不对");
        if (cases < 15 || failed > 0) System.exit(1);
    }

    private static List<String> run(String format, List<String[]> steps) {
        CardFrameParser p = new CardFrameParser(format);
        List<String> got = new ArrayList<>();
        for (String[] s : steps) {
            long at = Long.parseLong(s[0]);
            if (s.length == 2 && "idle".equals(s[1])) {
                got.addAll(p.idle(at));
                continue;
            }
            byte[] bytes = new byte[s.length - 1];
            for (int i = 1; i < s.length; i++) bytes[i - 1] = (byte) Integer.parseInt(s[i], 16);
            got.addAll(p.feed(bytes, bytes.length, at));
        }
        return got;
    }
}
