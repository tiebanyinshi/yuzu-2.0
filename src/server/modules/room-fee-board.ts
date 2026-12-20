// 第 3 批 3b（店主 2026-12-15，docs/ROOM_BILLING_1215.md 第 4.2、4.4 节）：房态中心里的计费——看板卡片上的房费、
// 「房费」房间事件里开始计费、撤销计费、换付费人、按计费单挂房费的说法，这几样的路由（写入在 room-fee-runs.ts）。
// 从 room-center.ts 拆出来（那份文件按治理基线不超过 1500 行）。

import type { FastifyInstance } from 'fastify';
import { formatYuan } from '@shared/money';
import { OTHER_CATEGORY_KEY, type RoomFeeCard, type RoomSource, isFeeRegistration } from '@shared/room-center';
import { newRoomFeeApplies, newRoomFeeUsed, type RoomCenterRules } from '@shared/room-center-rules';
import { feeStartPreview, priceStartProblem } from '@shared/room-fee-run-quote';
import type { RoomFeePlan } from '@shared/room-fees';
import { guard, guardAny } from '../auth/guard';
import type { Db } from '../db';
import { ctxOf, type Actor, type Deps } from '../lib/context';
import { currentStoreId } from '../lib/store-context';
import type { RoomFacts } from './room-center-core';
import { freeUntilOf, massageConfirmRooms, stillHere, type MassageConfirm } from './room-fee-confirm';
import { feePlansByCategory, feeSourceOf, pricePlansByCategory, type CategoryPrice } from './room-fee-plans';
import { openRoomOnly } from './room-center-open';
import { changeRoomFeePayer, revokeRoomFee, startRoomFee } from './room-fee-runs';
import { feeClock, feeRunFacts, feeRunQuote, runningFeeRuns } from './room-fee-runs-core';

export interface RoomFeeCards {
  /** 这间房在计费（下钟后不自动转待清，FJ5）；或是按摩类房走「待确认」（5e-2a，JG3：到点不自动转待清） */
  billing: (spaceId: number) => boolean;
  /** 卡片上的房费：在计费的照计费单算到这一刻；没计费的、这一段在「新房费计价」打开着的时候开的（关掉以前开的也算）写「未计费」；别的为 null */
  cardOf: (f: RoomFacts, kind: RoomSource, categoryKey: string) => RoomFeeCard | null;
  /** 5e-2b：这个房型能「只开房」（「新房费计价」开着、价格表或旧方案是按小时 / 只卖套餐） */
  openOnly: (categoryKey: string) => boolean;
  /** 5e-2c：换房能换到哪些房（卡片 moveKey 一样的）：「新房费计价」开着时同一个房间类型（价格表的组）一样，否则同一个房型 */
  moveKey: (categoryKey: string) => string;
  /** 3d-3（FJ26）：房型「能挂开瓶费」（不看「新房费计价」开没开）；看不到客人信息的岗位为 false */
  corkage: (categoryKey: string) => boolean;
}

/**
 * 看板这一刻各间房的房费；看不到客人信息的岗位不给卡片（金额跟着客人走）。康美部的账户（FT-13）有「房间调度」的照给
 * （店主 2026-12-16「计费也给康美部」：要看得到在不在计费才能开始、撤销；房费在退房预览里本来就给康美部看，第 60、62 节）
 */
