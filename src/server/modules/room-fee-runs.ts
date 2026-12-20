// 房间开始计费、撤销计费（店主 2026-12-15 第 3 批 3b，docs/ROOM_BILLING_1215.md 第 4.2 节，FJ5–FJ7、FJ13、FJ37、FJ40–FJ42；迁移 694）。
// 门店开关「新房费计价」打开以后，技师服务房开了房默认「未计费」（FJ4、FJ5），前台点「开始计费」才计：
//   · 开始计费：存这间房房型收费方案的快照（FJ42），先把起开费挂进先登记那位客人的手牌（FJ7、FJ40；只卖套餐的挂选的那一档）；
//   · 房间结束（退房、下钟后自动转待清、收银台最后一位结账）按计费单算到那一刻，扣掉已经挂了的、挂余下的或差额（room-center-fees.ts）；
//   · 撤销计费：开始计费 15 分钟内能开房的人都能撤，超过要值班经理及以上（frontdesk.correct）；写原因，起开费那一行作废（FJ13）。
//     超过 15 分钟没有这项权限的，值班经理及以上到场当场授权（3d-2：授权绑定这间房、这张计费单与原因，撤销时在同一事务里核销，授权人进日结）；
//   · 换付费人（3d-1，FJ31、FJ32）：房费改挂房里登记的另一位，开始计费以来挂上、还没结账的房费一起转（原条作废、新牌补一条同样的），
//     以后的房费（房间结束时补的余下或差额）也挂新牌；原牌已经结账离店的那几条照旧。撤销计费、换付费人进日结的敏感操作（room-fee-sensitive.ts）。
// 加锁顺序（docs/LOCKING.md 第 1 节「房态中心」）：房态行 → 来访 → 账单 → 登记单 → 计费单 → 明细。收银台结账不锁房态行，
// 也是来访 → 账单 → 登记单 → 计费单，两边不会互相等。操作编号记成调度一类 space_dispatch（与退房、换房一样），ref 是房间事件。

import { z } from 'zod';
import { can } from '@shared/permissions';
import { FEE_REVOKE_MINUTES, MAX_FEE_REVOKE_REASON, type RoomFeeAction, isFeeRegistration } from '@shared/room-center';
import { newRoomFeeApplies, newRoomFeeUsed } from '@shared/room-center-rules';
import { feeChoicesOf, type FeeChoice } from '@shared/room-fee-calc';
import { feeRunQuoteOf, priceChoicesOf, priceStartProblem, type FeeRunPrice } from '@shared/room-fee-run-quote';
import { clockTextOf } from '@shared/business-date';
import { planFreeMinutes } from '@shared/room-price-plan';
import { feePlanText } from '@shared/room-fees';
import { formatYuan } from '@shared/money';
import type { Tx } from '../db';
import type { Deps, OpContext } from '../lib/context';
import { writeAudit } from '../lib/audit';
import { AppError, conflict, unprocessable } from '../lib/errors';
import { parse } from '../lib/validate';
import { consumeRoomFeeRevokeGrant } from '../auth/grants';
import { assertBillUnlocked, assertOpen, assertVisitWritable, hashRequest, lockVisits } from './frontdesk';
import { assertRoomVersion, bumpRoomVersion, logRoomEvent } from './room-center-core';
import { chargeRoomEndFeeTx, loadRoomCenterRules, roomSegmentOf, type RoomFeeQuote } from './room-center-fees';
import { openRooms, roomCategoryOf, roomOf, runRoomOp } from './room-center-ops';
import { feeClock, runningFeeRun, type FeeRunSegment } from './room-fee-runs-core';
import { feePlansByCategory, feeSourceOf, pricePlansByCategory } from './room-fee-plans';

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');
const expectedVersion = z.number('缺少房态版本号，请刷新页面后重试').int().min(0);

