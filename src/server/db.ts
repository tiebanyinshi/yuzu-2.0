import postgres from 'postgres';
import { AppError } from './lib/errors';
import { currentStoreId, DEFAULT_STORE_ID } from './lib/store-context';

/** 通过 createSql 借出的独占连接可在原会话内开事务，不可再借一条。 */
export type ReservedConnection = postgres.ReservedSql<{}> & Pick<Tx, 'begin'>;
// 业务先等自己的并发名额，只向调用方承诺普通 Promise，不暴露驱动原生排队器独有的 cancel 和 signal。
export interface Sql extends postgres.ISql<{}>, TransactionSource, Pick<postgres.Sql<{}>, 'end' | 'options' | typeof Symbol.asyncDispose> {
  reserve(): Promise<ReservedConnection>;
}
export type Tx = postgres.TransactionSql<{}>;
/** 能在当前连接上开启事务的入口。持有会话锁时必须继续使用原连接。 */
export type TransactionSource = Pick<Tx, 'begin'>;
/** 只需执行查询，可以传连接池、借出的独占连接或已开启的事务。 */
export type Db = Sql | ReservedConnection | Tx;
/** 拼进查询里的一段条件（db`...` 不带 await） */
export type Fragment = postgres.PendingQuery<postgres.Row[]>;

const pools = new WeakSet<object>();
/** 是连接池本身：每句各自读最新的。事务、独占连接不是（它们读的是自己那个快照、自己改过的） */
export const isPool = (db: Db): db is Sql => pools.has(db);

/** 等一条空闲连接最多这么久：页面 15 秒超时之前给出答复。等不到时这个事务还没开始 */
const POOL_WAIT_MS = 10_000;

/**
 * 直接查询、事务、独占连接各用一组连接（千人并发，docs/CAPACITY.md 第 3.1 节）。postgres.js 在一条连接上排着的查询到 100 条时，
 * sql.begin 的 BEGIN 会落在没有独占的连接上：这个事务报 UNSAFE_TRANSACTION，那条连接却留在没提交的事务里，后面别的请求直接写入的
 * 页面收到成功、连接一断全部丢掉。事务自己一组、同时开的不超过连接数，BEGIN 就总是落在空闲的连接上。
 * 独占连接（会话级咨询锁）再分一组：拿着它的还要开事务，两样抢同一组会互相等死。连接都是用到才开，max 是三组合计的上限
 */
function poolSizes(max: number): { direct: number; tx: number; reserved: number } {
  if (max <= 4) return { direct: max, tx: max, reserved: max };
  const reserved = Math.max(2, Math.round(max * 0.15));
  const tx = Math.round((max - reserved) * 0.65);
  return { direct: max - reserved - tx, tx, reserved };
}

/** 先来先得的名额；等太久抛 DB_BUSY（503：写请求在页面上照旧按「结果待确认」查回，一次请求里可能前面的事务已经提交，不能说成没处理） */
function createGate(slots: number, waitMs: number) {
  let free = slots;
  const waiting = new Set<() => boolean>();
  const release = () => {
    // 事件循环忙时，释放连接可能比已到期的定时器先执行。把名额交给第一个仍有效的请求。
    for (const grant of waiting) {
      waiting.delete(grant);
      if (grant()) return;
    }
    free += 1;
  };
  const acquire = () =>
    new Promise<void>((resolve, reject) => {
      if (free > 0) {
        free -= 1;
        resolve();
        return;
      }
      const deadline = performance.now() + waitMs;
      const expire = () => reject(new AppError(503, 'DB_BUSY', '系统正忙，请稍后刷新核对后再试'));
      const grant = () => {
        clearTimeout(timer);
        if (performance.now() >= deadline) {
          expire();
          return false;
        }
        resolve();
        return true;
      };
      const timer = setTimeout(() => {
        if (waiting.delete(grant)) expire();
      }, waitMs);
      waiting.add(grant);
    });
  return { acquire, release };
}

/**
 * 给独占连接挂上 begin()：postgres.js 独占连接本身没有 begin。事务开在同一条连接上，不再另借一条
 * （拿着会话锁再去借，借不到就互相等死）
 */