export async function roomFeeCards(db: Db, rules: RoomCenterRules, rooms: ReadonlyMap<number, RoomFacts>, at: Date, show: boolean): Promise<RoomFeeCards> {
  const spaceIds = [...rooms.keys()];
  const runs = await runningFeeRuns(db, spaceIds);
  // 5e-2a：按摩类房走「待确认」的（不看岗位：自动转待清的倒计时对谁都一样）
  const confirm = newRoomFeeUsed(rules) ? await massageConfirmRooms(db, rules, rooms) : new Map<number, MassageConfirm>();
  // 开瓶费（3d-3）不看「新房费计价」，看得到客人的都读收费方案
  const plans = show ? await feePlansByCategory(db) : new Map<number, RoomFeePlan>();
  // 5e-1：价格表设了收法的房型照价格表（开始计费以前的卡片、在计费的单都按它）；门店时区照 APP_TIMEZONE
  const prices = show && newRoomFeeUsed(rules) ? await pricePlansByCategory(db) : new Map<number, CategoryPrice>();
  const facts = show && runs.size ? await feeRunFacts(db, [...runs.values()]) : { clock: await feeClock(db), later: new Map() };
  const cardOf = (f: RoomFacts, kind: RoomSource, categoryKey: string): RoomFeeCard | null => {
    if (!show) return null;
    const run = runs.get(Number(f.space.id));
    if (run) {
      const q = feeRunQuote(run, at, facts);
      const payerVisitId = run.visitId;
      if (typeof q === 'string')
        return {
          status: 'running',
          runId: run.id,
          startedAt: run.startedAt,
          amount: 0,
          text: q,
          until: null,
          round: null,
          choices: [],
          startText: null,
          payerVisitId,
          pending: false,
          freeUntil: null,
        };
      const until = q.untilMs === null ? null : new Date(q.untilMs).toISOString();
      // 计费中又上钟（JG18）：下钟后免费里写到几点，免费到点没确认的待确认
      const free = q.pending || q.round === '下钟后免费';
      return {
        status: 'running',
        runId: run.id,
        startedAt: run.startedAt,
        amount: q.amount,
        text: q.text,
        until,
        round: q.round,
        choices: [],
        startText: null,
        payerVisitId,
        pending: q.pending,
        freeUntil: free ? until : null,
      };
    }
    const regs = f.guests.flatMap((g) => (g.registration && isFeeRegistration(g.registration.kind) ? [g.registration] : []));
    if (kind !== 'service' || !newRoomFeeUsed(rules) || regs.length === 0 || categoryKey === OTHER_CATEGORY_KEY) return null;
    const opened = Math.min(...regs.map((r) => new Date(r.openedAt).getTime()));
    if (!newRoomFeeApplies(rules, new Date(opened))) return null;
    const source = feeSourceOf(Number(categoryKey.slice(1)), prices, plans);
    if (!source) return null;
    if (source.kind === 'price' ? source.price.plan.mode === 'free' || priceStartProblem(source.price.plan) !== null : source.plan.mode === 'none' || source.plan.mode === 'hotel') return null;
    const { choices, startText } = feeStartPreview(source.kind === 'price' ? { price: source.price.plan } : { plan: source.plan }, at.getTime(), facts.clock);
    const c = confirm.get(Number(f.space.id));
    const freeUntil = c ? freeUntilOf(f, c) : null;
    return {
      status: 'off',
      runId: null,
      startedAt: null,
      amount: 0,
      text: '',
      until: null,
      round: null,
      choices,
      startText,
      payerVisitId: null,
      pending: freeUntil !== null && freeUntil <= at.getTime(),
      freeUntil: freeUntil === null ? null : new Date(freeUntil).toISOString(),
    };
  };
  const corkage = (categoryKey: string) => categoryKey !== OTHER_CATEGORY_KEY && plans.get(Number(categoryKey.slice(1)))?.corkage === true;
  const openOnly = (categoryKey: string) => {
    if (!rules.newRoomFee.enabled || categoryKey === OTHER_CATEGORY_KEY) return false;
    const source = feeSourceOf(Number(categoryKey.slice(1)), prices, plans);
    const mode = source?.kind === 'price' ? source.price.plan.mode : source?.kind === 'legacy' ? source.plan.mode : null;
    return mode === 'hourly' || mode === 'package';
  };
  // 5e-2c（第 8 节第 8 条）：与换房的核对（assertMoveRoomType）同一个口径
  const grouped =
    rules.newRoomFee.enabled && newRoomFeeApplies(rules, at)
      ? new Map(
          (await db<{ id: number; groupId: number }[]>`SELECT id, group_id FROM room_categories WHERE store_id = ${currentStoreId()} AND group_id IS NOT NULL`).map((c) => [
            `c${c.id}`,
            `g${c.groupId}`,
          ]),
        )
      : new Map<string, string>();
  const moveKey = (categoryKey: string) => grouped.get(categoryKey) ?? categoryKey;
  return { billing: (id) => runs.has(id) || confirm.has(id), cardOf, corkage, openOnly, moveKey };
}

/**
 * 「房费」房间事件里第 3 批的几种说法（开始计费、撤销计费记在 detail.feeAction，见 @shared/room-center ROOM_FEE_ACTIONS；
 * 按计费单挂的带 detail.plan）；旧的按规则算的房费返回 null，照原来的说法
 */
