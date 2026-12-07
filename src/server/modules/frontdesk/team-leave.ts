// 团队成员先离场（8.3.39 I09，店主 2026-12-03《发卡台与收银台优化 PRD》Package 5；docs/CASHIER_V8326.md 第 31 节）。
//
//   · 分账（只读，GET /api/frontdesk/visits/:id/team-split）：照这个团的买单方式，把这张手牌此刻的账单分成主手牌付、自付两份——
//     全部挂主的都由主手牌付；部分自付的按预订抄来的规则（门票、项目、项目分类，自付的项目优先，见 masterCovers）；主手牌自己的都算主手牌的。
//     1206-10 起的清单套餐：清单里的份数挂主手牌、超出的自付（每人一份，见 quotaCover；一笔里只挂一部分的拆成主手牌付、自付两行）。
//     金额是单项打折、门票打折以后的；团购券、整单调整在最后一起结账时照常算（只会让应收更少）；
//   · 离场（POST /api/frontdesk/visits/:id/team-leave，操作编号 team_leave）：
//       - 全部挂主的成员：直接离场；
//       - 部分自付的成员：先在收银台把自付的那部分收成一笔「预付当前消费」（F8 那一套，现金类；储值扣的结账时退回原卡，不算），够了才能离场；
//       - 主手牌先走：收一笔「团队主牌预付」，连同团里押着的现金类预付够全团此刻应收才能离场；
//     离场写来访的 team_left_at / team_left_by，门票计到这一刻（ticket_end_at，来访保护函数只许在这里写一次），账单锁住（不能再挂账、改票种、
//     打折、转单；解锁也拒绝），手牌照旧挂在团里，最后一起结账时一并结清（预付照押金抵扣），结账自动解锁；
//     还有在钟的钟单、住着的客房、房态中心还登记着的房间、开着的使用单、押着的现金类押金（是押金不是预付：要当面退给客人）、没选票种、
//     反结账重结的，都不能离场；放行用的预付离场以后不能单独退（tag-deposits.ts），最后一起结账时照押金抵扣；
//     团里最后一位没离场的不办离场——请团队一起买单；
//   · 收银台「团队待结」（GET /api/frontdesk/team-leaves）：有人先离场、还没一起结账的团。
//   · 1205-11（店主 2026-12-05，迁移 856 / 857）：不是主手牌的成员离场时手牌交回、马上能发给别的客人——离场那一次来访在同一个事务里
//     换到一张「离场占位牌」上（牌号「原牌号离」，停用、已删除、没有芯片号；记一条换牌记录），实体手牌上就没有在店的来访了，
//     按牌号、芯片号找在店客人的地方都只会找到实体手牌上的新客人；离场那位锁着的账照旧挂在团里，跟主手牌一起结。主手牌先走不收回手牌。
// 加锁顺序（docs/LOCKING.md 第 1 节「团队接待」）：这张来访的手牌（FOR UPDATE，与发牌、换牌同一把）→ 同行组 → 这个团在店的来访
// （id 升序 FOR UPDATE）；不碰账单、会员、班次（离场不收钱，预付是另一笔收押金的操作）。分账在锁住以后用同一个事务重算（与结账核对同一个口径），
// 页面看到的不算数。