export const FeeStartInput = z.object({
  clientKey,
  expectedVersion,
  /** 只卖套餐的选哪一档（`feeChoicesOf` 的 value，如 package:6）；按小时的不带 */
  choice: z.string().trim().max(32, '选的档不正确').default(''),
});

const runId = z.number('缺少计费单，请刷新页面后重试').int().positive();
const reason = z.string('请填写原因').trim().min(2, '请填写原因（至少 2 个字）').max(MAX_FEE_REVOKE_REASON, `原因最多 ${MAX_FEE_REVOKE_REASON} 字`);

export const FeePayerInput = z.object({
  clientKey,
  expectedVersion,
  runId,
  /** 房费改挂哪一位（房里登记了的客人的来访） */
  visitId: z.number('请选房费改挂哪一位').int().positive(),
  reason,
});

export const FeeRevokeInput = z.object({
  clientKey,
  expectedVersion,
  runId,
  reason: z.string('请填写撤销原因').trim().min(2, '请填写撤销原因（至少 2 个字）').max(MAX_FEE_REVOKE_REASON, `原因最多 ${MAX_FEE_REVOKE_REASON} 字`),
  /** 超过 15 分钟、自己没有这项权限时，值班经理及以上当场授权的编号（3d-2） */
  grantId: z.uuid('授权编号不正确').optional(),
});

/** 房费挂在谁的手牌上（日结敏感操作、房间记录里写；来访的手牌号与来访号） */
async function payerOf(tx: Tx, visitId: number): Promise<{ tag: string; visitNo: string }> {
  const [row] = await tx<{ tag: string; visitNo: string }[]>`SELECT h.code AS tag, v.visit_no FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ${visitId}`;
  return row ?? { tag: '', visitNo: '' };
}