export function feeEventText(d: Record<string, unknown>): string | null {
  const s = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '');
  const n = (k: string) => (typeof d[k] === 'number' ? (d[k] as number) : 0);
  const parts = (xs: string[]) => xs.filter(Boolean).join(' · ');
  if (d.feeAction === 'start') {
    return parts([`开始计费 · 房费挂手牌 ${s('tag')}`, s('choice') ? `选 ${s('choice')}` : '', s('plan'), n('amount') > 0 ? `先挂 ${formatYuan(n('amount'))}` : '起开不收钱']);
  }
  if (d.feeAction === 'revoke') {
    return parts([
      `撤销计费（开始计费 ${n('minutes')} 分钟后）`,
      n('amount') > 0 ? `作废房费 ${formatYuan(n('amount'))}` : '没挂房费',
      `原因：${s('reason')}`,
      s('approverName') ? `${s('approverName')}当场授权` : '',
    ]);
  }
  if (d.feeAction === 'still_here') {
    return parts(['还在（下钟后免费到点，接着按小时）', s('plan'), n('amount') > 0 ? `到这一刻 ${formatYuan(n('amount'))}` : '']);
  }
  if (d.feeAction === 'payer') {
    return parts([
      `换付费人 · 房费从手牌 ${s('from')} 改挂 ${s('tag')}`,
      n('amount') > 0 ? `已挂的 ${formatYuan(n('amount'))} 转过去` : '还没挂房费',
      n('kept') > 0 ? `原牌已结账的 ${formatYuan(n('kept'))} 照旧` : '',
      `原因：${s('reason')}`,
    ]);
  }
  if (s('plan')) {
    return parts([`手牌 ${s('tag')} 房费 ${formatYuan(n('amount'))}`, s('plan'), n('alreadyCharged') > 0 ? `开始计费以来已挂 ${formatYuan(n('alreadyCharged'))}，这次补差` : '']);
  }
  return null;
}

/**
 * 路由（房态中心 registerRoomCenterRoutes 里调）：与退房同一个权限（钟房派钟或房间调度，店主 2026-12-16「计费也给康美部」，
 * docs/CRM_ROOM_FLOW.md 第 64 节）、同一类操作编号（space_dispatch）。撤销超过 15 分钟照旧要值班经理（frontdesk.correct，在 revokeRoomFee 里拦）
 */
export function registerRoomFeeRoutes(app: FastifyInstance, deps: Deps, h: { board: (req: { actor: Actor }) => Promise<unknown>; space: (req: { params: unknown }) => Promise<number> }) {
  const dispatch = guardAny('technician.dispatch', 'room.dispatch');
  app.post('/api/room-center/rooms/:id/fee-start', { preHandler: dispatch }, async (req) => {
    await startRoomFee(deps, await h.space(req), req.body, ctxOf(req));
    return h.board(req);
  });
  // 5e-2b（JG6、FJ6）：足浴包房、棋牌房只开房（不做项目），与开始计费同一个权限
  app.post('/api/room-center/rooms/:id/open-room', { preHandler: dispatch }, async (req) => {
    await openRoomOnly(deps, await h.space(req), req.body, ctxOf(req));
    return h.board(req);
  });
  // 5e-2a（JG18）：计费中又上钟、下钟后免费到点，前台点「还在」接着算；与开始计费同一个权限
  app.post('/api/room-center/rooms/:id/fee-still-here', { preHandler: dispatch }, async (req) => {
    await stillHere(deps, await h.space(req), req.body, ctxOf(req));
    return h.board(req);
  });
  app.post('/api/room-center/rooms/:id/fee-revoke', { preHandler: dispatch }, async (req) => {
    await revokeRoomFee(deps, await h.space(req), req.body, ctxOf(req));
    return h.board(req);
  });
  // 3d-1 换付费人（FJ31、FJ32）：把已挂的房费从一位客人的账转到另一位（原条作废、新牌补挂），照旧只给钟房派钟——
  // 店主 12-16 给康美部的是开始计费、撤销计费（第 64 节）；康美部看不到客人的账，换付费人给不给待确认（RF123）
  app.post('/api/room-center/rooms/:id/fee-payer', { preHandler: guard('technician.dispatch') }, async (req) => {
    await changeRoomFeePayer(deps, await h.space(req), req.body, ctxOf(req));
    return h.board(req);
  });
}
