// 串口读卡器报文 → 卡号（docs/STORE_APPS.md 第 7 节）：样例在 tests/fixtures/card-frames.txt，
// 安卓外壳的 CardFrameParser.java 用同一份样例（android-store-app/test/CardFrameCheck.java）。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cardFromFrame, createCardFrameReader, type CardFormat } from '@shared/card-frames';

type Step = { at: number; bytes: number[] } | { at: number; idle: true };
interface Case {
  name: string;
  format: CardFormat;
  steps: Step[];
  cards: string[];
}

function loadCases(): Case[] {
  const text = readFileSync(join(__dirname, 'fixtures', 'card-frames.txt'), 'utf8');
  const cases: Case[] = [];
  let cur: Case | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    if (line.startsWith('== ')) {
      cur = { name: line.slice(3), format: 'auto', steps: [], cards: [] };
      cases.push(cur);
      continue;
    }
    if (!cur) throw new Error(`样例开头不是「== 名称」：${line}`);
    if (line.startsWith('format ')) cur.format = line.slice(7).trim() as CardFormat;
    else if (line.startsWith('=>')) {
      const card = line.slice(2).trim();
      if (card) cur.cards.push(card);
    } else if (line.startsWith('@')) {
      const [atText, ...rest] = line.slice(1).split(/\s+/);
      const at = Number(atText);
      if (rest.length === 1 && rest[0] === 'idle') cur.steps.push({ at, idle: true });
      else cur.steps.push({ at, bytes: rest.map((h) => parseInt(h, 16)) });
    } else throw new Error(`认不出的样例行：${line}`);
  }
  return cases;
}

describe('串口读卡器报文', () => {
  const cases = loadCases();

  it('样例文件读得出来，每段都有步骤', () => {
    expect(cases.length).toBeGreaterThanOrEqual(15);
    for (const c of cases) expect(c.steps.length, c.name).toBeGreaterThan(0);
  });

  for (const c of cases) {
    it(c.name, () => {
      const reader = createCardFrameReader({ format: c.format });
      const got: string[] = [];
      for (const s of c.steps) got.push(...('idle' in s ? reader.idle(s.at) : reader.feed(Uint8Array.from(s.bytes), s.at)));
      expect(got).toEqual(c.cards);
    });
  }

  it('卡号都符合设备协议 v1 的 cardNo（1–64 个可见字符）', () => {
    for (const frame of [[0x30, 0x31, 0x32, 0x33], [0xde, 0xad, 0xbe, 0xef], Array.from({ length: 32 }, (_, i) => i + 1)]) {
      const card = cardFromFrame(frame, 'auto');
      expect(card).toMatch(/^[\x21-\x7e]{1,64}$/);
    }
  });

  it('reset 以后同一张卡马上再刷也算', () => {
    const reader = createCardFrameReader();
    const card = Uint8Array.from([0x31, 0x32, 0x33, 0x34, 0x0d]);
    expect(reader.feed(card, 0)).toEqual(['1234']);
    expect(reader.feed(card, 10)).toEqual([]);
    reader.reset();
    expect(reader.feed(card, 20)).toEqual(['1234']);
  });
});
