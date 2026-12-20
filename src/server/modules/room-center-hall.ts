// 福田店整改批次 4（2026-11-26《福田店餐饮与房态中心整改需求文档》，docs/FUTIAN_1126.md）：
//   · FT-14 同一工位多项目：房间里已经登记的客人再加一个项目（另一位技师同时做），各自一张钟单、各自计费与业绩；
//   · FT-15 休息大厅分区：后台增删改分区，把床位（休息大厅一类的空间）归到分区里；
//   · FT-17 ②③ 零售与杂项：房间里的客人挂零售商品（香烟、扑克……）、杂项费（清洁费……），项目在后台价目里维护，分类在「房态中心规则」里设；
//     手动金额的杂项要「手动输入金额」权限；
//   · FT-18 虫洞位：下单三步（手牌、性别、虫洞号；费用按后台设的项目挂到手牌上），清洁时段里没人的虫洞是待清、外面是空闲；客人离开或结账离店就空出来。
// 加锁顺序（docs/LOCKING.md 第 1 节「房态中心」）：加项目、零售杂项 = 房态行 → 来访 → 账单 → 技师队列（postChargesTx）；
// 虫洞入住 = 房态行 → 来访 → 账单（postChargesTx）→ 虫洞使用单；虫洞离开 = 房态行 → 虫洞使用单。

