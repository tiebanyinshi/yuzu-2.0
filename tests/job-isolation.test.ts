// 每分钟的任务逐条处理（验收 v8.4.56 双店对照：一家店的自动上钟一直写不进去，排在它后面的店每分钟都被跳过）：
// 一条（一家店、一张单）一直失败不耽误后面的，全部跑完再把错误抛给任务记日志。不要数据库。
import { describe, expect, it } from 'vitest';
import type { Db } from '../src/server/db';
import { currentStoreId, forEachStore } from '../src/server/lib/store-context';
import { eachIsolated } from '../src/server/lib/throttle';

describe('eachIsolated：一条失败不耽误后面的', () => {
  it('都成功：按先后各跑一次，不抛', async () => {
    const seen: number[] = [];
    await eachIsolated(
      [1, 2, 3],
      async (n) => {
        seen.push(n);
      },
      (n) => `第 ${n} 条`,
    );
    expect(seen).toEqual([1, 2, 3]);
  });

  it('第一条一直失败：后面的照跑，跑完把原来的错误原样抛出', async () => {
    const seen: number[] = [];
    const boom = new Error('第一条写不进去');
    const run = eachIsolated(
      [1, 2, 3],
      async (n) => {
        if (n === 1) throw boom;
        seen.push(n);
      },
      (n) => `第 ${n} 条`,
    );
    await expect(run).rejects.toBe(boom);
    expect(seen).toEqual([2, 3]);
  });

  it('几条失败：合成一个错误，消息里写明是哪几条', async () => {
    const seen: number[] = [];
    const run = eachIsolated(
      [1, 2, 3],
      async (n) => {
        if (n !== 2) throw new Error(`坏了 ${n}`);
        seen.push(n);
      },
      (n) => `第 ${n} 条`,
    );
    const error = await run.then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors).toHaveLength(2);
    expect((error as AggregateError).message).toBe('2 处出错：第 1 条：坏了 1；第 3 条：坏了 3');
    expect(seen).toEqual([2]);
  });
});

describe('forEachStore：一家店出错不耽误别的店', () => {
  // 只回门店清单的假连接（forEachStore 只查这一次）
  const storesOf = (ids: number[]) => (async () => ids.map((id) => ({ id }))) as unknown as Db;

  it('编号小的店一直失败：后面的店照跑、在自己的门店里跑，跑完抛出那家店的错误', async () => {
    const ran: { storeId: number; current: number }[] = [];
    const boom = new Error('本店自动上钟写不进去');
    const run = forEachStore(storesOf([1, 2, 3]), async (storeId) => {
      if (storeId === 1) throw boom;
      ran.push({ storeId, current: currentStoreId() });
    });
    await expect(run).rejects.toBe(boom);
    expect(ran).toEqual([
      { storeId: 2, current: 2 },
      { storeId: 3, current: 3 },
    ]);
  });

  it('两家店都失败：合成一个错误，消息里带门店编号', async () => {
    const run = forEachStore(storesOf([1, 2]), async (storeId) => {
      throw new Error(`店 ${storeId} 坏了`);
    });
    await expect(run).rejects.toThrow('2 处出错：门店 1：店 1 坏了；门店 2：店 2 坏了');
  });

  it('没有启用的门店：照旧按本店跑一次', async () => {
    const ran: number[] = [];
    await forEachStore(storesOf([]), async (storeId) => {
      ran.push(storeId);
    });
    expect(ran).toEqual([1]);
  });
});
