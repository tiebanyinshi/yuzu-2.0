// 团队接待（8.3.38 I09，docs/CASHIER_V8326.md 第 29 节）：管家套餐、团队预订（录入、导入、现场新建、改、调人数、结束、取消）与负责人签字。
// 按预订分批发牌在接待发牌里做（visits.ts 的 checkin 带 groupBookingId），这里只给它锁预订、数已发几张。
//
// 锁（docs/LOCKING.md「团队接待」）：
//   · 预订的改、调人数、结束、取消、签字：团队预订一行 FOR UPDATE，之后不再锁别的业务行；
//   · 按预订发牌：团队预订 FOR UPDATE 最先，再照接待发牌的顺序（预约 → 手牌 → 同行组 → 来访 → 会员）；
//     发了几张按来访现数（visits.group_booking_id，撤销的不算），同一张预订的发牌都先锁预订一行，不会两边一起超发。
//   · 套餐：改的时候锁那一行；新建靠 (store_id, code) 唯一兜底。
// 新建预订、导入、签字带操作编号（client_key 唯一）：同一编号原样重提返回第一次的结果，内容不同（按原请求的摘要 request_hash 比）或换了经办人的拒绝；
// 改、调人数、结束、取消是设成某个值，重提结果一样。

import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { ISO_DATE } from '@shared/business-date';
import {
  EMPTY_COVER_RULES,
  GROUP_BOOKING_SOURCES,
  GROUP_PACKAGE_CODE_PATTERN,
  GROUP_PAY_MODES,
  GROUP_PHONE_PATTERN,
  MAX_GROUP_SIZE,
  MAX_IMPORT_ROWS,
  MAX_SIGNATURE_PATH,
  SIGNATURE_PATH_PATTERN,
  SIGNATURE_SIZE,
  signatureTerms,
  type GroupBookingDetail,
  type GroupBookingStatus,
  type GroupBookingSummary,
  type GroupCoverRules,
  type GroupPackage,
  type GroupPackageOptions,
  type GroupPayMode,
} from '@shared/group-reception';
import { can } from '@shared/permissions';
import { guard, guardAny } from '../../auth/guard';
import { isUniqueViolation, type Db, type Fragment, type Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../../lib/context';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { idParam, parse } from '../../lib/validate';
import { hashRequest } from '../../lib/idempotency';
import { businessDate, lockGroups, lockVisits, nextDocNo, runIdempotent, saveKey, setTxTimeouts } from './common';
import { derivedKey } from './guest-tx';
import { teamCardOf } from './group-team-card';

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');

const RulesInput = z.object({
  coverTicket: z.boolean().default(true),
  includedItemIds: z.array(z.number().int().positive()).max(200, '主手牌付的项目最多 200 个').default([]),
  includedCategories: z.array(z.string().trim().min(1).max(32)).max(50, '主手牌付的分类最多 50 个').default([]),
  selfPayItemIds: z.array(z.number().int().positive()).max(200, '自付的项目最多 200 个').default([]),
});

const normRules = (r: z.output<typeof RulesInput>): GroupCoverRules => ({
  coverTicket: r.coverTicket,
  includedItemIds: [...new Set(r.includedItemIds)].sort((a, b) => a - b),
  includedCategories: [...new Set(r.includedCategories)],
  selfPayItemIds: [...new Set(r.selfPayItemIds)].sort((a, b) => a - b),
});

export const PackageInput = z.object({
  code: z.string('请填写套餐编号').trim().regex(GROUP_PACKAGE_CODE_PATTERN, '套餐编号 1–16 位：字母、数字、- 或 _'),
  name: z.string('请填写套餐名称').trim().min(1, '请填写套餐名称').max(32, '套餐名称最多 32 个字'),
  ticketTypeId: z.number().int().positive().nullable().default(null),
  defaultPayMode: z.enum(GROUP_PAY_MODES, '请选择买单方式').default('all_master'),
  rules: RulesInput.default(EMPTY_COVER_RULES),
  perPersonPriceCents: z.number().int().min(0).max(100_000_000).nullable().default(null),
  note: z.string().trim().max(200, '备注最多 200 字').default(''),
  active: z.boolean().default(true),
});

const teamName = z.string('请填写团队名称').trim().min(1, '请填写团队名称').max(32, '团队名称最多 32 个字');
const leaderName = z.string('请填写负责人').trim().min(1, '请填写负责人').max(16, '负责人最多 16 个字');
const leaderPhone = z.string().trim().regex(GROUP_PHONE_PATTERN, '电话只能是数字、空格、+ 或 -，最多 20 位').default('');
const expectedCount = z.number('请填写人数').int('人数要是整数').min(1, '人数至少 1 位').max(MAX_GROUP_SIZE, `人数最多 ${MAX_GROUP_SIZE} 位`);
const specialRequirements = z.string().trim().max(500, '特殊要求最多 500 字').default('');

export const CreateBookingInput = z.object({
  clientKey,
  source: z.enum(GROUP_BOOKING_SOURCES).default('butler'),
  businessDate: z.string('请选择日期').regex(ISO_DATE, '日期格式不对'),
  teamName,
  leaderName,
  leaderPhone,
  expectedCount,
  packageId: z.number().int().positive().nullable().default(null),
  /** 不带时按套餐（没选套餐的用默认票种、全部挂主） */
  ticketTypeId: z.number().int().positive().nullable().optional(),
  payMode: z.enum(GROUP_PAY_MODES).optional(),
  rules: RulesInput.optional(),
  specialRequirements,
  butlerId: z.number().int().positive().nullable().default(null),
});

export const UpdateBookingInput = z.object({
  businessDate: z.string().regex(ISO_DATE, '日期格式不对'),
  teamName,
  leaderName,
  leaderPhone,
  expectedCount,
  packageId: z.number().int().positive().nullable().default(null),
  ticketTypeId: z.number().int().positive().nullable().default(null),
  payMode: z.enum(GROUP_PAY_MODES, '请选择买单方式'),
  rules: RulesInput.default(EMPTY_COVER_RULES),
  specialRequirements,
  butlerId: z.number().int().positive().nullable().default(null),
});

const CountInput = z.object({
  expectedCount,
  reason: z.string('请写明为什么改人数').trim().min(2, '请写明为什么改人数（至少 2 个字）').max(100, '原因最多 100 字'),
});

const CloseInput = z.object({
  action: z.enum(['complete', 'cancel'], '请选择结束接待或取消预订'),
  reason: z.string().trim().max(100, '原因最多 100 字').default(''),
  // 1206-02：操作编号（页面发以前本机保存，没收到结果的原样重提）。不带的是升级前在途的请求，照旧按状态判断
  clientKey: clientKey.optional(),
});

const SignInput = z.object({
  clientKey,
  signerName: z.string('请填写签字人').trim().min(1, '请填写签字人').max(16, '签字人最多 16 个字'),
  path: z.string('请先签字').min(8, '请先签字').max(MAX_SIGNATURE_PATH, '签字太长了，请清掉重签').regex(SIGNATURE_PATH_PATTERN, '签字的数据不对，请清掉重签'),
  width: z.number().int().min(SIGNATURE_SIZE.minW).max(SIGNATURE_SIZE.maxW),
  height: z.number().int().min(SIGNATURE_SIZE.minH).max(SIGNATURE_SIZE.maxH),
});

const ImportRow = z.object({
  businessDate: z.string('日期没填').regex(ISO_DATE, '日期格式不对（例如 2026-12-05）'),
  teamName,
  leaderName,
  leaderPhone,
  expectedCount,
  packageCode: z.string().trim().max(16).default(''),
  specialRequirements,
});
const ImportInput = z.object({
  clientKey,
  rows: z.array(z.unknown()).min(1, '没有要导入的行').max(MAX_IMPORT_ROWS, `一次最多导入 ${MAX_IMPORT_ROWS} 行`),
});

// ───────────────────────── 套餐 ─────────────────────────

interface PackageRow {
  id: number;
  code: string;
  name: string;
  ticketTypeId: number | null;
  ticketTypeName: string | null;
  defaultPayMode: GroupPayMode;
  coverTicket: boolean;
  includedItemIds: (number | string)[];
  includedCategories: string[];
  selfPayItemIds: (number | string)[];
  perPersonPriceCents: number | string | null;
  note: string;
  active: boolean;
  updatedAt: string;
  updatedByName: string;
}

const toPackage = (r: PackageRow): GroupPackage => ({
  id: Number(r.id),
  code: r.code,
  name: r.name,
  ticketTypeId: r.ticketTypeId === null ? null : Number(r.ticketTypeId),
  ticketTypeName: r.ticketTypeName,
  defaultPayMode: r.defaultPayMode,
  rules: { coverTicket: r.coverTicket, includedItemIds: r.includedItemIds.map(Number), includedCategories: r.includedCategories, selfPayItemIds: r.selfPayItemIds.map(Number) },
  perPersonPriceCents: r.perPersonPriceCents === null ? null : Number(r.perPersonPriceCents),
  note: r.note,
  active: r.active,
  updatedAt: r.updatedAt,
  updatedByName: r.updatedByName,
});

export async function listPackages(db: Db, all: boolean): Promise<GroupPackage[]> {
  const rows = await db<PackageRow[]>`
    SELECT p.id, p.code, p.name, p.ticket_type_id, tt.name AS ticket_type_name, p.default_pay_mode, p.cover_ticket,
           p.included_item_ids, p.included_categories, p.self_pay_item_ids, p.per_person_price_cents, p.note, p.active,
           p.updated_at, s.display_name AS updated_by_name
    FROM group_packages p LEFT JOIN ticket_types tt ON tt.id = p.ticket_type_id JOIN staff s ON s.id = p.updated_by
    WHERE p.store_id = ${currentStoreId()} ${all ? db`` : db`AND p.active`}
    ORDER BY p.active DESC, p.code`;
  return rows.map(toPackage);
}

export async function packageOptions(db: Db): Promise<GroupPackageOptions> {
  const items = await db<{ id: number; name: string; category: string; price: number }[]>`
    SELECT id, name, category, price FROM service_items WHERE active ORDER BY category, price, sort_order, id`;
  const ticketTypes = await db<{ id: number; name: string }[]>`SELECT id, name FROM ticket_types WHERE active ORDER BY sort_order, id`;
  return {
    items: items.map((x) => ({ id: Number(x.id), name: x.name, category: x.category, price: Number(x.price) })),
    categories: [...new Set(items.map((x) => x.category).filter(Boolean))],
    ticketTypes: ticketTypes.map((t) => ({ id: Number(t.id), name: t.name })),
  };
}

async function assertTicketType(tx: Tx, id: number | null) {
  if (id === null) return;
  const [t] = await tx<{ active: boolean }[]>`SELECT active FROM ticket_types WHERE id = ${id}`;
  if (!t) throw unprocessable('TICKET_TYPE_NOT_FOUND', '选的票种不存在，请刷新后重选');
  if (!t.active) throw unprocessable('TICKET_TYPE_INACTIVE', '选的票种已停用，请换一个');
}

export async function savePackage(deps: Deps, id: number | null, raw: unknown, ctx: OpContext): Promise<GroupPackage[]> {
  const input = parse(PackageInput, raw);
  const rules = normRules(input.rules);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await assertTicketType(tx, input.ticketTypeId);
    const at = ctx.at ?? new Date();
    let refId = id;
    try {
      if (id === null) {
        const [row] = await tx<{ id: number }[]>`
          INSERT INTO group_packages (code, name, ticket_type_id, default_pay_mode, cover_ticket, included_item_ids, included_categories, self_pay_item_ids,
                                      per_person_price_cents, note, active, created_by, created_at, updated_by, updated_at)
          VALUES (${input.code}, ${input.name}, ${input.ticketTypeId}, ${input.defaultPayMode}, ${rules.coverTicket}, ${rules.includedItemIds}::bigint[],
                  ${rules.includedCategories}::text[], ${rules.selfPayItemIds}::bigint[], ${input.perPersonPriceCents}, ${input.note}, ${input.active},
                  ${ctx.actor.id}, ${at}, ${ctx.actor.id}, ${at})
          RETURNING id`;
        refId = Number(row!.id);
      } else {
        const [cur] = await tx<{ id: number }[]>`SELECT id FROM group_packages WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
        if (!cur) throw notFound('套餐不存在，请刷新');
        await tx`
          UPDATE group_packages SET code = ${input.code}, name = ${input.name}, ticket_type_id = ${input.ticketTypeId}, default_pay_mode = ${input.defaultPayMode},
                 cover_ticket = ${rules.coverTicket}, included_item_ids = ${rules.includedItemIds}::bigint[], included_categories = ${rules.includedCategories}::text[],
                 self_pay_item_ids = ${rules.selfPayItemIds}::bigint[], per_person_price_cents = ${input.perPersonPriceCents}, note = ${input.note},
                 active = ${input.active}, updated_by = ${ctx.actor.id}, updated_at = ${at}
          WHERE id = ${id}`;
      }
    } catch (e) {
      if (isUniqueViolation(e, 'group_packages_store_code_uq')) throw conflict('PACKAGE_CODE_TAKEN', `套餐编号 ${input.code} 已经有了，换一个编号`);
      throw e;
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'group_package_saved',
      targetType: 'group_package',
      targetId: refId!,
      detail: { ...input, rules },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
  });
  return listPackages(deps.sql, true);
}

// ───────────────────────── 预订 ─────────────────────────

interface BookingRow {
  id: number;
  bookingNo: string;
  businessDate: string;
  teamName: string;
  leaderName: string;
  leaderPhone: string;
  expectedCount: number;
  issuedCount: number;
  openCount: number;
  packageId: number | null;
  packageName: string | null;
  ticketTypeId: number | null;
  ticketTypeName: string | null;
  payMode: GroupPayMode;
  masterCoverRules: Partial<GroupCoverRules>;
  specialRequirements: string;
  source: 'butler' | 'walkin';
  status: GroupBookingStatus;
  signed: boolean;
  butlerName: string | null;
  createdAt: string;
  visitGroupId: number | null;
  groupNo: string | null;
  closeReason: string | null;
}

export const rulesOf = (r: Partial<GroupCoverRules> | null | undefined): GroupCoverRules => ({
  coverTicket: r?.coverTicket ?? true,
  includedItemIds: (r?.includedItemIds ?? []).map(Number),
  includedCategories: r?.includedCategories ?? [],
  selfPayItemIds: (r?.selfPayItemIds ?? []).map(Number),
});

const toSummary = (r: BookingRow): GroupBookingSummary => ({
  id: Number(r.id),
  bookingNo: r.bookingNo,
  businessDate: r.businessDate,
  teamName: r.teamName,
  leaderName: r.leaderName,
  leaderPhone: r.leaderPhone,
  expectedCount: r.expectedCount,
  issuedCount: Number(r.issuedCount),
  openCount: Number(r.openCount),
  packageId: r.packageId === null ? null : Number(r.packageId),
  packageName: r.packageName,
  ticketTypeId: r.ticketTypeId === null ? null : Number(r.ticketTypeId),
  ticketTypeName: r.ticketTypeName,
  payMode: r.payMode,
  rules: rulesOf(r.masterCoverRules),
  specialRequirements: r.specialRequirements,
  source: r.source,
  status: r.status,
  signed: r.signed,
  butlerName: r.butlerName,
  createdAt: r.createdAt,
});

function bookingRows(db: Db, where: Fragment) {
  return db<BookingRow[]>`
    SELECT b.id, b.booking_no, b.business_date::text AS business_date, b.team_name, b.leader_name, b.leader_phone, b.expected_count,
           (SELECT count(*) FROM visits v WHERE v.group_booking_id = b.id AND v.status <> 'cancelled')::int AS issued_count,
           (SELECT count(*) FROM visits v WHERE v.group_booking_id = b.id AND v.status = 'open')::int AS open_count,
           b.package_id, p.name AS package_name, b.ticket_type_id, tt.name AS ticket_type_name, b.pay_mode, b.master_cover_rules,
           b.special_requirements, b.source, b.status,
           EXISTS (SELECT 1 FROM visit_signatures sg WHERE sg.target_type = 'group_booking' AND sg.target_id = b.id) AS signed,
           bs.display_name AS butler_name, b.created_at, b.visit_group_id, g.group_no, b.close_reason
    FROM group_bookings b
    LEFT JOIN group_packages p ON p.id = b.package_id
    LEFT JOIN ticket_types tt ON tt.id = b.ticket_type_id
    LEFT JOIN staff bs ON bs.id = b.butler_id
    LEFT JOIN visit_groups g ON g.id = b.visit_group_id
    WHERE b.store_id = ${currentStoreId()} ${where}`;
}

export async function listBookings(db: Db, o: { date: string; q: string; all: boolean; open?: boolean }): Promise<GroupBookingSummary[]> {
  const like = `%${o.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  // 还没结束的（1205-07、1206-02）：预订着、接待中，而且不是「人都发齐了、都结账离场」（那样的算已结束，@shared 的 groupBookingShownStatus 同一个口径）
  const live = db`(b.status IN ('reserved', 'in_progress')
                   AND NOT (b.status = 'in_progress'
                            AND (SELECT count(*) FROM visits v WHERE v.group_booking_id = b.id AND v.status <> 'cancelled') >= b.expected_count
                            AND NOT EXISTS (SELECT 1 FROM visits v WHERE v.group_booking_id = b.id AND v.status = 'open')))`;
  const rows = await bookingRows(
    db,
    db`AND ${
      o.open
        ? // 发卡台「团队」（1205-07）：全部没结束的团（跨天到店的也在），今天以后的预订不列
          db`b.business_date <= ${o.date} AND ${live}`
        : // 团队预订页：按日期看；不勾「连已结束、已取消的」时只列没结束的（1206-02：都离场的不再当接待中列着）
          db`b.business_date = ${o.date} ${o.all ? db`` : db`AND ${live}`}`
    }
       ${o.q ? db`AND (b.team_name ILIKE ${like} OR b.leader_name ILIKE ${like} OR b.booking_no ILIKE ${like} OR b.leader_phone LIKE ${like})` : db``}
       ORDER BY ${live} DESC, b.business_date DESC, b.id`,
  );
  return rows.map(toSummary);
}

export async function getBooking(db: Db, id: number): Promise<GroupBookingDetail> {
  const [row] = await bookingRows(db, db`AND b.id = ${id}`);
  if (!row) throw notFound('团队预订不存在，请刷新');
  const visits = await db<
    {
      visitId: number;
      visitNo: string;
      tagCode: string;
      zone: 'male' | 'female' | 'child';
      status: 'open' | 'settled' | 'cancelled';
      guestLabel: string;
      memberName: string | null;
      master: boolean;
      checkedInAt: string;
      leftEarly: boolean;
    }[]
  >`
    SELECT v.id AS visit_id, v.visit_no, t.code AS tag_code, v.zone, v.status, v.guest_label, m.name AS member_name,
           EXISTS (SELECT 1 FROM visit_groups g WHERE g.master_visit_id = v.id) AS master, v.checked_in_at,
           (v.team_left_at IS NOT NULL) AS left_early
    FROM visits v JOIN hand_tags t ON t.id = v.tag_id LEFT JOIN members m ON m.id = v.member_id
    WHERE v.group_booking_id = ${id}
    ORDER BY (v.status = 'open') DESC, v.id`;
  const signatures = await db<
    { id: number; signerName: string; signerRole: 'team_leader' | 'payer' | 'guest'; path: string; width: number; height: number; terms: string; signedAt: string; operatorName: string }[]
  >`
    SELECT sg.id, sg.signer_name, sg.signer_role, sg.signature_path AS path, sg.width, sg.height, sg.terms_snapshot AS terms, sg.signed_at,
           s.display_name AS operator_name
    FROM visit_signatures sg JOIN staff s ON s.id = sg.operator_id
    WHERE sg.target_type = 'group_booking' AND sg.target_id = ${id} ORDER BY sg.id`;
  const master = visits.find((v) => v.master && v.status !== 'cancelled');
  return {
    ...toSummary(row),
    visitGroupId: row.visitGroupId === null ? null : Number(row.visitGroupId),
    groupNo: row.groupNo,
    masterTagCode: master?.tagCode ?? null,
    visits: visits.map((v) => ({ ...v, visitId: Number(v.visitId) })),
    signatures: signatures.map((s) => ({ ...s, id: Number(s.id) })),
    closeReason: row.closeReason,
  };
}

/** 发牌时锁住的团队预订 */
export interface LockedGroupBooking {
  id: number;
  bookingNo: string;
  teamName: string;
  businessDate: string;
  expectedCount: number;
  status: GroupBookingStatus;
  payMode: GroupPayMode;
  rules: GroupCoverRules;
  visitGroupId: number | null;
}

/** 锁住一张团队预订（发牌、改、调人数、结束、取消、签字都先锁它） */
export async function lockGroupBooking(tx: Tx, id: number): Promise<LockedGroupBooking> {
  const [b] = await tx<(Omit<LockedGroupBooking, 'rules'> & { masterCoverRules: Partial<GroupCoverRules> })[]>`
    SELECT id, booking_no, team_name, business_date::text AS business_date, expected_count, status, pay_mode, master_cover_rules, visit_group_id
    FROM group_bookings WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
  if (!b) throw notFound('团队预订不存在，请刷新');
  const { masterCoverRules, ...rest } = b;
  return { ...rest, id: Number(b.id), visitGroupId: b.visitGroupId === null ? null : Number(b.visitGroupId), rules: rulesOf(masterCoverRules) };
}

/** 这张预订已发了几张（撤销的不算） */
export async function issuedCountOf(tx: Tx, bookingId: number): Promise<number> {
  const [r] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM visits WHERE group_booking_id = ${bookingId} AND status <> 'cancelled'`;
  return Number(r!.n);
}

/** 按预订发这一批之前的核对：预订还在接待、是今天的、发了不超人数 */
export async function assertGroupIssuable(tx: Tx, b: LockedGroupBooking, count: number, date: string) {
  if (b.status === 'cancelled') throw conflict('GROUP_BOOKING_CLOSED', `团队「${b.teamName}」的预订已取消，不能再发牌`);
  if (b.status === 'completed') throw conflict('GROUP_BOOKING_CLOSED', `团队「${b.teamName}」已结束接待，不能再续发；要再发请先在预订里重新打开（或新建一张）`);
  // 1205-07：团队成员可能跨天到店，没结束的团过了预订那天照样能续发；还没到预订那天的不能发
  if (b.businessDate > date) throw unprocessable('GROUP_BOOKING_NOT_TODAY', `团队「${b.teamName}」预订的是 ${b.businessDate}，还没到（今天 ${date}），请先改预订的日期`);
  const issued = await issuedCountOf(tx, b.id);
  if (issued + count > b.expectedCount) {
    throw unprocessable(
      'GROUP_COUNT_EXCEEDED',
      `团队「${b.teamName}」预订 ${b.expectedCount} 人、已发 ${issued} 张，这一批 ${count} 张超出 ${issued + count - b.expectedCount} 张；人多了请先「调人数」并写原因`,
      { expected: b.expectedCount, issued, remaining: Math.max(0, b.expectedCount - issued) },
    );
  }
}

/** 按预订发完这一批：来访记上预订；同行组记上预订、主手牌（新组的第一位）、买单方式；预订改成接待中、记上同行组 */
export async function linkGroupIssue(tx: Tx, b: LockedGroupBooking, o: { groupId: number; visitIds: number[]; at: Date; staffId: number }) {
  await tx`UPDATE visits SET group_booking_id = ${b.id} WHERE id IN ${tx(o.visitIds)}`;
  await tx`
    UPDATE visit_groups SET group_booking_id = ${b.id}, master_visit_id = ${o.visitIds[0]!}, pay_mode = ${b.payMode}, master_cover_rules = ${tx.json(b.rules as never)}
    WHERE id = ${o.groupId} AND group_booking_id IS NULL`;
  await tx`
    UPDATE group_bookings SET status = 'in_progress', visit_group_id = ${o.groupId}, updated_by = ${o.staffId}, updated_at = ${o.at}
    WHERE id = ${b.id}`;
}

/** 按预订续发时并进哪一位（主手牌还在店就是主手牌，否则在店的第一位）；这个团没人在店了为空（另建一组，第一位当主手牌） */
export async function groupJoinTarget(tx: Tx, b: LockedGroupBooking): Promise<number | null> {
  if (b.visitGroupId === null) return null;
  const [v] = await tx<{ id: number }[]>`
    SELECT v.id FROM visits v JOIN visit_groups g ON g.id = v.group_id
    WHERE v.group_id = ${b.visitGroupId} AND v.status = 'open'
    ORDER BY (v.id = g.master_visit_id) DESC, v.id LIMIT 1`;
  return v ? Number(v.id) : null;
}

async function resolvePackage(tx: Tx, id: number | null) {
  if (id === null) return null;
  const [p] = await tx<
    {
      id: number;
      name: string;
      active: boolean;
      ticketTypeId: number | null;
      defaultPayMode: GroupPayMode;
      coverTicket: boolean;
      includedItemIds: number[];
      includedCategories: string[];
      selfPayItemIds: number[];
    }[]
  >`
    SELECT id, name, active, ticket_type_id, default_pay_mode, cover_ticket, included_item_ids, included_categories, self_pay_item_ids
    FROM group_packages WHERE id = ${id} AND store_id = ${currentStoreId()}`;
  if (!p) throw unprocessable('PACKAGE_NOT_FOUND', '选的套餐不存在，请刷新后重选');
  return {
    id: Number(p.id),
    name: p.name,
    active: p.active,
    ticketTypeId: p.ticketTypeId === null ? null : Number(p.ticketTypeId),
    payMode: p.defaultPayMode,
    rules: rulesOf({ coverTicket: p.coverTicket, includedItemIds: p.includedItemIds, includedCategories: p.includedCategories, selfPayItemIds: p.selfPayItemIds }),
  };
}

async function assertButler(tx: Tx, id: number | null) {
  if (id === null) return;
  const [s] = await tx<{ id: number }[]>`SELECT id FROM staff WHERE id = ${id}`;
  if (!s) throw unprocessable('STAFF_NOT_FOUND', '选的管家不存在，请刷新后重选');
}

interface NewBooking {
  key: string;
  /** 原请求的摘要（导入的一批共用整批的） */
  requestHash: string;
  source: 'butler' | 'walkin';
  businessDate: string;
  teamName: string;
  leaderName: string;
  leaderPhone: string;
  expectedCount: number;
  packageId: number | null;
  ticketTypeId?: number | null;
  payMode?: GroupPayMode;
  rules?: GroupCoverRules;
  specialRequirements: string;
  butlerId: number | null;
}

/** 写一张新预订（调用方已开事务）；返回新的 id */
async function insertBooking(tx: Tx, b: NewBooking, ctx: OpContext, at: Date): Promise<number> {
  const pkg = await resolvePackage(tx, b.packageId);
  if (pkg && !pkg.active) throw unprocessable('PACKAGE_INACTIVE', `套餐「${pkg.name}」已停用，请换一个`);
  const ticketTypeId = b.ticketTypeId !== undefined ? b.ticketTypeId : (pkg?.ticketTypeId ?? null);
  await assertTicketType(tx, ticketTypeId);
  await assertButler(tx, b.butlerId);
  const payMode = b.payMode ?? pkg?.payMode ?? 'all_master';
  const rules = b.rules ?? pkg?.rules ?? EMPTY_COVER_RULES;
  const bookingNo = await nextDocNo(tx, 'group_booking', 'TD', b.businessDate);
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO group_bookings (booking_no, business_date, team_name, leader_name, leader_phone, expected_count, package_id, ticket_type_id, pay_mode,
                                master_cover_rules, special_requirements, source, butler_id, client_key, request_hash, created_by, created_at, updated_by, updated_at)
    VALUES (${bookingNo}, ${b.businessDate}, ${b.teamName}, ${b.leaderName}, ${b.leaderPhone}, ${b.expectedCount}, ${b.packageId}, ${ticketTypeId}, ${payMode},
            ${tx.json(rules as never)}, ${b.specialRequirements}, ${b.source}, ${b.butlerId}, ${b.key}, ${b.requestHash}, ${ctx.actor.id}, ${at}, ${ctx.actor.id}, ${at})
    RETURNING id`;
  return Number(row!.id);
}

/** 新建一张预订：管家部录入（要「团队预订」权限）或发卡台现场新建（今天的，接待发牌权限就行）。同一编号重提返回同一张 */
export async function createBooking(deps: Deps, raw: unknown, ctx: OpContext): Promise<GroupBookingDetail> {
  const input = parse(CreateBookingInput, raw);
  const manage = can(ctx.actor, 'group.manage');
  if (input.source === 'butler' && !manage) throw forbidden('录入团队预订要「团队预订」权限；现场来的团队请在发卡台「团队」页签现场新建');
  if (input.source === 'walkin' && !manage && !can(ctx.actor, 'frontdesk.operate')) throw forbidden('现场新建团队要「接待发牌」权限');
  // 同一编号只认原样重提：按整份原请求的摘要比（Codex 审查 c9f0843：只比团队名，改了别的再提会悄悄返回原来那张）
  const requestHash = hashRequest({ ...input, clientKey: undefined });
  const id = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const [prior] = await tx<{ id: number; requestHash: string; createdBy: number }[]>`
      SELECT id, request_hash, created_by FROM group_bookings WHERE client_key = ${input.clientKey}`;
    if (prior) {
      if (prior.requestHash !== requestHash || Number(prior.createdBy) !== ctx.actor.id) throw conflict('IDEMPOTENCY_MISMATCH', '这个操作编号已用于另一张预订，请刷新后重新填写');
      return Number(prior.id);
    }
    const at = ctx.at ?? new Date();
    const today = await businessDate(tx, deps, at);
    if (input.source === 'walkin' && input.businessDate !== today) throw badRequest(`现场新建的团队只能是今天（${today}）的`);
    if (input.businessDate < today) throw badRequest('不能建今天以前的预订');
    let id: number;
    try {
      id = await insertBooking(tx, { ...input, key: input.clientKey, requestHash, ...(input.rules ? { rules: normRules(input.rules) } : { rules: undefined }) }, ctx, at);
    } catch (e) {
      if (isUniqueViolation(e, 'group_bookings_client_key_key')) throw conflict('IN_PROGRESS', '这张预订正在保存，请稍后刷新');
      throw e;
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'group_booking_created',
      targetType: 'group_booking',
      targetId: id,
      detail: { source: input.source, businessDate: input.businessDate, teamName: input.teamName, leaderName: input.leaderName, expectedCount: input.expectedCount, packageId: input.packageId },
      ip: ctx.ip,
      businessDate: today,
    });
    return id;
  });
  return getBooking(deps.sql, id);
}

/** 改预订：还没发牌的什么都能改；发过牌的买单方式、套餐、票种不能改（同行组已照它记下），人数不能少于已发的 */
export async function updateBooking(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<GroupBookingDetail> {
  const input = parse(UpdateBookingInput, raw);
  const rules = normRules(input.rules);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const b = await lockGroupBooking(tx, id);
    if (b.status === 'completed' || b.status === 'cancelled') throw conflict('GROUP_BOOKING_CLOSED', `这张预订${b.status === 'completed' ? '已结束接待' : '已取消'}，不能再改`);
    const [cur] = await tx<{ packageId: number | null; ticketTypeId: number | null }[]>`SELECT package_id, ticket_type_id FROM group_bookings WHERE id = ${id}`;
    const issued = await issuedCountOf(tx, id);
    const at = ctx.at ?? new Date();
    if (issued > 0) {
      const same =
        input.payMode === b.payMode &&
        JSON.stringify(rules) === JSON.stringify(b.rules) &&
        (input.packageId ?? null) === (cur!.packageId === null ? null : Number(cur!.packageId)) &&
        (input.ticketTypeId ?? null) === (cur!.ticketTypeId === null ? null : Number(cur!.ticketTypeId));
      if (!same) throw conflict('GROUP_BOOKING_ISSUED', '已经发过牌，买单方式、套餐、票种不能再改（同行组已照它记下）；只改人数、负责人、特殊要求');
      if (input.businessDate !== b.businessDate) throw conflict('GROUP_BOOKING_ISSUED', '已经发过牌，日期不能再改');
      if (input.expectedCount < issued) throw unprocessable('GROUP_COUNT_BELOW_ISSUED', `已经发了 ${issued} 张，人数不能少于 ${issued}`);
    } else {
      const today = await businessDate(tx, deps, at);
      if (input.businessDate < today) throw badRequest('不能改到今天以前');
      const pkg = await resolvePackage(tx, input.packageId);
      if (pkg && !pkg.active && pkg.id !== (cur!.packageId === null ? null : Number(cur!.packageId))) throw unprocessable('PACKAGE_INACTIVE', `套餐「${pkg.name}」已停用，请换一个`);
      await assertTicketType(tx, input.ticketTypeId);
    }
    await assertButler(tx, input.butlerId);
    await tx`
      UPDATE group_bookings SET business_date = ${input.businessDate}, team_name = ${input.teamName}, leader_name = ${input.leaderName},
             leader_phone = ${input.leaderPhone}, expected_count = ${input.expectedCount}, package_id = ${input.packageId}, ticket_type_id = ${input.ticketTypeId},
             pay_mode = ${input.payMode}, master_cover_rules = ${tx.json(rules as never)}, special_requirements = ${input.specialRequirements},
             butler_id = ${input.butlerId}, updated_by = ${ctx.actor.id}, updated_at = ${at}
      WHERE id = ${id}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'group_booking_updated',
      targetType: 'group_booking',
      targetId: id,
      detail: { bookingNo: b.bookingNo, ...input, rules },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
  });
  return getBooking(deps.sql, id);
}

/** 调人数（现场多来、少来）：不能少于已发的；写原因，记进操作记录 */
export async function adjustCount(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<GroupBookingDetail> {
  const input = parse(CountInput, raw);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const b = await lockGroupBooking(tx, id);
    if (b.status === 'completed' || b.status === 'cancelled') throw conflict('GROUP_BOOKING_CLOSED', `这张预订${b.status === 'completed' ? '已结束接待' : '已取消'}，不能再调人数`);
    if (b.expectedCount === input.expectedCount) return;
    const issued = await issuedCountOf(tx, id);
    if (input.expectedCount < issued) throw unprocessable('GROUP_COUNT_BELOW_ISSUED', `已经发了 ${issued} 张，人数不能少于 ${issued}`);
    const at = ctx.at ?? new Date();
    await tx`UPDATE group_bookings SET expected_count = ${input.expectedCount}, updated_by = ${ctx.actor.id}, updated_at = ${at} WHERE id = ${id}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'group_booking_count',
      targetType: 'group_booking',
      targetId: id,
      detail: { bookingNo: b.bookingNo, teamName: b.teamName, from: b.expectedCount, to: input.expectedCount, issued, reason: input.reason },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
  });
  return getBooking(deps.sql, id);
}

/**
 * 结束接待（不再续发；在店的照旧结账）或取消（没发过牌才能取消，要写原因）。
 * 带操作编号（1206-02，记在预订的 close_key 上，迁移 863）：同一编号原样重提返回这张预订、不再办一次；
 * 编号用在别的预订、或另一种操作上的拒绝。结束、取消都是终态，别人已经办成同一种的也按办好了算（不带编号的旧请求只按这一条判断）。
 * 加锁：只锁团队预订这一行（先锁行再查编号，同一编号并发的两次排队）
 */
export async function closeBooking(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<GroupBookingDetail> {
  const input = parse(CloseInput, raw);
  if (input.action === 'cancel' && !can(ctx.actor, 'group.manage')) throw forbidden('取消团队预订要「团队预订」权限');
  if (input.action === 'cancel' && input.reason.length < 2) throw badRequest('请写明取消的原因（至少 2 个字）');
  const key = input.clientKey ?? null;
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const b = await lockGroupBooking(tx, id);
    const want: GroupBookingStatus = input.action === 'cancel' ? 'cancelled' : 'completed';
    if (key) {
      const [used] = await tx<{ id: number; status: GroupBookingStatus }[]>`SELECT id, status FROM group_bookings WHERE close_key = ${key}`;
      if (used) {
        if (Number(used.id) !== id || used.status !== want) throw conflict('IDEMPOTENCY_MISMATCH', '这个操作编号已用于另一次结束 / 取消，请刷新后重新操作');
        return;
      }
    }
    if (b.status === want) return;
    if (b.status === 'completed' || b.status === 'cancelled') throw conflict('GROUP_BOOKING_CLOSED', `这张预订${b.status === 'completed' ? '已结束接待' : '已取消'}`);
    const issued = await issuedCountOf(tx, id);
    if (input.action === 'cancel' && issued > 0) throw conflict('GROUP_BOOKING_ISSUED', `已经发了 ${issued} 张，不能取消；人都走了以后点「结束接待」`);
    const at = ctx.at ?? new Date();
    try {
      await tx`
        UPDATE group_bookings SET status = ${want}, closed_by = ${ctx.actor.id}, closed_at = ${at}, close_reason = ${input.reason || null},
               close_key = ${key}, updated_by = ${ctx.actor.id}, updated_at = ${at}
        WHERE id = ${id}`;
    } catch (e) {
      // 同一个编号同时发给了两张预订：唯一索引兜底，后到的拒绝
      if (isUniqueViolation(e, 'group_bookings_close_key_uq')) throw conflict('IDEMPOTENCY_MISMATCH', '这个操作编号已用于另一次结束 / 取消，请刷新后重新操作');
      throw e;
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: input.action === 'cancel' ? 'group_booking_cancelled' : 'group_booking_completed',
      targetType: 'group_booking',
      targetId: id,
      detail: { bookingNo: b.bookingNo, teamName: b.teamName, issued, reason: input.reason },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
  });
  return getBooking(deps.sql, id);
}

const MasterInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  visitId: z.number('请选一张手牌').int().positive('请选一张手牌'),
});

/**
 * 换主手牌（1205-06，店主 2026-12-05：主手牌单独设置，不默认第一位）：团里在店、没先离场的哪一张都能设成主手牌。
 * 主手牌已经先离场（收了全团预付）的不换。带操作编号（group_master，迁移 857）：同一编号原样重提返回第一次的结果，
 * 不会在别人改过以后又改回去（Codex #245）。加锁：团队预订 → 同行组 → 新旧主手牌的来访（与按预订发牌、团队离场同一个顺序）
 */
export async function setGroupMaster(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<GroupBookingDetail> {
  const input = parse(MasterInput, raw);
  const requestHash = hashRequest({ op: 'group_master', bookingId: id, visitId: input.visitId });
  await runIdempotent(deps, { key: input.clientKey, opType: 'group_master', requestHash }, async (tx) => {
    const b = await lockGroupBooking(tx, id);
    if (b.status === 'completed' || b.status === 'cancelled') throw conflict('GROUP_BOOKING_CLOSED', `这张预订${b.status === 'completed' ? '已结束接待' : '已取消'}，不能再换主手牌`);
    if (b.visitGroupId === null) throw conflict('GROUP_NOT_ISSUED', '这个团还没发牌，发了牌再设主手牌');
    await lockGroups(tx, [b.visitGroupId]);
    const [g] = await tx<{ masterVisitId: number | null }[]>`SELECT master_visit_id FROM visit_groups WHERE id = ${b.visitGroupId}`;
    const old = g?.masterVisitId === null || g?.masterVisitId === undefined ? null : Number(g.masterVisitId);
    const locked = await lockVisits(tx, old === null || old === input.visitId ? [input.visitId] : [input.visitId, old]);
    const to = locked.get(input.visitId)!;
    if (to.groupId !== b.visitGroupId || to.status !== 'open') throw conflict('VISIT_CHANGED', '这张手牌不在这个团里，或已经结账离店，请刷新');
    if (old !== input.visitId) {
      const [left] = await tx<{ id: number; code: string }[]>`
        SELECT v.id, h.code FROM visits v JOIN hand_tags h ON h.id = v.tag_id
        WHERE v.id IN ${tx(old === null ? [input.visitId] : [input.visitId, old])} AND v.team_left_at IS NOT NULL AND v.status = 'open' ORDER BY v.id LIMIT 1`;
      if (left) throw conflict('TEAM_MEMBER_LEFT', Number(left.id) === input.visitId ? `手牌 ${left.code} 已经先离场了，不能当主手牌` : `主手牌 ${left.code} 已经先离场（收了全团预付），不能再换`);
      const at = ctx.at ?? new Date();
      await tx`UPDATE visit_groups SET master_visit_id = ${input.visitId} WHERE id = ${b.visitGroupId}`;
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'group_master_changed',
        targetType: 'group_booking',
        targetId: id,
        detail: { bookingNo: b.bookingNo, teamName: b.teamName, groupId: b.visitGroupId, from: old, to: input.visitId },
        ip: ctx.ip,
        businessDate: await businessDate(tx, deps, at),
      });
    }
    await saveKey(tx, input.clientKey, 'group_master', requestHash, input.visitId, ctx.actor.id);
    return input.visitId;
  });
  return getBooking(deps.sql, id);
}

/** 负责人签字：确认内容由服务端按此刻的预订生成；同一编号重提返回第一次的结果 */
export async function signBooking(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<GroupBookingDetail> {
  const input = parse(SignInput, raw);
  const requestHash = hashRequest({ ...input, clientKey: undefined, bookingId: id });
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const b = await lockGroupBooking(tx, id);
    const [prior] = await tx<{ targetId: number; operatorId: number; requestHash: string }[]>`
      SELECT target_id, operator_id, request_hash FROM visit_signatures WHERE client_key = ${input.clientKey}`;
    if (prior) {
      if (Number(prior.targetId) !== id || Number(prior.operatorId) !== ctx.actor.id || prior.requestHash !== requestHash)
        throw conflict('IDEMPOTENCY_MISMATCH', '这个操作编号已用于另一次签字，请清掉重签');
      return;
    }
    if (b.status === 'cancelled') throw conflict('GROUP_BOOKING_CLOSED', '这张预订已取消，不能再签字');
    const [summary] = await bookingRows(tx, tx`AND b.id = ${id}`);
    const terms = signatureTerms(toSummary(summary!));
    const at = ctx.at ?? new Date();
    let sigId: number;
    try {
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO visit_signatures (target_type, target_id, signer_role, signer_name, signature_path, width, height, terms_snapshot, client_key, request_hash, operator_id, signed_at)
        VALUES ('group_booking', ${id}, 'team_leader', ${input.signerName}, ${input.path}, ${input.width}, ${input.height}, ${terms}, ${input.clientKey}, ${requestHash}, ${ctx.actor.id}, ${at})
        RETURNING id`;
      sigId = Number(row!.id);
    } catch (e) {
      if (isUniqueViolation(e, 'visit_signatures_client_key_key')) throw conflict('IN_PROGRESS', '这次签字正在保存，请稍后刷新');
      throw e;
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'group_booking_signed',
      targetType: 'group_booking',
      targetId: id,
      detail: { bookingNo: b.bookingNo, teamName: b.teamName, signatureId: sigId, signerName: input.signerName },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
  });
  return getBooking(deps.sql, id);
}

/** 批量导入（管家部从表格贴进来）：全部核对过才一起写，有一行不对整批不写，报第几行哪里不对。同一编号重提返回第一次写的那几张 */
export async function importBookings(deps: Deps, raw: unknown, ctx: OpContext): Promise<{ replayed: boolean; bookings: GroupBookingSummary[] }> {
  const input = parse(ImportInput, raw);
  const rows = input.rows.map((r, i) => {
    const got = ImportRow.safeParse(r);
    if (!got.success) throw badRequest(`第 ${i + 1} 行：${got.error.issues[0]?.message ?? '格式不对'}`, { row: i + 1 });
    return got.data;
  });
  const keys = rows.map((_, i) => derivedKey(input.clientKey, `import:${i}`));
  // 整批的摘要：每张都记它，重提时这批的张数、内容、经办人都要和第一次一样（Codex 审查 c9f0843）
  const requestHash = hashRequest({ import: rows });
  const out = await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const prior = await tx<{ id: number; requestHash: string; createdBy: number }[]>`
      SELECT id, request_hash, created_by FROM group_bookings WHERE client_key IN ${tx(keys)} ORDER BY id`;
    if (prior.length) {
      if (prior.length !== keys.length || prior.some((p) => p.requestHash !== requestHash || Number(p.createdBy) !== ctx.actor.id))
        throw conflict('IDEMPOTENCY_MISMATCH', '这个操作编号已用于另一批导入，请刷新后重新导入');
      return { replayed: true, ids: prior.map((p) => Number(p.id)) };
    }
    const at = ctx.at ?? new Date();
    const today = await businessDate(tx, deps, at);
    const codes = [...new Set(rows.map((r) => r.packageCode).filter(Boolean))];
    const pkgs = codes.length
      ? await tx<{ id: number; code: string; active: boolean }[]>`SELECT id, code, active FROM group_packages WHERE store_id = ${currentStoreId()} AND code IN ${tx(codes)}`
      : [];
    const byCode = new Map(pkgs.map((p) => [p.code, p]));
    const ids: number[] = [];
    for (const [i, r] of rows.entries()) {
      if (r.businessDate < today) throw badRequest(`第 ${i + 1} 行：日期 ${r.businessDate} 在今天以前`, { row: i + 1 });
      const pkg = r.packageCode ? byCode.get(r.packageCode) : null;
      if (r.packageCode && !pkg) throw badRequest(`第 ${i + 1} 行：没有编号为 ${r.packageCode} 的套餐`, { row: i + 1 });
      if (pkg && !pkg.active) throw badRequest(`第 ${i + 1} 行：套餐 ${r.packageCode} 已停用`, { row: i + 1 });
      ids.push(
        await insertBooking(
          tx,
          {
            key: keys[i]!,
            requestHash,
            source: 'butler',
            businessDate: r.businessDate,
            teamName: r.teamName,
            leaderName: r.leaderName,
            leaderPhone: r.leaderPhone,
            expectedCount: r.expectedCount,
            packageId: pkg ? Number(pkg.id) : null,
            specialRequirements: r.specialRequirements,
            butlerId: null,
          },
          ctx,
          at,
        ),
      );
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'group_booking_imported',
      targetType: 'group_booking',
      targetId: ids[0]!,
      detail: { count: ids.length, ids },
      ip: ctx.ip,
      businessDate: today,
    });
    return { replayed: false, ids };
  });
  const list = await bookingRows(deps.sql, deps.sql`AND b.id IN ${deps.sql(out.ids)} ORDER BY b.id`);
  return { replayed: out.replayed, bookings: list.map(toSummary) };
}