import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { PRICE_TIERS } from '@shared/catalog';
import { normalizeTagCode, TAG_CODE_PATTERN } from '@shared/frontdesk';
import { can } from '@shared/permissions';
import { BED_NO_RE, bedLabel, isLobbyBusinessType, MAX_SELLER_NO, normalizeBedNo, type HallBedSaved, type HallZonesAdmin, type RoomCard } from '@shared/room-center';
import { inCleanWindow, isWormholeType, type RoomCenterRules } from '@shared/room-center-rules';
import { CORKAGE_CATEGORY } from '@shared/room-fees';
import { CALL_TYPES } from '@shared/technicians';
import { isUniqueViolation, type Db, type Tx } from '../db';
import { guard, guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';
import { idParam, parse, positiveCents } from '../lib/validate';
import { PostInput, postChargesTx } from './frontdesk/bills';
import { businessDate, hashRequest, runIdempotent, saveKey } from './frontdesk/common';
import { assertRoomVersion, bumpRoomVersion, logRoomEvent } from './room-center-core';
import { assertRoomCallTypeAllowed, lockBookingsForRoomTx, prepareRoomBookingTx } from './room-center-bookings';
import { loadRoomCenterRules } from './room-center-fees';
import { HOTEL_ELSEWHERE, openRooms, recordBillLineSellerTx, roomCategoryOf, roomOf, runRoomOp } from './room-center-ops';
import { feePlansByCategory } from './room-fee-plans';
import { assertNotFenced, lockOpKey } from '../lib/fences';
import { setTxTimeouts } from '../lib/tx';
import { erpOpAbandoned } from './erp-ops';
import { lockLedger } from './spaces';

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');

// ───────────────────────── FT-14 同一工位加项目 ─────────────────────────

export const AddItemInput = z.object({
  clientKey,
  visitId: z.number('请选择是哪位客人').int().positive(),
  itemId: z.number('请选择项目').int().positive('请选择项目'),
  tier: z.enum(PRICE_TIERS, '档次不正确').optional(),
  quantity: z.number().int().min(1).max(9).default(1),
  technicianId: z.number('请选择技师').int().positive('请选择技师'),
  callType: z.enum(CALL_TYPES, '上钟方式应为轮钟、点钟或扩钟'),
  skipReason: z.string().trim().max(100).optional(),
  /** 店主 2026-12-16：关联的技师预约（已到店或待使用） */
  bookingId: z.number('预约编号不正确').int().positive().optional(),
  start: z.enum(['now', 'later']).default('now'),
  expectedTotal: positiveCents('本次合计'),
  /** 店主 2026-12-19：房内加项目时独立指定的出单员工号（选填，留空默认继承首单开单员）；不带时与升级前请求摘要一致 */
  sellerNo: z.string('出单员的工号不正确').trim().max(MAX_SELLER_NO, `工号最多 ${MAX_SELLER_NO} 位`).optional(),
  /**
   * 店主 2026-12-19（docs/CRM_ROOM_FLOW.md 第 73 节）：区分「加项目」（add，须房内该客人已有进行中项目）与
   * 房内无进行中项目时的「安排项目」（arrange，如只开房、大厅只休息、原项目已全下钟未退房）。不带时照旧兼容
   */
  mode: z.enum(['add', 'arrange']).optional(),
});

/**
 * 同一工位加项目（FT-14）与已开房无进行中项目时的「安排项目」（店主 2026-12-19）：这间房里已经登记的这位客人再做一个项目——
 * 另建一张钟单，各自计费、各自算业绩。挂账、派钟与登记同一条路（postChargesTx），钟单记在这间房里；不另开登记单（退房时一起看）
 */
export async function addRoomItem(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(AddItemInput, raw);
  const { clientKey: key, mode, sellerNo, ...payload } = input;
  // 不带 mode / sellerNo 时沿用旧摘要，避免升级过渡期在途请求重提误判冲突
  const requestHash = hashRequest({
    op: 'room_add_item',
    spaceId,
    ...payload,
    ...(mode !== undefined ? { mode } : {}),
    ...(sellerNo !== undefined ? { sellerNo } : {}),
  });
  await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const today = await businessDate(tx, deps, at);
    const lockedBookings = await lockBookingsForRoomTx(tx, [input.bookingId]);
    const x = roomOf(await openRooms(tx, today, [spaceId]), spaceId);
    if (x.kind === 'hotel') throw unprocessable('ROOM_NOT_SERVICE', HOTEL_ELSEWHERE);
    const guest = x.room.guests.find((g) => Number(g.visit.id) === input.visitId && g.registration !== null);
    if (!guest) throw conflict('GUEST_NOT_IN_ROOM', `这位客人没有登记在 ${x.label}（可能刚退房或换了房），请刷新`);
    // 候排（8.2.37 5.1，还没排技师）：先补排技师，再加项目——否则加出来的钟挂不到这次登记上。
    // 休息的登记（8.3.57 FL5，房11）与只开房（5e-2b）可就地安排项目：加出来的钟补到这张登记单上（只能从空补一次）
    const reg = guest.registration!;
    if (reg.sessionId === null && reg.kind !== 'rest' && reg.kind !== 'room') throw conflict('AWAITING_TECH', `手牌 ${guest.visit.tagCode} 还在候排，请先补排技师再加项目`);
    if (mode === 'add' && !guest.sessions.some((s) => s.status === 'waiting' || s.status === 'serving')) {
      throw conflict('NO_ACTIVE_SESSION', `手牌 ${guest.visit.tagCode} 在 ${x.label} 还没有进行中的项目，不能加项目：请点「安排项目」`);
    }
    const canDispatch = can(ctx.actor, 'technician.dispatch');
    const booking =
      input.bookingId !== undefined
        ? await prepareRoomBookingTx(tx, {
            bookingId: input.bookingId,
            locked: lockedBookings,
            visitId: input.visitId,
            tagCode: guest.visit.tagCode,
            technicianId: input.technicianId,
            callType: input.callType,
            canDispatch,
            actorId: ctx.actor.id,
            at,
            ip: ctx.ip,
          })
        : (assertRoomCallTypeAllowed({ callType: input.callType, technicianId: input.technicianId, booking: null, canDispatch }), null);
    const posted = await postChargesTx(
      tx,
      deps,
      input.visitId,
      parse(PostInput, {
        clientKey: key,
        lines: [{ itemId: input.itemId, quantity: input.quantity, tier: input.tier, technicianId: input.technicianId, callType: input.callType }],
        expectedTotal: input.expectedTotal,
      }),
      { key, requestHash, backfill: null },
      ctx,
      // 8.2.37 5.2：到房核对开着时，加的这一钟也要技师到房核对手牌才开始计时
      {
        session: {
          dispatch: {
            startNow: input.start === 'now',
            skipReason: input.skipReason,
            spaceId,
            tagCheck: (await loadRoomCenterRules(tx)).tagCheck,
            ...(input.bookingId === undefined ? {} : { bookingId: input.bookingId }),
          },
        },
      },
    );
    const line = posted.lines[0]!;
    const [s] = await tx<{ id: number; sessionNo: string; techNo: string; techName: string }[]>`
      SELECT s.id, s.session_no, t.tech_no, t.name AS tech_name FROM bill_lines l JOIN technician_sessions s ON s.id = l.session_id JOIN technicians t ON t.id = s.technician_id
      WHERE l.id = ${line.lineId}`;
    if (!s) throw unprocessable('TECHNICIAN_REQUIRED', `「${line.name}」不是需要技师的项目：零售商品、杂项请用「零售 / 杂项」`);
    if (reg.sessionId === null) {
      const [filled] = await tx<{ id: number }[]>`UPDATE room_registrations SET session_id = ${Number(s.id)} WHERE id = ${Number(reg.id)} AND session_id IS NULL RETURNING id`;
      if (!filled) throw conflict('REGISTRATION_CHANGED', `手牌 ${guest.visit.tagCode} 的登记刚刚变了，请刷新后重试`);
    }
    const customSeller = await recordBillLineSellerTx(tx, { billLineId: line.lineId, sellerNo: input.sellerNo, actorId: ctx.actor.id, at });
    await bumpRoomVersion(tx, [spaceId], ctx.actor.id, at);
    const detail = {
      room: x.label,
      tag: guest.visit.tagCode,
      item: line.name,
      technician: `${s.techNo} 号 ${s.techName}`,
      amount: posted.total,
      sessionNo: s.sessionNo,
      ...(customSeller ? { seller: `${customSeller.no} ${customSeller.name}` } : {}),
      ...(booking ? { bookingNo: booking.bookingNo } : {}),
      ...(mode === 'arrange' ? { arrange: true } : {}),
    };
    await logRoomEvent(tx, { spaceId, kind: 'add_item', registrationId: Number(reg.id), detail, staffId: ctx.actor.id, at });
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'room_center_add_item', targetType: 'space', targetId: spaceId, detail, ip: ctx.ip, businessDate: today });
    return input.visitId;
  });
}

