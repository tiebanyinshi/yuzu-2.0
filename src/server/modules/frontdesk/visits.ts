// 来访：接待发牌（含同行多人）、换牌、同行组进出、撤销误开的牌，以及状态板与手牌账单的读取。
//
// 手牌账单不是会员钱包：本模块只读取会员姓名与余额用于显示，不调用任何扣款逻辑。

import { tagOrder } from './tag-order';
import { z } from 'zod';
import {
  normalizeTagCode,
  MAX_CHECKIN_GUESTS,
  MAX_KIDS_PER_VISIT,
  TAG_CODE_PATTERN,
  ZONES,
  type CheckinResult,
  type FrontdeskBoard,
  type TagZone,
  type VisitDetail,
  type VisitHistoryEvent,
  ZONE_LABELS,
  type HandTag,
} from '@shared/frontdesk';
import { businessDateOf } from '@shared/business-date';
import { backfillText, type BackfillMark } from '@shared/backfill';
import { isFreeTicket } from '@shared/checkout';
import { TICKET_AUTH_ENABLED } from '@shared/grants';
import { formatYuan } from '@shared/money';
import { INCIDENT_KIND_LABELS } from '@shared/frontdesk-risk';
import { isLockerNeedsCleaning } from '@shared/lockers';
import { technicianText } from '@shared/technicians';
import { consumeCheckinRiskGrant, consumeTicketGrant } from '../../auth/grants';
import type { AppConfig } from '../../config';
import type { Db, Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps, OpContext } from '../../lib/context';
import { fenceKey, isFenced } from '../../lib/fences';
import { AppError, badRequest, conflict, notFound, unprocessable } from '../../lib/errors';
import { parse } from '../../lib/validate';
import {
  assertBillUnlocked,
  assertCanFix,
  assertOpen,
  assertTagIssuable,
  businessDate,
  closeGroupIfEmpty,
  hashRequest,
  loadFrontdeskRules,
  lockGroups,
  lockTagsByCode,
  lockVisits,
  nextDocNo,
  openVisitsOnTags,
  runIdempotent,
  FRONTDESK_OPS,
  type FrontdeskOp,
  saveKey,
  setTxTimeouts,
} from './common';
import { assertAfterVisits, assertFreeAt, assertNotReused, backfillDetail, backfillMarkSql, BackfillInput, normalizeMark, recordBackfill, resolveBackfill } from './backfill';
import { locateCheckin, locateGone } from '../locations';
import { loadSettings } from '../settings';
import { previewLots } from '../wallet-lots';
import { getCheckout } from './checkout';
import { getRefund } from './refunds';
import { getStay } from '../rooms';
import { assertNoOpenPay } from '../pay-conflict';
import { getTableSession } from '../tables';
import { closeUsagesOfVisits, getUsage } from '../usages';
import { assertTicketWindow, resolveTicketType, ticketAuthRequired, visitTicket } from './tickets';
import { lineTechnicianSql } from '../technicians';
import { loadVipLockerRules } from '../vip-lockers';
import { dispatchClothesSync, liveRunStatusSql, lockerSyncLive, stageClothesSyncTx } from '../locker-sync';
import { assertVipAllowed, consumeVipShortfalls, memberLockerGrades, vipShortfalls } from './vip';
import { currentStoreId } from '../../lib/store-context';
import { debtAckSql, openIncidents, prepaidSql, tagsToRecoverCount, visitHandlings } from './guest-pending-read';
import { incidentText, openTodoCount, openTodoWhere, visitIncidentEvents, visitIncidents } from './incident-read';
import { lineDiscountInfoOf } from './line-discount-read';
import { depositsOf } from './tag-deposit-read';
import { rateLabel } from '@shared/line-discount';
import { TAG_DEPOSIT_METHOD_LABELS, TAG_DEPOSIT_REFUND_LABELS } from '@shared/tag-deposit';
import { remarkTagsSql, visitRemarks } from './remark-read';
import { categoryChanges, categoryOf, guestProfile, loadGuestRules } from './guest-read';
import { extraHistory } from './visit-history-extra';
import { checkinCategory, derivedKey, GuestCheckinFields, recordBookedTechnician } from './guest-tx';
import { kidHistory, kidsOfVisit } from './kids-read';
import { arriveBookingsTx, blacklistedError, blacklistHits, loadRiskRules, lockArrivableBookings, unsettledDebts, visitsToday, type LockedRiskBooking } from './risk';
import { awayLockOf } from './away-lock';
import { withTicketDiscount } from './ticket-line-discount';
import { computeVisitDiscountPool } from './discount-pool';
import { assertGroupIssuable, groupJoinTarget, linkGroupIssue, lockGroupBooking } from './group-reception';
import { visitMemberExtras } from './member-attach-read';
import { linkLeaderReturn, lockLeaderReturn } from './team-return';
import { lineSkuCodeSql } from '../product-sku-codes';

/** 团队的同行组（8.3.38 I09）不在发卡台的「同行」里加人、退出、并组：人数、主手牌、买单方式跟着团队预订（已锁住这一组以后调用） */
async function assertNotTeamGroup(tx: Tx, groupId: number | null, what: string) {
  if (groupId === null) return;
  const [g] = await tx<{ teamName: string | null }[]>`
    SELECT b.team_name FROM visit_groups g JOIN group_bookings b ON b.id = g.group_booking_id WHERE g.id = ${groupId}`;
  if (g) throw conflict('TEAM_GROUP', `这是团队「${g.teamName}」的同行组，不能在这里${what}；续发请到发卡台「团队」页签按预订发，单独结账在收银台只选那张牌`);
}

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');
const tagCode = z.string('请输入牌号').transform(normalizeTagCode).pipe(z.string().regex(TAG_CODE_PATTERN, '牌号格式不正确（例如 A023、1088）'));

// ───────────────────────── 接待发牌 ─────────────────────────

const GuestInput = z.object({
  tagCode,
  zone: z.enum(ZONES, '请选择男宾或女宾（儿童跟同性别家长用男宾或女宾的牌）'),
  memberId: z.number().int().positive().nullable().default(null),
  guestLabel: z.string().trim().max(16, '称呼最多 16 个字').default(''),
  /** 票种；不带时用默认票种（升级前留下的待确认请求不带这一项，不带时不进入请求摘要） */
  ticketTypeId: z.number().int().positive().optional(),
  /** 客人类别、预约的技师（8.2.3，docs/V8223_FRONTDESK.md 第 1 条）；不带时不进入请求摘要 */
  ...GuestCheckinFields,
  /**
   * 记在这位身上的 1 米以下儿童（店主 2026-12-17，docs/KIDS_REGISTRATION.md）：免票、不发牌，只登记人数，跟着这张牌结账离店。
   * 页面没有儿童时不带，不带时不进入请求摘要
   */
  boys: z.number().int('男童人数要是整数').min(0, '男童人数不能是负数').max(MAX_KIDS_PER_VISIT, `一张牌上男童最多记 ${MAX_KIDS_PER_VISIT} 位`).optional(),
  girls: z.number().int('女童人数要是整数').min(0, '女童人数不能是负数').max(MAX_KIDS_PER_VISIT, `一张牌上女童最多记 ${MAX_KIDS_PER_VISIT} 位`).optional(),
});

export const CheckinInput = z.object({
  clientKey,
  // 店主 2026-12-16：取消一次 12 位的限制，上限只挡异常的大请求（MAX_CHECKIN_GUESTS）
  guests: z.array(GuestInput).min(1, '请至少登记一位客人').max(MAX_CHECKIN_GUESTS, `一次最多接待 ${MAX_CHECKIN_GUESTS} 位客人`),
  /** 加入一位已在店客人的同行组（没有组时自动新建） */
  joinVisitId: z.number().int().positive().nullable().default(null),
  /** 当场授权编号：有客人等级不够、要用 VIP 柜时，由值班经理 / 店总在弹窗里签发 */
  vipGrantId: z.uuid('授权编号格式不正确').nullable().default(null),
  /** 当场授权编号：有客人选免票（例如 1 米以下儿童）时，由值班经理及以上签发，同一次接待只授权一次（R1.2） */
  ticketGrantId: z.uuid('授权编号格式不正确').nullable().default(null),
  /**
   * 当场授权编号（8.1.15 发牌前风控）：有会员名下还有没处理完的「未结离店」时，由值班经理及以上签发（用途 checkin_risk）；
   * 不带时不进入请求摘要（升级前留下的待确认请求重提时仍能对上）
   */
  riskGrantId: z.uuid('授权编号格式不正确').nullable().default(null),
  /** 按实际时间补录纸质单（R1.9）：纸质单号与实际时间；平时不带 */
  backfill: BackfillInput,
  /**
   * 按团队预订发牌（8.3.38 I09，docs/CASHIER_V8326.md 第 29 节）：这一批是哪个团的；续发时自动并进这个团的同行组（不带 joinVisitId），
   * 第一批的第一位是主手牌。不带时不进入请求摘要
   */
  groupBookingId: z.number().int().positive().nullable().default(null),
  /**
   * 收银台改版 CX25：团队负责人先离场以后又回来了，在这张预订下按普通客人另发一张牌（不进团、不是主手牌、不能挂主；team-return.ts）。
   * 不带时不进入请求摘要
   */
  leaderReturnBookingId: z.number().int().positive().nullable().default(null),
});
export type CheckinInputData = z.input<typeof CheckinInput>;

/** 参与核对的请求内容：未使用的新字段不计入，升级前留下的待确认请求重提时仍能对上 */
function hashedPayload<T extends Record<string, unknown>>(payload: T, optional: (keyof T)[]) {
  const out: Record<string, unknown> = { ...payload };
  for (const k of optional) if (out[k as string] === null) delete out[k as string];
  return out;
}

async function loadCheckin(db: Db, key: string, replayed: boolean): Promise<CheckinResult> {
  const rows = await db<{ id: number; visitNo: string; tagCode: string; zone: TagZone; groupNo: string | null }[]>`
    SELECT v.id, v.visit_no, t.code AS tag_code, v.zone, g.group_no
    FROM visits v JOIN hand_tags t ON t.id = v.tag_id LEFT JOIN visit_groups g ON g.id = v.group_id
    WHERE v.checkin_key = ${key} ORDER BY v.id`;
  // 这次发牌顺带标成「已到店」的预约（8.1.15）：到店时刻就是发牌时刻、挂的是这次发的牌；之后在「预约」页点到店的时刻更晚，不算
  const arrived = rows.length
    ? await db<{ bookingNo: string; tagCode: string }[]>`
        SELECT b.booking_no, t.code AS tag_code
        FROM bookings b JOIN visits v ON v.id = b.arrival_visit_id JOIN hand_tags t ON t.id = v.tag_id
        WHERE v.checkin_key = ${key} AND b.status = 'arrived' AND b.arrived_at = v.checked_in_at ORDER BY b.id`
    : [];
  return {
    replayed,
    visits: rows.map(({ groupNo: _g, ...r }) => r),
    groupNo: rows.find((r) => r.groupNo)?.groupNo ?? null,
    arrivedBookings: [...arrived],
  };
}