// ───────────────────────── 端口 ─────────────────────────

const ListQuery = z.object({
  date: z.string().regex(ISO_DATE, '日期格式不对').optional(),
  q: z.string().trim().max(32).default(''),
  all: z.enum(['0', '1']).default('0'),
  /** 1205-07：发卡台「团队」列全部没结束的团（跨天的也在） */
  open: z.enum(['0', '1']).default('0'),
});

const PackageListQuery = z.object({ all: z.enum(['0', '1']).default('0') });

export function registerGroupRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  // 套餐：管家部、值班经理以上维护；发卡台现场新建团队要能选套餐，看得到在用的
  app.get('/api/group-packages', { preHandler: guardAny('group.manage', 'frontdesk.operate') }, async (req) => {
    const all = parse(PackageListQuery, req.query).all === '1' && can(req.actor, 'group.manage');
    return listPackages(sql, all);
  });
  app.get('/api/group-packages/options', { preHandler: guard('group.manage') }, async () => packageOptions(sql));
  app.post('/api/group-packages', { preHandler: guard('group.manage') }, async (req) => savePackage(deps, null, req.body, ctxOf(req)));
  app.put('/api/group-packages/:id', { preHandler: guard('group.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return savePackage(deps, id, req.body, ctxOf(req));
  });

  // 预订：列表默认今天、只列还在接待的（all=1 连结束、取消的）
  app.get('/api/group-bookings', { preHandler: guardAny('group.manage', 'frontdesk.read') }, async (req) => {
    const q = parse(ListQuery, req.query);
    const date = q.date ?? (await businessDate(sql, deps, new Date()));
    return { date, bookings: await listBookings(sql, { date, q: q.q, all: q.all === '1', open: q.open === '1' }) };
  });
  // 2026-12-04 收银需求 10：团队手牌的套餐与备注（收银台、点单页；只读）
  app.get('/api/frontdesk/visits/:id/team', { preHandler: guardAny('frontdesk.read', 'dining.order') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return { team: await teamCardOf(sql, id) };
  });
  app.get('/api/group-bookings/:id', { preHandler: guardAny('group.manage', 'frontdesk.read') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return getBooking(sql, id);
  });
  app.post('/api/group-bookings', { preHandler: guardAny('group.manage', 'frontdesk.operate') }, async (req) => createBooking(deps, req.body, ctxOf(req)));
  app.post('/api/group-bookings/import', { preHandler: guard('group.manage') }, async (req) => importBookings(deps, req.body, ctxOf(req)));
  app.put('/api/group-bookings/:id', { preHandler: guard('group.manage') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return updateBooking(deps, id, req.body, ctxOf(req));
  });
  // 现场调人数、结束接待、负责人签字：发卡台接待的人就能办（取消预订在函数里再核对「团队预订」权限）
  app.post('/api/group-bookings/:id/count', { preHandler: guardAny('group.manage', 'frontdesk.operate') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return adjustCount(deps, id, req.body, ctxOf(req));
  });
  app.post('/api/group-bookings/:id/close', { preHandler: guardAny('group.manage', 'frontdesk.operate') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return closeBooking(deps, id, req.body, ctxOf(req));
  });
  app.post('/api/group-bookings/:id/master', { preHandler: guard('frontdesk.operate') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return setGroupMaster(deps, id, req.body, ctxOf(req));
  });
  app.post('/api/group-bookings/:id/signatures', { preHandler: guardAny('group.manage', 'frontdesk.operate') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return signBooking(deps, id, req.body, ctxOf(req));
  });
}