// ───────────────────────── FT-17 零售与杂项 ─────────────────────────

export const GoodsInput = z
  .object({
    clientKey,
    visitId: z.number('请选择是哪位客人').int().positive(),
    lines: z
      .array(z.object({ itemId: z.number().int().positive(), quantity: z.number('数量不对').int().min(1, '数量至少 1').max(99, '一样最多 99') }))
      .max(20)
      .default([]),
    /** 手动金额的杂项费（如清洁费按实际收）：要「手动输入金额」权限 */
    customLines: z
      .array(z.object({ name: z.string().trim().min(1, '请写杂项名称').max(32), amount: positiveCents('金额') }))
      .max(5)
      .default([]),
    expectedTotal: positiveCents('本次合计'),
  })
  .refine((v) => v.lines.length + v.customLines.length > 0, '请至少选一样');

/** 房型「能挂开瓶费」（FJ26，3d-3）：按这一刻房型的收费方案看；没归到房型的房不能挂 */
async function corkageRoom(db: Db, space: { businessType: string; roomCategoryId: number | null }): Promise<boolean> {
  const cat = await roomCategoryOf(db, space);
  return cat.key.startsWith('c') && (await feePlansByCategory(db)).get(Number(cat.key.slice(1)))?.corkage === true;
}

/**
 * 零售与杂项（FT-17 ②③）：挂到这间房里一位客人的手牌账单上（与前台挂账同一条路）。只能挂后台设的几个分类里、不要技师的项目；
 * 手动金额要「手动输入金额」权限。
 * 开瓶费（第 3 批 3d-3，FJ26）走同一条路：房型「能挂开瓶费」的房另外能挂分类是「开瓶费」的项目（CORKAGE_CATEGORY），别的房拒绝
 */
export async function postRoomGoods(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(GoodsInput, raw);
  if (input.customLines.length && !can(ctx.actor, 'consume.customAmount')) throw forbidden('当前岗位不能手动输入金额，请从项目里选');
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: 'room_goods', spaceId, ...payload });
  const rules = await loadRoomCenterRules(deps.sql);
  await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const today = await businessDate(tx, deps, at);
    const x = roomOf(await openRooms(tx, today, [spaceId]), spaceId);
    if (x.kind === 'hotel') throw unprocessable('ROOM_NOT_SERVICE', HOTEL_ELSEWHERE);
    const guest = x.room.guests.find((g) => Number(g.visit.id) === input.visitId);
    if (!guest) throw conflict('GUEST_NOT_IN_ROOM', `这位客人不在 ${x.label}（可能刚退房或换了房），请刷新`);
    if (input.lines.length) {
      const items = await tx<{ id: number; name: string; category: string; active: boolean; technicianRequired: boolean }[]>`
        SELECT id, name, category, active, technician_required FROM service_items WHERE id IN ${tx(input.lines.map((l) => l.itemId))}`;
      // 开瓶费只在房型「能挂开瓶费」的房里挂（FJ26）；房型按这一刻的收费方案看
      const corkage = items.some((i) => i.category === CORKAGE_CATEGORY) && (await corkageRoom(tx, x.room.space));
      const bad = input.lines.filter((l) => {
        const i = items.find((it) => Number(it.id) === l.itemId);
        return !i || !i.active || i.technicianRequired || !(rules.goodsCategories.includes(i.category) || (corkage && i.category === CORKAGE_CATEGORY));
      });
      if (bad.length) {
        const cork = bad.some((l) => items.find((it) => Number(it.id) === l.itemId)?.category === CORKAGE_CATEGORY) && !corkage;
        throw unprocessable(
          'GOODS_NOT_ALLOWED',
          cork
            ? `${x.label} 的房型没勾「能挂开瓶费」：店主在后台「房间 → 房型与房价」的收费里勾上`
            : `有项目不是零售商品或杂项（后台「房态中心规则」里设的分类：${rules.goodsCategories.join('、') || '还没设'}），请刷新后重选`,
        );
      }
    }
    const posted = await postChargesTx(
      tx,
      deps,
      input.visitId,
      parse(PostInput, { clientKey: key, lines: input.lines, customLines: input.customLines, expectedTotal: input.expectedTotal }),
      { key, requestHash, backfill: null },
      ctx,
    );
    await bumpRoomVersion(tx, [spaceId], ctx.actor.id, at);
    const detail = { room: x.label, tag: guest.visit.tagCode, items: posted.lines.map((l) => l.name), amount: posted.total };
    await logRoomEvent(tx, { spaceId, kind: 'goods', registrationId: guest.registration ? Number(guest.registration.id) : null, detail, staffId: ctx.actor.id, at });
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'room_center_goods', targetType: 'space', targetId: spaceId, detail, ip: ctx.ip, businessDate: today });
    return input.visitId;
  });
}