/** 开始计费：建计费单、挂起开费（金额为 0 的不挂）、记「开始计费」房间事件与审计 */
export async function startRoomFee(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const { clientKey: key, ...input } = parse(FeeStartInput, raw);
  await runRoomOp(deps, ctx, { key, opType: 'space_dispatch', requestHash: hashRequest({ op: 'room_fee_start', spaceId, ...input }) }, async (tx, at, today) => {
    const x = roomOf(await openRooms(tx, today, [spaceId]), spaceId);
    assertRoomVersion(x.version, input.expectedVersion, x.label);
    if (x.kind !== 'service') throw unprocessable('FEE_NOT_SERVICE', `${x.label} 不是技师服务房：这一步只管技师服务房，派对房、客房照原来的开单、入住单收`);
    const rules = await loadRoomCenterRules(tx);
    if (!newRoomFeeUsed(rules)) throw unprocessable('NEW_ROOM_FEE_OFF', '门店还没打开「新房费计价」：房费照原来的规矩在退房、结账时算');
    const registered = x.room.guests.filter((g) => g.registration && isFeeRegistration(g.registration.kind));
    const first = registered[0];
    if (!first) throw conflict('NO_REGISTRATION', `${x.label} 现在没有登记的客人：先开房登记手牌，再开始计费`);
    // 来访 → 账单 → 登记单（与退房同一个顺序）；房费挂先登记的那位（FJ40）
    const visitId = Number(first.visit.id);
    const v = (await lockVisits(tx, [visitId])).get(visitId)!;
    assertOpen(v);
    // 锁了单、外出锁着牌的不能挂（与挂账、转入同一个入口核对；Codex 审查 #699）
    await assertVisitWritable(tx, visitId, first.visit.tagCode);
    await tx`SELECT id FROM bills WHERE id = ${v.billId} FOR UPDATE`;
    const regIds = registered.map((g) => Number(g.registration!.id)).sort((a, b) => a - b);
    const locked = await tx<{ id: number }[]>`SELECT id FROM room_registrations WHERE id IN ${tx(regIds)} AND status = 'open' ORDER BY id FOR UPDATE`;
    if (locked.length !== regIds.length) throw conflict('ROOM_CHANGED', `${x.label} 的客人刚有变化（退房或结账了），请刷新后再开始计费`);
    // 这一段是哪个规矩开的就照哪个规矩收完（开关后来关了也一样，关掉以前开的、按新规矩的房照样能开始计费）
    const seg = await roomSegmentOf(tx, spaceId, regIds);
    if (!newRoomFeeApplies(rules, seg.start)) {
      throw unprocessable(
        rules.newRoomFee.enabled ? 'NEW_ROOM_FEE_LATER' : 'NEW_ROOM_FEE_OFF',
        rules.newRoomFee.enabled
          ? `${x.label} 是打开「新房费计价」以前开的房：房费照原来的规矩在退房、结账时算，退房以后再开的房才能开始计费`
          : `门店关了「新房费计价」，${x.label} 是关掉以后（或打开以前）开的房：房费照原来的规矩在退房、结账时算`,
      );
    }
    // 在计费的单就是这一段的（房间空了、从没人到有人都先收尾旧单，见 room-fee-runs-core 的 runningFeeRun）
    if (await runningFeeRun(tx, spaceId, true)) throw conflict('FEE_RUNNING', `${x.label} 已经在计费了，请刷新`);
    const cat = await roomCategoryOf(tx, x.room.space);
    const categoryId = cat.key.startsWith('c') ? Number(cat.key.slice(1)) : null;
    // 5e-1：照价格表还是旧收费方案收，只在 feeSourceOf 一处分（待确认的默认做法 a）
    const source = feeSourceOf(categoryId, await pricePlansByCategory(tx), await feePlansByCategory(tx));
    const price = source?.kind === 'price' ? source.price : undefined;
    const plan = source?.kind === 'legacy' ? source.plan : undefined;
    if (price) {
      const problem = priceStartProblem(price.plan);
      if (problem) throw unprocessable('FEE_NOT_SERVICE', `${x.label}：${problem}`);
      if (price.plan.mode === 'free') throw unprocessable('NO_FEE_PLAN', `${x.label} 的房型「${cat.name}」不收房费`);
    } else if (!plan || plan.mode === 'none') {
      throw unprocessable('NO_FEE_PLAN', `${x.label} 的房型「${cat.name}」${plan ? '不收房费' : '还没定收费'}：店主在后台「房间 → 价格表」设收法`);
    } else if (plan.mode === 'hotel') throw unprocessable('FEE_NOT_SERVICE', `${x.label} 的房型按客房收，入住在入住单里办`);
    const options = price ? priceChoicesOf(price.plan) : feeChoicesOf(plan!);
    let choice: FeeChoice | null = null;
    if (options.length) {
      const picked = options.find((o) => o.value === input.choice);
      if (!picked) throw unprocessable('FEE_CHOICE', `${x.label} 只卖套餐，先选一档（${options.map((o) => o.label).join('、')}）`);
      choice = picked.choice;
    } else if (input.choice) {
      throw unprocessable('FEE_CHOICE', `${x.label} 按小时收，不用选档`);
    }
    const clock = await feeClock(tx);
    let snapshot: FeeRunPrice | undefined;
    if (price) {
      snapshot = { plan: price.plan, department: price.department };
      if (price.plan.mode === 'massage') {
        // 按摩后计时（JG3）：最后一位技师下钟、免费到点以后，「开始计费」当一次「还在」，从免费结束那一刻起按小时（5e-2 接右栏「待确认」）
        const sessions = registered.flatMap((g) => g.sessions);
        if (sessions.length === 0 || sessions.some((s) => s.status !== 'done' || !s.startedAt || !s.endedAt)) {
          throw conflict('FEE_MASSAGE_SERVING', `${x.label} 还有钟没下（或还没上钟）：按摩期间不收房费，最后一位技师下钟、免费到点以后再开始计费`);
        }
        const services = sessions.map((s) => ({ startMs: Date.parse(s.startedAt!), endMs: Date.parse(s.endedAt!) }));
        const freeEnd = Math.max(...services.map((s) => s.endMs)) + planFreeMinutes(price.plan) * 60_000;
        if (at.getTime() < freeEnd) {
          throw conflict('FEE_MASSAGE_FREE', `${x.label} 还在下钟后免费里（到 ${clockTextOf(freeEnd, clock.timeZone)}）：免费到点客人还在，再开始计费`);
        }
        snapshot = { ...snapshot, services, stillHereAt: [at.getTime()] };
      }
    }
    const segment: FeeRunSegment = { at: at.toISOString(), spaceId, room: x.room.space.code, categoryId: categoryId!, ...(snapshot ? { price: snapshot } : { plan: plan! }) };
    // 起开费：这一刻按计费单算（按小时的是起开，只卖套餐的是选的那一档，按摩后计时的是免费结束到现在）
    const q0 = feeRunQuoteOf([segment], choice, at.getTime(), clock);
    if (typeof q0 === 'string') throw unprocessable('FEE_PLAN', `${x.label}：${q0}`);
    const [run] = await tx<{ id: number }[]>`
      INSERT INTO room_fee_runs (space_id, visit_id, started_at, started_by, segments, choice)
      VALUES (${spaceId}, ${visitId}, ${at}, ${ctx.actor.id}, ${tx.json([segment] as never)}, ${choice ? tx.json(choice as never) : null})
      RETURNING id`;
    const runId = Number(run!.id);
    const startText = q0.text;
    // 按摩后计时没有起开：开始计费那一刻不先挂，房间结束时照计费单一次挂（免得过 0 点封顶以后已挂的比应收多，Codex 审查 #758）
    const posted = snapshot?.plan.mode === 'massage' ? 0 : q0.amount;
    const detail = { room: x.label, tag: first.visit.tagCode, plan: startText, amount: posted, runId, ...(choice ? { choice: options.find((o) => o.value === input.choice)!.label } : {}) };
    // 记成「房费」事件、写明是开始计费（不另加事件种类，见 @shared/room-center ROOM_FEE_ACTIONS）
    const eventId = await logRoomEvent(tx, {
      spaceId,
      kind: 'room_fee',
      registrationId: Number(first.registration!.id),
      detail: { ...detail, feeAction: 'start' satisfies RoomFeeAction },
      staffId: ctx.actor.id,
      at,
    });
    if (posted > 0) {
      const hours = q0.startHours;
      const quote: RoomFeeQuote = {
        mode: 'plan',
        itemId: null,
        tier: null,
        itemName: '房费',
        priceText: snapshot ? startText : feePlanText(plan!),
        hourPrice: 0,
        stepMinutes: 60,
        minutes: 0,
        chargedMinutes: Math.max(1, hours * 60),
        amount: q0.amount,
        capped: false,
        startsAt: at.toISOString(),
        freeMinutes: 0,
        includedMinutes: null,
        overMinutes: 0,
        alreadyCharged: 0,
        visitId,
        tagCode: first.visit.tagCode,
        planText: startText,
        runId,
        ...(snapshot ? { roomCategoryId: categoryId!, department: snapshot.department } : {}),
      };
      await chargeRoomEndFeeTx(tx, quote, {
        registrationId: Number(first.registration!.id),
        spaceId,
        label: x.label,
        businessType: x.room.space.businessType,
        code: x.room.space.code,
        billId: Number(v.billId),
        key,
        at,
        today,
        staffId: ctx.actor.id,
      });
    }
    await bumpRoomVersion(tx, [spaceId], ctx.actor.id, at);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'room_fee_start',
      targetType: 'space',
      targetId: spaceId,
      detail: { ...detail, plan: snapshot ? `价格表 ${cat.name}` : feePlanText(plan!), start: startText },
      ip: ctx.ip,
      businessDate: today,
    });
    return eventId;
  });
}

