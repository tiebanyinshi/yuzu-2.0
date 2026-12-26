// 合并读取（lib/shared-read.ts）：同时来的合成一次，但只共用「自己到了以后」才开始的那次读——刚写完就来取的人不能看到旧的。
import { describe, expect, it } from 'vitest';
import type { Sql } from '../src/server/db';
import { sharedRead } from '../src/server/lib/shared-read';
import { runInStore } from '../src/server/lib/store-context';

const pool = () => ({}) as Sql;
/** 由用例决定什么时候读完的一次读：记下每次开始时看到的值 */
function slowRead() {
  let value = 0;
  const finish: (() => void)[] = [];
  let runs = 0;
  return {
    set: (v: number) => (value = v),
    runs: () => runs,
    finish: () => finish.shift()!(),
    read: () => {
      runs += 1;
      const seen = value;
      return new Promise<number>((resolve) => finish.push(() => resolve(seen)));
    },
  };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('合并读取', () => {
  it('正在读的那次不给后到的用；后到的一起等下一次，看得到到达之前写进去的', async () => {
    const sql = pool();
    const s = slowRead();
    const first = sharedRead(sql, 'board', s.read);
    s.set(1); // 第一次读开始以后才写进去
    const later = Array.from({ length: 50 }, () => sharedRead(sql, 'board', s.read));
    expect(s.runs()).toBe(1);
    s.finish();
    expect(await first).toBe(0);
    await tick();
    expect(s.runs()).toBe(2);
    s.finish();
    expect(new Set(await Promise.all(later))).toEqual(new Set([1]));
    expect(s.runs()).toBe(2);
  });

  it('读出错只影响等这一次的，下一次照常重新读', async () => {
    const sql = pool();
    let n = 0;
    const read = async () => {
      n += 1;
      if (n === 1) throw new Error('库断了');
      return n;
    };
    const first = sharedRead(sql, 'x', read);
    const second = sharedRead(sql, 'x', read);
    await expect(first).rejects.toThrow('库断了');
    expect(await second).toBe(2);
    expect(await sharedRead(sql, 'x', read)).toBe(3);
  });

  it('不同门店、不同名字、不同的库各读各的', async () => {
    const [a, b] = [pool(), pool()];
    const s = slowRead();
    const all = [
      sharedRead(a, 'x', s.read),
      sharedRead(a, 'y', s.read),
      sharedRead(b, 'x', s.read),
      new Promise((resolve, reject) => runInStore(2, () => void sharedRead(a, 'x', s.read).then(resolve, reject))),
    ];
    expect(s.runs()).toBe(4);
    for (let i = 0; i < 4; i++) s.finish();
    await Promise.all(all);
  });
});