// ───────────────────────── FT-15 休息大厅分区 ─────────────────────────

async function hallZonesAdmin(db: Db): Promise<HallZonesAdmin> {
  const zones = await db<{ id: number; name: string; sortOrder: number; active: boolean; beds: number }[]>`
    SELECT z.id, z.name, z.sort_order, z.active, (SELECT count(*)::int FROM spaces s WHERE s.hall_zone_id = z.id AND s.active) AS beds
    FROM hall_zones z WHERE z.store_id = ${currentStoreId()} ORDER BY z.active DESC, z.sort_order, z.id`;
  const spaces = await db<{ id: number; code: string; bedNo: string | null; displayName: string; businessType: string; active: boolean; hallZoneId: number | null; inUse: boolean }[]>`
    SELECT s.id, s.code, s.bed_no, s.display_name, s.business_type, s.active, s.hall_zone_id,
           (EXISTS (SELECT 1 FROM room_registrations r JOIN visits v ON v.id = r.visit_id WHERE r.space_id = s.id AND r.status = 'open' AND v.status = 'open')
            OR EXISTS (SELECT 1 FROM technician_sessions t JOIN visits v ON v.id = t.visit_id WHERE t.space_id = s.id AND t.status IN ('waiting', 'serving') AND v.status = 'open')) AS in_use
    FROM spaces s WHERE s.store_id = ${currentStoreId()} AND s.deleted_at IS NULL ORDER BY coalesce(s.bed_no, s.code)`;
  return {
    zones: zones.map((z) => ({ ...z, id: Number(z.id) })),
    beds: spaces
      .filter((s) => isLobbyBusinessType(s.businessType))
      .map((s) => ({
        spaceId: Number(s.id),
        code: s.code,
        bedNo: s.bedNo,
        name: s.displayName,
        businessType: s.businessType,
        active: s.active,
        zoneId: s.hallZoneId === null ? null : Number(s.hallZoneId),
        inUse: s.inUse,
      })),
  };
}

const ZoneInput = z.object({
  name: z.string('请填写分区名称').trim().min(1, '请填写分区名称').max(12, '分区名称最多 12 个字'),
  sortOrder: z.number().int().min(0).max(9999).default(0),
  active: z.boolean().default(true),
});
const BedsInput = z.object({
  beds: z
    .array(z.object({ spaceId: z.number().int().positive(), zoneId: z.number().int().positive().nullable() }))
    .min(1)
    .max(500),
});

async function saveZone(deps: Deps, id: number | null, raw: unknown, ctx: OpContext): Promise<HallZonesAdmin> {
  const input = parse(ZoneInput, raw);
  await deps.sql.begin(async (tx) => {
    const [dup] = await tx<{ id: number }[]>`
      SELECT id FROM hall_zones WHERE store_id = ${currentStoreId()} AND active AND lower(btrim(name)) = lower(${input.name}) ${id === null ? tx`` : tx`AND id <> ${id}`}`;
    if (dup && input.active) throw conflict('ZONE_NAME_TAKEN', `已经有叫「${input.name}」的分区了`);
    if (id === null) {
      await tx`INSERT INTO hall_zones (name, sort_order, active) VALUES (${input.name}, ${input.sortOrder}, ${input.active})`;
    } else {
      const rows = await tx`
        UPDATE hall_zones SET name = ${input.name}, sort_order = ${input.sortOrder}, active = ${input.active}, updated_at = now()
        WHERE id = ${id} AND store_id = ${currentStoreId()} RETURNING id`;
      if (!rows.length) throw notFound('分区不存在，请刷新');
      // 停用的分区：床位挪出来（不在任何分区里）
      if (!input.active) await tx`UPDATE spaces SET hall_zone_id = NULL WHERE hall_zone_id = ${id}`;
    }
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'hall_zone_saved', targetType: 'hall_zone', targetId: id ?? input.name, detail: input, ip: ctx.ip });
  });
  return hallZonesAdmin(deps.sql);
}

