// 按摩类房下钟以后（房间价格表 5e-2a，店主 2026-12-16 JG3、JG18，docs/ROOM_PRICE_TABLE.md 第 4.1 节、第 8 节第 1 条）：
// 门店开关「新房费计价」打开以后开的房、房型在价格表里是「按摩后计时」的，最后一位技师下钟后免费 N 分钟；到点不自动转待清，
// 卡片变红、进右栏「待确认」，前台点「还在」（从免费结束那一刻起按小时）或「已走」（退房转待清，不收）。系统不自己扣钱。
//   · 还没开始计费的房：「还在」就是开始计费（room-fee-runs.ts startRoomFee，当一次「还在」）；
//   · 计费中又上钟、下钟后再免费到点的（JG18）：「还在」在这里记一次（fee-still-here），接着算；「已走」照旧退房。
// 只读的判断（哪几间房走这一套、免费到几点）给看板与每分钟的自动转待清用；写入（还在）的锁顺序与撤销计费一样：房态行 → 计费单。

import { z } from 'zod';
import { clockTextOf } from '@shared/business-date';
import { newRoomFeeApplies, type RoomCenterRules } from '@shared/room-center-rules';
import type { RoomFeeAction } from '@shared/room-center';
import { feeRunQuoteOf, type FeeRunPrice } from '@shared/room-fee-run-quote';
import { planFreeMinutes } from '@shared/room-price-plan';
import type { Db } from '../db';
import type { Deps, OpContext } from '../lib/context';
import { writeAudit } from '../lib/audit';
import { conflict, unprocessable } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';
import { parse } from '../lib/validate';
import { hashRequest } from './frontdesk';
import { assertRoomVersion, autoDirtyLastEnd, bumpRoomVersion, logRoomEvent, type RoomFacts } from './room-center-core';
import { openRooms, roomOf, runRoomOp } from './room-center-ops';
import { feeRunFacts, feeRunQuote, runningFeeRun } from './room-fee-runs-core';
import { pricePlansByCategory } from './room-fee-plans';

const MINUTE_MS = 60_000;

/** 一间走「待确认」的房：价格表这一行下钟后免费几分钟 */
export interface MassageConfirm {
  freeMinutes: number;
}

/** 这一段最早登记的时刻（这一段按不按新房费计价，看它） */
const openedOf = (f: RoomFacts): Date | null => {
  const times = f.guests.flatMap((g) => (g.registration ? [new Date(g.registration.openedAt).getTime()] : []));
  return times.length ? new Date(Math.min(...times)) : null;
};

/**
 * 这几间房里哪几间走「待确认」：这一段是「新房费计价」打开着的时候开的（newRoomFeeApplies），房型（房号直接指定的在先，
 * 没指定的按业态归第一个在用房型，与 roomCategoryOf 一样）在价格表里是按摩后计时。只读
 */
export async function massageConfirmRooms(db: Db, rules: Pick<RoomCenterRules, 'newRoomFee'>, facts: ReadonlyMap<number, RoomFacts>): Promise<Map<number, MassageConfirm>> {
  const out = new Map<number, MassageConfirm>();
  const candidates = [...facts].filter(([, f]) => {
    const opened = openedOf(f);
    return opened !== null && newRoomFeeApplies(rules, opened);
  });
  if (candidates.length === 0) return out;
  const prices = await pricePlansByCategory(db);
  const massage = [...prices].filter(([, p]) => p.plan.mode === 'massage');
  if (massage.length === 0) return out;
  const categories = await db<{ id: number; businessTypes: string[] }[]>`
    SELECT id, business_types FROM room_categories WHERE store_id = ${currentStoreId()} AND active AND deleted_at IS NULL ORDER BY sort_order, id`;
  const categoryOf = (businessType: string, roomCategoryId: number | null) =>
    (roomCategoryId === null ? undefined : categories.find((c) => Number(c.id) === Number(roomCategoryId))) ?? categories.find((c) => c.businessTypes.includes(businessType));
  for (const [id, f] of candidates) {
    const c = categoryOf(f.space.businessType, f.space.roomCategoryId === null ? null : Number(f.space.roomCategoryId));
    const p = c ? prices.get(Number(c.id)) : undefined;
    if (p?.plan.mode === 'massage') out.set(id, { freeMinutes: planFreeMinutes(p.plan) });
  }
  return out;
}

