// 连接池（src/server/db.ts，docs/CAPACITY.md 第 3.1 节）：查询在每条连接上排满 100 条时开事务，原来 BEGIN 落在没独占的连接上，
// 那条连接留在没提交的事务里，后面不开事务的直接写入「成功」了却没提交，连接一断全丢。
import { setImmediate as nextTurn } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createSql, isPool, type Db, type Sql } from '../src/server/db';
import { settingRow } from '../src/server/lib/store-settings';
import { setup, TEST_DB, type TestContext } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
  await ctx.sql`CREATE TABLE pool_probe (id int)`;
});
afterAll(async () => ctx.close());

const many = <T>(n: number, fn: (i: number) => T) => Array.from({ length: n }, (_, i) => fn(i));
async function withPool<T>(options: Parameters<typeof createSql>[1], fn: (sql: Sql) => Promise<T>): Promise<T> {
  const sql = createSql(TEST_DB, options);
  try {
    return await fn(sql);
  } finally {
    await sql.end({ timeout: 1 });
  }
}

describe('连接池', () => {
  it('不管总共给几条连接，直接查询、事务、独占连接都有得用', async () => {
    for (const max of [1, 2, 4, 5, 6, 7, 10]) {
      await withPool({ max, poolWaitMs: 2000 }, async (sql) => {
        const one = (db: Pick<Sql, 'unsafe'>) => db.unsafe('SELECT 1 AS one').then((r) => r[0]!.one);
        const own = async () => {
          const conn = await sql.reserve();
          return one(conn).finally(() => conn.release());
        };
        expect(await one(sql), `max=${max}`).toBe(1);
        expect(await Promise.all([one(sql), sql.begin((tx) => one(tx as unknown as Sql)), own()]), `max=${max}`).toEqual([1, 1, 1]);
      });
    }
  });

  it('每条连接都排满查询时开事务：事务照常成功，不开事务的写入真的写进去了', async () => {
    const acked = await withPool({ max: 10 }, async (sql) => {
      const read = (i: number) => sql`SELECT ${i}::int AS a`.execute();
      // 语句先在每条连接上准备好：没准备过的要先问一次类型，排不满
      for (let k = 0; k < 20; k++) await Promise.all(many(10, read));
      const reads = many(1000, read);
      await new Promise((r) => setImmediate(r));
      const txs = many(10, () => sql.begin(async (tx) => tx`SELECT 1`));
      await Promise.all([...reads, ...txs]);
      await Promise.all(many(50, (i) => sql`INSERT INTO pool_probe VALUES (${i})`));
      return 50;
    });
    const [row] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pool_probe`;
    expect(row!.n).toBe(acked);
  });

  it('事务的连接都占着时排队等，先来先得；等太久回 DB_BUSY，占着的放开以后照常', async () => {
    await withPool({ max: 2, poolWaitMs: 200 }, async (sql) => {
      const release: (() => void)[] = [];
      const holding = many(2, () => sql.begin(() => new Promise<void>((r) => release.push(r))));
      await expect(sql.begin(async (tx) => tx`SELECT 1`)).rejects.toMatchObject({ status: 503, code: 'DB_BUSY' });
      // 直接查询有自己的连接，不受影响
      expect((await sql`SELECT 1 AS one`)[0]!.one).toBe(1);
      const order: number[] = [];
      const queued = many(3, (i) => sql.begin(async () => void order.push(i)));
      release[0]!(); // 只放开一个：排队的一个接一个轮流用它
      await Promise.all(queued);
      expect(order).toEqual([0, 1, 2]);
      release[1]!();
      await Promise.all(holding);
    });
  });

  it('事务连接连续中断：排队写入接着办，未提交的回滚，已确认的各留一笔，两个名额都能再用', async () => {
    await ctx.sql`CREATE TABLE pool_recovery (id int)`;
    const confirmed: number[] = [];
    await withPool({ max: 2 }, async (sql) => {
      for (let round = 0; round < 3; round++) {
        const id = round * 3;
        await sql.begin(async (holding) => {
          await holding`INSERT INTO pool_recovery VALUES (${id})`;
          // 保持第一笔事务不动，第二笔占满剩余名额，第三笔只能等第二笔释放。
          const events: string[] = [];
          const interrupted = sql
            .begin(async (tx) => {
              await tx`INSERT INTO pool_recovery VALUES (${id + 1})`;
              events.push('已写入未提交');
              // 模拟回调一直等不到结果。只有 PostgreSQL 断开这笔空闲事务，排队者才能继续。
              await tx`SET LOCAL idle_in_transaction_session_timeout = '150ms'`;
              return new Promise<never>(() => {});
            })
            .finally(() => events.push('事务结束'));
          const queued = sql.begin(async (tx) => {
            events.push('排队者开始');
            await tx`INSERT INTO pool_recovery VALUES (${id + 2})`;
          });
          const [lost, saved] = await Promise.allSettled([interrupted, queued]);
          expect(lost).toMatchObject({ status: 'rejected', reason: { code: '25P03' } });
          expect(saved).toMatchObject({ status: 'fulfilled' });
          expect(events).toEqual(['已写入未提交', '事务结束', '排队者开始']);
        });
        confirmed.push(id, id + 2);
        const rows = await ctx.sql<{ id: number }[]>`SELECT id FROM pool_recovery ORDER BY id`;
        expect(rows.map((row) => row.id)).toEqual(confirmed);
      }
      // 同时借满两条事务连接，避免串行查询只用一个名额也能通过。
      await sql.begin(async (first) => {
        const [a] = await first`SELECT pg_backend_pid() AS pid`;
        const [b] = await sql.begin(async (second) => second`SELECT pg_backend_pid() AS pid`);
        expect(a!.pid).not.toBe(b!.pid);
      });
    });
  });

  it('事务超时断线后才返回或报错：不向失效的连接补发提交或回滚，也不动后来借出的连接', async () => {
    await ctx.sql`CREATE TABLE late_transaction (id int)`;
    await withPool({ max: 2 }, async (sql) => {
      for (const lateError of [false, true]) {
        let resume!: () => void;
        const paused = new Promise<void>((done) => (resume = done));
        const value = lateError ? 2 : 1;
        const lost = sql.begin(async (tx) => {
          await tx`INSERT INTO late_transaction VALUES (${-value})`;
          await tx`SET LOCAL idle_in_transaction_session_timeout = '150ms'`;
          await paused;
          if (lateError) throw new Error('模拟上游迟到的错误');
        });
        await expect(lost).rejects.toMatchObject({ code: '25P03' });
        // 让新的事务持有连接，旧回调恢复；等过驱动延后写入的事件轮次，再查原本的写入。
        await sql.begin(async (tx) => {
          await tx`INSERT INTO late_transaction VALUES (${value})`;
          resume();
          await nextTurn();
          await nextTurn();
          expect(await ctx.sql`SELECT id FROM late_transaction WHERE id = ${value}`).toHaveLength(0);
        });
      }
      const saved = await ctx.sql<{ id: number }[]>`SELECT id FROM late_transaction ORDER BY id`;
      expect(saved.map((r) => r.id)).toEqual([1, 2]);
    });
  });

  it('独占事务捕获了 SQL 错误仍须验证提交回执，只有恢复到保存点才能继续', async () => {
    await ctx.sql`CREATE TABLE reserved_result (id int)`;
    await withPool({ max: 2 }, async (sql) => {
      const conn = await sql.reserve();
      try {
        const divide = async (tx: Db) => {
          await expect(tx`SELECT 1/0`).rejects.toMatchObject({ code: '22012' });
        };
        const failed = conn.begin(async (tx) => {
          await tx`INSERT INTO reserved_result VALUES (1)`;
          await divide(tx);
          return '未生效';
        });
        await expect(failed).rejects.toMatchObject({ code: 'TX_ROLLED_BACK' });
        const saved = await conn.begin(async (tx) => {
          await tx`INSERT INTO reserved_result VALUES (2)`;
          await tx`SAVEPOINT recover`;
          await divide(tx);
          await tx`ROLLBACK TO SAVEPOINT recover`;
          await tx`INSERT INTO reserved_result VALUES (3)`;
          return '已提交';
        });
        expect(saved).toBe('已提交');
        expect((await ctx.sql`SELECT id FROM reserved_result ORDER BY id`).map((row) => row.id)).toEqual([2, 3]);
      } finally {
        conn.release();
      }
    });
  });

  it('独占连接按同步或异步方式归还，后续仍可同时借满且不会重复释放名额', async () => {
    await withPool({ max: 2, poolWaitMs: 1000 }, async (sql) => {
      const [a, b] = await Promise.all([sql.reserve(), sql.reserve()]);
      a[Symbol.dispose]();
      await b[Symbol.asyncDispose]();
      a.release();
      const pair = await Promise.all([sql.reserve(), sql.reserve()]);
      try {
        const pids = await Promise.all(pair.map(async (c) => (await c<{ id: number }[]>`SELECT pg_backend_pid() AS id`)[0]!.id));
        expect(new Set(pids).size).toBe(2);
      } finally {
        pair.forEach((c) => c.release());
      }
    });
  });

  it('按作用域结束连接池时，直接查询、事务和独占连接同时关闭', async () => {
    await withPool({ max: 6 }, async (sql) => {
      await sql`SELECT 1`;
      await sql.begin(async (tx) => tx`SELECT 1`);
      (await sql.reserve()).release();
      await sql[Symbol.asyncDispose]();
      await expect(sql`SELECT 1`).rejects.toMatchObject({ code: 'CONNECTION_ENDED' });
      await expect(sql.begin(async (tx) => tx`SELECT 1`)).rejects.toMatchObject({ code: 'CONNECTION_ENDED' });
      await expect(sql.reserve()).rejects.toMatchObject({ code: 'CONNECTION_ENDED' });
    });
  });

  it('只有一个连接时，借出的独占连接能在原会话内开启事务和回滚', async () => {
    await withPool({ max: 1 }, async (sql) => {
      const conn = await sql.reserve();
      try {
        const [before] = await conn`SELECT pg_backend_pid() AS pid`;
        const [during] = await conn.begin(async (tx) => tx`SELECT pg_backend_pid() AS pid`);
        expect(during!.pid).toBe(before!.pid);
        await expect(conn.begin(async (tx) => tx`SELECT 1/0`)).rejects.toMatchObject({ code: '22012' });
        const [after] = await conn`SELECT pg_backend_pid() AS pid`;
        expect(after!.pid).toBe(before!.pid);
      } finally {
        conn.release();
      }
    });
  });

  it('计时器还没来得及执行时也不能让过期的请求拿走名额，后面有效的请求能接着用', async () => {
    await withPool({ max: 2, poolWaitMs: 5_000 }, async (sql) => {
      const [a, b] = await Promise.all([sql.reserve(), sql.reserve()]);
      // 只移动单调时钟。模拟事件循环正忙，5 秒排队期限已过，定时器还没轮到。
      const clock = vi.spyOn(performance, 'now').mockReturnValue(100);
      try {
        const first = sql.reserve().then(
          (conn) => {
            conn.release();
            return '过期请求拿到了连接';
          },
          (error: unknown) => error,
        );
        clock.mockReturnValue(5_101);
        const next = sql.reserve().then((conn) => {
          conn.release();
          return '已归还';
        });
        a.release();
        const [expired, active] = await Promise.all([first, next]);
        expect(expired).toMatchObject({ code: 'DB_BUSY', status: 503 });
        expect(active).toBe('已归还');
      } finally {
        clock.mockRestore();
        a.release();
        b.release();
      }
      const both = await Promise.all([sql.reserve(), sql.reserve()]);
      for (const c of both) c.release();
    });
  });

  it('独占连接上的 begin 用的是同一条连接；拿着独占连接不占事务的名额', async () => {
    await withPool({ max: 2, poolWaitMs: 200 }, async (sql) => {
      const conns = await Promise.all(many(2, () => sql.reserve()));
      const pid = async (db: Db) => (await db<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid;
      const [conn] = conns;
      const own = await pid(conn!);
      expect(await conn!.begin(async (tx) => pid(tx))).toBe(own);
      await expect(conn!.begin(async (tx) => tx`SELECT 1/0`)).rejects.toMatchObject({ code: '22012' });
      expect(await pid(conn!)).toBe(own); // 出错回滚以后还能接着用
      await sql.begin(async (tx) => tx`SELECT 1`);
      for (const c of conns) c.release();
      conns[0]!.release(); // 多放一次不多给名额
      const again = await Promise.all(many(2, () => sql.reserve()));
      await expect(sql.reserve()).rejects.toMatchObject({ code: 'DB_BUSY' });
      for (const c of again) c.release();
    });
  });
});

describe('设置合批读取', () => {
  it('同时读的拼成一次查；保存以后马上读到新的；事务里读的是自己改过的', async () => {
    const { sql } = ctx;
    await sql`INSERT INTO settings (key, value) VALUES ('probe_a', '1'::jsonb), ('probe_b', 'null'::jsonb)`;
    expect(isPool(sql)).toBe(true);
    const read = (key: string) => settingRow<number | null>(sql, key);
    expect(await Promise.all([read('probe_a'), read('probe_b'), read('probe_none'), read('probe_a')])).toEqual([{ value: 1 }, { value: null }, undefined, { value: 1 }]);
    const before = read('probe_a'); // 已经在读的那一批
    await sql`UPDATE settings SET value = '2'::jsonb WHERE key = 'probe_a'`;
    expect((await Promise.all([before, read('probe_a')]))[1]).toEqual({ value: 2 });
    await sql.begin(async (tx) => {
      await tx`UPDATE settings SET value = '3'::jsonb WHERE key = 'probe_a'`;
      expect(await settingRow(tx, 'probe_a')).toEqual({ value: 3 });
      expect(await read('probe_a')).toEqual({ value: 2 });
    });
    expect(await read('probe_a')).toEqual({ value: 3 });
  });
});