/**
 * 撤销计费：计费单记成撤销，开始计费以来挂上的房费（起开费）作废、账单合计跟着减。开始计费 15 分钟内能开房的人都能撤，
 * 超过要值班经理及以上，或值班经理及以上当场授权（3d-2，带授权编号，明细锁之后核销）；房费挂的手牌已经结账离店、锁了单的拒绝（先反结账、解锁）
 */
export async function revokeRoomFee(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const { clientKey: key, ...input } = parse(FeeRevokeInput, raw);
  await runRoomOp(deps, ctx, { key, opType: 'space_dispatch', requestHash: hashRequest({ op: 'room_fee_revoke', spaceId, ...input }) }, async (tx, at, today) => {
    const x = roomOf(await openRooms(tx, today, [spaceId]), spaceId);
    assertRoomVersion(x.version, input.expectedVersion, x.label);
    const peek = await runningFeeRun(tx, spaceId);
    if (!peek || peek.id !== input.runId) throw conflict('FEE_NOT_RUNNING', `${x.label} 现在没在计费（可能已经撤销或房间已经结束），请刷新`);
    const elapsed = Math.floor((at.getTime() - Date.parse(peek.startedAt)) / 60_000);
    // 超过 15 分钟、自己没有这项权限：要当场授权（没带授权的拒绝，前台据这个代码弹授权框）
    const needsGrant = elapsed > FEE_REVOKE_MINUTES && !can(ctx.actor, 'frontdesk.correct');
    if (needsGrant && !input.grantId) {
      throw new AppError(403, 'FEE_REVOKE_NEEDS_GRANT', `开始计费已经 ${elapsed} 分钟，超过 ${FEE_REVOKE_MINUTES} 分钟要值班经理及以上撤销，或请值班经理当场授权`);
    }
    // 这张计费单挂上的房费：先看挂在哪几位的账上，再按 来访 → 账单 → 计费单 → 明细 锁
    const charged = await tx<{ lineId: number; visitId: number }[]>`
      SELECT l.id AS line_id, v.id AS visit_id FROM room_fee_charges c JOIN bill_lines l ON l.id = c.bill_line_id JOIN visits v ON v.bill_id = l.bill_id
      WHERE c.run_id = ${peek.id} AND l.status = 'active' ORDER BY l.id`;
    const visits = await lockVisits(
      tx,
      charged.map((c) => Number(c.visitId)),
    );
    for (const v of visits.values()) {
      assertOpen(v);
      assertBillUnlocked(v);
    }
    const billIds = [...new Set([...visits.values()].map((v) => Number(v.billId)))].sort((a, b) => a - b);
    if (billIds.length) await tx`SELECT id FROM bills WHERE id IN ${tx(billIds)} ORDER BY id FOR UPDATE`;
    const run = await runningFeeRun(tx, spaceId, true);
    if (!run || run.id !== peek.id) throw conflict('FEE_NOT_RUNNING', `${x.label} 的计费刚有变化，请刷新`);
    const lines = charged.length
      ? await tx<{ id: number; billId: number; name: string; amount: number }[]>`
          SELECT id, bill_id, name, amount FROM bill_lines WHERE id IN ${tx(charged.map((c) => Number(c.lineId)))} AND status = 'active' ORDER BY id FOR UPDATE`
      : [];
    if (lines.length !== charged.length) throw conflict('FEE_LINES_CHANGED', `${x.label} 的房费明细刚有变化（作废或结账了），请刷新`);
    // 当场授权在明细锁之后核销：同一事务，撤销没成授权也没用掉（5 分钟内还能用）
    const approval =
      needsGrant && input.grantId
        ? await consumeRoomFeeRevokeGrant(tx, { grantId: input.grantId, actor: ctx.actor, spaceId, runId: run.id, reason: input.reason, usedRef: `room_fee_revoke:${key}` })
        : null;
    const text = `撤销计费：${input.reason}${approval ? `（${approval.approverName}授权）` : ''}`;
    for (const l of lines) await tx`UPDATE bill_lines SET status = 'voided', void_reason = ${text}, voided_by = ${ctx.actor.id}, voided_at = ${at} WHERE id = ${l.id}`;
    for (const billId of billIds) {
      const mine = lines.filter((l) => Number(l.billId) === billId);
      if (mine.length) await tx`UPDATE bills SET amount_cents = amount_cents - ${mine.reduce((n, l) => n + l.amount, 0)}, line_count = line_count - ${mine.length} WHERE id = ${billId}`;
    }
    await tx`
      UPDATE room_fee_runs SET status = 'revoked', ended_at = greatest(${at}::timestamptz, started_at), ended_by = ${ctx.actor.id}, revoke_reason = ${input.reason},
             version = version + 1
      WHERE id = ${run.id}`;
    await bumpRoomVersion(tx, [spaceId], ctx.actor.id, at);
    const voided = lines.reduce((n, l) => n + l.amount, 0);
    // 房费挂在谁的手牌上（日结敏感操作那一行的单号、手牌）
    const payer = await payerOf(tx, run.visitId);
    const detail = {
      room: x.label,
      reason: input.reason,
      runId: run.id,
      minutes: elapsed,
      amount: voided,
      startedAt: run.startedAt,
      tag: payer.tag,
      visitNo: payer.visitNo,
      ...(approval ? { approverId: approval.approverId, approverName: approval.approverName } : {}),
    };
    const eventId = await logRoomEvent(tx, { spaceId, kind: 'room_fee', detail: { ...detail, feeAction: 'revoke' satisfies RoomFeeAction }, staffId: ctx.actor.id, at });
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'room_fee_revoke',
      targetType: 'space',
      targetId: spaceId,
      detail: { ...detail, voidedText: voided > 0 ? `作废房费 ${formatYuan(voided)}` : '没挂房费', lines: lines.map((l) => l.name), late: elapsed > FEE_REVOKE_MINUTES },
      ip: ctx.ip,
      businessDate: today,
    });
    return eventId;
  });
}