function reservedBegin(conn: postgres.ReservedSql<{}>): Tx['begin'] {
  return (async (...args: unknown[]) => {
    const fn = args.at(-1) as (tx: Tx) => Promise<unknown>;
    const mode = typeof args[0] === 'string' ? args[0].replace(/[^a-z ]/gi, '').trim() : '';
    await conn.unsafe(`BEGIN ${mode}`);
    let result: unknown;
    let command: string;
    try {
      result = await fn(conn as unknown as Tx);
      command = (await conn.unsafe('COMMIT')).command;
    } catch (error) {
      await conn.unsafe('ROLLBACK').catch(() => undefined);
      throw error;
    }
    // 回调捕获了 SQL 错误且没有回滚到保存点，PostgreSQL 会把 COMMIT 执行为 ROLLBACK。
    if (command === 'ROLLBACK') throw new AppError(500, 'TX_ROLLED_BACK', '这笔操作已回滚，请刷新核对');
    return result;
  }) as Tx['begin'];
}

type RawSql = postgres.Sql<{ bigint: number; dateOnly: string; timestamptz: string }>;

function splitPools(direct: RawSql, sizes: ReturnType<typeof poolSizes>, waitMs: number): RawSql {
  // 沿用已经解析好的选项（postgres.js 自己的 listen 也这么开），只换连接数；调试回调等改了照样跟着变
  const pool = (max: number) => postgres(Object.create(direct.options, { max: { value: max } }) as postgres.Options<{}>);
  const txPool = pool(sizes.tx);
  const reservedPool = pool(sizes.reserved);
  const txGate = createGate(sizes.tx, waitMs);
  const reservedGate = createGate(sizes.reserved, waitMs);
  const end = direct.end.bind(direct);
  const endAll = async (opts?: { timeout?: number }) => {
    await Promise.all([end(opts), txPool.end(opts), reservedPool.end(opts)]);
  };
  return Object.assign(direct, {
    begin: async (...args: unknown[]) => {
      await txGate.acquire();
      try {
        return await (txPool.begin as (...a: unknown[]) => Promise<unknown>)(...args);
      } finally {
        txGate.release();
      }
    },
    reserve: async () => {
      await reservedGate.acquire();
      try {
        const conn = await reservedPool.reserve();
        const release = conn.release.bind(conn);
        let released = false;
        // 显式归还、using 和 await using 都走同一个出口。驱动原有的同步 dispose 直接引用原 release。
        const giveBack = () => {
          if (released) return;
          released = true;
          try {
            release();
          } finally {
            reservedGate.release();
          }
        };
        return Object.assign(conn, {
          begin: reservedBegin(conn as unknown as postgres.ReservedSql<{}>),
          release: giveBack,
          [Symbol.dispose]: giveBack,
          [Symbol.asyncDispose]: async () => giveBack(),
        });
      } catch (error) {
        reservedGate.release();
        throw error;
      }
    },
    end: endAll,
    [Symbol.asyncDispose]: () => endAll(),
  }) as unknown as RawSql;
}

export function createSql(
  databaseUrl: string,
  options: {
    /** 最多开几条连接（直接查询、事务、独占连接三组合计）；1 = 只开一条、不分组（会话里的设置要落在同一条连接上的） */
    max?: number;
    /**
     * 事务开着不动超过这么多毫秒由数据库断开、放掉行锁（8.1.3 WL11，只给应用用：卡住的事务不再一直占着锁，
     * 那一笔照旧是「结果待确认」）；命令行的导入等不设
     */
    idleInTransactionMs?: number;
    /** 等一条空闲连接最多多久（测试用得短） */
    poolWaitMs?: number;
  } = {},
): Sql {
  const max = options.max ?? 10;
  const sizes = poolSizes(max);
  const sql = postgres(databaseUrl, {
    // 沿用既有的日期、布尔、字节等参数类型推断，避免营业日受数据库连接时区影响。
    infer: true,
    max: max === 1 ? 1 : sizes.direct,
    idle_timeout: 30,
    connect_timeout: 10,
    onnotice: () => {},
    connection: {
      // 即时编译（JIT）只对跑几秒的分析查询划算：手牌看板这类子查询多的语句，编译一次 150 毫秒、执行只要十几毫秒
      jit: 'off',
      ...(options.idleInTransactionMs ? { idle_in_transaction_session_timeout: options.idleInTransactionMs } : {}),
    },
    // 结果列名转为驼峰；金额（bigint / sum 结果）转为 number；
    // 营业日 date 保持 "YYYY-MM-DD"；时间戳统一为 ISO 字符串，便于直接输出 JSON。
    transform: { column: { from: postgres.toCamel } },
    types: {
      bigint: { to: 20, from: [20, 1700], serialize: (x: unknown) => String(x), parse: (x: string) => Number(x) },
      dateOnly: { to: 1082, from: [1082], serialize: (x: unknown) => String(x), parse: (x: string) => x },
      timestamptz: {
        to: 1184,
        from: [1184],
        serialize: (x: unknown) => (x instanceof Date ? x.toISOString() : String(x)),
        parse: (x: string) => new Date(x).toISOString(),
      },
    },
  });
  if (max === 1) {
    const reserve = sql.reserve.bind(sql);
    Object.assign(sql, {
      reserve: async () => {
        const conn = await reserve();
        return Object.assign(conn, { begin: reservedBegin(conn as unknown as postgres.ReservedSql<{}>) });
      },
    });
  } else splitPools(sql, sizes, options.poolWaitMs ?? POOL_WAIT_MS);
  return withStoreContext(sql as unknown as Sql);
}

