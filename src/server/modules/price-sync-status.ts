// 价目表与房间、台位之间「提交以后另起一个事务做的同步」：统一在这里跑（店主 2026-12-26，docs/PRICE_CATALOG.md 第 18 节）。
//   · 主操作（切换生效、改价、存「项目与房间」……）已经提交，同步没成不能把整笔报成「本次未生效」：runCatalogSync 接住所有错误，
//     写日志、记审计（price_sync_failed）、把「哪一样没同步、怎么补」存下来，页面据此亮提示、点「重新同步」照记下的重做；
//   · 等锁、死锁这类一会儿就好的先原地重试两次；
//   · 做成一次就把被它盖住的旧记录清掉：只清「这次开始以前记下的、范围在这次以内的」，晚到的成功清不掉更晚的失败。
// 存在 settings 的 price_sync_failures_<门店>（运行状态，不是配置，没有迁移）。加锁：另起小事务、只取设置锁，不在同步的事务里取——
// 反向同步那几个事务不拿设置锁，混进去会与正向的「收银项目 → 设置锁」成环（docs/LOCKING.md「按摩项目分类同步」）。

import { randomUUID } from 'node:crypto';
import { PRICE_SYNC_LABELS, type PriceSyncFailure, type PriceSyncStatus } from '@shared/price-sync';
import type { Db, Sql, Tx } from '../db';
import { writeAudit } from '../lib/audit';
import type { Deps, OpContext } from '../lib/context';
import { AppError, isBusyError } from '../lib/errors';
import { lockSettings } from '../lib/rule-settings';
import { currentStoreId } from '../lib/store-context';
import { settingRow, upsertSetting } from '../lib/store-settings';
import { withTx } from '../lib/tx';

/** 重做要用的东西，按方向各记各的：反向的不能拿正向去补，会盖掉面板上刚存的 */
export type PriceSyncRedo =
  | { kind: 'leisure'; types: string[] | null }
  | { kind: 'rooms'; setId: number; onlyEntryKeys: string[] | null; opKey?: string; assignments?: Record<string, string> }
  | {
      kind: 'massage_types';
      touchedGroups: string[];
      newlyConfiguredCategoryIds: number[];
      itemIds: number[];
      itemRooms: number[];
      /** 存面板那一刻生效的是哪一份价目表：换了一份以后，面板该照新的那份来，不再拿旧面板去改它 */
      setId?: number | null;
    }
  | { kind: 'draft_plan'; setId: number; replacedDraftId: number | null; carryExisting: boolean; validEntryKeys: string[]; assignments?: Record<string, string> };

export interface StoredSyncFailure {
  id: string;
  source: string;
  reason: string;
  at: string;
  staffId: number;
  redo: PriceSyncRedo;
}

export interface CatalogSyncJob<T> {
  /** 哪一步操作之后做的，给人看 */
  source: string;
  redo: PriceSyncRedo;
  /** 没成的时候才去补齐重做要用的（人工确认的分类这些），补不齐就用 redo */
  redoDetail?: () => Promise<PriceSyncRedo>;
  /** 做完了但没做全的（没权限、分类满了）：返回原因，照样记成没同步；做全了返回空 */
  unfinished?: (result: T) => string | null;
  /** 这一次其实没重做（原样重提拿回第一次的结果）：不拿它去清别的记录 */
  replayed?: () => boolean;
}

export type CatalogSyncOutcome<T> = { ok: true; result: T } | { ok: false; result: T | null; reason: string };

const MAX_FAILURES = 20;
const RETRY_WAITS_MS = [150, 400];
const failuresKey = () => `price_sync_failures_${currentStoreId()}`;

const subset = (a: readonly (string | number)[] | null, b: readonly (string | number)[] | null) => b === null || (a !== null && a.every((x) => b.includes(x)));