export async function checkin(deps: Deps, raw: CheckinInputData, ctx: OpContext): Promise<CheckinResult> {
  const input = parse(CheckinInput, raw);
  const codes = input.guests.map((g) => g.tagCode);
  if (new Set(codes).size !== codes.length) throw badRequest('同一张手牌不能发给两位客人');
  const memberIds = input.guests.map((g) => g.memberId).filter((x): x is number => x !== null);
  if (new Set(memberIds).size !== memberIds.length) throw badRequest('同一位会员只能持一张手牌');

  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest(hashedPayload(payload, ['vipGrantId', 'ticketGrantId', 'riskGrantId', 'groupBookingId', 'leaderReturnBookingId']));
  // 补录纸质单：按纸质单上的实际时间办理（门票从实际时间起计，营业日按实际时间归属）
  if (input.groupBookingId !== null && input.backfill) throw badRequest('团队按预订发牌不能补录纸质单；补录请在发卡台按散客补');
  const backfill = resolveBackfill(input.backfill, ctx.actor);
  if (input.groupBookingId !== null && input.joinVisitId !== null) throw badRequest('按团队预订发牌会自动并进这个团，不用再选同行');
  // CX25：负责人回来另发的是一张普通牌：只发一张，不并进团、不选同行、不补录
  if (input.leaderReturnBookingId !== null && (input.guests.length !== 1 || input.groupBookingId !== null || input.joinVisitId !== null || input.backfill)) {
    throw badRequest('负责人回来另发牌：只发一张普通牌，不选同行、不按预订续发、不补录');
  }
  let checkinTagIds: number[] = [];
  const body = async (tx: Tx) => {
    checkinTagIds = [];
    const at = backfill?.at ?? ctx.at ?? new Date();
    // ⓪' 团队预订（8.3.38 I09）：最先锁预订一行，同一个团的几批发牌排队，按来访现数核对不超人数；续发并进这个团在店的人
    const team = input.groupBookingId !== null ? await lockGroupBooking(tx, input.groupBookingId) : null;
    if (team) await assertGroupIssuable(tx, team, input.guests.length, await businessDate(tx, deps, at));
    // CX25：负责人回来另发牌，同一个位置先锁原预订一行、核对负责人办过先离场
    const leaderReturn = input.leaderReturnBookingId !== null ? await lockLeaderReturn(tx, input.leaderReturnBookingId) : null;
    const joinVisitId = team ? await groupJoinTarget(tx, team) : input.joinVisitId;
    // 发牌前风控（8.1.15，docs/FRONTDESK_RISK_V8115.md 第 3 节）：开着、不是补录纸质单、有会员时才核对——
    // 页面预先看到的不算数，这里在同一个事务里再核对一遍。补录的客人早已按纸质单进过店，不再拦
    const riskOn = !backfill && memberIds.length > 0 && (await loadRiskRules(tx)).enabled;
    // ⓪ 预约（id 升序）：这几位会员今天待到店的预约先锁住，发牌成功后标「已到店」。预约的确认、到店、取消都先锁预约一行，
    //    所以排在手牌之前，方向一致
    const riskDate = riskOn ? await businessDate(tx, deps, at) : null;
    const bookings: LockedRiskBooking[] = riskDate ? await lockArrivableBookings(tx, memberIds, riskDate) : [];
    // ① 手牌（id 升序）
    const tags = await lockTagsByCode(tx, codes);
    for (const g of input.guests) assertTagIssuable(tags.get(g.tagCode)!, g.zone);
    const busy = await openVisitsOnTags(
      tx,
      [...tags.values()].map((t) => t.id),
    );
    if (busy.length) {
      const b = busy[0]!;
      const code = [...tags.values()].find((t) => t.id === b.tagId)!.code;
      throw conflict('TAG_OCCUPIED', `手牌 ${code} 已在店（来访 ${b.visitNo}），请换一张空闲手牌`, { code, visitNo: b.visitNo });
    }
    // 补录：实际时间那一刻手牌、会员不能已被别的来访占用（已离店的也算），否则时间重叠
    if (backfill)
      await assertFreeAt(
        tx,
        at,
        [...tags.values()].map((t) => t.id),
        memberIds,
        deps.config.timezone,
      );

    // 会员只读：确认存在、没有其他在店手牌（下面 ④ 再在会员一行的共享锁里核对一次）
    const names = new Map<number, string>();
    const statusSeen = new Map<number, string>();
    if (memberIds.length) {
      const found = await tx<{ id: number; name: string; status: string; mergedIntoNo: string | null }[]>`
        SELECT m.id, m.name, m.status, t.member_no AS merged_into_no FROM members m LEFT JOIN members t ON t.id = m.merged_into_id WHERE m.id IN ${tx(memberIds)}`;
      if (found.length !== memberIds.length) throw notFound('会员不存在，请重新查找');
      // 已合并的会员（v0.7.26）：档案停用、余额在合并进去的那位，请按那位接待
      const merged = found.find((m) => m.mergedIntoNo !== null);
      if (merged) throw unprocessable('MEMBER_MERGED', `会员「${merged.name}」已合并到 ${merged.mergedIntoNo}，请按那位会员接待`);
      for (const m of found) {
        names.set(Number(m.id), m.name);
        statusSeen.set(Number(m.id), m.status);
      }
      // 黑名单：命中的会员拒绝（下面 ④ 锁住会员一行以后再核对一次，与登记黑名单串行）
      if (riskOn) {
        const [hit] = await blacklistHits(tx, memberIds);
        if (hit) throw blacklistedError(hit);
      }
      const inStore = await tx<{ name: string; code: string }[]>`
        SELECT m.name, t.code FROM visits v JOIN members m ON m.id = v.member_id JOIN hand_tags t ON t.id = v.tag_id
        WHERE v.status = 'open' AND v.member_id IN ${tx(memberIds)}`;
      if (inStore.length) {
        throw conflict('MEMBER_IN_STORE', `会员「${inStore[0]!.name}」已持有在店手牌 ${inStore[0]!.code}，不能重复开牌`);
      }
    }

    // VIP 柜：后台打开「只许等级够的会员用」时，会员档级能用的柜子等级不低于柜子等级；不够时需当场授权（规则开启时）。
    // 1205-03 / 04 起默认关着：VIP 柜谁都能发（团队发牌也一样），不核对、不要授权
    const vipRules = await loadVipLockerRules(tx);
    const levels = vipRules.memberOnly ? await memberLockerGrades(tx, memberIds, await businessDate(tx, deps, at)) : new Map();
    const shortfalls = vipRules.memberOnly
      ? vipShortfalls(
          input.guests.map((g) => ({ tag: tags.get(g.tagCode)!, memberId: g.memberId, memberName: g.memberId ? (names.get(g.memberId) ?? null) : null })),
          levels,
        )
      : [];
    assertVipAllowed(shortfalls, levels, vipRules, input.vipGrantId);
    const overrideCodes = new Set(shortfalls.map((x) => x.code));

    // 客人类别（8.2.3）：要在后台的清单里；没选的记空（= 默认类别）
    const guestRules = await loadGuestRules(tx);
    const categories = input.guests.map((g) => checkinCategory(g.category, guestRules));
    // 票种：留存选定时的票价，结账时按在店时长计算门票；选免票的客人要当场授权（同一次接待一次授权）。
    // 店主 2026-12-04「免票和降档也放开」：8.3.50 起（TICKET_AUTH_ENABLED 关着）选免票不用授权，带来的授权编号也不核销
    const tickets = await Promise.all(input.guests.map((g) => resolveTicketType(tx, g.ticketTypeId)));
    // 1205-00：时段票（夜间票）只能在时段里开（接待这一刻就是入场的时刻；补录的按补录的时刻）
    for (const t of tickets) if (t) assertTicketWindow(t, { at, checkedInAt: at }, deps.config.timezone);
    const allFree = input.guests.flatMap((g, i) => {
      const t = tickets[i];
      return t && isFreeTicket(t) ? [{ tagCode: g.tagCode, ticketTypeId: t.id, name: t.name, free: true }] : [];
    });
    const freeGuests = TICKET_AUTH_ENABLED ? allFree : [];
    if (freeGuests.length && !input.ticketGrantId) throw ticketAuthRequired(freeGuests);

    // 未结离店：名下有没处理完的待办的会员，要值班经理及以上当场授权才发（没带授权的先在这里拒绝，不做无用功）
    const owing = riskOn ? await unsettledDebts(tx, memberIds) : [];
    const owingIds = [...new Set(owing.map((d) => d.memberId))].sort((a, b) => a - b);
    if (owingIds.length && !input.riskGrantId) {
      const first = owing[0]!;
      throw unprocessable(
        'CHECKIN_RISK_AUTH_REQUIRED',
        `会员「${names.get(first.memberId) ?? ''}」${first.viaName ? `（合并前的「${first.viaName}」）` : ''}上次（手牌 ${first.tagCode}，${first.visitNo}）未结离店，应收 ${formatYuan(first.amountCents)} 还没处理完。要发牌请值班经理、店总或店主当场授权`,
        {
          members: owingIds.map((id) => ({
            memberId: id,
            memberName: names.get(id) ?? '',
            debts: owing.filter((d) => d.memberId === id).map(({ incidentId, visitNo, tagCode, amountCents }) => ({ incidentId, visitNo, tagCode, amountCents })),
          })),
        },
      );
    }
    // 当日重复到店：只记下来（审计里留痕、页面提示），不拦
    const repeats: { memberId: number; nth: number }[] = [];
    if (riskOn) {
      for (const id of memberIds) {
        const today = await visitsToday(tx, id, riskDate!);
        if (today.count > 0) repeats.push({ memberId: id, nth: today.count + 1 });
      }
    }

    // ② 同行组 → ③ 来访
    let groupId: number | null = null;
    let target: { id: number; groupId: number | null } | null = null;
    if (joinVisitId) {
      const [peek] = await tx<{ groupId: number | null }[]>`SELECT group_id FROM visits WHERE id = ${joinVisitId}`;
      if (!peek) throw notFound('要同行的客人不存在，请刷新状态板');
      await lockGroups(tx, [peek.groupId]);
      const v = (await lockVisits(tx, [joinVisitId])).get(joinVisitId)!;
      assertOpen(v);
      if (v.groupId !== peek.groupId) throw conflict('VISIT_CHANGED', '同行组刚刚有变化，请刷新后重试');
      // 团队的同行组（8.3.38）：只能按那张预订续发（人数要对得上）；按预订续发的并进的就是这个团
      if (!team) await assertNotTeamGroup(tx, peek.groupId, '加人');
      target = { id: v.id, groupId: v.groupId };
      groupId = v.groupId;
      if (backfill) await assertAfterVisits(tx, at, [v.id], 'checkin', deps.config.timezone);
    }

    const date = await businessDate(tx, deps, at);
    if (!groupId && (input.guests.length > 1 || target || team)) {
      const groupNo = await nextDocNo(tx, 'visit_group', 'TX', date);
      const [g] = await tx<{ id: number }[]>`
        INSERT INTO visit_groups (group_no, business_date, created_by, created_at)
        VALUES (${groupNo}, ${date}, ${ctx.actor.id}, ${at}) RETURNING id`;
      groupId = g!.id;
      if (target) {
        await tx`UPDATE visits SET group_id = ${groupId} WHERE id = ${target.id}`;
        await tx`
          INSERT INTO visit_group_events (group_id, visit_id, action, operator_id, created_at)
          VALUES (${groupId}, ${target.id}, 'join', ${ctx.actor.id}, ${at})`;
      }
    }

    // ④ 会员一行（共享锁，id 升序；v0.7.26，测试会话 dcbf252 的 P2）：会员合并、停用 / 启用都是锁住会员一行以后才核对
    //   「有没有在店手牌」，这里锁住以后再核对没被合并、状态没变——两边串行，不会出现合并走了余额的原档案仍被接待到店
    //  （原来只读核对：合并在接待核对之后、写入来访之前提交，接待照样成功）
    if (memberIds.length) {
      const locked = await tx<{ id: number; status: string; mergedIntoId: number | null }[]>`
        SELECT id, status, merged_into_id FROM members WHERE id IN ${tx(memberIds)} ORDER BY id FOR SHARE`;
      for (const m of locked) {
        const name = names.get(Number(m.id)) ?? '';
        if (m.mergedIntoId !== null) {
          const [into] = await tx<{ memberNo: string }[]>`SELECT member_no FROM members WHERE id = ${m.mergedIntoId}`;
          throw unprocessable('MEMBER_MERGED', `会员「${name}」已合并到 ${into?.memberNo ?? ''}，请按那位会员接待`);
        }
        if (m.status !== statusSeen.get(Number(m.id))) {
          throw conflict('MEMBER_CHANGED', `会员「${name}」刚刚被${m.status === 'frozen' ? '停用' : '启用'}，请重新核对后再接待`);
        }
      }
      // 黑名单在会员一行锁住以后再核对一次：登记黑名单先对会员一行加排他锁，这里要么看得到它，要么它排在这次发牌之后
      if (riskOn) {
        const [hit] = await blacklistHits(tx, memberIds);
        if (hit) throw blacklistedError(hit);
      }
    }

    // 授权凭据最后加锁并核销（业务回滚时一起回滚）
    const override = await consumeVipShortfalls(tx, shortfalls, input.vipGrantId, ctx.actor, `checkin:${key}`);
    const ticketApproval = freeGuests.length
      ? await consumeTicketGrant(tx, {
          grantId: input.ticketGrantId!,
          actor: ctx.actor,
          needed: freeGuests.map(({ tagCode, ticketTypeId }) => ({ tagCode, ticketTypeId })),
          usedRef: `checkin:${key}`,
        })
      : null;
    // 未结离店的放行授权：必须覆盖这几位会员；授权人、时间、原因记在这几位的来访上
    const riskApproval = owingIds.length ? await consumeCheckinRiskGrant(tx, { grantId: input.riskGrantId!, actor: ctx.actor, memberIds: owingIds, usedRef: `checkin:${key}` }) : null;

    let firstId = 0;
    const created: number[] = [];
    /** 会员 → 这次发给他的来访与牌号（预约到店挂这张牌） */
    const visitOf = new Map<number, { visitId: number; tagCode: string }>();
    for (const [i, g] of input.guests.entries()) {
      const tag = tags.get(g.tagCode)!;
      const ticket = tickets[i]!;
      const billNo = await nextDocNo(tx, 'bill', 'ZD', date);
      const [bill] = await tx<{ id: number }[]>`
        INSERT INTO bills (bill_no, kind, business_date, opened_at) VALUES (${billNo}, 'visit', ${date}, ${at}) RETURNING id`;
      const visitNo = await nextDocNo(tx, 'visit', 'LF', date);
      // 这位是不是凭当场授权放行的（名下有没处理完的未结离店）
      const owed = !!riskApproval && g.memberId !== null && owingIds.includes(g.memberId);
      const [visit] = await tx<{ id: number }[]>`
        INSERT INTO visits (visit_no, bill_id, tag_id, zone, member_id, guest_label, group_id, business_date,
                            checked_in_at, checked_in_by, checkin_key, vip_override_by, ticket_type_id, ticket_price_12h, ticket_price_24h,
                            risk_approved_by, risk_approved_at, risk_reason, guest_category)
        VALUES (${visitNo}, ${bill!.id}, ${tag.id}, ${g.zone}, ${g.memberId}, ${g.guestLabel}, ${groupId}, ${date},
                ${at}, ${ctx.actor.id}, ${key}, ${override && overrideCodes.has(tag.code) ? override.approverId : null},
                ${ticket?.id ?? null}, ${ticket?.price12h ?? null}, ${ticket?.price24h ?? null},
                ${owed ? riskApproval!.approverId : null}, ${owed ? at : null}, ${owed ? riskApproval!.reason : null}, ${categories[i]!})
        RETURNING id`;
      checkinTagIds.push(Number(tag.id));
      // 发牌时写的预约技师（8.2.3）：记成这位客人的一条单人备注，全店刷手牌都看得到
      if (g.bookedTechnician) await recordBookedTechnician(tx, { visitId: visit!.id, note: g.bookedTechnician, opKey: derivedKey(key, `booked-tech:${i}`), staffId: ctx.actor.id, at });
      // 1 米以下儿童（店主 2026-12-17）：记在这位大人的来访上（只追加一行；同一个事务，发牌不成这里也不生效）
      if (g.boys || g.girls) {
        await tx`
          INSERT INTO visit_kids (visit_id, boys, girls, kind, op_key, business_date, created_by, created_at)
          VALUES (${visit!.id}, ${g.boys ?? 0}, ${g.girls ?? 0}, 'checkin', ${key}, ${date}, ${ctx.actor.id}, ${at})`;
      }
      if (!firstId) firstId = visit!.id;
      created.push(visit!.id);
      if (g.memberId !== null) visitOf.set(g.memberId, { visitId: visit!.id, tagCode: tag.code });
      // 免票：记一条改票种记录，留下授权人与原因
      if (ticket && ticketApproval && isFreeTicket(ticket)) {
        await tx`
          INSERT INTO visit_ticket_changes (visit_id, from_type_id, to_type_id, price_12h, price_24h, operator_id, created_at, approved_by, reason)
          VALUES (${visit!.id}, NULL, ${ticket.id}, ${ticket.price12h}, ${ticket.price24h}, ${ctx.actor.id}, ${at},
                  ${ticketApproval.approverId}, ${ticketApproval.reason})`;
      }
      if (groupId) {
        await tx`
          INSERT INTO visit_group_events (group_id, visit_id, action, operator_id, created_at)
          VALUES (${groupId}, ${visit!.id}, 'join', ${ctx.actor.id}, ${at})`;
      }
      if (backfill) await recordBackfill(tx, backfill, { kind: 'checkin', opKey: key, visitId: visit!.id, businessDate: date, actor: ctx.actor });
    }
    // 团队（8.3.38）：来访记上预订；新组记上预订、主手牌（这一批的第一位）、买单方式；预订改成接待中
    if (team) await linkGroupIssue(tx, team, { groupId: groupId!, visitIds: created, at, staffId: ctx.actor.id });
    if (leaderReturn) await linkLeaderReturn(tx, leaderReturn, { visitId: created[0]!, staffId: ctx.actor.id, at });
    // 实时位置（v0.7.17）：发手牌后客人在接待区（后台没选接待区、补录的不记）
    await locateCheckin(tx, created, { at, staffId: ctx.actor.id, backfill: !!backfill });
    // 预约带出并核销：开头锁住的预约标「已到店」、挂上这位会员刚发的牌（同一个事务，发牌不成这里也不生效）
    await arriveBookingsTx(tx, bookings, visitOf, { at, staffId: ctx.actor.id, ip: ctx.ip, businessDate: date });
    await saveKey(tx, key, 'checkin', requestHash, firstId, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_checkin',
      targetType: 'visit',
      targetId: firstId,
      detail: {
        tags: codes,
        members: memberIds,
        joinVisitId,
        groupId,
        ...(team ? { groupBooking: { id: team.id, bookingNo: team.bookingNo, teamName: team.teamName } } : {}),
        ...(leaderReturn ? { leaderReturn: { bookingId: leaderReturn.bookingId, bookingNo: leaderReturn.bookingNo, masterVisitId: leaderReturn.masterVisitId } } : {}),
        ...(override ? { vipOverride: { tags: [...overrideCodes], approverId: override.approverId, approverName: override.approverName, grantId: input.vipGrantId } } : {}),
        ...(ticketApproval
          ? {
              freeTickets: {
                tags: freeGuests.map((g) => g.tagCode),
                approverId: ticketApproval.approverId,
                approverName: ticketApproval.approverName,
                reason: ticketApproval.reason,
                grantId: input.ticketGrantId,
              },
            }
          : // 8.3.50：不用授权时选免票照样记下手牌，进日结异常与每日敏感操作汇总
            allFree.length
            ? { freeTickets: { tags: allFree.map((g) => g.tagCode) } }
            : {}),
        // 发牌前风控命中留痕：未结离店的放行授权、今天第几次到店、带出并标到店的预约
        ...(riskApproval || repeats.length || bookings.length
          ? {
              risk: {
                ...(riskApproval
                  ? {
                      unsettled: {
                        members: owingIds,
                        incidents: owing.map((d) => d.incidentId),
                        approverId: riskApproval.approverId,
                        approverName: riskApproval.approverName,
                        reason: riskApproval.reason,
                        grantId: input.riskGrantId,
                      },
                    }
                  : {}),
                ...(repeats.length ? { repeats } : {}),
                ...(bookings.length ? { bookings: bookings.filter((b) => visitOf.has(b.memberId)).map((b) => b.bookingNo) } : {}),
              },
            }
          : {}),
        ...backfillDetail(backfill),
        // 1 米以下儿童（店主 2026-12-17）：记在哪几张牌上、各几位
        ...(input.guests.some((g) => g.boys || g.girls) ? { kids: input.guests.filter((g) => g.boys || g.girls).map((g) => ({ tag: g.tagCode, boys: g.boys ?? 0, girls: g.girls ?? 0 })) } : {}),
      },
      ip: ctx.ip,
      businessDate: date,
    });
    checkinTagIds = await stageClothesSyncTx(
      tx,
      deps,
      checkinTagIds.map((tagId) => ({ tagId, mode: 'in' as const, source: 'checkin' as const, reason: '前台开牌解锁' })),
    );
    return firstId;
  };
  let run: { refId: number; replayed: boolean };
  try {
    run = await runIdempotent(deps, { key, opType: 'checkin', requestHash }, body);
  } catch (error) {
    // 黑名单拦下的发牌整笔回滚了，留痕另记一条（事务外；记不上不影响拒绝本身）
    if (error instanceof AppError && error.code === 'GUEST_BLACKLISTED') {
      await writeAudit(deps.sql, {
        staffId: ctx.actor.id,
        action: 'checkin_blocked',
        targetType: 'member',
        targetId: Number(error.details?.memberId ?? 0) || undefined,
        detail: { ...error.details, tags: codes, key },
        ip: ctx.ip,
      }).catch(() => {});
    }
    throw error;
  }
  if (!run.replayed && checkinTagIds.length) dispatchClothesSync(deps, checkinTagIds);
  return loadCheckin(deps.sql, key, run.replayed);
}