async function saveBeds(deps: Deps, raw: unknown, ctx: OpContext): Promise<HallZonesAdmin> {
  const input = parse(BedsInput, raw);
  await deps.sql.begin(async (tx) => {
    const zoneIds = [...new Set(input.beds.flatMap((b) => (b.zoneId === null ? [] : [b.zoneId])))];
    if (zoneIds.length) {
      const zones = await tx<{ id: number }[]>`SELECT id FROM hall_zones WHERE id IN ${tx(zoneIds)} AND store_id = ${currentStoreId()} AND active`;
      if (zones.length !== zoneIds.length) throw conflict('ZONE_GONE', '有分区刚被停用，请刷新');
    }
    const ids = [...new Set(input.beds.map((b) => b.spaceId))].sort((a, b) => a - b);
    const spaces = await tx<{ id: number; businessType: string }[]>`
      SELECT id, business_type FROM spaces WHERE id IN ${tx(ids)} AND store_id = ${currentStoreId()} ORDER BY id FOR NO KEY UPDATE`;
    if (spaces.length !== ids.length || spaces.some((s) => !isLobbyBusinessType(s.businessType))) throw unprocessable('NOT_HALL_BED', '只有休息大厅一类的床位能分区');
    for (const b of input.beds) await tx`UPDATE spaces SET hall_zone_id = ${b.zoneId} WHERE id = ${b.spaceId}`;
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'hall_zone_saved', targetType: 'hall_zone', targetId: 'beds', detail: input, ip: ctx.ip });
  });
  return hallZonesAdmin(deps.sql);
}

// ───────────────────────── 8.2.37 床位自定义编号 ─────────────────────────

const bedNoField = z.string('编号不正确').transform(normalizeBedNo).pipe(z.string().regex(BED_NO_RE, '编号是 2～10 位字母或数字'));
const BedNoInput = z.object({ bedNo: bedNoField.nullable() });
const NewBedInput = z.object({
  bedNo: bedNoField.nullable().default(null),
  zoneId: z.number().int().positive().nullable().default(null),
  /** 操作编号（与设数量、空间台账导入同一类 space_import）：没收到结果时查回、原样重提得到同一张床位，不会多建 */
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
});

/**
 * 编号已被占了吗（全店：别的床位的床位号、任何空间的编码）：占了报「编号 X 已存在（A区 07 号位）」，不静默去重。
 * 调用前已拿台账锁（lockLedger），与新建空间、设数量串行
 */
async function assertBedNoFree(tx: Tx, bedNo: string, selfId: number | null) {
  const [hit] = await tx<{ code: string; bedNo: string | null; displayName: string; businessType: string; zoneName: string | null }[]>`
    SELECT s.code, s.bed_no, s.display_name, s.business_type, z.name AS zone_name
    FROM spaces s LEFT JOIN hall_zones z ON z.id = s.hall_zone_id AND z.active
    WHERE s.store_id = ${currentStoreId()} AND (s.code = ${bedNo} OR s.bed_no = ${bedNo}) ${selfId === null ? tx`` : tx`AND s.id <> ${selfId}`}
    ORDER BY (s.bed_no = ${bedNo}) DESC NULLS LAST LIMIT 1`;
  if (!hit) return;
  const where = isLobbyBusinessType(hit.businessType)
    ? `${hit.zoneName ?? '未分区'} ${bedLabel(hit)} 号位`
    : `${hit.businessType} ${hit.code}${hit.displayName && hit.displayName !== hit.code ? `「${hit.displayName}」` : ''}`;
  throw conflict('BED_NO_TAKEN', `编号 ${bedNo} 已存在（${where}）`);
}

/** 改一张床位的床位号（空为改回用空间编码）：有进行中的手牌照样能改，回一句提醒——只影响以后显示，历史单据按当时的显示，不回写 */
async function saveBedNo(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<HallBedSaved> {
  const input = parse(BedNoInput, raw);
  const notice = await deps.sql.begin(async (tx) => {
    await lockLedger(tx);
    const [sp] = await tx<{ code: string; bedNo: string | null; businessType: string }[]>`
      SELECT code, bed_no, business_type FROM spaces WHERE id = ${spaceId} AND store_id = ${currentStoreId()} FOR NO KEY UPDATE`;
    if (!sp) throw notFound('床位不存在，请刷新');
    if (!isLobbyBusinessType(sp.businessType)) throw unprocessable('NOT_HALL_BED', '只有休息大厅一类的床位能自定义编号');
    // 填的就是自己的空间编码：等于不自定义
    const next = input.bedNo === sp.code ? null : input.bedNo;
    if (next === sp.bedNo) return null;
    if (next !== null) await assertBedNoFree(tx, next, spaceId);
    try {
      await tx`UPDATE spaces SET bed_no = ${next}, version = version + 1, updated_at = now() WHERE id = ${spaceId}`;
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('BED_NO_TAKEN', `编号 ${next} 刚被占了，请刷新后换一个`);
      throw e;
    }
    const [busy] = await tx<{ n: number }[]>`
      SELECT ((SELECT count(*) FROM room_registrations r JOIN visits v ON v.id = r.visit_id WHERE r.space_id = ${spaceId} AND r.status = 'open' AND v.status = 'open')
            + (SELECT count(*) FROM technician_sessions t JOIN visits v ON v.id = t.visit_id WHERE t.space_id = ${spaceId} AND t.status IN ('waiting', 'serving') AND v.status = 'open'))::int AS n`;
    const detail = { summary: `床位 ${bedLabel(sp)} 的编号改成 ${next ?? sp.code}${next === null ? '（用空间编码）' : ''}`, code: sp.code, from: sp.bedNo, to: next };
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'space_saved', targetType: 'space', targetId: spaceId, detail, ip: ctx.ip });
    return busy!.n > 0 ? '该床位有进行中的手牌，编号修改仅影响新开牌显示（历史单据按当时的显示，不回写）' : null;
  });
  return { admin: await hallZonesAdmin(deps.sql), notice };
}