/** 这次做成的（by）有没有把那条没成的（f）也补上 */
export function coversSync(f: PriceSyncRedo, by: PriceSyncRedo): boolean {
  // 整份正向同步按价目表重设了面板：之前没写回价目表的面板改动已经被它盖过去，不用再补
  if (by.kind === 'rooms' && by.onlyEntryKeys === null && f.kind === 'massage_types') return true;
  if (f.kind === 'leisure' && by.kind === 'leisure') return subset(f.types, by.types);
  if (f.kind === 'rooms' && by.kind === 'rooms') return f.setId === by.setId && subset(f.onlyEntryKeys, by.onlyEntryKeys);
  if (f.kind === 'massage_types' && by.kind === 'massage_types') {
    return subset(f.touchedGroups, by.touchedGroups) && subset(f.newlyConfiguredCategoryIds, by.newlyConfiguredCategoryIds) && subset(f.itemIds, by.itemIds) && subset(f.itemRooms, by.itemRooms);
  }
  return f.kind === 'draft_plan' && by.kind === 'draft_plan';
}

/**
 * 这次又没做成（by），先前没成的那条（f）还用不用留：同一个方向、补的时候盖得住的只留新的一条。
 * 正向的没做成，面板就没被重设，刚存在面板上、还没写回价目表的不能删——删了以后「重新同步」只剩正向那条，会拿旧的价目表盖掉面板
 * （Codex 审查 #1028）。只有已经换了一份价目表的，面板本来就要照新的那份重设，旧面板不再写进新表
 */
export function supersededBy(f: PriceSyncRedo, by: PriceSyncRedo): boolean {
  if (f.kind === by.kind) return coversSync(f, by);
  return f.kind === 'massage_types' && by.kind === 'rooms' && by.onlyEntryKeys === null && f.setId !== undefined && f.setId !== null && f.setId !== by.setId;
}

/** 记下的没同步的；换掉的那份价目表的正向同步不用再补，不列 */
export async function storedSyncFailures(db: Db): Promise<StoredSyncFailure[]> {
  const row = await settingRow<StoredSyncFailure[]>(db, failuresKey());
  const list = Array.isArray(row?.value) ? row.value : [];
  if (!list.some((f) => f.redo.kind === 'rooms' || f.redo.kind === 'draft_plan')) return list;
  const sets = await db<{ id: number; status: string }[]>`SELECT id::int AS id, status FROM price_catalog_sets WHERE store_id = ${currentStoreId()} AND status IN ('active', 'draft')`;
  const is = (id: number, status: string) => sets.some((s) => s.id === id && s.status === status);
  return list.filter((f) => (f.redo.kind === 'rooms' ? is(f.redo.setId, 'active') : f.redo.kind === 'draft_plan' ? is(f.redo.setId, 'draft') : true));
}

/** 页面上亮的提示 */
export async function priceSyncStatus(db: Sql): Promise<PriceSyncStatus> {
  const list = await storedSyncFailures(db);
  if (!list.length) return { failures: [] };
  const names = new Map(
    (await db<{ id: number; displayName: string }[]>`SELECT id, display_name FROM staff WHERE id IN ${db([...new Set(list.map((f) => f.staffId))])}`).map((s) => [Number(s.id), s.displayName]),
  );
  return {
    failures: list.map((f): PriceSyncFailure => ({ id: f.id, kind: f.redo.kind, source: f.source, reason: f.reason, at: f.at, staffName: names.get(f.staffId) ?? null })),
  };
}

const saveFailures = (tx: Tx, list: StoredSyncFailure[], staffId: number) =>
  list.length ? upsertSetting(tx, failuresKey(), list.slice(-MAX_FAILURES), staffId) : tx`DELETE FROM settings WHERE key = ${failuresKey()}`;

const dbNow = async (db: Db) => (await db<{ at: string }[]>`SELECT clock_timestamp() AS at`)[0]!.at;