// ───────────────────────── 换牌 ─────────────────────────

export const SwapInput = z
  .object({
    clientKey,
    toTagCode: tagCode,
    reason: z.string().trim().min(2, '请填写换牌原因（至少 2 个字）').max(100, '原因最多 100 字'),
    /** 换下的手牌是否同时锁定（丢失、损坏时应锁定，避免再次发出） */
    lockOld: z.boolean().default(false),
    /** 丢牌赔偿（分）：挂到客人账单；与当前规则的金额不一致时拒绝，避免改价后挂错。不收时为 null */
    lostFee: z.number().int().positive('赔偿金额不正确').nullable().default(null),
    /** 8.2.27：客人把手牌弄丢了（换牌时登记挂失；收丢牌赔偿的也算），原手牌进挂失清单 */
    lost: z.boolean().default(false),
    /** 当场授权编号：换到等级不够的 VIP 柜时，由值班经理 / 店总签发 */
    vipGrantId: z.uuid('授权编号格式不正确').nullable().default(null),
  })
  .refine((v) => v.lostFee === null || v.lockOld, { message: '丢失的手牌需要同时锁定，避免再次发出', path: ['lockOld'] })
  .refine((v) => !v.lost || v.lockOld, { message: '丢失的手牌需要同时锁定，避免再次发出', path: ['lockOld'] });
export type SwapInputData = z.input<typeof SwapInput>;

