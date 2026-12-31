// 提前下钟先问一句（src/client/features/frontline/finishAsk.ts）：技师部 2026-12-08 需求二，PENDING_DECISIONS.md JB6「下钟二次确认 默认开」、JB8 连按不算确认。
// 试营业前排查（2026-12-31，kroom-5）：康美养生「上钟 / 下钟」是同一个键，刚上钟再点一下就下钟，还剩 139 分钟也不问、退不回来。
import { expect } from 'vitest';
import { test } from './steps';
import { confirmEarlyFinish, earlyFinishAsk } from '../src/client/features/frontline/finishAsk';

const AT = Date.parse('2027-01-01T12:00:00.000Z');
const clock = (doneMin: number, minutes = 140) => ({
  techNo: '805',
  techName: 'SPA5',
  itemName: '瑞典式深度舒压SPA',
  startedAt: new Date(AT - doneMin * 60_000).toISOString(),
  plannedEnd: new Date(AT + (minutes - doneMin) * 60_000).toISOString(),
});

test('提前下钟先问一句（JB6）', async ({ step }) => {
  await step('还没到钟：写清做了几分钟、还剩几分钟', () => {
    const q = earlyFinishAsk(clock(1), AT, 'S305 · 手牌 A6006')!;
    expect(q.title).toBe('提前下钟？805 号 SPA5');
    expect(q.prompt).toContain('还剩 139 分钟');
    expect(q.prompt).toContain('才做了 1 分钟');
    expect(q.prompt).toContain('S305 · 手牌 A6006 · 瑞典式深度舒压SPA');
    expect(q.options.map((o) => o.value)).toEqual(['go', 'no']);
  });
  await step('最后不到一分钟也算没到钟（写 1 分钟）', () => expect(earlyFinishAsk({ ...clock(0), plannedEnd: new Date(AT + 20_000).toISOString() }, AT, 'S305')!.prompt).toContain('还剩 1 分钟'));
  await step('到钟、超时的是正常下钟，不问', () => {
    expect(earlyFinishAsk(clock(140), AT, 'S305')).toBeNull();
    expect(earlyFinishAsk(clock(155), AT, 'S305')).toBeNull();
  });
  await step('没有计划下钟时刻的说不出还剩几分钟，也先问（不默默结束）', () => expect(earlyFinishAsk({ ...clock(3), plannedEnd: null }, AT, 'S305')!.prompt).toContain('才做了 3 分钟'));
});

test('问句的回答：只有「确认下钟」才下；问出来 300 毫秒内就答的是连按，再问一次（JB8）', async ({ step }) => {
  const kitOf = (answers: { v: string | null; after: number }[]) => {
    let t = 1000;
    const asked: string[] = [];
    return {
      asked,
      clock: () => t,
      kit: {
        askFor: async (a: { title: string }) => {
          asked.push(a.title);
          const next = answers.shift()!;
          t += next.after;
          return next.v;
        },
      },
    };
  };
  await step('隔了一会儿点「确认下钟」→ 下', async () => {
    const k = kitOf([{ v: 'go', after: 800 }]);
    expect(await confirmEarlyFinish(k.kit, clock(1), AT, 'S305', k.clock)).toBe(true);
    expect(k.asked).toHaveLength(1);
  });
  await step('连按的第二下（120 毫秒）不算，再问一次；第二次慢慢答的才算', async () => {
    const k = kitOf([
      { v: 'go', after: 120 },
      { v: 'go', after: 900 },
    ]);
    expect(await confirmEarlyFinish(k.kit, clock(1), AT, 'S305', k.clock)).toBe(true);
    expect(k.asked).toHaveLength(2);
  });
  await step('Esc、选「先不下」、读卡器打进来的卡号 → 都不下', async () => {
    for (const v of [null, 'no', '0012345678']) expect(await confirmEarlyFinish(kitOf([{ v, after: 900 }]).kit, clock(1), AT, 'S305', () => 0)).toBe(false);
  });
  await step('到钟的直接下，不问', async () => {
    const k = kitOf([]);
    expect(await confirmEarlyFinish(k.kit, clock(141), AT, 'S305', k.clock)).toBe(true);
    expect(k.asked).toHaveLength(0);
  });
});