/**
 * 加一张床位（可填编号，不填按原规则自动编号）：楼层、区域、业态、容量照最近建的那张休息大厅床位，空间编码接着它的前缀编下去
 * （自动编出来的编码同样不能撞上已有的床位号）；还没有床位的先在房型卡片上「设数量」
 */
async function createBed(deps: Deps, raw: unknown, ctx: OpContext): Promise<HallBedSaved> {
  const input = parse(NewBedInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: 'hall_bed_new', ...payload });
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    // 同一个操作编号排队：原样重提得到原来那次的结果（不再多建一张）；换了内容拒绝；作废过的编号晚到也不写入
    await lockOpKey(tx, key);
    const [seen] = await tx<{ opType: string; requestHash: string }[]>`SELECT op_type, request_hash FROM idempotency_keys WHERE key = ${key}`;
    if (seen) {
      if (seen.opType !== 'space_import' || seen.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一次操作，请刷新页面后重新加床位');
      return;
    }
    await assertNotFenced(tx, key, 'space_import', erpOpAbandoned);
    await lockLedger(tx);
    const beds = await tx<{ id: number; code: string; floorId: number; zoneId: number | null; businessType: string; capacity: number | null; displayName: string }[]>`
      SELECT id, code, floor_id, zone_id, business_type, capacity, display_name FROM spaces
      WHERE store_id = ${currentStoreId()} AND active ORDER BY created_at DESC, id DESC`;
    const ref = beds.find((b) => isLobbyBusinessType(b.businessType));
    if (!ref) throw unprocessable('NO_HALL_BED', '还没有休息大厅的床位：先在上面房型卡片的「设数量」建好第一批');
    if (input.zoneId !== null) {
      const [zone] = await tx`SELECT 1 FROM hall_zones WHERE id = ${input.zoneId} AND store_id = ${currentStoreId()} AND active`;
      if (!zone) throw conflict('ZONE_GONE', '分区刚被删了，请刷新');
    }
    if (input.bedNo !== null) await assertBedNoFree(tx, input.bedNo, null);
    const m = /^([A-Z]+)(\d+)$/.exec(ref.code);
    const prefix = m ? m[1]! : ref.code.replace(/[0-9]+$/, '') || 'B';
    const width = m ? m[2]!.length : 3;
    const rows = await tx<{ code: string; bedNo: string | null }[]>`
      SELECT code, bed_no FROM spaces WHERE store_id = ${currentStoreId()} AND (code ~ ${`^${prefix}[0-9]+$`} OR bed_no IS NOT NULL)`;
    const taken = new Set(rows.flatMap((r) => [r.code, ...(r.bedNo ? [r.bedNo] : [])]));
    // 起始序号只看空间编码（床位号是显示用的，H999999999 这样的编号不能把台账编码带偏）；撞上床位号的逐个跳过
    let n = rows.reduce((mx, r) => (r.code.startsWith(prefix) && /^\d+$/.test(r.code.slice(prefix.length)) ? Math.max(mx, Number(r.code.slice(prefix.length))) : mx), 0) + 1;
    let code = `${prefix}${String(n).padStart(width, '0')}`;
    while (taken.has(code) || code === input.bedNo) code = `${prefix}${String(++n).padStart(width, '0')}`;
    if (!/^[A-Z][0-9A-Z]{1,7}$/.test(code)) throw unprocessable('SPACE_BATCH_CODE', `自动编出的编码 ${code} 太长：请在空间台账里新建`);
    const namePrefix = ref.displayName.replace(/[0-9A-Z]+$/, '');
    // 记成一次「导入」（与设数量同一套查回）：操作编号指向它，新建的床位带着它
    const [imp] = await tx<{ id: number }[]>`
      INSERT INTO space_imports (kind, file_name, file_sha256, row_count, created_count, skipped_count, created_by)
      VALUES ('spaces', ${`加床位：${code}${input.bedNo ? `（编号 ${input.bedNo}）` : ''}`}, ${hashRequest({ key, requestHash })}, 1, 1, 0, ${ctx.actor.id})
      RETURNING id`;
    try {
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO spaces (code, bed_no, floor_id, zone_id, business_type, capacity, display_name, hall_zone_id, verify_status, verified_by, verified_at, import_id, created_by)
        VALUES (${code}, ${input.bedNo}, ${ref.floorId}, ${ref.zoneId}, ${ref.businessType}, ${ref.capacity}, ${`${namePrefix}${input.bedNo ?? code.slice(prefix.length)}`.trim() || code},
                ${input.zoneId}, 'confirmed', ${ctx.actor.id}, now(), ${imp!.id}, ${ctx.actor.id})
        RETURNING id`;
      await tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${key}, 'space_import', ${requestHash}, ${imp!.id}, ${ctx.actor.id})`;
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'space_saved',
        targetType: 'space',
        targetId: row!.id,
        detail: { summary: `加床位 ${code}${input.bedNo ? `（编号 ${input.bedNo}）` : ''}「${ref.businessType}」`, code, bedNo: input.bedNo },
        ip: ctx.ip,
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('BED_NO_TAKEN', '编号刚被占了，请刷新后换一个');
      throw e;
    }
  });
  return { admin: await hallZonesAdmin(deps.sql), notice: null };
}