export async function swapTag(deps: Deps, visitId: number, raw: SwapInputData, ctx: OpContext) {
  const input = parse(SwapInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ visitId, ...hashedPayload(payload, ['lostFee', 'vipGrantId', 'lost']) });
  let swapSyncTagIds: number[] = [];
  const swapRun = await runIdempotent(deps, { key, opType: 'tag_swap', requestHash }, async (tx) => {
    swapSyncTagIds = [];
    const at = ctx.at ?? new Date();
    const rules = await loadFrontdeskRules(tx);
    const [peek] = await tx<{ tagId: number; code: string }[]>`
      SELECT v.tag_id, t.code FROM visits v JOIN hand_tags t ON t.id = v.tag_id WHERE v.id = ${visitId}`;
    if (!peek) throw notFound('来访记录不存在');
    if (peek.code === input.toTagCode) throw badRequest('新手牌与原手牌相同');
    // ① 手牌（新旧两张，id 升序）→ ③ 来访 → 账单（收丢牌赔偿时）→ 授权凭据
    const tags = await lockTagsByCode(tx, [peek.code, input.toTagCode]);
    const visit = (await lockVisits(tx, [visitId])).get(visitId)!;
    assertOpen(visit);
    if (visit.tagId !== peek.tagId) throw conflict('VISIT_CHANGED', '这位客人刚刚已换过牌，请刷新后再操作');
    // 团队成员已离场（8.3.39；1205-11 起手牌已收回、挂在占位牌上）：人已经走了，不再换牌
    const [left] = await tx<{ teamLeftAt: Date | null }[]>`SELECT team_left_at FROM visits WHERE id = ${visit.id}`;
    if (left?.teamLeftAt) throw conflict('TEAM_LEFT', `手牌 ${peek.code} 的客人已经先离场（团员离场或代付离场），不能再换牌；等最后一起结账`);
    // 补录接待的客人：手牌之后又发给了别人时，换牌也不能绕过，要先按纸质单补录结账时间
    await assertNotReused(tx, at, [visit.id], deps.config.timezone);
    const from = tags.get(peek.code)!;
    const to = tags.get(input.toTagCode)!;
    assertTagIssuable(to, visit.zone);
    const busy = await openVisitsOnTags(tx, [to.id]);
    if (busy.length) throw conflict('TAG_OCCUPIED', `手牌 ${to.code} 已在店（来访 ${busy[0]!.visitNo}），请换一张空闲手牌`);

    // VIP 柜：按这位客人的会员档级核对（后台打开「只许等级够的会员用」时才核对，1205-03）
    let shortfalls: ReturnType<typeof vipShortfalls> = [];
    if (to.kind === 'vip' && (await loadVipLockerRules(tx)).memberOnly) {
      const levels = await memberLockerGrades(tx, visit.memberId ? [visit.memberId] : [], await businessDate(tx, deps, at));
      const [m] = visit.memberId ? await tx<{ name: string }[]>`SELECT name FROM members WHERE id = ${visit.memberId}` : [];
      shortfalls = vipShortfalls([{ tag: to, memberId: visit.memberId, memberName: m?.name ?? null }], levels);
      assertVipAllowed(shortfalls, levels, await loadVipLockerRules(tx), input.vipGrantId);
    }
    if (input.lostFee !== null) {
      // 8.3.27 结账锁单：丢牌赔偿要挂账，锁着的先解锁（不收赔偿的换牌不改账，照常）
      assertBillUnlocked(visit, peek.code);
      if (rules.lostTagFeeCents <= 0) throw unprocessable('LOST_FEE_DISABLED', '当前规则不收丢牌赔偿，请取消「收取丢牌赔偿」后重试');
      if (input.lostFee !== rules.lostTagFeeCents) {
        throw conflict('PRICE_CHANGED', `丢牌赔偿刚刚调整为 ${formatYuan(rules.lostTagFeeCents)}，请核对后重新确认`, { fee: rules.lostTagFeeCents });
      }
    }
    const date = await businessDate(tx, deps, at);

    await tx`UPDATE visits SET tag_id = ${to.id} WHERE id = ${visit.id}`;
    if (input.lostFee !== null) {
      // 丢牌赔偿作为挂账明细（来源「其他」），与本次换牌共用操作编号
      const name = `手牌丢失赔偿（${from.code}）`;
      await tx`SELECT id FROM bills WHERE id = ${visit.billId} FOR UPDATE`;
      await tx`
        INSERT INTO bill_lines (bill_id, source, item_id, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at)
        VALUES (${visit.billId}, 'other', NULL, ${name}, ${input.lostFee}, 1, ${input.lostFee}, ${key}, ${date}, ${ctx.actor.id}, ${at})`;
      await tx`UPDATE bills SET amount_cents = amount_cents + ${input.lostFee}, line_count = line_count + 1 WHERE id = ${visit.billId}`;
    }
    const override = await consumeVipShortfalls(tx, shortfalls, input.vipGrantId, ctx.actor, `tag_swap:${key}`);
    const [change] = await tx<{ id: number }[]>`
      INSERT INTO visit_tag_changes (visit_id, from_tag_id, to_tag_id, reason, old_tag_locked, operator_id, created_at, vip_override_by)
      VALUES (${visit.id}, ${from.id}, ${to.id}, ${input.reason}, ${input.lockOld}, ${ctx.actor.id}, ${at}, ${override?.approverId ?? null})
      RETURNING id`;
    // 8.2.27：收了丢牌赔偿或登记丢了的，原手牌进挂失清单（记下这位客人）
    const lost = input.lost || input.lostFee !== null;
    if (input.lockOld) {
      await tx`
        UPDATE hand_tags SET locked = true, lock_reason = ${input.reason}, locked_by = ${ctx.actor.id}, locked_at = ${at}, updated_at = now(),
                             lock_kind = ${lost ? 'lost' : null}, lock_visit_id = ${lost ? visit.id : null}
        WHERE id = ${from.id}`;
    }
    await saveKey(tx, key, 'tag_swap', requestHash, change!.id, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_swap',
      targetType: 'visit',
      targetId: visit.id,
      detail: {
        visitNo: visit.visitNo,
        from: from.code,
        to: to.code,
        reason: input.reason,
        lockOld: input.lockOld,
        ...(input.lostFee !== null ? { lostFee: input.lostFee } : {}),
        ...(override ? { vipOverride: { approverId: override.approverId, approverName: override.approverName, grantId: input.vipGrantId } } : {}),
      },
      ip: ctx.ip,
      businessDate: date,
    });
    swapSyncTagIds = await stageClothesSyncTx(tx, deps, [
      { tagId: Number(from.id), mode: 'free', source: 'swap_out', reason: '前台换牌关锁旧柜' },
      { tagId: Number(to.id), mode: 'in', source: 'swap_in', reason: '前台换牌解锁新柜' },
    ]);
    return change!.id;
  });
  if (!swapRun.replayed && swapSyncTagIds.length) dispatchClothesSync(deps, swapSyncTagIds);
  return getVisit(deps.sql, visitId, deps.config.timezone);
}

// ───────────────────────── 同行组 ─────────────────────────

export const GroupInput = z.discriminatedUnion('action', [z.object({ action: z.literal('join'), targetVisitId: z.number().int().positive() }), z.object({ action: z.literal('leave') })]);
export type GroupInputData = z.input<typeof GroupInput>;

export async function changeGroup(deps: Deps, visitId: number, raw: GroupInputData, ctx: OpContext) {
  const input = parse(GroupInput, raw);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const at = ctx.at ?? new Date();
    const ids = input.action === 'join' ? [visitId, input.targetVisitId] : [visitId];
    if (input.action === 'join' && input.targetVisitId === visitId) throw badRequest('不能和自己同行');
    const peek = await tx<{ id: number; groupId: number | null }[]>`SELECT id, group_id FROM visits WHERE id IN ${tx(ids)}`;
    if (peek.length !== ids.length) throw notFound('来访记录不存在，请刷新状态板');
    // ② 同行组 → ③ 来访；加锁后核对组没有被其他终端改过
    await lockGroups(
      tx,
      peek.map((p) => p.groupId),
    );
    const visits = await lockVisits(tx, ids);
    for (const p of peek) {
      if (visits.get(p.id)!.groupId !== p.groupId) throw conflict('VISIT_CHANGED', '同行组刚刚有变化，请刷新后重试');
    }
    const me = visits.get(visitId)!;
    assertOpen(me);
    // 团队的同行组（8.3.38 I09）：不在这里拆合（人数、主手牌、买单方式跟着预订）；只给一位结账时在收银台单选他的牌
    for (const p of peek) await assertNotTeamGroup(tx, p.groupId, input.action === 'leave' ? '退出' : '并组');
    const date = await businessDate(tx, deps, at);

    const leave = async (v: { id: number; groupId: number | null }) => {
      if (!v.groupId) return;
      await tx`UPDATE visits SET group_id = NULL WHERE id = ${v.id}`;
      await tx`
        INSERT INTO visit_group_events (group_id, visit_id, action, operator_id, created_at)
        VALUES (${v.groupId}, ${v.id}, 'leave', ${ctx.actor.id}, ${at})`;
      // 两人同行拆开后只剩一人、且没有已离店的同行时，整组解散，避免留下「一个人的同行组」
      const rest = await tx<{ id: number; status: string }[]>`SELECT id, status FROM visits WHERE group_id = ${v.groupId}`;
      if (rest.length === 1 && rest[0]!.status === 'open') {
        await tx`UPDATE visits SET group_id = NULL WHERE id = ${rest[0]!.id}`;
        await tx`
          INSERT INTO visit_group_events (group_id, visit_id, action, operator_id, created_at)
          VALUES (${v.groupId}, ${rest[0]!.id}, 'leave', ${ctx.actor.id}, ${at})`;
      }
      await closeGroupIfEmpty(tx, v.groupId, at);
    };

    if (input.action === 'leave') {
      if (!me.groupId) throw unprocessable('NOT_IN_GROUP', '这位客人没有同行组');
      await leave(me);
    } else {
      const target = visits.get(input.targetVisitId)!;
      assertOpen(target);
      if (me.groupId && me.groupId === target.groupId) return; // 已在同一组，重复点击不重复记录
      if (me.groupId) await leave(me);
      let groupId = target.groupId;
      if (!groupId) {
        const groupNo = await nextDocNo(tx, 'visit_group', 'TX', date);
        const [g] = await tx<{ id: number }[]>`
          INSERT INTO visit_groups (group_no, business_date, created_by, created_at)
          VALUES (${groupNo}, ${date}, ${ctx.actor.id}, ${at}) RETURNING id`;
        groupId = g!.id;
        await tx`UPDATE visits SET group_id = ${groupId} WHERE id = ${target.id}`;
        await tx`
          INSERT INTO visit_group_events (group_id, visit_id, action, operator_id, created_at)
          VALUES (${groupId}, ${target.id}, 'join', ${ctx.actor.id}, ${at})`;
      }
      await tx`UPDATE visits SET group_id = ${groupId} WHERE id = ${me.id}`;
      await tx`
        INSERT INTO visit_group_events (group_id, visit_id, action, operator_id, created_at)
        VALUES (${groupId}, ${me.id}, 'join', ${ctx.actor.id}, ${at})`;
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_group',
      targetType: 'visit',
      targetId: visitId,
      detail: input,
      ip: ctx.ip,
      businessDate: date,
    });
  });
  return getVisit(deps.sql, visitId, deps.config.timezone);
}

// ───────────────────────── 撤销误开的牌 ─────────────────────────

export const CancelInput = z.object({
  reason: z.string().trim().min(2, '请填写撤销原因（至少 2 个字）').max(200, '原因最多 200 字'),
});

