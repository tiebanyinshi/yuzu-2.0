// 「同一操作编号只办成一次」（走「结果待确认」的那些写入）：步骤只在这里写一遍。
//   · 事务里认领编号：取编号的咨询锁（与「确认作废」串行，拿到事务结束）→ 办成过的返回原来那笔 → 作废过的拒绝 → 没用过的接着写。
//     同一编号、同样内容返回原来那一笔的编号，调用方直接回原结果，不再核对之后会变的状态；内容不同一律拒绝。
//   · 找原来那笔：编号记在 idempotency_keys 的用 findOp（写完在同一事务里 saveErpOp 记下），记在业务自己那张表
//     （client_key、request_hash 两列）的用 hashedRef。编号对不上时说哪句话由各处自己给。
//   · 整笔提交用 submitOnce（开事务、认领、写、并发撞了编号的唯一约束时按先到的那笔返回）；
//     单据表有「表名_client_key_key」唯一约束的，registerOnce（两处都记）、createOnce（只记自己那张表）写起来更短。
// 收款、退款、扣储值、反结账的几条路径各自照模块的锁顺序手写，不用这里的（docs/LOCKING.md）。

import { z } from 'zod';
import { isUniqueViolation, type Db, type Sql, type Tx } from '../db';
import { conflict, forbidden } from './errors';
import { isFenced, lockOpKey, type FencedOp } from './fences';
import { setTxTimeouts, withTx } from './tx';
import { parse } from './validate';

/** 确认作废过的编号，原请求晚到时整笔拒绝 */
export const opAbandoned = () => conflict('OP_ABANDONED', '这笔已确认作废，没有登记；如仍需办理，请重新填写后提交');

export interface ErpOpKey {
  key: string;
  type: FencedOp;
  requestHash: string;
  staffId: number;
}

/** 编号已经用过时还要核对什么（业务类型与请求摘要一律核对） */
export interface OpMatch {
  /** 对不上时的提示 */
  mismatch: string;
  /** 换过摘要算法的：旧算法的摘要也认 */
  legacyHash?: string;
  /** 别人的编号一样按对不上拒绝 */
  sameStaff?: boolean;
  /** 别人的编号先回 403 和这句话，再核对内容 */
  foreign?: string;
}

const OWN_OP: OpMatch = { mismatch: '这个操作编号已用于另一笔内容不同的操作，请刷新页面后重新填写', sameStaff: true };

/** 编号记在 idempotency_keys 里的：办成过的返回那一次记下的编号（ref_id）；没用过返回 null，对不上的拒绝 */
export async function findOp(db: Db, op: { key: string; type: string; requestHash: string; staffId?: number }, match: OpMatch): Promise<number | null> {
  const [done] = await db<{ opType: string; requestHash: string; refId: number; staffId: number }[]>`
    SELECT op_type, request_hash, ref_id, staff_id FROM idempotency_keys WHERE key = ${op.key}`;
  if (!done) return null;
  const mine = Number(done.staffId) === op.staffId;
  if (match.foreign && !mine) throw forbidden(match.foreign);
  const sameContent = done.requestHash === op.requestHash || done.requestHash === match.legacyHash;
  if (done.opType !== op.type || !sameContent || (match.sameStaff && !mine)) throw conflict('IDEMPOTENCY_CONFLICT', match.mismatch);
  return Number(done.refId);
}

export interface HashedRow {
  id: number;
  requestHash: string | null;
}