// ───────────────────────── FT-18 虫洞位 ─────────────────────────

export interface WormholeStayRow {
  id: number;
  spaceId: number;
  tagCode: string;
  gender: 'male' | 'female';
  feeCents: number;
  openedAt: string;
}

/** 开着的虫洞使用单（客人还在店的） */
export async function openWormholeStays(db: Db, spaceIds?: number[]): Promise<Map<number, WormholeStayRow>> {
  const rows = await db<WormholeStayRow[]>`
    SELECT w.id, w.space_id, h.code AS tag_code, w.gender, w.fee_cents, w.opened_at
    FROM wormhole_stays w JOIN visits v ON v.id = w.visit_id JOIN hand_tags h ON h.id = v.tag_id
    WHERE w.status = 'open' AND v.status = 'open' AND w.store_id = ${currentStoreId()} ${spaceIds ? db`AND w.space_id IN ${db(spaceIds)}` : db``}`;
  return new Map(rows.map((r) => [Number(r.spaceId), { ...r, id: Number(r.id), spaceId: Number(r.spaceId), feeCents: Number(r.feeCents) }]));
}

/**
 * 虫洞位的状态（FT-18）：维修 > 占用（店主 2026-12-18）> 有人（在用）> 清洁时段里或手动标了待清（待清）> 空闲。与技师房间不同，用过不自动转待清，按清洁时段排打扫
 */
export function wormholeStatus(base: RoomCard['status'], stay: WormholeStayRow | undefined, manualDirty: boolean, rules: RoomCenterRules, at: Date, timeZone: string): RoomCard['status'] {
  if (base === 'maintenance' || base === 'blocked') return base;
  if (stay) return 'in_use';
  if (manualDirty || inCleanWindow(rules.wormhole.cleanWindows, at, timeZone)) return 'dirty';
  return base === 'booked' ? 'booked' : 'free';
}

export const WormholeInput = z.object({
  clientKey,
  tagCode: z
    .string('请填写手牌号')
    .transform((v) => normalizeTagCode(v))
    .pipe(z.string().min(1, '请填写手牌号').regex(TAG_CODE_PATTERN, '牌号格式不正确（例如 A023、1088）')),
  gender: z.enum(['male', 'female'], '请选性别'),
  /** 店员确认时看到的费用（分）：与后台现在设的不一样时拒绝 */
  expectedFee: z.number().int().min(0),
});