export async function cancelVisit(deps: Deps, visitId: number, raw: unknown, ctx: OpContext) {
  const input = parse(CancelInput, raw);
  let cancelledTagIds: number[] = [];
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const at = ctx.at ?? new Date();
    // ② 同行组 → ③ 来访 → 账单（撤销后可能要关闭同行组，所以先锁组）
    const [peek] = await tx<{ groupId: number | null }[]>`SELECT group_id FROM visits WHERE id = ${visitId}`;
    if (!peek) throw notFound('来访记录不存在');
    await lockGroups(tx, [peek.groupId]);
    const visit = (await lockVisits(tx, [visitId])).get(visitId)!;
    assertOpen(visit);
    if (visit.groupId !== peek.groupId) throw conflict('VISIT_CHANGED', '同行组刚刚有变化，请刷新后重试');
    // 先离场的（团员离场、代付离场）：门票已计到离场那一刻、账等最后一起结，撤销会把这笔门票抹掉（Codex 安全审查 5ca0996：
    // 门票结账时才计价，账单上没有明细，原来只拦明细与押金拦不住）。同换牌那一条
    const [left] = await tx<{ teamLeftAt: Date | null }[]>`SELECT team_left_at FROM visits WHERE id = ${visit.id}`;
    if (left?.teamLeftAt) throw conflict('TEAM_LEFT', '这位客人已经先离场（团员离场或代付离场），账等最后一起结，不能撤销这张手牌');
    // 反过来，别人先离场、账等这一张一起结的（v8.5.47 独立验收 P1）：撤销这一张，那几位的账就没人结了——代付离场的被代付手牌
    // 代付不能撤、不能改（pay-by.ts），团员离场挂主的要跟主手牌一起结（team-leave.ts）。这两处写先离场都锁着这一张来访
    // （代付离场锁付钱的那张、团员离场锁全团在店的），这里锁住以后读到的就是准的
    const owed = await tx<{ kind: 'pay_by' | 'team'; tagCode: string }[]>`
      SELECT 'pay_by' AS kind, h.code AS tag_code FROM visits f JOIN hand_tags h ON h.id = f.tag_id
      WHERE f.pay_by_visit_id = ${visit.id} AND f.status = 'open' AND f.team_left_at IS NOT NULL
      UNION ALL
      SELECT 'team', h.code FROM visit_groups g JOIN visits m ON m.group_id = g.id JOIN hand_tags h ON h.id = m.tag_id
      WHERE g.master_visit_id = ${visit.id} AND g.group_booking_id IS NOT NULL AND m.id <> ${visit.id} AND m.status = 'open' AND m.team_left_at IS NOT NULL
      ORDER BY 1, 2`;
    const payees = owed.filter((o) => o.kind === 'pay_by').map((o) => o.tagCode);
    if (payees.length) {
      throw conflict('PAY_BY_LEFT', `${payees.join('、')} 已经代付离场，账要和这张手牌一起结，不能撤销这张手牌；开错了的请结账时一起结清`, { tagCodes: payees });
    }
    const members = owed.map((o) => o.tagCode);
    if (members.length) {
      throw conflict('TEAM_LEFT', `团里 ${members.join('、')} 已经先离场，挂主的账要跟主手牌一起结，不能撤销主手牌；要撤销先在团队接待把主手牌换给团里还在店的人`, {
        tagCodes: members,
      });
    }
    // 客房（S7）：还住着客房的不能释放手牌，先在客房页退房或撤销入住
    const [room] = await tx<{ roomNo: string }[]>`
      SELECT r.room_no FROM room_stays s JOIN rooms r ON r.id = s.room_id WHERE s.visit_id = ${visit.id} AND s.status = 'open' LIMIT 1`;
    if (room) throw conflict('ROOM_OPEN', `这位客人还住着客房 ${room.roomNo}，请先在客房页退房或撤销入住`);
    const [bill] = await tx<{ lineCount: number; amountCents: number }[]>`
      SELECT line_count, amount_cents FROM bills WHERE id = ${visit.billId} FOR UPDATE`;
    if (bill!.lineCount > 0) {
      throw conflict('BILL_UNSETTLED', `手牌账单上还有 ${bill!.lineCount} 项未结消费（${formatYuan(bill!.amountCents)}），不能直接释放手牌；请先结账，或作废登记错的明细`, {
        lineCount: bill!.lineCount,
        amountCents: bill!.amountCents,
      });
    }
    // 手牌押金（8.2.1）：还押着的先退（退押金要记班次，撤销不碰钱）
    const [held] = await tx<{ n: number; amount: number }[]>`
      SELECT count(*)::int AS n, coalesce(sum(amount), 0)::bigint AS amount FROM tag_deposits WHERE visit_id = ${visit.id} AND status = 'held'`;
    if (held!.n > 0) throw conflict('DEPOSIT_HELD', `这张手牌还押着 ${held!.n} 笔押金（${formatYuan(Number(held!.amount))}），请先退押金再撤销`);
    // 团购券收款前登记（8.3.34）：登记着的先在收银台撤掉（写原因），不然撤销以后那张券一直被这次来访占着、别处登记不了
    // （登记、撤掉都先锁来访，这里已经锁着，读到的就是准的）
    const [gb] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM visit_group_buys WHERE visit_id = ${visit.id} AND status = 'active'`;
    if (gb!.n > 0) throw conflict('GROUP_BUY_HELD', `这位客人还登记着 ${gb!.n} 张团购券，请先在收银台撤掉再撤销`);
    // 防并发 BK4：客人正在付、或收了没入账的钱要先了结，不然撤了以后这笔钱没有单子可以接
    await assertNoOpenPay(tx, { visitIds: [visit.id], tableSessionIds: [] }, '撤销手牌');
    assertCanFix(ctx.actor, visit.checkedInBy, visit.checkedInAt, await loadFrontdeskRules(tx), at, '这张手牌');
    await tx`UPDATE bills SET status = 'cancelled', closed_at = ${at} WHERE id = ${visit.billId}`;
    await tx`
      UPDATE visits SET status = 'cancelled', closed_at = ${at}, closed_by = ${ctx.actor.id}, close_reason = ${input.reason}
      WHERE id = ${visit.id}`;
    await closeGroupIfEmpty(tx, visit.groupId, at);
    // 派对房等的使用单（v0.7.19）：撤销来访时一起结束
    const usages = await closeUsagesOfVisits(tx, [visit.id], 'visit_cancel', { at, staffId: ctx.actor.id });
    // 实时位置（v0.7.17）：撤销来访，当前位置清掉
    await locateGone(tx, [visit.id], 'visit_cancel', null, { at, staffId: ctx.actor.id });
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_cancel',
      targetType: 'visit',
      targetId: visit.id,
      detail: { visitNo: visit.visitNo, reason: input.reason, ...(usages.length ? { usages } : {}) },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
    cancelledTagIds = await stageClothesSyncTx(tx, deps, [{ tagId: Number(visit.tagId), mode: 'free', source: 'cancel', reason: '撤销来访关锁' }]);
  });
  if (cancelledTagIds.length) dispatchClothesSync(deps, cancelledTagIds);
  return getVisit(deps.sql, visitId, deps.config.timezone);
}

// ───────────────────────── 读取 ─────────────────────────

/**
 * 手牌板上会员的档阶与手上能用的券（8.1.15，只读）：在店会员一次查完，发卡台认身份、收银台提醒有券 / 有签赠没用。
 * 档阶与 VIP 柜核对用同一个来源（memberGradeBadges）；券只数此刻能用的（没用过、没作废、在有效期里）。
 */
export async function withMemberMarks(db: Db, board: FrontdeskBoard, date: string): Promise<FrontdeskBoard> {
  const memberIds = [...new Set(board.tags.flatMap((t) => (t.visit?.memberId ? [t.visit.memberId] : [])))];
  if (memberIds.length === 0) return board;
  const grades = await memberLockerGrades(db, memberIds, date);
  const counts = await db<{ memberId: number; coupons: number; gifts: number }[]>`
    SELECT c.member_id, count(*)::int AS coupons, (count(*) FILTER (WHERE t.gift))::int AS gifts
    FROM coupons c JOIN coupon_templates t ON t.id = c.template_id
    WHERE c.member_id IN ${db(memberIds)} AND c.status = 'available' AND c.valid_from <= ${date} AND c.valid_to >= ${date}
    GROUP BY c.member_id`;
  const byMember = new Map(counts.map((r) => [Number(r.memberId), r]));
  return {
    ...board,
    tags: board.tags.map((t) => {
      const v = t.visit;
      if (!v?.memberId) return t;
      const g = grades.get(v.memberId);
      const c = byMember.get(v.memberId);
      return { ...t, visit: { ...v, memberGradeLabel: g && g.grade > 0 ? g.label : null, coupons: c?.coupons ?? 0, gifts: c?.gifts ?? 0 } };
    }),
  };
}

/** config：看这家店现在接没接柜锁桥（只数人数、不看柜锁的调用方不用给，锁故障一律当不知道） */
export async function getBoard(db: Db, config?: AppConfig): Promise<FrontdeskBoard> {
  const guestRules = await loadGuestRules(db);
  const rows = await db<
    (Omit<FrontdeskBoard['tags'][number], 'visit'> & {
      visitId: number | null;
      visitNo: string | null;
      billId: number | null;
      checkedInAt: string | null;
      memberId: number | null;
      memberName: string | null;
      memberPhoneTail: string | null;
      guestLabel: string | null;
      groupId: number | null;
      groupNo: string | null;
      groupOpenCount: number;
      amountCents: number | null;
      lineCount: number | null;
      awaySince: string | null;
      awayLockUntil: Date | null;
      awayLocked: boolean | null;
      openTodos: number | null;
      overtimeDismissedHours: number | null;
      prepaidCents: number | null;
      debtAckCents: number | null;
      remarkTags: string[] | null;
      guestCategory: string | null;
      lastReleasedAt: Date | null;
      lockerRunStatus: string | null;
      lockerSource: string | null;
      kidBoys: number | null;
      kidGirls: number | null;
    })[]
  >`
    SELECT t.id, t.code, t.zone, t.kind, t.vip_level, t.locked, t.lock_reason, t.active, t.is_synthetic, t.service_status, t.service_note,
           t.cabinet_tier,
           -- 空闲的牌最后一次空出来（8.3.36 I10）：这张牌上来访离场的最晚时刻、从这张牌换走的最晚时刻（索引 visits_tag_closed_idx）
           CASE WHEN v.id IS NULL THEN greatest(
             (SELECT pv.closed_at FROM visits pv WHERE pv.tag_id = t.id AND pv.closed_at IS NOT NULL ORDER BY pv.closed_at DESC LIMIT 1),
             (SELECT max(tc.created_at) FROM visit_tag_changes tc WHERE tc.from_tag_id = t.id)) END AS last_released_at,
           v.id AS visit_id, v.visit_no, v.bill_id, v.checked_in_at, v.member_id, m.name AS member_name, right(m.phone, 4) AS member_phone_tail,
           v.guest_label,
           v.group_id, g.group_no,
           CASE WHEN v.group_id IS NULL THEN 0 ELSE count(v.id) OVER (PARTITION BY v.group_id) END AS group_open_count,
           b.amount_cents, b.line_count, v.away_since,
           -- 在用的外出锁每次来访最多一条（visit_tag_locks_active_uq）。不限时的没有到期时刻，仍然锁着。
           l.lock_until AS away_lock_until, l.visit_id IS NOT NULL AS away_locked,
           -- 这次来访上没处理完的异常待办（上报、未结离店；8.1.17 起还有超时提醒）几条（8.1.15）
           CASE WHEN v.id IS NULL THEN 0 ELSE
             (SELECT count(*)::int FROM visit_incidents i WHERE i.visit_id = v.id AND ${openTodoWhere(db)}) END AS open_todos,
           -- 收银台改版 CX37：值班经理取消过的超时提醒到第几小时（这一张浴票不再标红）
           CASE WHEN v.id IS NOT NULL THEN (SELECT max(o.hours)::int FROM visit_overtime_dismissals o WHERE o.visit_id = v.id) END AS overtime_dismissed_hours,
           -- 客人待处理（店主 2026-12-27）：押着的押金、预付合计，最近一次处理「挂账多」时的挂账
           CASE WHEN v.id IS NULL THEN NULL ELSE ${prepaidSql(db)} END AS prepaid_cents,
           CASE WHEN v.id IS NULL THEN NULL ELSE ${debtAckSql(db)} END AS debt_ack_cents,
           -- 前台备注的标签（8.1.44）：收银台清单上标「客诉」等
           CASE WHEN v.id IS NULL THEN NULL ELSE ${remarkTagsSql(db)} END AS remark_tags,
           v.guest_category,
           -- 1 米以下儿童（店主 2026-12-17）：记在这张牌上的男童、女童现在几位（visit_kids 的增减相加，索引 visit_kids_visit_id_idx）
           kids.boys AS kid_boys, kids.girls AS kid_girls,
           -- 泰格衣柜锁实时硬件状态（店主 2026-12-31）：发卡台自动分牌好柜先用、锁异常（lock_fault）的跳过。
           -- 没接桥、15 分钟没再报的不透出：不然网关掉线、桥拆掉以后整店一直「离线」，一张都分不出
           ${liveRunStatusSql(db, !!config && lockerSyncLive(config))} AS locker_run_status,
           -- 上一位用过、还没打扫（只读）：自动分牌排在打扫过的后面，发卡台取到时提示一句
           s.desired_source AS locker_source
    FROM hand_tags t
    LEFT JOIN locker_sync_states s ON s.tag_id = t.id AND s.store_id = t.store_id
    LEFT JOIN visits v ON v.tag_id = t.id AND v.status = 'open'
    LEFT JOIN visit_tag_locks l ON l.visit_id = v.id AND l.released_at IS NULL
    LEFT JOIN LATERAL (
      SELECT sum(k.boys)::int AS boys, sum(k.girls)::int AS girls FROM visit_kids k WHERE v.id IS NOT NULL AND k.visit_id = v.id
    ) kids ON true
    LEFT JOIN members m ON m.id = v.member_id
    LEFT JOIN visit_groups g ON g.id = v.group_id
    LEFT JOIN bills b ON b.id = v.bill_id
    WHERE t.store_id = ${currentStoreId()} AND (t.active OR v.id IS NOT NULL)
    ORDER BY ${tagOrder(db)}`;
  const incidents = await openIncidents(db);
  const tags = rows.map((r) => ({
    id: r.id,
    code: r.code,
    zone: r.zone,
    kind: r.kind,
    vipLevel: r.vipLevel,
    locked: r.locked,
    lockReason: r.lockReason,
    active: r.active,
    isSynthetic: r.isSynthetic,
    serviceStatus: r.serviceStatus,
    serviceNote: r.serviceNote,
    cabinetTier: r.cabinetTier,
    lastReleasedAt: r.lastReleasedAt ? new Date(r.lastReleasedAt).toISOString() : null,
    lockerFault: r.lockerRunStatus === 'comm_fault' || r.lockerRunStatus === 'lock_fault' ? (r.lockerRunStatus as 'comm_fault' | 'lock_fault') : null,
    needsCleaning: isLockerNeedsCleaning({ inStore: r.visitId !== null, desiredSource: r.lockerSource }),
    visit: r.visitId
      ? {
          id: r.visitId,
          visitNo: r.visitNo!,
          billId: r.billId!,
          checkedInAt: r.checkedInAt!,
          memberId: r.memberId,
          memberName: r.memberName,
          memberPhoneTail: r.memberPhoneTail,
          guestLabel: r.guestLabel ?? '',
          groupId: r.groupId,
          groupNo: r.groupNo,
          groupOpenCount: r.groupOpenCount,
          amountCents: r.amountCents ?? 0,
          lineCount: r.lineCount ?? 0,
          // 档阶与手上的券由 withMemberMarks 按当天补上（8.1.15）；这里先给空的
          memberGradeLabel: null,
          coupons: 0,
          gifts: 0,
          awaySince: r.awaySince,
          awayLockUntil: r.awayLockUntil ? new Date(r.awayLockUntil).toISOString() : null,
          awayLocked: !!r.awayLocked,
          openTodos: r.openTodos ?? 0,
          overtimeDismissedHours: r.overtimeDismissedHours ?? 0,
          prepaidCents: Number(r.prepaidCents ?? 0),
          debtAckCents: r.debtAckCents === null ? null : Number(r.debtAckCents),
          pendingIncidents: incidents.inStore.get(Number(r.visitId)) ?? [],
          remarkTags: r.remarkTags ?? [],
          // 客人类别（8.2.3）：空的（升级前的来访）按默认类别
          guestCategory: categoryOf(r.guestCategory ?? '', guestRules),
          kids: { boys: r.kidBoys ?? 0, girls: r.kidGirls ?? 0 },
        }
      : null,
  }));
  const inStore = tags.filter((t) => t.visit);
  const inStoreByZone: Record<TagZone, number> = { male: 0, female: 0, child: 0 };
  for (const t of inStore) inStoreByZone[t.zone] += 1;
  const [now] = await db<{ now: string }[]>`SELECT now() AS now`;
  return {
    tags,
    stats: {
      inStore: inStore.length,
      inStoreByZone,
      free: tags.filter((t) => !t.visit && !t.locked && t.active && t.serviceStatus === 'normal').length,
      locked: tags.filter((t) => t.locked).length,
      toRecover: await tagsToRecoverCount(db),
      outOfService: tags.filter((t) => !t.visit && !t.locked && t.serviceStatus !== 'normal').length,
      unsettledCents: inStore.reduce((s, t) => s + t.visit!.amountCents, 0),
      groups: new Set(inStore.map((t) => t.visit!.groupId).filter(Boolean)).size,
      kids: {
        boys: inStore.reduce((s, t) => s + t.visit!.kids.boys, 0),
        girls: inStore.reduce((s, t) => s + t.visit!.kids.girls, 0),
      },
    },
    rules: await (async () => {
      const vip = await loadVipLockerRules(db);
      return { ...(await loadFrontdeskRules(db)), vipOverrideEnabled: vip.overrideEnabled, vipMemberOnly: vip.memberOnly };
    })(),
    risk: { enabled: (await loadRiskRules(db)).enabled, openTodos: await openTodoCount(db) },
    pendingLeft: incidents.left,
    serverTime: now!.now,
  };
}

export interface GetVisitOptions {
  /** 是否查操作记录（批量取中栏连续账单 includeHistory=0 时跳过 9 组仅拼历史的查询，显著加速大团读取） */
  includeHistory?: boolean;
  nowIso?: string;
  today?: string;
  guestRules?: Awaited<ReturnType<typeof loadGuestRules>>;
  groupCache?: Map<number, VisitDetail['group']>;
}

/** 来访详情。timezone 是门店时区（算门店当前营业日：在店客人的门票按它推算会员的浴票延迟，与结账核对一致） */
export async function getVisit(db: Db, id: number, timezone: string, opts: GetVisitOptions = {}): Promise<VisitDetail> {
  const includeHistory = opts.includeHistory !== false;
  const [v] = await db<
    {
      id: number;
      visitNo: string;
      status: VisitDetail['status'];
      zone: TagZone;
      guestLabel: string;
      businessDate: string;
      checkedInAt: string;
      checkedInById: number;
      checkedInByName: string;
      closedAt: string | null;
      closeReason: string | null;
      closedByName: string | null;
      memberId: number | null;
      groupId: number | null;
      billId: number;
      billNo: string;
      billStatus: VisitDetail['status'];
      amountCents: number;
      lineCount: number;
      tagId: number;
      tagCode: string;
      tagZone: TagZone;
      tagKind: VisitDetail['tag']['kind'];
      tagVipLevel: number | null;
      tagLocked: boolean;
      tagLockReason: string | null;
      tagActive: boolean;
      tagSynthetic: boolean;
      tagServiceStatus: HandTag['serviceStatus'];
      tagServiceNote: string | null;
      vipOverrideByName: string | null;
      backfill: BackfillMark | null;
      awaySince: string | null;
      riskApprovedByName: string | null;
      riskApprovedAt: string | null;
      riskReason: string | null;
      guestCategory: string;
      billLockedAt: string | null;
      billLockedByName: string | null;
      billLockReason: string | null;
      teamLeftAt: string | null;
    }[]
  >`
    SELECT v.id, v.visit_no, v.status, v.zone, v.guest_label, v.guest_category, v.business_date, v.checked_in_at, ${backfillMarkSql(db, 'v.checkin_key')} AS backfill,
           v.checked_in_by AS checked_in_by_id, s.display_name AS checked_in_by_name, v.closed_at, v.close_reason,
           cs.display_name AS closed_by_name, v.member_id, v.group_id,
           b.id AS bill_id, b.bill_no, b.status AS bill_status, b.amount_cents, b.line_count,
           t.id AS tag_id, t.code AS tag_code, t.zone AS tag_zone, t.kind AS tag_kind, t.vip_level AS tag_vip_level,
           t.locked AS tag_locked, t.lock_reason AS tag_lock_reason, t.active AS tag_active, t.is_synthetic AS tag_synthetic,
           t.service_status AS tag_service_status, t.service_note AS tag_service_note,
           os.display_name AS vip_override_by_name,
           v.away_since, rk.display_name AS risk_approved_by_name, v.risk_approved_at, v.risk_reason,
           v.bill_locked_at, bl.display_name AS bill_locked_by_name, v.bill_lock_reason, v.team_left_at
    FROM visits v JOIN bills b ON b.id = v.bill_id JOIN hand_tags t ON t.id = v.tag_id
    JOIN staff s ON s.id = v.checked_in_by LEFT JOIN staff cs ON cs.id = v.closed_by LEFT JOIN staff os ON os.id = v.vip_override_by
    LEFT JOIN staff rk ON rk.id = v.risk_approved_by LEFT JOIN staff bl ON bl.id = v.bill_locked_by
    WHERE v.id = ${id} AND v.store_id = ${currentStoreId()}`;
  if (!v) throw notFound('来访记录不存在');

  const [member] = v.memberId
    ? await db<NonNullable<VisitDetail['member']>[]>`
        SELECT id, member_no, name, phone, gender, status, principal_balance, bonus_balance FROM members WHERE id = ${v.memberId}`
    : [];
  // 档阶的到期天数按这次来访的营业日算
  const memberGrade = v.memberId ? ((await memberLockerGrades(db, [v.memberId], v.businessDate)).get(v.memberId) ?? null) : null;

  const lines = (
    await db<VisitDetail['lines']>`
      SELECT l.id, l.source, l.item_id, l.tier, l.name, l.unit_price, l.quantity, l.amount, l.status, l.post_key, l.business_date,
             l.posted_by AS posted_by_id, p.display_name AS posted_by_name, l.posted_at, l.void_reason,
             vs.display_name AS voided_by_name, l.voided_at, ${backfillMarkSql(db, 'l.post_key')} AS backfill,
             ${lineTechnicianSql(db, 'l')} AS technician, l.session_id, l.addon_of,
             (SELECT json_build_object('status', k.status, 'note', k.note, 'orderNo', k.order_no) FROM kitchen_items k WHERE k.bill_line_id = l.id) AS kitchen,
             -- 8.2.1：经办人的工号与手机尾号；手动定价的明细（手动金额、时价 / 杂项、称重）标「改价」
             pp.emp_no AS posted_by_emp_no, right(pp.phone, 4) AS posted_by_phone_tail,
             -- 商品库的 SKU 编码（店主 2026-12-11）：对不上的、还没编码的为空
             ${lineSkuCodeSql(db, 'l')} AS sku_code,
             -- 店主 2026-12-15 需求 2：房态中心按时间记的房费那一行（收银台不给赠送、打折、改价，达标的可以免房费）
             (SELECT json_build_object('registrationId', c.registration_id) FROM room_fee_charges c WHERE c.bill_line_id = l.id) AS room_fee,
             ((l.item_id IS NULL AND l.ticket_type_id IS NULL AND l.source <> 'room' AND l.charge_kind IS NULL AND l.name NOT LIKE '手牌丢失赔偿%'
               AND NOT EXISTS (SELECT 1 FROM space_usage_charges uc WHERE uc.line_id = l.id))
              OR coalesce(si.price_mode, 'fixed') <> 'fixed') AS manual_price
      FROM bill_lines l JOIN staff p ON p.id = l.posted_by LEFT JOIN staff vs ON vs.id = l.voided_by
      LEFT JOIN staff_profiles pp ON pp.staff_id = l.posted_by LEFT JOIN service_items si ON si.id = l.item_id
      WHERE l.bill_id = ${v.billId} ORDER BY l.id`
  ).map((l) => ({ ...l, backfill: normalizeMark(l.backfill) }));
  // 单项打折（8.2.1）：每一行有效的折扣；作废的行不算
  const discounts = await lineDiscountInfoOf(db, v.billId);
  for (const l of lines) l.discount = l.status === 'active' ? (discounts.get(Number(l.id)) ?? null) : null;
  const discountCents = lines.reduce((s, l) => s + (l.discount ? l.discount.listAmount - l.discount.finalAmount : 0), 0);
  const backfill = normalizeMark(v.backfill);
  const deposits = await depositsOf(db, [v.id]);
  const awayLock = v.status === 'open' ? await awayLockOf(db, v.id) : null;
  // 收银台改版 CX37：值班经理取消过的超时提醒到第几小时（这一张不再标红）
  const [dismissed] = await db<{ hours: number | null }[]>`SELECT max(hours) AS hours FROM visit_overtime_dismissals WHERE visit_id = ${v.id}`;
  // 客人待处理：最近一次处理「挂账多」时的挂账
  const [ack] = await db<{ debt: number | null }[]>`SELECT ${debtAckSql(db)} AS debt FROM visits v WHERE v.id = ${v.id}`;

  let group: VisitDetail['group'] = null;
  if (v.groupId) {
    if (opts.groupCache?.has(v.groupId)) {
      group = opts.groupCache.get(v.groupId)!;
    } else {
      const [g] = await db<{ id: number; groupNo: string; status: 'open' | 'closed' }[]>`
        SELECT id, group_no, status FROM visit_groups WHERE id = ${v.groupId}`;
      const mates = await db<NonNullable<VisitDetail['group']>['mates']>`
        SELECT v.id AS visit_id, v.visit_no, t.code AS tag_code, v.zone, v.status, m.name AS member_name, v.guest_label,
               b.amount_cents, b.line_count, v.checked_in_at,
               (SELECT p.id FROM visits p WHERE p.id = v.pay_by_visit_id AND p.status = 'open' AND v.status = 'open') AS pay_by_visit_id,
               -- CX79（店主 2026-12-12）：收银台勾了主手牌时，把已办团员离场的自动算进这次结账、没勾还在店的写出来
               (g.master_visit_id IS NOT NULL AND g.master_visit_id = v.id) AS master, (v.team_left_at IS NOT NULL) AS team_left
        FROM visits v JOIN hand_tags t ON t.id = v.tag_id JOIN bills b ON b.id = v.bill_id LEFT JOIN members m ON m.id = v.member_id
        JOIN visit_groups g ON g.id = v.group_id
        WHERE v.group_id = ${v.groupId} ORDER BY v.id`;
      group = {
        ...g!,
        mates,
        openAmountCents: mates.filter((m) => m.status === 'open').reduce((s, m) => s + m.amountCents, 0),
      };
      opts.groupCache?.set(v.groupId, group);
    }
  }

  // 异常处置（8.1.15）：详情里始终返回 incidents
  const incidents = await visitIncidents(db, id);
  const guestRules = opts.guestRules ?? (await loadGuestRules(db));
  type VisitCheckoutRow = {
    id: number;
    checkoutNo: string;
    status: 'completed' | 'voided';
    createdAt: string;
    operatorName: string;
    voidedAt: string | null;
    voidedByName: string | null;
    voidReason: string | null;
    amount: number;
  };
  const checkouts = includeHistory
    ? await db<VisitCheckoutRow[]>`
        SELECT c.id, c.checkout_no, c.status, c.created_at, s.display_name AS operator_name, c.voided_at, vs.display_name AS voided_by_name, c.void_reason, cb.amount
        FROM checkout_bills cb JOIN checkouts c ON c.id = cb.checkout_id JOIN staff s ON s.id = c.operator_id LEFT JOIN staff vs ON vs.id = c.voided_by
        WHERE cb.bill_id = ${v.billId} ORDER BY c.id`
    : await db<VisitCheckoutRow[]>`
        SELECT c.id, c.checkout_no, c.status, c.created_at, '' AS operator_name, c.voided_at, NULL AS voided_by_name, c.void_reason, cb.amount
        FROM checkout_bills cb JOIN checkouts c ON c.id = cb.checkout_id
        WHERE cb.bill_id = ${v.billId} ORDER BY c.id DESC LIMIT 1`;

  const history: VisitHistoryEvent[] = [];
  if (includeHistory) {
    history.push({
      at: v.checkedInAt,
      kind: 'checkin',
      text: `开牌 · ${ZONE_LABELS[v.zone].title}${v.vipOverrideByName ? `（VIP 柜由${v.vipOverrideByName}当场授权）` : ''}${
        v.riskApprovedByName ? `（上次未结离店，由${v.riskApprovedByName}当场授权放行：${v.riskReason}）` : ''
      }${backfill ? `（${backfillText(backfill)}）` : ''}`,
      operatorName: v.checkedInByName,
    });
    const swaps = await db<{ createdAt: string; fromCode: string; toCode: string; reason: string; oldTagLocked: boolean; operatorName: string; overrideByName: string | null }[]>`
      SELECT c.created_at, f.code AS from_code, t.code AS to_code, c.reason, c.old_tag_locked, s.display_name AS operator_name,
             os.display_name AS override_by_name
      FROM visit_tag_changes c JOIN hand_tags f ON f.id = c.from_tag_id JOIN hand_tags t ON t.id = c.to_tag_id
      JOIN staff s ON s.id = c.operator_id LEFT JOIN staff os ON os.id = c.vip_override_by
      WHERE c.visit_id = ${id} ORDER BY c.id`;
    for (const s of swaps) {
      history.push({
        at: s.createdAt,
        kind: 'swap',
        text: `换牌 ${s.fromCode} → ${s.toCode}（${s.reason}${s.oldTagLocked ? `，${s.fromCode} 已锁定` : ''}${s.overrideByName ? `，VIP 柜由${s.overrideByName}当场授权` : ''}）`,
        operatorName: s.operatorName,
      });
    }
    const groupEvents = await db<{ createdAt: string; action: 'join' | 'leave'; groupNo: string; operatorName: string }[]>`
      SELECT e.created_at, e.action, g.group_no, s.display_name AS operator_name
      FROM visit_group_events e JOIN visit_groups g ON g.id = e.group_id JOIN staff s ON s.id = e.operator_id
      WHERE e.visit_id = ${id} ORDER BY e.id`;
    for (const e of groupEvents) {
      history.push({ at: e.createdAt, kind: e.action, text: `${e.action === 'join' ? '加入' : '退出'}同行组 ${e.groupNo}`, operatorName: e.operatorName });
    }
    for (const l of lines) {
      history.push({
        at: l.postedAt,
        kind: 'post',
        text: `挂账 ${l.name} × ${l.quantity}（${formatYuan(l.amount)}${l.technician ? `，${technicianText(l.technician)}` : ''}${l.backfill ? `，${backfillText(l.backfill)}` : ''}）`,
        operatorName: l.postedByName,
      });
      if (l.status === 'voided') {
        history.push({ at: l.voidedAt!, kind: 'void', text: `作废 ${l.name} × ${l.quantity}（${l.voidReason}）`, operatorName: l.voidedByName ?? '' });
      }
    }
    // 8.2.1：单项打折（含撤下的）与手牌押金的收、退也进经办记录
    const discountEvents = await db<
      {
        createdAt: string;
        name: string;
        listAmount: number;
        finalAmount: number;
        rate: number | null;
        byName: string;
        approvedByName: string | null;
        revokedAt: string | null;
        revokedByName: string | null;
        revokeReason: string | null;
        lineId: number;
        staffId: number;
        status: 'active' | 'revoked';
        tier: string;
      }[]
    >`
      SELECT d.created_at, l.name, d.list_amount, d.final_amount, d.rate, s.display_name AS by_name, a.display_name AS approved_by_name,
             d.revoked_at, r.display_name AS revoked_by_name, d.revoke_reason, d.line_id, d.staff_id, d.status, d.tier
      FROM bill_line_discounts d JOIN bill_lines l ON l.id = d.line_id JOIN staff s ON s.id = d.staff_id
      LEFT JOIN staff a ON a.id = d.approved_by LEFT JOIN staff r ON r.id = d.revoked_by
      WHERE d.bill_id = ${v.billId} ORDER BY d.id`;
    for (const d of discountEvents) {
      const how = d.rate !== null ? rateLabel(Number(d.rate)) : '改价';
      history.push({
        at: d.createdAt,
        kind: 'discount',
        text: `单项打折 ${d.name}（${how}，${formatYuan(Number(d.listAmount))} → ${formatYuan(Number(d.finalAmount))}${d.approvedByName ? `，${d.approvedByName}授权` : ''}）`,
        operatorName: d.byName,
        // 8.3.30 I17：结账前本人能在操作记录里撤（按明细撤下折扣）；系统自动打的（含餐、水吧赠饮）不在这里撤
        undo:
          d.tier === 'auto'
            ? undefined
            : {
                target: 'line_discount',
                id: Number(d.lineId),
                operatorId: Number(d.staffId),
                revocable: d.status === 'active' && v.status === 'open',
                why: d.status !== 'active' ? '已撤下' : v.status !== 'open' ? '已结账，要改走反结账或退款单' : '',
              },
      });
      if (d.revokedAt) history.push({ at: d.revokedAt, kind: 'discount', text: `撤下 ${d.name} 的单项折扣（${d.revokeReason}）`, operatorName: d.revokedByName ?? '' });
    }
    for (const d of deposits) {
      const what = d.kind === 'current_bill_prepay' ? '收预付当前消费' : d.kind === 'group_master_prepay' ? '收团队主牌预付' : '收押金';
      history.push({
        at: d.createdAt,
        kind: 'deposit',
        text: `${what} ${d.depositNo} ${formatYuan(d.amount)}（${TAG_DEPOSIT_METHOD_LABELS[d.method]}，${d.reason}${d.payerNote ? `，${d.payerNote}` : ''}）`,
        operatorName: d.staffName,
      });
      if (d.status === 'refunded' && d.refundedAt) {
        history.push({
          at: d.refundedAt,
          kind: 'deposit',
          text: `${TAG_DEPOSIT_REFUND_LABELS[d.refundKind ?? 'manual']} ${d.depositNo} ${formatYuan(d.amount)}`,
          operatorName: d.refundedByName ?? '',
        });
      }
    }
    const ticketChanges = await db<{ createdAt: string; fromName: string | null; toName: string; operatorName: string }[]>`
      SELECT c.created_at, f.name AS from_name, t.name AS to_name, s.display_name AS operator_name
      FROM visit_ticket_changes c LEFT JOIN ticket_types f ON f.id = c.from_type_id JOIN ticket_types t ON t.id = c.to_type_id
      JOIN staff s ON s.id = c.operator_id WHERE c.visit_id = ${id} ORDER BY c.id`;
    for (const c of ticketChanges) {
      history.push({ at: c.createdAt, kind: 'ticket', text: c.fromName ? `改票种 ${c.fromName} → ${c.toName}` : `选定票种 ${c.toName}`, operatorName: c.operatorName });
    }
    for (const c of checkouts) {
      history.push({ at: c.createdAt, kind: 'close', text: `结账 ${c.checkoutNo}（${formatYuan(c.amount)}）`, operatorName: c.operatorName });
      if (c.voidedAt) history.push({ at: c.voidedAt, kind: 'reopen', text: `反结账 ${c.checkoutNo}（${c.voidReason}），恢复在店`, operatorName: c.voidedByName ?? '' });
    }
    if (v.closedAt && v.status === 'cancelled') {
      history.push({ at: v.closedAt, kind: 'close', text: `撤销来访（${v.closeReason}）`, operatorName: v.closedByName ?? '' });
    }
    for (const i of incidents) history.push({ at: i.createdAt, kind: 'incident', text: incidentText(i), operatorName: i.createdByName });
    // 客人待处理的处理记录（店主 2026-12-27）：一次一条；这一次一并写上处理结果的那几条异常不再各列一遍
    const handlings = await visitHandlings(db, id);
    for (const h of handlings) history.push({ at: h.at, kind: 'incident', text: `客人待处理 · ${h.auto ? h.note : `已处理：${h.note}`}（${h.reasons.join('；')}）`, operatorName: h.byName });
    const covered = new Set(handlings.flatMap((h) => h.incidentIds));
    for (const e of await visitIncidentEvents(db, id)) {
      if (e.action === 'resolve' && covered.has(Number(e.incidentId))) continue;
      history.push({
        at: e.createdAt,
        kind: 'incident',
        text: e.action === 'assign' ? `异常 · ${INCIDENT_KIND_LABELS[e.kind]}指给${e.assigneeName ?? ''}` : `异常 · ${INCIDENT_KIND_LABELS[e.kind]}处理结果：${e.note}`,
        operatorName: e.operatorName,
      });
    }
    // 改客人类别（8.2.3）
    for (const c of await categoryChanges(db, id)) {
      history.push({ at: c.createdAt, kind: 'guest', text: `客人类别 ${categoryOf(c.fromCategory, guestRules)} → ${categoryOf(c.toCategory, guestRules)}`, operatorName: c.operatorName });
    }
    // 8.3.27 I03：退款单、收银申请、锁牌外出、结账锁单（visit-history-extra.ts）
    history.push(...(await extraHistory(db, id, v.billId, timezone)));
    // 1 米以下儿童（店主 2026-12-17）：登记、加、减
    history.push(...(await kidHistory(db, id)));
    history.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  }

  const nowIso = opts.nowIso ?? (await db<{ now: string }[]>`SELECT now() AS now`)[0]!.now;
  const today = opts.today ?? businessDateOf(new Date(nowIso), timezone, (await loadSettings(db)).businessDayStartHour);
  const lastCheckout = checkouts.at(-1);
  // 收银台改版 ⑦：谁挂的会员、消费密码状态、代付（member-attach-read.ts）
  const { payPin, ...memberExtras } = await visitMemberExtras(db, timezone, v);
  // 储值按每笔充值分批的（docs/WALLET_LOTS.md）：带上各批余额，收押金、预付从储值扣时按批预览；没启用时不带
  const lots = member && v.status === 'open' ? await previewLots(db, timezone, member.id) : null;
  // 2026-12-27 收银台优惠权限重构：在店手牌带上统一人工优惠总额池，供单项打折/赠送、门票打折/改价/赠送实时校验与提示（R36）
  const manualDiscountPool = v.status === 'open' ? (await computeVisitDiscountPool(db, timezone, [v.id], new Date(nowIso))).pool : undefined;
  return {
    id: v.id,
    visitNo: v.visitNo,
    status: v.status,
    zone: v.zone,
    guestLabel: v.guestLabel,
    businessDate: v.businessDate,
    checkedInAt: v.checkedInAt,
    checkedInById: v.checkedInById,
    checkedInByName: v.checkedInByName,
    closedAt: v.closedAt,
    closeReason: v.closeReason,
    tag: {
      id: v.tagId,
      code: v.tagCode,
      zone: v.tagZone,
      kind: v.tagKind,
      vipLevel: v.tagVipLevel,
      locked: v.tagLocked,
      lockReason: v.tagLockReason,
      active: v.tagActive,
      isSynthetic: v.tagSynthetic,
      serviceStatus: v.tagServiceStatus,
      serviceNote: v.tagServiceNote,
    },
    member: member ? { ...member, ...(lots ? { lots } : {}), ...(payPin ? { payPin } : {}) } : null,
    memberGrade,
    vipOverrideByName: v.vipOverrideByName,
    backfill,
    awaySince: v.awaySince,
    riskApproval: v.riskApprovedByName && v.riskApprovedAt ? { byName: v.riskApprovedByName, at: v.riskApprovedAt, reason: v.riskReason ?? '' } : null,
    incidents,
    remarks: await visitRemarks(db, v.id, v.groupId),
    guest: await guestProfile(db, v, guestRules),
    // 8.3.32 门票打折：在店的客人带上门票上有效的那条（按此刻的门票算）
    ticket: await withTicketDiscount(db, v.id, v.status === 'open', await visitTicket(db, v.id, v.closedAt ? new Date(v.closedAt) : new Date(nowIso), today, timezone)),
    checkout: lastCheckout ? { id: lastCheckout.id, checkoutNo: lastCheckout.checkoutNo, status: lastCheckout.status } : null,
    bill: { id: v.billId, billNo: v.billNo, status: v.billStatus, amountCents: v.amountCents, lineCount: v.lineCount, discountCents },
    lines,
    deposits,
    awayLock,
    overtimeDismissedHours: Number(dismissed?.hours ?? 0),
    debtAckCents: ack?.debt == null ? null : Number(ack.debt),
    billLock: v.billLockedAt ? { lockedAt: new Date(v.billLockedAt).toISOString(), lockedByName: v.billLockedByName ?? '', reason: v.billLockReason, teamLeft: !!v.teamLeftAt } : null,
    group,
    ...memberExtras,
    kids: await kidsOfVisit(db, v.id),
    history,
    ...(manualDiscountPool ? { manualDiscountPool } : {}),
    serverTime: nowIso,
  };
}

/**
 * 按操作编号查回结果（只读）。
 * 查不到只说明「此刻还没有已提交的结果」，原请求可能仍在路上或在等锁，页面不能据此断定没有生效；
 * 要放弃这笔，必须调用 abandonFrontdeskOp。
 * expected 是页面记录的原业务类型：只有同一类型的作废登记才算「已作废」。
 */
export async function lookupFrontdeskOp(db: Db, key: string, timezone: string, expected?: FrontdeskOp) {
  const [row] = await db<{ opType: string; refId: number }[]>`SELECT op_type, ref_id FROM idempotency_keys WHERE key = ${key}`;
  if (row?.opType === 'abandoned') return { found: false as const, abandoned: true };
  if (!row) return { found: false as const, abandoned: await isFenced(db, key, expected ? [expected] : FRONTDESK_OPS) };
  if (!(FRONTDESK_OPS as readonly string[]).includes(row.opType)) return { found: false as const, abandoned: false };
  if (row.opType === 'checkin') return { found: true as const, type: 'checkin' as const, checkin: await loadCheckin(db, key, true) };
  if (row.opType === 'bill_post') return { found: true as const, type: 'bill_post' as const, visit: await getVisit(db, row.refId, timezone) };
  // 转单（v0.7.6）：查回原客人（明细转出的那位）
  if (row.opType === 'line_move') return { found: true as const, type: 'line_move' as const, visit: await getVisit(db, row.refId, timezone) };
  // 发牌后的异常处置（8.1.15）：编号记在那次来访上
  if (row.opType === 'visit_incident') return { found: true as const, type: 'visit_incident' as const, visit: await getVisit(db, row.refId, timezone) };
  // 单项打折（8.2.1）：编号记在那次来访上；手牌押金的收、退：编号记在那一笔押金上，查回这位客人
  if (row.opType === 'line_discount') return { found: true as const, type: 'line_discount' as const, visit: await getVisit(db, row.refId, timezone) };
  // 锁牌外出（8.2.7）：锁、解锁的编号记在那次来访上
  // 结账锁单、解锁（8.3.27）：编号记在一起锁的第一张来访上
  // 整单调整、撤销（8.3.30）：编号记在挂的那张来访上
  const onVisit = [
    'tag_away_lock',
    'tag_away_unlock',
    'meal_entry',
    'bill_lock',
    'bill_unlock',
    'bill_adjustment',
    'bill_adjustment_revoke',
    'ticket_downgrade',
    'ticket_downgrade_revoke',
    'ticket_discount',
    'ticket_discount_revoke',
    'group_buy_hold',
    'group_buy_hold_remove',
    'team_leave',
    'group_master',
    // 收银台改版 ⑦：撤下会员、设 / 撤代付（编号记在那张手牌的来访上）
    'member_detach',
    'visit_pay_by',
    // 代付离场（店主 2026-12-16）：编号记在第一张离场的来访上
    'visit_pay_by_leave',
    // 收银台改版 CX23：团队预授权（编号记在这个团的主手牌来访上）
    'team_preauth',
    // 收银台改版 CX37：取消超时提醒，编号记在那次来访上
    'overtime_dismiss',
    // 客人待处理点「已处理」（店主 2026-12-27）：编号记在那次来访上
    'guest_handled',
    // 1 米以下儿童（店主 2026-12-17）：在店里改人数，编号记在那次来访上
    'visit_kids',
  ] as const;
  if ((onVisit as readonly string[]).includes(row.opType)) {
    return {
      found: true as const,
      type: row.opType as (typeof onVisit)[number],
      visit: await getVisit(db, row.refId, timezone),
    };
  }
  if (row.opType === 'tag_deposit' || row.opType === 'tag_deposit_refund') {
    const [d] = await db<{ visitId: number }[]>`SELECT visit_id FROM tag_deposits WHERE id = ${row.refId}`;
    return { found: true as const, type: row.opType as 'tag_deposit' | 'tag_deposit_refund', visit: await getVisit(db, d!.visitId, timezone) };
  }
  if (row.opType === 'checkout') return { found: true as const, type: 'checkout' as const, checkout: await getCheckout(db, row.refId) };
  // 餐饮第二步：开台、桌台点单查回这一桌；桌台结账查回结账单
  if (row.opType === 'table_open' || row.opType === 'table_post' || row.opType === 'table_return') {
    return { found: true as const, type: row.opType as 'table_open' | 'table_post' | 'table_return', session: await getTableSession(db, row.refId) };
  }
  if (row.opType === 'table_checkout') return { found: true as const, type: 'table_checkout' as const, checkout: await getCheckout(db, row.refId) };
  // 客房（S7）：入住、续住加段、收退押金、退房查回这间房的入住单
  if (row.opType === 'room_checkin' || row.opType === 'room_extend' || row.opType === 'room_deposit' || row.opType === 'room_refund' || row.opType === 'room_close') {
    return { found: true as const, type: row.opType as 'room_checkin' | 'room_extend' | 'room_deposit' | 'room_refund' | 'room_close', stay: await getStay(db, row.refId) };
  }
  // 派对房等的使用单（v0.7.19）：开单、结束、撤单查回这张使用单
  if (row.opType === 'usage_open' || row.opType === 'usage_end' || row.opType === 'usage_cancel' || row.opType === 'usage_guest') {
    return { found: true as const, type: row.opType as 'usage_open' | 'usage_end' | 'usage_cancel' | 'usage_guest', usage: await getUsage(db, row.refId) };
  }
  // 退款单（v0.7.20）：查回这张退款单
  if (row.opType === 'checkout_refund') return { found: true as const, type: 'checkout_refund' as const, refund: await getRefund(db, row.refId) };
  // 收银申请（8.2.30）：查回这张申请
  if (row.opType === 'cashier_request' || row.opType === 'cashier_void_approve') {
    const { getRequest } = await import('./cashier-requests');
    return { found: true as const, type: row.opType as 'cashier_request' | 'cashier_void_approve', request: await getRequest(db, row.refId) };
  }
  // 预约（v0.7.28）：新建、改动查回这张预约单
  if (row.opType === 'booking_create' || row.opType === 'booking_change') {
    const { getBooking } = await import('../bookings');
    return { found: true as const, type: row.opType as 'booking_create' | 'booking_change', booking: await getBooking(db, row.refId) };
  }
  // 房态点单（回测整改 P07）：编号记在那次来访上；只说生效了、记在哪次来访（与点单页的查回一样不给整张账单）
  if (row.opType === 'room_order_water' || row.opType === 'room_order_fruit') return { found: true as const, type: 'room_order' as const, visitId: Number(row.refId) };
  // 技师停牌、复牌、休假（8.0.8），手机端接钟、起钟、下钟：编号记在那位技师上；以前手机端记过钟单号的旧行分不清，给空（#976）
  if (row.opType === 'technician_state') {
    const { technicianOfOp } = await import('../clockroom-queue');
    return { found: true as const, type: 'technician_state' as const, technicianId: await technicianOfOp(db, key) };
  }
  // 桌台动作（8.1.15）：清台、维修、恢复、并台、拆台——查回编号记下的那一条桌台记录；平板改人数、换手牌查回那次开台的桌（#661）
  if (row.opType === 'table_state' || row.opType === 'table_merge') {
    const { tableActionOf } = await import('../tables-v8115');
    return { found: true as const, type: row.opType as 'table_state' | 'table_merge', action: await tableActionOf(db, key, row.refId) };
  }
  // 房态中心的房间动作（8.1.16）：查回编号记下的那一条房间事件
  if (row.opType === 'space_state' || row.opType === 'space_dispatch') {
    const { roomActionOf } = await import('../room-center-ops');
    return { found: true as const, type: row.opType as 'space_state' | 'space_dispatch', action: await roomActionOf(db, row.refId) };
  }
  const [c] = await db<{ visitId: number }[]>`SELECT visit_id FROM visit_tag_changes WHERE id = ${row.refId}`;
  return { found: true as const, type: 'tag_swap' as const, visit: await getVisit(db, c!.visitId, timezone) };
}

/**
 * 作废一笔结果待确认的前台操作：登记「编号 + 原业务类型」的作废（单独提交，见 lib/fences.ts）。
 * - 登记成功：原请求无论还在路上、在等锁还是正在执行，写编号前都会看到作废并整笔回滚，永远不会生效；
 * - 编号已有结果：说明原操作已经生效，返回查回的结果，不作废；
 * - 原请求恰好正在写编号：这里等它提交（最多 5 秒）再给出确定答复，超时则仍为待确认。
 * 只能登记前台的业务类型，所以从这里作废会员记账的编号不会拦下会员记账。
 */
export async function abandonFrontdeskOp(deps: Deps, key: string, opType: FrontdeskOp, ctx: OpContext) {
  const outcome = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const result = await fenceKey(tx, key, opType, ctx.actor.id);
    if ('inserted' in result && result.inserted) {
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'frontdesk_abandon',
        targetType: 'operation',
        targetId: key,
        detail: { key, type: opType },
        ip: ctx.ip,
        businessDate: await businessDate(tx, deps, ctx.at ?? new Date()),
      });
    }
    return result;
  });
  if (!('existingOpType' in outcome) || outcome.existingOpType === 'abandoned') return { found: false as const, abandoned: true };
  if (!(FRONTDESK_OPS as readonly string[]).includes(outcome.existingOpType)) {
    throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号属于其他业务，不能在前台作废');
  }
  return lookupFrontdeskOp(deps.sql, key, deps.config.timezone, opType);
}