import { previewPayable } from '@shared/checkout-payable';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { masterCovers, quotaCover, type GroupCoverRules, type GroupPayMode, type QuotaCharge, type TeamPendingItem, type TeamSplit, type TeamSplitLine } from '@shared/group-reception';
import type { PriceTier } from '@shared/catalog';
import { TAG_PLACEHOLDER_MARK } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import { mealExtraName } from '@shared/ticket-pick';
import { guard } from '../../auth/guard';
import type { Db, Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../../lib/context';
import { conflict, notFound } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { idParam, parse } from '../../lib/validate';
import { openSessionsOf } from '../clockroom';
import { cashierRoomFees } from '../room-center-fees';
import { openUsagesOf } from '../usages';
import { previewCheckout } from './checkout';
import { assertOpen, businessDate, hashRequest, lockGroups, lockVisits, runIdempotent, saveKey } from './common';
import { rulesOf } from './group-reception';
import { depositsOf } from './tag-deposit-read';
import { getVisit } from './visits';

const TeamLeaveInput = z.object({ clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试') });

interface TeamRow {
  groupId: number;
  bookingNo: string;
  teamName: string;
  payMode: GroupPayMode;
  rules: Partial<GroupCoverRules> | null;
  masterVisitId: number | null;
}

/** 这张手牌所在的团（不是团队的返回 null） */
async function teamOf(db: Db, visitId: number): Promise<(TeamRow & { tagCode: string; ticketEndAt: string | null; leftAt: string | null; status: string }) | null> {
  const [r] = await db<(TeamRow & { tagCode: string; ticketEndAt: string | null; leftAt: string | null; status: string; groupBookingId: number | null })[]>`
    SELECT v.group_id, g.group_booking_id, b.booking_no, b.team_name, g.pay_mode, g.master_cover_rules AS rules, g.master_visit_id,
           h.code AS tag_code, v.ticket_end_at, v.team_left_at AS left_at, v.status
    FROM visits v JOIN hand_tags h ON h.id = v.tag_id
    LEFT JOIN visit_groups g ON g.id = v.group_id LEFT JOIN group_bookings b ON b.id = g.group_booking_id
    WHERE v.id = ${visitId} AND v.store_id = ${currentStoreId()}`;
  if (!r) throw notFound('来访记录不存在，请刷新后重试');
  if (r.groupBookingId === null || r.groupId === null) return null;
  return { ...r, groupId: Number(r.groupId), masterVisitId: r.masterVisitId === null ? null : Number(r.masterVisitId) };
}

/** 押着的预付里能抵这次结账的（现金类；储值扣的结账时退回原卡，不抵） */
const offsetOf = (ds: { method: string; kind?: string; amount: number }[], kinds: readonly string[]) =>
  ds.filter((d) => d.method !== 'wallet' && kinds.includes(d.kind ?? 'deposit')).reduce((n, d) => n + d.amount, 0);

/**
 * 算分账（在调用方的事务里：离场时在锁住来访以后的同一个事务，只读接口在只读事务）。口径同结账核对（previewCheckout）。
 * 不是团队的手牌返回 null
 */
export async function teamSplitOf(tx: Tx, deps: Deps, visitId: number, at: Date): Promise<TeamSplit | null> {
  const team = await teamOf(tx, visitId);
  if (!team) return null;
  const master = team.masterVisitId === visitId;
  const rules = rulesOf(team.rules);
  const blockers: string[] = [];
  const members = await tx<{ visitId: number; tagCode: string; guestLabel: string; leftAt: string | null }[]>`
    SELECT v.id AS visit_id, h.code AS tag_code, v.guest_label, v.team_left_at AS left_at
    FROM visits v JOIN hand_tags h ON h.id = v.tag_id
    WHERE v.group_id = ${team.groupId} AND v.status = 'open' ORDER BY v.id`;
  const masterTag =
    team.masterVisitId === null ? null : ((await tx<{ code: string }[]>`SELECT h.code FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ${team.masterVisitId}`)[0]?.code ?? null);
  const base = {
    visitId,
    tagCode: team.tagCode,
    groupId: team.groupId,
    bookingNo: team.bookingNo,
    teamName: team.teamName,
    payMode: team.payMode,
    master,
    masterTagCode: masterTag,
    leftAt: team.leftAt ? new Date(team.leftAt).toISOString() : null,
    prepayKind: master ? ('group_master_prepay' as const) : ('current_bill_prepay' as const),
    members: members.map((m) => ({ visitId: Number(m.visitId), tagCode: m.tagCode, guestLabel: m.guestLabel, master: Number(m.visitId) === team.masterVisitId, left: m.leftAt !== null })),
  };
  if (team.status !== 'open') {
    return { ...base, lines: [], masterAmount: 0, selfAmount: 0, prepaid: 0, teamDue: null, teamPrepaid: null, needPrepay: 0, blockers: ['这张手牌已不在店'] };
  }
  if (team.leftAt) blockers.push(`手牌 ${team.tagCode} 已经离场了，等团队一起结账`);
  if (team.ticketEndAt && !team.leftAt) blockers.push('反结账重结的客人不办离场，请团队一起买单');
  const staying = members.filter((m) => m.leftAt === null && Number(m.visitId) !== visitId);
  if (!team.leftAt && staying.length === 0) blockers.push('这是团里最后一位还在店的客人，请团队一起买单');

  // 这一张：明细（单项打折以后）、此刻的门票（门票打折以后）
  const p = await previewCheckout(deps, [visitId], at, tx);
  const v = p.visits[0]!;
  if (v.needsTicket) blockers.push(`手牌 ${team.tagCode} 还没选票种，先补选票种`);
  const rows = await tx<
    { id: number; name: string; amount: number; quantity: number; tier: PriceTier | null; itemId: number | null; ticketTypeId: number | null; category: string | null; discount: number }[]
  >`
    SELECT l.id, l.name, l.amount, l.quantity, l.tier, l.item_id, l.ticket_type_id, si.category,
           coalesce((SELECT d.list_amount - d.final_amount FROM bill_line_discounts d WHERE d.line_id = l.id AND d.status = 'active' ORDER BY d.id DESC LIMIT 1), 0) AS discount
    FROM bill_lines l LEFT JOIN service_items si ON si.id = l.item_id
    WHERE l.bill_id = ${v.billId} AND l.status = 'active' ORDER BY l.id`;
  const payerOf = (line: { ticket: boolean; itemId: number | null; category: string | null }): TeamSplitLine['payer'] =>
    master || team.payMode === 'all_master' || masterCovers(rules, line) ? 'master' : 'self';
  // 先把这张牌上的每一笔列出来（明细、此刻的门票、房态中心的房费），再按买单方式分
  const charges: { lineId: number | null; name: string; amount: number; ticket: boolean; itemId: number | null; category: string | null; quota: QuotaCharge }[] = rows.map((r) => {
    const itemId = r.itemId === null ? null : Number(r.itemId);
    const ticket = r.ticketTypeId !== null;
    const amount = Number(r.amount) - Number(r.discount);
    return {
      lineId: Number(r.id),
      name: r.name,
      amount,
      ticket,
      itemId,
      category: r.category || null,
      quota: ticket ? { kind: 'ticket', refId: Number(r.ticketTypeId), tier: null, quantity: 1, amount } : { kind: 'item', refId: itemId, tier: r.tier, quantity: Number(r.quantity), amount },
    };
  });
  if (v.ticket) {
    const amount = v.ticket.amount - (v.ticket.discount?.discount ?? 0);
    charges.push({
      lineId: null,
      name: `门票（${v.ticket.name}）`,
      amount,
      ticket: true,
      itemId: null,
      category: null,
      quota: { kind: 'ticket', refId: v.ticket.typeId, tier: null, quantity: 1, amount },
    });
    // 随票餐费（1206-07）：定出来的票不含、另收的那几餐；与入口照价收的餐一样没有项目编号，部分自付时自付
    const mealExtra = v.ticket.pick?.mealAmount ?? 0;
    if (mealExtra > 0) {
      charges.push({
        lineId: null,
        name: mealExtraName(v.ticket.pick!.cards),
        amount: mealExtra,
        ticket: false,
        itemId: null,
        category: null,
        quota: { kind: 'item', refId: null, tier: null, quantity: 1, amount: mealExtra },
      });
    }
  }
  // 房态中心的房费（福田店：只在收银台结账时挂账，Codex 审查 0fc9eca）：与结账核对同一个算法，按房费项目的挂主规则分；
  // 还登记着的房间下面拦下（离场后房费不能接着涨），在房态中心退了房的到退房那一刻为止，以后不再变
  const fees = await cashierRoomFees(tx, [visitId], at);
  if (fees.length) {
    const cats = await tx<{ id: number; category: string | null }[]>`SELECT id, category FROM service_items WHERE id IN ${tx(fees.map((f) => f.quote.itemId))}`;
    for (const f of fees) {
      const category = cats.find((c) => Number(c.id) === f.quote.itemId)?.category || null;
      const amount = f.quote.amount;
      charges.push({ lineId: null, name: `${f.label} 房费`, amount, ticket: false, itemId: f.quote.itemId, category, quota: { kind: 'item', refId: f.quote.itemId, tier: null, quantity: 1, amount } });
    }
  }
  const lines: TeamSplitLine[] = [];
  if (!master && team.payMode === 'partial_self' && rules.lines) {
    // 清单套餐（1206-10）：清单里的份数挂主手牌、超出的自付；一笔里只挂一部分的拆成两行
    const covered = quotaCover(
      rules.lines,
      charges.map((c) => c.quota),
    );
    charges.forEach((c, i) => {
      const m = covered[i]!;
      if (m > 0 || c.amount === 0) lines.push({ lineId: c.lineId, name: c.name, amount: m, payer: 'master' });
      if (c.amount - m !== 0) lines.push({ lineId: c.lineId, name: m > 0 ? `${c.name}（超出套餐）` : c.name, amount: c.amount - m, payer: 'self' });
    });
  } else {
    for (const c of charges) lines.push({ lineId: c.lineId, name: c.name, amount: c.amount, payer: payerOf(c) });
  }
  const sum = (who: TeamSplitLine['payer']) => lines.filter((l) => l.payer === who).reduce((n, l) => n + l.amount, 0);
  const masterAmount = sum('master');
  const selfAmount = sum('self');

  // 押着的押金、预付：现金类的押金（不是预付）要先当面退给客人，不跟着团结账
  const held = await depositsOf(tx, [visitId], true);
  const cashDeposit = held.find((d) => d.method !== 'wallet' && (d.kind ?? 'deposit') === 'deposit');
  if (cashDeposit) blockers.push(`手牌 ${team.tagCode} 还押着押金 ${cashDeposit.depositNo}（${formatYuan(cashDeposit.amount)}），离场前先退给客人`);
  const prepaid = offsetOf(held, ['current_bill_prepay', 'group_master_prepay']);

  // 还没收尾的：在钟的钟单、住着的客房、开着的使用单（与结账前一样，先收尾）
  const [session] = await openSessionsOf(tx, [visitId]);
  if (session) blockers.push(`手牌 ${team.tagCode} 还有钟单 ${session.sessionNo}（${session.techNo} 号 ${session.techName}）没下钟，先到钟房处理`);
  const [room] = await tx<{ roomNo: string }[]>`SELECT r.room_no FROM room_stays s JOIN rooms r ON r.id = s.room_id WHERE s.visit_id = ${visitId} AND s.status = 'open' LIMIT 1`;
  if (room) blockers.push(`手牌 ${team.tagCode} 还住着客房 ${room.roomNo}，先退房`);
  // 房态中心还登记着的房间：房费按结账那一刻算，离场以后会接着涨（Codex 审查 0fc9eca），先在房态中心退房
  const [reg] = await tx<{ code: string }[]>`
    SELECT sp.code FROM room_registrations r JOIN spaces sp ON sp.id = r.space_id WHERE r.visit_id = ${visitId} AND r.status = 'open' ORDER BY r.id LIMIT 1`;
  if (reg) blockers.push(`手牌 ${team.tagCode} 还登记在房间 ${reg.code}（房态中心），先在房态中心退房`);
  const [usage] = await openUsagesOf(tx, [visitId], at);
  if (usage) blockers.push(`手牌 ${team.tagCode} 还开着 ${usage.spaceName} 的使用单，先结束使用`);

  // 主手牌先走：全团此刻应收（在店的都算，按结账同一套算法：单项打折、团购券、整单调整、会员折扣扣过，加折后的服务费，CX06）与全团押着的现金类预付
  let teamDue: number | null = null;
  let teamPrepaid: number | null = null;
  let needPrepay = 0;
  let noTicketTags: string[] = [];
  if (master) {
    const ids = members.map((m) => Number(m.visitId));
    const tp = await previewCheckout(deps, ids, at, tx);
    // 还没选票种的成员：门票不在全团应收里（CQ15 由最后结账的人补），只告诉收银员、不拦（收银台排查 2026-12-05 #11）
    noTicketTags = tp.visits.filter((x) => x.needsTicket && x.visitId !== visitId).map((x) => x.tagCode);
    const due = previewPayable(tp).payable;
    const paid = offsetOf(await depositsOf(tx, ids, true), ['current_bill_prepay', 'group_master_prepay']);
    teamDue = due;
    teamPrepaid = paid;
    needPrepay = Math.max(0, due - paid);
  } else if (team.payMode === 'partial_self') {
    needPrepay = Math.max(0, selfAmount - prepaid);
    // 主手牌已经先走（收银台排查 2026-12-05）：那时收的全团预付已含这位的自付部分，原来照样要这位另收、同一笔收两次。
    // 但主手牌走了以后新加的消费没人押着（Codex 安全审查 #223）：按全团此刻应收与全团押着的现金类预付比，
    // 只要这位补「自付还差的」与「全团还差的」里小的那个——押着的够全团就不用再收，不够就照样收、不让新加的没人付就放行
    const masterLeft = members.some((m) => Number(m.visitId) === team.masterVisitId && m.leftAt !== null);
    if (masterLeft && needPrepay > 0) {
      const ids = members.map((m) => Number(m.visitId));
      const tp = await previewCheckout(deps, ids, at, tx);
      const due = previewPayable(tp).payable;
      const paid = offsetOf(await depositsOf(tx, ids, true), ['current_bill_prepay', 'group_master_prepay']);
      needPrepay = Math.min(needPrepay, Math.max(0, due - paid));
    }
  }
  return { ...base, lines, masterAmount, selfAmount, prepaid, teamDue, teamPrepaid, needPrepay, blockers, ...(master ? { noTicketTags } : {}) };
}

/** 离场收回手牌时换牌记录的原因 */
const TAG_RELEASE_REASON = '团队成员先离场，手牌收回';

interface HeldTag {
  id: number;
  storeId: number;
  code: string;
  zone: string;
  kind: string;
  vipLevel: number | null;
  isSynthetic: boolean;
}

/**
 * 离场占位牌（1205-11）：牌号「原牌号离」，同一张实体手牌第二次起「离2」「离3」……（一次离场一张，不重复用）；分区、柜型照抄（自检核对分区），
 * 停用、标已删除、没有芯片号（手牌池、手牌管理、柜况、导入都不列，发不出去）。调用方已锁住实体手牌：同一张牌的占位牌一张一张建，
 * 牌号不会撞（别的手牌的牌号不同，「离」前面的部分就不同）
 */
async function insertPlaceholder(tx: Tx, tag: HeldTag, staffId: number, at: Date): Promise<{ id: number; code: string }> {
  const prefix = `${tag.code}${TAG_PLACEHOLDER_MARK}`;
  const used = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE store_id = ${tag.storeId} AND code LIKE ${`${prefix}%`}`;
  const n = used.reduce((max, r) => Math.max(max, r.code === prefix ? 1 : Number(r.code.slice(prefix.length)) || 0), 0);
  const code = n === 0 ? prefix : `${prefix}${n + 1}`;
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO hand_tags (store_id, code, zone, kind, vip_level, active, is_synthetic, placeholder_of, deleted_at, deleted_by)
    VALUES (${tag.storeId}, ${code}, ${tag.zone}, ${tag.kind}, ${tag.vipLevel}, false, ${tag.isSynthetic}, ${tag.id}, ${at}, ${staffId})
    RETURNING id`;
  return { id: Number(row!.id), code };
}

/** 办离场：返回这张手牌的来访详情 */
export async function teamLeave(deps: Deps, visitId: number, raw: unknown, ctx: OpContext) {
  const { clientKey: key } = parse(TeamLeaveInput, raw);
  const requestHash = hashRequest({ op: 'team_leave', visitId });
  await runIdempotent(deps, { key, opType: 'team_leave', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    // 手牌 → 同行组 → 这个团在店的来访（id 升序）：手牌与发牌、换牌同一个方向，同行组 → 来访与结账同一个顺序，两边排队
    const [peek] = await tx<{ groupId: number | null; tagId: number }[]>`SELECT group_id, tag_id FROM visits WHERE id = ${visitId} AND store_id = ${currentStoreId()}`;
    if (!peek) throw notFound('来访记录不存在，请刷新后重试');
    if (peek.groupId === null) throw conflict('NOT_TEAM', '这张手牌不在团队里，照常结账');
    const [tag] = await tx<HeldTag[]>`SELECT id, store_id, code, zone, kind, vip_level, is_synthetic FROM hand_tags WHERE id = ${peek.tagId} FOR UPDATE`;
    await lockGroups(tx, [peek.groupId]);
    const mates = await tx<{ id: number }[]>`SELECT id FROM visits WHERE group_id = ${peek.groupId} AND status = 'open'`;
    const locked = await lockVisits(tx, [visitId, ...mates.map((m) => Number(m.id))]);
    const me = locked.get(visitId)!;
    assertOpen(me);
    // 锁住以后再核对：同行组没变、这期间没换过牌（换牌先锁手牌，换走了的这里看得到）
    if (me.groupId !== peek.groupId || Number(me.tagId) !== Number(peek.tagId)) throw conflict('VISIT_CHANGED', '同行组或手牌刚刚有变化，请刷新后重试');
    const split = await teamSplitOf(tx, deps, visitId, at);
    if (!split) throw conflict('NOT_TEAM', '这张手牌不在团队里，照常结账');
    if (split.blockers.length) throw conflict('TEAM_LEAVE_BLOCKED', split.blockers[0]!, { blockers: split.blockers });
    if (split.needPrepay > 0) {
      const what = split.master
        ? `主手牌先走要先收全团的预付：全团此刻应收 ${formatYuan(split.teamDue ?? 0)}，已预付 ${formatYuan(split.teamPrepaid ?? 0)}，还差 ${formatYuan(split.needPrepay)}`
        : `自付的部分 ${formatYuan(split.selfAmount)}，已预付 ${formatYuan(split.prepaid)}，还差 ${formatYuan(split.needPrepay)}`;
      throw conflict('PREPAY_REQUIRED', `${what}；先按「本人买单」收预付（现金类），再离场`, { needPrepay: split.needPrepay });
    }
    // 1205-11：不是主手牌的成员离场，手牌收回（换到一张离场占位牌上），实体手牌马上能发给别的客人
    const placeholder = split.master ? null : await insertPlaceholder(tx, tag!, ctx.actor.id, at);
    // 来访保护函数只在这个事务里（yuzu.team_leave = on）许写离场与门票计到的时间；账单锁住（已锁着的照旧）
    await tx`SELECT set_config('yuzu.team_leave', 'on', true)`;
    await tx`
      UPDATE visits SET team_left_at = ${at}, team_left_by = ${ctx.actor.id}, ticket_end_at = ${at},
                        bill_locked_at = coalesce(bill_locked_at, ${at}), bill_locked_by = coalesce(bill_locked_by, ${ctx.actor.id}),
                        bill_lock_reason = CASE WHEN bill_locked_at IS NULL THEN '团队成员已离场' ELSE bill_lock_reason END,
                        tag_id = ${placeholder?.id ?? peek.tagId}
      WHERE id = ${visitId}`;
    await tx`SELECT set_config('yuzu.team_leave', 'off', true)`;
    if (placeholder) {
      // 换牌记录（同换牌）：操作记录里写「换牌 A012 → A012离」，按手牌核对来访时段（自检 ⑩、补录）也照它分段
      await tx`
        INSERT INTO visit_tag_changes (visit_id, from_tag_id, to_tag_id, reason, old_tag_locked, operator_id, created_at)
        VALUES (${visitId}, ${tag!.id}, ${placeholder.id}, ${TAG_RELEASE_REASON}, false, ${ctx.actor.id}, ${at})`;
    }
    await saveKey(tx, key, 'team_leave', requestHash, visitId, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_team_leave',
      targetType: 'visit',
      targetId: visitId,
      detail: {
        visitNo: me.visitNo,
        tagCode: split.tagCode,
        bookingNo: split.bookingNo,
        teamName: split.teamName,
        payMode: split.payMode,
        master: split.master,
        masterAmount: split.masterAmount,
        selfAmount: split.selfAmount,
        prepaid: split.prepaid,
        ...(split.master ? { teamDue: split.teamDue, teamPrepaid: split.teamPrepaid } : {}),
        ...(placeholder ? { releasedTag: tag!.code, placeholder: placeholder.code } : {}),
      },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
    return visitId;
  });
  return getVisit(deps.sql, visitId, deps.config.timezone);
}

/** 收银台「团队待结」：有人先离场、还没一起结账的团（只读） */
export async function teamLeavesPending(db: Db): Promise<TeamPendingItem[]> {
  const rows = await db<(Omit<TeamPendingItem, 'leftCount' | 'openCount'> & { leftCount: number; openCount: number })[]>`
    SELECT g.id AS group_id, b.booking_no, b.team_name, g.master_visit_id,
           count(*) FILTER (WHERE v.team_left_at IS NOT NULL) AS left_count, count(*) AS open_count,
           (SELECT h.code FROM visits mv JOIN hand_tags h ON h.id = mv.tag_id WHERE mv.id = g.master_visit_id) AS master_tag_code,
           min(v.id) FILTER (WHERE v.team_left_at IS NULL) AS first_staying_visit_id
    FROM visits v JOIN visit_groups g ON g.id = v.group_id JOIN group_bookings b ON b.id = g.group_booking_id
    WHERE v.status = 'open' AND v.store_id = ${currentStoreId()}
      AND v.group_id IN (SELECT group_id FROM visits WHERE team_left_at IS NOT NULL AND status = 'open' AND group_id IS NOT NULL)
    GROUP BY g.id, b.booking_no, b.team_name, g.master_visit_id
    ORDER BY b.booking_no`;
  return rows.map((r) => ({
    groupId: Number(r.groupId),
    bookingNo: r.bookingNo,
    teamName: r.teamName,
    leftCount: Number(r.leftCount),
    openCount: Number(r.openCount),
    masterVisitId: r.masterVisitId === null ? null : Number(r.masterVisitId),
    masterTagCode: r.masterTagCode,
    firstStayingVisitId: r.firstStayingVisitId === null ? null : Number(r.firstStayingVisitId),
  }));
}

export function registerTeamLeaveRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  app.get('/api/frontdesk/visits/:id/team-split', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return { split: await sql.begin('isolation level repeatable read read only', (tx) => teamSplitOf(tx, deps, id, new Date())) };
  });
  app.post('/api/frontdesk/visits/:id/team-leave', { preHandler: guard('frontdesk.checkout') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return teamLeave(deps, id, req.body, ctxOf(req));
  });
  app.get('/api/frontdesk/team-leaves', { preHandler: guard('frontdesk.read') }, async () => ({ teams: await teamLeavesPending(sql) }));
}