async function recordFailure(deps: Pick<Deps, 'sql'>, ctx: OpContext, source: string, reason: string, redo: PriceSyncRedo): Promise<void> {
  await withTx(deps.sql, async (tx) => {
    await lockSettings(tx);
    const at = await dbNow(tx);
    // 同一样东西又没成的只留最新一条：横条上不会一条变十条
    const list = await storedSyncFailures(tx);
    // 人工确认的分类每店只存一份，再导一次草稿就换掉：这次抄不到的，沿用先前那条抄下来的
    const saved =
      redo.kind === 'rooms' && !redo.assignments ? list.flatMap((f) => (f.redo.kind === 'rooms' && f.redo.setId === redo.setId && f.redo.assignments ? [f.redo.assignments] : [])).at(-1) : undefined;
    const kept: PriceSyncRedo = saved ? { ...(redo as Extract<PriceSyncRedo, { kind: 'rooms' }>), assignments: saved } : redo;
    const rest = list.filter((f) => !supersededBy(f.redo, kept));
    await saveFailures(tx, [...rest, { id: randomUUID(), source, reason, at, staffId: ctx.actor.id, redo: kept }], ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'price_sync_failed',
      targetType: 'price_sync',
      targetId: redo.kind,
      detail: { label: `${PRICE_SYNC_LABELS[redo.kind]}（${source}）：${reason}`, kind: redo.kind, source, reason, redo: kept },
      ip: ctx.ip,
    });
  });
}

/** 做成一次以后清掉被盖住的旧记录；没有记录的（平时都没有）只读一眼、不开事务 */
async function clearCovered(deps: Pick<Deps, 'sql'>, ctx: OpContext, by: PriceSyncRedo, startedAt: string): Promise<void> {
  const row = await settingRow<StoredSyncFailure[]>(deps.sql, failuresKey());
  if (!Array.isArray(row?.value) || row.value.length === 0) return;
  await withTx(deps.sql, async (tx) => {
    await lockSettings(tx);
    const list = await storedSyncFailures(tx);
    await saveFailures(
      tx,
      list.filter((f) => !(f.at < startedAt && coversSync(f.redo, by))),
      ctx.actor.id,
    );
  });
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function attempt<T>(fn: () => Promise<T>): Promise<T> {
  for (const ms of RETRY_WAITS_MS) {
    try {
      return await fn();
    } catch (error) {
      if (!isBusyError(error)) throw error;
      await wait(ms);
    }
  }
  return fn();
}

const reasonOf = (error: unknown) => (error instanceof AppError ? error.message : isBusyError(error) ? '当时别处正在改同一批资料，等了几次都没排上' : '服务器出错');

/**
 * 跑一次提交以后的同步，绝不往外抛：主操作已经生效，这里报错只会让人以为没存上再做一遍。
 * 没成（或没做全）的记下来给页面亮提示；连记都没记成的（数据库断了）只剩日志
 */
export async function runCatalogSync<T>(deps: Pick<Deps, 'sql'>, ctx: OpContext, job: CatalogSyncJob<T>, fn: () => Promise<T>): Promise<CatalogSyncOutcome<T>> {
  let result: T | null = null;
  let reason: string | null = null;
  try {
    const startedAt = await dbNow(deps.sql);
    result = await attempt(fn);
    reason = job.unfinished?.(result) ?? null;
    if (reason === null) {
      if (!job.replayed?.()) await clearCovered(deps, ctx, job.redo, startedAt).catch((error) => console.error('[price-sync] 旧的未同步记录没清掉，下次同步成功再清', error));
      return { ok: true, result };
    }
  } catch (error) {
    console.error(`[price-sync] ${PRICE_SYNC_LABELS[job.redo.kind]}（${job.source}）`, error);
    reason = reasonOf(error);
  }
  try {
    const redo = (await job.redoDetail?.().catch(() => null)) ?? job.redo;
    await recordFailure(deps, ctx, job.source, reason, redo);
  } catch (error) {
    console.error('[price-sync] 没同步成，而且没记下来', error);
  }
  return { ok: false, result, reason };
}
