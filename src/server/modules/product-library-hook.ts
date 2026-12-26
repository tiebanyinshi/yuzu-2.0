// 改了商品库来源的档案（消费项目、菜品、票种、价目表、充值套餐、次卡、券、管家套餐、房型……）以后马上对一遍商品库（店主 2026-12-26，
// docs/PRODUCT_LIBRARY.md 第 4 节）：新建的当场有编码，改名、换类目、删除当场跟上，不等每分钟那一次。
//   · 一定在业务事务提交以后做：同步另取连接，看不到没提交的；放进业务事务还会与商品库导入（商品库的锁 → 收银项目）反向等锁；
//   · 几个保存同时来的合成「最多一次在跑、一次在等」，后到的搭还没开始的那一次，不会漏掉自己刚写的；
//   · 不外抛、最多等 WAIT_MS：编码晚一点不影响这次保存。没成的写日志、记审计（同一个毛病十分钟最多一条），每分钟的任务接着补。
// 这里不引用商品库模块（它引用价目、价目表，倒过来引用就成环），真正的同步由 product-library/index.ts 登记进来。

import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Sql } from '../db';
import { writeAudit } from '../lib/audit';
import type { Deps, OpContext } from '../lib/context';
import { AppError, isBusyError } from '../lib/errors';
import { sharedRead } from '../lib/shared-read';
import { currentStoreId, DEFAULT_STORE_ID, runInStore } from '../lib/store-context';

const WAIT_MS = 3000;
const AUDIT_EVERY_MS = 10 * 60_000;

let syncProducts: ((sql: Sql) => Promise<unknown>) | null = null;
/** 商品库登记路由时把同步交进来；没登记的（只跑某个业务函数的脚本、用例）不同步，等每分钟的任务 */
export function setProductSync(sync: (sql: Sql) => Promise<unknown>): void {
  syncProducts = sync;
}

/** 上一次为同一个毛病记审计的时刻：一样坏档案会让每次同步都失败，不限的话一天几百条 */
const audited = new WeakMap<Sql, Map<string, number>>();

const reasonOf = (error: unknown) => (error instanceof AppError ? error.message : isBusyError(error) ? '当时别处正在改商品库，没排上' : '服务器出错');

async function noteFailure(sql: Sql, ctx: Pick<OpContext, 'actor' | 'ip'>, what: string, error: unknown): Promise<void> {
  console.error(`[product-library] ${what}以后没同步成，每分钟的任务会再补`, error);
  const seen = audited.get(sql) ?? new Map<string, number>();
  audited.set(sql, seen);
  const key = error instanceof Error ? error.message : String(error);
  if (Date.now() - (seen.get(key) ?? -Infinity) < AUDIT_EVERY_MS) return;
  seen.set(key, Date.now());
  const reason = reasonOf(error);
  await writeAudit(sql, {
    staffId: ctx.actor.id,
    action: 'product_library',
    targetType: 'product_library',
    detail: { action: 'sync_failed', label: `商品库没跟上（${what}）：${reason}。系统每分钟会再试`, what, reason },
    ip: ctx.ip,
    storeId: currentStoreId(),
  }).catch((e: unknown) => console.error('[product-library] 没同步成，审计也没记上', e));
}

/** 写完商品档案以后调（事务已提交、组回包之前）。绝不抛错 */
export async function afterProductWrite({ sql }: Pick<Deps, 'sql'>, ctx: Pick<OpContext, 'actor' | 'ip'>, what: string): Promise<void> {
  const sync = syncProducts;
  if (!sync) return;
  // 商品库全公司一份：不管从哪家店改的都合到同一次
  const work = runInStore(DEFAULT_STORE_ID, () => sharedRead(sql, 'product-library-sync', () => sync(sql))).then(
    () => audited.delete(sql),
    (error: unknown) => noteFailure(sql, ctx, what, error),
  );
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([work, new Promise((done) => (timer = setTimeout(done, WAIT_MS)))]);
  clearTimeout(timer);
}

/**
 * 路由上写一句就接好：`app.post(路径, { preHandler, ...productWrite(deps, '票种') }, 处理函数)`。做成了才同步（回 4xx、5xx 的不做），
 * 回包等它做完再发，页面拿到结果马上去取商品库、清单就是新的。回包里自己带编码的（/api/items 回整份价目）在处理函数里先调 afterProductWrite
 */
export const productWrite = (deps: Pick<Deps, 'sql'>, what: string) => ({
  preSerialization: async (req: FastifyRequest, reply: FastifyReply, payload: unknown) => {
    if (reply.statusCode < 400) await afterProductWrite(deps, { actor: req.actor, ip: req.ip }, what);
    return payload;
  },
});