/**
 * 每个事务（含只读快照）开头记上当前门店（8.0.22，docs/MULTISTORE_V8022.md 第 3 节）：当前门店不是本店时
 * set_config('yuzu.store', 门店编号, true)，业务表 store_id 的默认值取它；本店什么都不做（与以往完全一样）。
 */
function withStoreContext(sql: Sql): Sql {
  pools.add(sql);
  // 在封装内部按实参转发两种重载，外部沿用事务回调的精确返回类型。
  const wrapped = sql as unknown as { begin(...args: unknown[]): Promise<unknown> };
  const begin = wrapped.begin.bind(wrapped);
  wrapped.begin = (...args) => {
    const storeId = currentStoreId();
    if (storeId === DEFAULT_STORE_ID) return begin(...args);
    const fn = args[args.length - 1] as (tx: Tx) => unknown;
    const scoped = async (tx: Tx) => {
      await tx`SELECT set_config('yuzu.store', ${String(storeId)}, true)`;
      const result = await fn(tx);
      return Array.isArray(result) ? Promise.all(result) : result;
    };
    return begin(...args.slice(0, -1), scoped);
  };
  return sql;
}

/**
 * 在同一个数据库快照里执行一组只读查询（REPEATABLE READ）。
 * 日结要分多条 SQL 汇总单据、流水与余额，必须读同一时刻的数据，否则营业中查询会出现假差异。
 */
/** 页面上的报表、看板一句最多跑多久（8.1.54 数据库评估第 4 节）：失控的查询不一直占着连接；命令行的自检、对账不限 */
export const REPORT_STATEMENT_TIMEOUT = '60s';

export function readSnapshot<T>(sql: Sql, fn: (tx: Tx) => Promise<T>, opts: { statementTimeout?: string | null } = {}): Promise<T> {
  const limit = opts.statementTimeout === undefined ? REPORT_STATEMENT_TIMEOUT : opts.statementTimeout;
  return sql.begin('isolation level repeatable read read only', async (tx) => {
    // SET LOCAL（不是数据查询，只在这个事务里有效）；时长只认「数字 + 单位」，拼进语句前核对
    if (limit) {
      if (!/^\d+(ms|s|min)$/.test(limit)) throw new Error(`readSnapshot: statementTimeout 写法不对：${limit}`);
      await tx.unsafe(`SET LOCAL statement_timeout = '${limit}'`);
    }
    return fn(tx);
  }) as Promise<T>;
}

/** PostgreSQL 唯一约束冲突 */
/** 外键约束失败（引用的行不存在） */
export function isForeignKeyViolation(error: unknown, constraint?: string): boolean {
  const e = error as { code?: string; constraint_name?: string };
  return typeof error === 'object' && error !== null && e.code === '23503' && (!constraint || e.constraint_name === constraint);
}

export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const e = error as { code?: string; constraint_name?: string };
  return e?.code === '23505' && (!constraint || e.constraint_name === constraint);
}