/** 虫洞下单（手牌、性别、虫洞号、费用）：费用按后台设的项目挂到手牌上；清洁时段里、有人、维修的不能下 */
export async function openWormhole(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(WormholeInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: 'wormhole_in', spaceId, ...payload });
  const rules = await loadRoomCenterRules(deps.sql);
  await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const today = await businessDate(tx, deps, at);
    const x = roomOf(await openRooms(tx, today, [spaceId]), spaceId);
    if (!isWormholeType(rules, x.room.space.businessType)) throw unprocessable('NOT_WORMHOLE', `${x.label} 不是虫洞位`);
    if (!x.room.space.active || !x.room.space.sellable) throw conflict('SPACE_INACTIVE', `${x.label} 在空间台账里停用或不可售，请换一个`);
    if (x.room.state?.maintenance) throw conflict('ROOM_MAINTENANCE', `${x.label} 在维修，请换一个`);
    if (x.room.state?.blockedAt) throw conflict('ROOM_BLOCKED', `${x.label} 占用中，取消占用以后才能用，请换一个`);
    if ((await openWormholeStays(tx, [spaceId])).has(spaceId)) throw conflict('ROOM_IN_USE', `${x.label} 有人在用，请换一个`);
    if (x.st.dirty || inCleanWindow(rules.wormhole.cleanWindows, at, deps.config.timezone)) throw conflict('ROOM_DIRTY', `${x.label} 待清（清洁时段或标了待清），打扫好以后再用`);
    const [guest] = await tx<{ id: number; checkedInAt: string }[]>`
      SELECT v.id, v.checked_in_at FROM visits v JOIN hand_tags t ON t.id = v.tag_id WHERE t.code = ${input.tagCode} AND v.status = 'open' AND t.store_id = ${currentStoreId()}`;
    if (!guest) throw conflict('TAG_NOT_IN_STORE', `手牌 ${input.tagCode} 没有在店客人，请核对牌号`);
    const visitId = Number(guest.id);
    const [already] = await tx<{ code: string }[]>`
      SELECT s.code FROM wormhole_stays w JOIN spaces s ON s.id = w.space_id WHERE w.visit_id = ${visitId} AND w.status = 'open'`;
    if (already) throw conflict('GUEST_REGISTERED', `手牌 ${input.tagCode} 的客人还在虫洞 ${already.code}：先点那个虫洞的「离开」`);
    let lineId: number | null = null;
    let fee = 0;
    let feeName = '';
    if (rules.wormhole.feeItemId) {
      const posted = await postChargesTx(
        tx,
        deps,
        visitId,
        parse(PostInput, { clientKey: key, lines: [{ itemId: rules.wormhole.feeItemId, quantity: 1 }], expectedTotal: Math.max(1, input.expectedFee) }),
        { key, requestHash, backfill: null },
        ctx,
      );
      lineId = posted.lines[0]!.lineId;
      fee = posted.total;
      feeName = posted.lines[0]!.name;
    } else {
      if (input.expectedFee !== 0) throw conflict('PRICE_CHANGED', '虫洞的费用刚改过（现在不收费），请刷新后重新确认');
      await saveKey(tx, key, 'bill_post', requestHash, visitId, ctx.actor.id);
    }
    await tx`
      INSERT INTO wormhole_stays (space_id, visit_id, gender, bill_line_id, fee_cents, open_key, opened_at, opened_by)
      VALUES (${spaceId}, ${visitId}, ${input.gender}, ${lineId}, ${fee}, ${key}, ${at}, ${ctx.actor.id})`;
    await bumpRoomVersion(tx, [spaceId], ctx.actor.id, at);
    const detail = { room: x.label, tag: input.tagCode, gender: input.gender, fee, ...(feeName ? { item: feeName } : {}) };
    await logRoomEvent(tx, { spaceId, kind: 'wormhole_in', detail, staffId: ctx.actor.id, at });
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'room_center_wormhole', targetType: 'space', targetId: spaceId, detail, ip: ctx.ip, businessDate: today });
    return visitId;
  });
}

export const WormholeLeaveInput = z.object({ clientKey, expectedVersion: z.number().int().min(0) });

/** 虫洞离开：结束这张使用单（费用照收），虫洞马上空出来（清洁时段里是待清） */
export async function leaveWormhole(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const { clientKey: key, ...input } = parse(WormholeLeaveInput, raw);
  await runRoomOp(deps, ctx, { key, opType: 'space_dispatch', requestHash: hashRequest({ op: 'wormhole_out', spaceId, ...input }) }, async (tx, at, today) => {
    const x = roomOf(await openRooms(tx, today, [spaceId]), spaceId);
    assertRoomVersion(x.version, input.expectedVersion, x.label);
    const [stay] = await tx<{ id: number; tagCode: string }[]>`
      SELECT w.id, h.code AS tag_code FROM wormhole_stays w JOIN visits v ON v.id = w.visit_id JOIN hand_tags h ON h.id = v.tag_id
      WHERE w.space_id = ${spaceId} AND w.status = 'open' FOR UPDATE OF w`;
    if (!stay) throw conflict('NOT_IN_USE', `${x.label} 现在没人，请刷新`);
    await tx`UPDATE wormhole_stays SET status = 'closed', closed_at = greatest(opened_at, ${at}), closed_by = ${ctx.actor.id} WHERE id = ${stay.id}`;
    await bumpRoomVersion(tx, [spaceId], ctx.actor.id, at);
    const detail = { room: x.label, tag: stay.tagCode };
    const eventId = await logRoomEvent(tx, { spaceId, kind: 'wormhole_out', detail, staffId: ctx.actor.id, at });
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'room_center_wormhole', targetType: 'space', targetId: spaceId, detail: { ...detail, leave: true }, ip: ctx.ip, businessDate: today });
    return eventId;
  });
}

// ───────────────────────── 路由 ─────────────────────────

/** 房间动作的路由（回复最新看板）在 room-center.ts；这里是后台的分区 */
export function registerHallZoneRoutes(app: FastifyInstance, deps: Deps) {
  const admin = guardAny('settings.manage', 'catalog.manage');
  const write = guard('settings.manage');
  app.get('/api/admin/hall-zones', { preHandler: admin }, async () => hallZonesAdmin(deps.sql));
  app.post('/api/admin/hall-zones', { preHandler: write }, async (req) => saveZone(deps, null, req.body, ctxOf(req)));
  app.put('/api/admin/hall-zones/beds', { preHandler: write }, async (req) => saveBeds(deps, req.body, ctxOf(req)));
  app.post('/api/admin/hall-zones/beds/new', { preHandler: write }, async (req) => createBed(deps, req.body, ctxOf(req)));
  app.put('/api/admin/hall-zones/beds/:id/no', { preHandler: write }, async (req) => saveBedNo(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.put('/api/admin/hall-zones/:id', { preHandler: write }, async (req) => saveZone(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
}