/**
 * 换付费人（3d-1，FJ31、FJ32）：计费中的房，房费改挂房里登记的另一位。开始计费以来挂上、还没结账的房费一起转：
 * 原条作废、新牌补一条同样的（同一张计费单、记在新付费人的登记单上），写原因、记经办人；计费单的付费人改成他，
 * 房间结束时补的余下或差额也挂他。原牌已经结账离店的那几条照旧（已经收了），只改以后的。原牌、新牌锁了单的拒绝（先在收银台解锁），
 * 新牌外出锁着牌的也拒绝（与转单转入同一个核对，Codex 审查 #699）。
 * 加锁顺序与撤销计费一样：来访 → 账单 → 登记单 → 计费单 → 明细
 */
export async function changeRoomFeePayer(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const { clientKey: key, ...input } = parse(FeePayerInput, raw);
  await runRoomOp(deps, ctx, { key, opType: 'space_dispatch', requestHash: hashRequest({ op: 'room_fee_payer', spaceId, ...input }) }, async (tx, at, today) => {
    const x = roomOf(await openRooms(tx, today, [spaceId]), spaceId);
    assertRoomVersion(x.version, input.expectedVersion, x.label);
    const peek = await runningFeeRun(tx, spaceId);
    if (!peek || peek.id !== input.runId) throw conflict('FEE_NOT_RUNNING', `${x.label} 现在没在计费（可能已经撤销或房间已经结束），请刷新`);
    const registered = x.room.guests.filter((g) => g.registration && isFeeRegistration(g.registration.kind));
    const target = registered.find((g) => Number(g.visit.id) === input.visitId);
    if (!target) throw conflict('FEE_PAYER_NOT_IN_ROOM', `${x.label} 现在没有这位登记的客人：房费只能改挂房里登记了的手牌，先登记再换`);
    if (peek.visitId === input.visitId) throw conflict('FEE_PAYER_SAME', `房费已经挂在手牌 ${target.visit.tagCode} 上了`);
    // 这张计费单挂上的房费：先看挂在哪几位的账上，再按 来访 → 账单 → 登记单 → 计费单 → 明细 锁
    const charged = await tx<{ lineId: number; visitId: number }[]>`
      SELECT l.id AS line_id, v.id AS visit_id FROM room_fee_charges c JOIN bill_lines l ON l.id = c.bill_line_id JOIN visits v ON v.bill_id = l.bill_id
      WHERE c.run_id = ${peek.id} AND l.status = 'active' ORDER BY l.id`;
    const visits = await lockVisits(tx, [input.visitId, ...charged.map((c) => Number(c.visitId))]);
    const to = visits.get(input.visitId)!;
    assertOpen(to);
    // 新付费人锁了单、外出锁着牌的不能转进去（与转单转入同一个入口核对，Codex 审查 #699）
    await assertVisitWritable(tx, input.visitId, target.visit.tagCode);
    // 还没结账的那几条要转（新付费人自己账上已经有的不动）；锁了单的不能改，已经结账离店的照旧
    const open = (visitId: number) => visits.get(visitId)!.status === 'open';
    for (const c of charged) if (open(Number(c.visitId))) assertBillUnlocked(visits.get(Number(c.visitId))!);
    const moving = charged.filter((c) => open(Number(c.visitId)) && Number(c.visitId) !== input.visitId);
    const billIds = [...new Set([Number(to.billId), ...moving.map((c) => Number(visits.get(Number(c.visitId))!.billId))])].sort((a, b) => a - b);
    await tx`SELECT id FROM bills WHERE id IN ${tx(billIds)} ORDER BY id FOR UPDATE`;
    // 登记单：这间房开着的（与开始计费一样），新付费人还在这间房
    const regIds = registered.map((g) => Number(g.registration!.id)).sort((a, b) => a - b);
    const locked = await tx<{ id: number }[]>`SELECT id FROM room_registrations WHERE id IN ${tx(regIds)} AND status = 'open' ORDER BY id FOR UPDATE`;
    const targetReg = Number(target.registration!.id);
    if (!locked.some((r) => Number(r.id) === targetReg)) throw conflict('ROOM_CHANGED', `手牌 ${target.visit.tagCode} 刚退房或结账了，请刷新`);
    const run = await runningFeeRun(tx, spaceId, true);
    if (!run || run.id !== peek.id || run.visitId !== peek.visitId) throw conflict('FEE_NOT_RUNNING', `${x.label} 的计费刚有变化，请刷新`);
    const lines = moving.length
      ? await tx<
          {
            id: number;
            billId: number;
            itemId: number | null;
            tier: string | null;
            name: string;
            unitPrice: number;
            quantity: number;
            amount: number;
            roomCategoryId: number | null;
            roomDepartment: string | null;
          }[]
        >`
          SELECT id, bill_id, item_id, tier, name, unit_price, quantity, amount, room_category_id, room_department FROM bill_lines
          WHERE id IN ${tx(moving.map((c) => Number(c.lineId)))} AND status = 'active' AND source = 'room' ORDER BY id FOR UPDATE`
      : [];
    if (lines.length !== moving.length) throw conflict('FEE_LINES_CHANGED', `${x.label} 的房费明细刚有变化（作废或结账了），请刷新`);
    // 免过房费的（收 0 的单项折扣跟着这一行，room-fee-waive.ts）：原条作废、新牌补的那条没有折扣，客人反倒要付；
    // 与转单一样先在收银台恢复原价再换，换过去以后再免（这几行已锁，免房费、单项打折都先锁明细，碰不到这里）
    if (lines.length) {
      const [discounted] = await tx<{ name: string }[]>`
        SELECT l.name FROM bill_line_discounts d JOIN bill_lines l ON l.id = d.line_id
        WHERE d.line_id IN ${tx(lines.map((l) => l.id))} AND d.status = 'active' ORDER BY d.id LIMIT 1`;
      if (discounted) throw unprocessable('FEE_LINE_DISCOUNTED', `「${discounted.name}」免过房费（或打过折）：先在收银台恢复原价再换付费人，换过去以后再免`);
    }
    const spans = lines.length
      ? await tx<{ billLineId: number; startsAt: Date; endsAt: Date; chargedMinutes: number }[]>`
          SELECT bill_line_id, starts_at, ends_at, charged_minutes FROM room_fee_charges WHERE bill_line_id IN ${tx(lines.map((l) => l.id))}`
      : [];
    const from = await payerOf(tx, run.visitId);
    const voidText = `换付费人：改挂手牌 ${target.visit.tagCode}，${input.reason}`;
    for (const l of lines) {
      const span = spans.find((c) => Number(c.billLineId) === Number(l.id))!;
      await tx`UPDATE bill_lines SET status = 'voided', void_reason = ${voidText}, voided_by = ${ctx.actor.id}, voided_at = ${at} WHERE id = ${l.id}`;
      const [copy] = await tx<{ id: number }[]>`
        INSERT INTO bill_lines (bill_id, source, item_id, tier, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at, room_category_id, room_department)
        VALUES (${to.billId}, 'room', ${l.itemId}, ${l.tier}, ${l.name}, ${l.unitPrice}, ${l.quantity}, ${l.amount}, ${key}, ${today}, ${ctx.actor.id}, ${at},
                ${l.roomCategoryId}, ${l.roomDepartment})
        RETURNING id`;
      await tx`
        INSERT INTO room_fee_charges (registration_id, bill_line_id, amount, starts_at, ends_at, charged_minutes, run_id)
        VALUES (${targetReg}, ${copy!.id}, ${l.amount}, ${span.startsAt}, ${span.endsAt}, ${span.chargedMinutes}, ${run.id})`;
    }
    for (const billId of billIds) {
      const out = lines.filter((l) => Number(l.billId) === billId);
      const delta = (billId === Number(to.billId) ? lines.reduce((n, l) => n + l.amount, 0) : 0) - out.reduce((n, l) => n + l.amount, 0);
      const count = (billId === Number(to.billId) ? lines.length : 0) - out.length;
      if (delta !== 0 || count !== 0) await tx`UPDATE bills SET amount_cents = amount_cents + ${delta}, line_count = line_count + ${count} WHERE id = ${billId}`;
    }
    await tx`UPDATE room_fee_runs SET visit_id = ${input.visitId}, version = version + 1 WHERE id = ${run.id}`;
    await bumpRoomVersion(tx, [spaceId], ctx.actor.id, at);
    const moved = lines.reduce((n, l) => n + l.amount, 0);
    // 原牌已经结账离店、照旧留在原牌上的
    const keptIds = new Set(charged.filter((c) => !open(Number(c.visitId))).map((c) => Number(c.lineId)));
    const kept = keptIds.size ? (await tx<{ amount: number }[]>`SELECT amount FROM bill_lines WHERE id IN ${tx([...keptIds])}`).reduce((n, l) => n + Number(l.amount), 0) : 0;
    const detail = { room: x.label, runId: run.id, from: from.tag, tag: target.visit.tagCode, visitNo: to.visitNo, reason: input.reason, amount: moved, kept };
    const eventId = await logRoomEvent(tx, {
      spaceId,
      kind: 'room_fee',
      registrationId: targetReg,
      detail: { ...detail, feeAction: 'payer' satisfies RoomFeeAction },
      staffId: ctx.actor.id,
      at,
    });
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'room_fee_payer',
      targetType: 'space',
      targetId: spaceId,
      detail: { ...detail, lines: lines.map((l) => l.name) },
      ip: ctx.ip,
      businessDate: today,
    });
    return eventId;
  });
}