/** 编号记在业务自己那张表上的：rows 是按编号查的 id、request_hash；查到返回那一行的编号，内容不同的拒绝 */
export async function hashedRef(rows: PromiseLike<readonly HashedRow[]>, requestHash: string, mismatch: string): Promise<number | null> {
  const [done] = await rows;
  if (!done) return null;
  if (done.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', mismatch);
  return Number(done.id);
}

/** 认领编号的几步。type 为 null 的业务不能「确认作废」；abandoned 换作废过时的说法 */
async function claim<T>(tx: Tx, op: { key: string; type: FencedOp | null; abandoned?: () => Error }, find: (db: Db) => Promise<T | null>): Promise<T | null> {
  await lockOpKey(tx, op.key);
  const prior = await find(tx);
  if (prior === null && op.type && (await isFenced(tx, op.key, [op.type]))) throw (op.abandoned ?? opAbandoned)();
  return prior;
}

/** 事务里认领一个记在 idempotency_keys 的编号：返回原来那次的编号，没用过返回 null，可以写。不给 match 就要同一个人、同样内容 */
export const claimOp = (tx: Tx, op: ErpOpKey, match: OpMatch = OWN_OP) => claim(tx, op, (db) => findOp(db, op, match));

/** 写入事务的开头：限时、认领。返回原来那笔（调用方直接回原结果），没有返回 null，接着往下写 */
export async function openOp<T>(tx: Tx, key: string, type: FencedOp, find: (db: Db) => Promise<T | null>): Promise<T | null> {
  await setTxTimeouts(tx);
  return claim(tx, { key, type }, find);
}

/** 办成以后记下编号（与写入同一个事务） */
export async function saveErpOp(tx: Tx, op: Omit<ErpOpKey, 'type'> & { type: string }, refId: number): Promise<void> {
  await tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${op.key}, ${op.type}, ${op.requestHash}, ${refId}, ${op.staffId})`;
}

/** 同一编号并发提交：后到的一笔撞上编号的唯一约束时，按先到的那笔返回；别的错照抛 */
export async function replayOnClash<T, P>(run: Promise<T>, unique: readonly string[], find: () => Promise<P | null>): Promise<T | P> {
  try {
    return await run;
  } catch (error) {
    const prior = unique.some((c) => isUniqueViolation(error, c)) ? await find() : null;
    if (prior === null) throw error;
    return prior;
  }
}

/** 整笔提交：办成过的返回原来那笔（replayed），没有就在同一个事务里 create。unique 是并发时会撞上的编号约束 */
export async function submitOnce<T>(
  sql: Sql,
  op: { key: string; type: FencedOp | null; find: (db: Db) => Promise<T | null>; unique?: readonly string[]; abandoned?: () => Error },
  create: (tx: Tx) => Promise<T>,
): Promise<{ id: T; replayed: boolean }> {
  const run = withTx(sql, async (tx): Promise<{ id: T; replayed: boolean }> => {
    const prior = await claim(tx, op, op.find);
    return prior !== null ? { id: prior, replayed: true } : { id: await create(tx), replayed: false };
  });
  const again = async () => {
    const prior = await op.find(sql);
    return prior === null ? null : { id: prior, replayed: true };
  };
  return replayOnClash(run, op.unique ?? [], again);
}

/** 登记一张单据：编号记在 idempotency_keys（write 里自己记），单据表另有「表名_client_key_key」唯一约束。write 返回新单据的编号 */
export const registerOnce = (sql: Sql, table: string, op: ErpOpKey, match: OpMatch, write: (tx: Tx) => Promise<number>) =>
  submitOnce(sql, { ...op, find: (db) => findOp(db, op, match), unique: ['idempotency_keys_pkey', `${table}_client_key_key`] }, write);

/** 编号只记在自己那张表上的：不能「确认作废」的业务 type 写 null */
export interface OwnKey {
  key: string;
  type: FencedOp | null;
  requestHash: string;
}

/** 编号只记在自己那张表上的新建：表有 client_key（唯一约束叫「表名_client_key_key」）与 request_hash 两列。create 返回新行的编号 */
export const createOnce = (sql: Sql, table: string, op: OwnKey, mismatch: string, create: (tx: Tx) => Promise<number>) => {
  const find = (db: Db) => hashedRef(db<HashedRow[]>`SELECT id, request_hash FROM ${db(table)} WHERE client_key = ${op.key}`, op.requestHash, mismatch);
  return submitOnce(sql, { ...op, find, unique: [`${table}_client_key_key`] }, create);
};

const KeyParam = z.object({ key: z.uuid() });

/** 「结果待确认」时按操作编号（单据表的 client_key）查回：{ found: true, [name]: 那一张 }，没有回 { found: false } */
export async function foundByKey(sql: Sql, table: string, params: unknown, name: string, load: (id: number) => Promise<unknown>) {
  const { key } = parse(KeyParam, params);
  const [row] = await sql<{ id: number }[]>`SELECT id FROM ${sql(table)} WHERE client_key = ${key}`;
  return row ? { found: true, [name]: await load(row.id) } : { found: false };
}