/** 还没开始计费的「待确认」房：最后一位下钟后免费到几点（还有钟没下、没上过钟的为 null） */
export function freeUntilOf(f: RoomFacts, c: MassageConfirm): number | null {
  const lastEnd = autoDirtyLastEnd(f, true);
  return lastEnd === null ? null : Date.parse(lastEnd) + c.freeMinutes * MINUTE_MS;
}

const StillHereInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  expectedVersion: z.number('缺少房态版本号，请刷新页面后重试').int().min(0),
  runId: z.number('缺少计费单，请刷新页面后重试').int().positive(),
});

/**
 * 计费中又上钟、下钟后免费到点（JG18）：前台点「还在」，从这一次免费结束那一刻起接着按小时（记进计费单快照的「还在」时刻）。
 * 只有按价格表收的按摩后计时单、现在确实在「待确认」（免费到点、还没确认）才能点；别的拒绝。
 * 锁顺序：房态行（runRoomOp 里 openRooms 锁）→ 计费单 FOR UPDATE；不碰账单、明细（房费在房间结束时照计费单挂）
 */
export async function stillHere(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const { clientKey: key, ...input } = parse(StillHereInput, raw);
  await runRoomOp(deps, ctx, { key, opType: 'space_dispatch', requestHash: hashRequest({ op: 'room_fee_still_here', spaceId, ...input }) }, async (tx, at, today) => {
    const x = roomOf(await openRooms(tx, today, [spaceId]), spaceId);
    assertRoomVersion(x.version, input.expectedVersion, x.label);
    const run = await runningFeeRun(tx, spaceId, true);
    if (!run || run.id !== input.runId) throw conflict('FEE_NOT_RUNNING', `${x.label} 现在没在计费（可能已经撤销或房间已经结束），请刷新`);
    const head = run.segments[0]!;
    if (head.price?.plan.mode !== 'massage') throw unprocessable('FEE_NOT_MASSAGE', `${x.label} 不是按摩后计时的房，不用确认「还在」`);
    const facts = await feeRunFacts(tx, [run]);
    const q = feeRunQuote(run, at, facts);
    if (typeof q === 'string') throw conflict('ROOM_FEE_PLAN', `${x.label} 的房费算不出来：${q}`);
    if (!q.pending) {
      throw conflict(
        'FEE_NOT_PENDING',
        q.untilMs !== null && q.untilMs > at.getTime()
          ? `${x.label} 还在下钟后免费里（到 ${clockTextOf(q.untilMs, facts.clock.timeZone)}）：到点客人还在再点「还在」`
          : `${x.label} 现在不用确认（还在上钟或已经在计费），请刷新`,
      );
    }
    const price: FeeRunPrice = { ...head.price, stillHereAt: [...(head.price.stillHereAt ?? [Date.parse(head.at)]), at.getTime()] };
    const segments = [{ ...head, price }, ...run.segments.slice(1)];
    // 确认以后照这一刻再算一遍：应该从待确认变成在计费
    const after = feeRunQuoteOf(segments, run.choice, at.getTime(), facts.clock, facts.later.get(run.id) ?? []);
    if (typeof after === 'string' || after.pending) throw conflict('FEE_NOT_PENDING', `${x.label} 确认不了「还在」，请刷新后再试`);
    await tx`UPDATE room_fee_runs SET segments = ${tx.json(segments as never)}, version = version + 1 WHERE id = ${run.id} AND status = 'running'`;
    await bumpRoomVersion(tx, [spaceId], ctx.actor.id, at);
    const detail = { room: x.label, runId: run.id, amount: after.amount, plan: after.text };
    const eventId = await logRoomEvent(tx, { spaceId, kind: 'room_fee', detail: { ...detail, feeAction: 'still_here' satisfies RoomFeeAction }, staffId: ctx.actor.id, at });
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'room_fee_still_here', targetType: 'space', targetId: spaceId, detail, ip: ctx.ip, businessDate: today });
    return eventId;
  });
}
