// 康美部 80mm 票据打印只读接口（2026-12-20）：
//   · GET /api/print/rooms/open?spaces=1,2     — 康美开房单（单间或批量多间，按房独立成单，支持点钟/轮钟/候排/VIP/备注）
//   · GET /api/print/rooms/wait/:id            — 排队等房凭条（waiting）与排房到号领位单（held），按 VIP 2:1 + 优先保护实时算排位
//   · GET /api/print/rooms/usage/:spaceId      — 包房 / 派对房开房单（轰趴房/娱乐室使用单，或按小时/套餐包房「只开房」）
//   · GET /api/print/rooms/overnight/:spaceId/:visitId — 80mm 留夜确认单（系统直打签字联）
// 全部在只读快照中按门店（currentStoreId）与岗位权限裁剪，不加业务锁、不改数据。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { formatYuan } from '@shared/money';
import { can } from '@shared/permissions';
import { isRoomStatusOnly, roomKindOf } from '@shared/room-center';
import type { RoomOpenPrintData, RoomOpenPrintGuest, RoomOpenPrintRoom, RoomOvernightPrintData, RoomUsagePrintData, RoomWaitPrintData } from '@shared/room-print';
import { pricingText, usageMinutes } from '@shared/usages';
import { predictPriorityOrder, waitBucketKey, waitedMinutesAt } from '@shared/vip-priority-queue';
import { guardAny } from '../auth/guard';
import { readSnapshot, type Db } from '../db';
import type { Actor, Deps } from '../lib/context';
import { badRequest, notFound } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';
import { idParam, parse } from '../lib/validate';
import { businessDate } from './frontdesk';
import { memberGradeBadges } from './membership';
import { guestName, loadRoomFacts, roomLabel } from './room-center-core';
import { loadRoomCenterRules } from './room-center-fees';
import { roomCategoryOf } from './room-center-ops';
import { roomFeeCards } from './room-fee-board';
import { loadWaitViews } from './room-waits';
import { roomDocumentVisitSql } from './usage-payer';
import { getUsage, loadUsageRules } from './usages';
import { loadVipQueueStates } from './vip-queue-state';

const MAX_OPEN_SPACES = 20;

/**
 * 康美部只看房态的账户（FT-13，isRoomStatusOnly）没有「房内项目」（room.session）时，打印与房态看板（statusOnlyCard）一样裁：
 * 只留房间、手牌、开房时刻；项目、钟单号、技师、备注、出单员、客人姓名、会员档阶、候排的项目、过夜与 VIP 标记都不给（Codex P1 #4992755623：
 * 只留「项目安排」的康美账号在看板上已经看不到这些，打印接口还照给）
 */
const printStatusOnly = (actor: Actor) => isRoomStatusOnly(actor) && !can(actor, 'room.session');
// 排队等房凭条照看板的排队列表（room-center.ts 的 waits）：康美部有「项目安排」的照给客人称呼
const seesWaitGuests = (actor: Actor) => can(actor, 'technician.dispatch') || can(actor, 'frontdesk.read') || can(actor, 'room.operate') || can(actor, 'room.session') || can(actor, 'room.arrange');
const seesGuests = (actor: Actor) => !printStatusOnly(actor) && seesWaitGuests(actor);
const seesGrades = (actor: Actor) => !printStatusOnly(actor) && (can(actor, 'technician.dispatch') || can(actor, 'frontdesk.read') || can(actor, 'room.operate') || can(actor, 'room.session'));
const seesAmounts = (actor: Actor) => (!isRoomStatusOnly(actor) || can(actor, 'room.session')) && (can(actor, 'frontdesk.read') || can(actor, 'technician.dispatch') || can(actor, 'room.session'));

const pad4 = (n: number) => String(n).padStart(4, '0');
const pad3 = (n: number) => String(n).padStart(3, '0');

/** 房间打印单号：KM<YYYYMMDD>-<4位序号> */
function kmDocNo(dateStr: string, seq: number): string {
  return `KM${dateStr.replace(/-/g, '')}-${pad4(seq)}`;
}

const SpacesQuery = z.object({
  spaces: z
    .string('缺少要打印的房间编号')
    .trim()
    .min(1, '缺少要打印的房间编号')
    .transform((raw) =>
      [
        ...new Set(
          raw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      ].map((s) => {
        if (!/^\d+$/.test(s)) throw badRequest('房间编号格式不正确');
        const id = Number(s);
        if (!Number.isSafeInteger(id) || id <= 0) throw badRequest('房间编号格式不正确');
        return id;
      }),
    )
    .refine((ids) => ids.length > 0 && ids.length <= MAX_OPEN_SPACES, `一次最多打印 ${MAX_OPEN_SPACES} 间开房单`),
});

const OvernightParams = z.object({
  spaceId: z.coerce.number('房间编号不正确').int().positive('房间编号不正确'),
  visitId: z.coerce.number('来访编号不正确').int().positive('来访编号不正确'),
});

/** 这张单打印的时刻（数据库的钟）与营业日 */
async function printClock(db: Db, deps: Deps) {
  const [row] = await db<{ now: string }[]>`SELECT now() AS now`;
  const at = new Date(row!.now);
  return { at, today: await businessDate(db, deps, at) };
}

/** 单上的客人称呼：看得到客人的才给；只有手牌号的不重复写 */
function printName(actor: Actor, v: Parameters<typeof guestName>[0]): string | null {
  const name = seesGuests(actor) ? guestName(v) : null;
  return name && name !== `手牌 ${v.tagCode}` ? name : null;
}

/** 单上的会员档阶：看得到档阶的才给 */
async function printGrade(db: Db, actor: Actor, memberId: number | null, today: string): Promise<string | null> {
  if (!seesGrades(actor) || memberId === null) return null;
  return (await memberGradeBadges(db, [Number(memberId)], today)).get(Number(memberId))?.label ?? null;
}

/** 单头的房间 */
const roomHead = (space: { code: string; displayName: string; floorCode: string }, categoryName: string) => ({
  roomCode: space.code,
  roomName: space.displayName || space.code,
  floor: space.floorCode,
  categoryName,
});

/** 1. 康美开房单（单间或批量多间） */
export async function roomOpenForPrint(db: Db, deps: Deps, spaceIds: number[], actor: Actor): Promise<RoomOpenPrintData> {
  const { at, today } = await printClock(db, deps);
  const facts = await loadRoomFacts(db, today, spaceIds);
  const showGrades = seesGrades(actor);
  const showAmounts = seesAmounts(actor);
  const statusOnly = printStatusOnly(actor);

  const existing = spaceIds.map((id) => facts.get(id)).filter((f): f is NonNullable<typeof f> => !!f);
  if (existing.length === 0) throw notFound('未找到要打印的房间，可能已被移除或不在本店');

  const memberIds = showGrades ? existing.flatMap((f) => f.guests.flatMap((g) => (g.visit.memberId === null ? [] : [Number(g.visit.memberId)]))) : [];
  const grades = showGrades && memberIds.length ? await memberGradeBadges(db, memberIds, today) : new Map();

  const rooms: RoomOpenPrintRoom[] = [];
  for (const f of existing) {
    if (f.guests.length === 0) continue;
    const cat = await roomCategoryOf(db, f.space);
    const guests: RoomOpenPrintGuest[] = f.guests.map((g) => {
      const reg = g.registration;
      const badge = g.visit.memberId !== null ? grades.get(Number(g.visit.memberId)) : undefined;
      return {
        registrationId: reg ? Number(reg.id) : null,
        visitId: Number(g.visit.id),
        tagCode: g.visit.tagCode,
        guestName: printName(actor, g.visit),
        memberGradeLabel: badge?.label ?? null,
        sellerNo: statusOnly ? '' : (reg?.sellerNo ?? ''),
        sellerName: statusOnly ? '' : (reg?.sellerName ?? ''),
        note: statusOnly ? '' : (reg?.note ?? ''),
        overnight: statusOnly ? false : (reg?.overnight ?? false),
        kind: statusOnly ? 'normal' : (reg?.kind ?? 'normal'),
        vip: statusOnly ? false : (reg?.vip ?? false),
        priorityProtected: !statusOnly && reg?.priorityProtectedAt !== null && reg?.priorityProtectedAt !== undefined,
        since: reg?.openedAt ?? g.sessions[0]?.createdAt ?? at.toISOString(),
        pending:
          !statusOnly && reg && reg.sessionId === null && reg.pendingItemId !== null && reg.pendingItemName
            ? { itemName: reg.pendingItemName, tier: reg.pendingTier, quantity: reg.pendingQuantity ?? 1 }
            : null,
        sessions: (statusOnly ? [] : g.sessions).map((s) => ({
          id: Number(s.id),
          sessionNo: s.sessionNo,
          itemName: s.itemName,
          tier: s.tier,
          clocks: s.clocks,
          minutes: s.minutes,
          callType: s.callType,
          techNo: s.techNo,
          techName: s.techName,
          status: s.status,
          needsTagCheck: s.needsTagCheck,
          amount: showAmounts ? s.amount : null,
        })),
      };
    });

    const openedCandidates = guests.map((g) => g.since).filter(Boolean);
    const earliest = openedCandidates.length ? openedCandidates.reduce((a, b) => (new Date(a).getTime() <= new Date(b).getTime() ? a : b)) : at.toISOString();
    const sellers = [...new Set(guests.map((g) => [g.sellerNo, g.sellerName].filter(Boolean).join(' ').trim()).filter(Boolean))];
    const firstRegId = guests.find((g) => g.registrationId !== null)?.registrationId ?? f.space.id;
    const totalAmount = showAmounts ? guests.reduce((sum, g) => sum + g.sessions.reduce((s, x) => s + (x.amount ?? 0), 0), 0) : null;

    rooms.push({
      spaceId: Number(f.space.id),
      code: f.space.code,
      name: f.space.displayName || roomLabel(f.space),
      floor: f.space.floorCode,
      categoryName: cat.name,
      businessType: f.space.businessType,
      capacity: f.space.capacity === null ? null : Number(f.space.capacity),
      docNo: kmDocNo(today, firstRegId),
      openedAt: earliest,
      sellerText: sellers.join('、') || '康美接待台',
      guests,
      totalAmount,
    });
  }

  if (rooms.length === 0) throw notFound('所选房间当前没有在用客人，无法打印开房单');
  return { rooms, serverTime: at.toISOString() };
}

/** 2 & 3. 排队等房凭条（waiting）与排房到号领位单（held） */
export async function roomWaitForPrint(db: Db, deps: Deps, waitId: number, actor: Actor): Promise<RoomWaitPrintData> {
  const store = currentStoreId();
  const { at, today } = await printClock(db, deps);

  const [metaRow] = await db<{ id: number; createdByName: string; memberId: number | null }[]>`
    SELECT w.id, coalesce(st.display_name, st.username, '康美接待台') AS created_by_name, v.member_id
    FROM room_waits w
    JOIN visits v ON v.id = w.visit_id
    LEFT JOIN staff st ON st.id = w.created_by
    WHERE w.id = ${waitId} AND w.store_id = ${store} AND w.status IN ('waiting', 'held') AND v.status = 'open'`;
  if (!metaRow) throw notFound('这条排队等房记录已经结束、取消或不存在');

  const [allWaits, rules, vipStates] = await Promise.all([loadWaitViews(db, seesWaitGuests(actor)), loadRoomCenterRules(db), loadVipQueueStates(db)]);
  const target = allWaits.find((w) => w.id === waitId);
  if (!target) throw notFound('这条排队等房记录已经结束、取消或不存在');

  const vipEnabled = rules.vipQueue.enabled;
  const bucket = waitBucketKey(target.targetCategoryId ?? null);
  const sameBucketWaiting = allWaits.filter((w) => w.status === 'waiting' && waitBucketKey(w.targetCategoryId ?? null) === bucket);
  let position = 1;
  if (target.status === 'waiting') {
    const ordered = predictPriorityOrder(
      sameBucketWaiting.map((w) => ({
        id: w.id,
        vip: Boolean(w.vip),
        priorityProtected: Boolean(w.priorityProtected),
        since: w.createdAt,
      })),
      vipStates.waitCutIns[bucket] ?? 0,
      vipEnabled,
    );
    const idx = ordered.findIndex((step) => step.entry.id === waitId);
    position = idx >= 0 ? idx + 1 : target.position;
  }

  let heldRoom: RoomWaitPrintData['heldRoom'] = null;
  if (target.status === 'held' && target.heldSpaceId !== null) {
    const [sp] = await db<{ id: number; code: string; displayName: string; floorCode: string; businessType: string; roomCategoryId: number | null }[]>`
      SELECT sp.id, coalesce(nullif(sp.bed_no, ''), sp.code) AS code, sp.display_name, f.code AS floor_code, sp.business_type, sp.room_category_id
      FROM spaces sp JOIN floors f ON f.id = sp.floor_id
      WHERE sp.id = ${target.heldSpaceId} AND sp.store_id = ${store}`;
    if (sp) {
      const cat = await roomCategoryOf(db, sp);
      heldRoom = {
        spaceId: Number(sp.id),
        code: sp.code,
        name: sp.displayName || sp.code,
        floor: sp.floorCode,
        categoryName: cat.name,
      };
    }
  }

  return {
    id: target.id,
    waitNo: `#W${pad3(target.id)}`,
    status: target.status,
    position,
    queueTotal: sameBucketWaiting.length,
    visitId: target.visitId,
    tagCode: target.tagCode,
    guestName: target.guest,
    memberGradeLabel: await printGrade(db, actor, metaRow.memberId, today),
    targetCategoryId: target.targetCategoryId ?? null,
    targetCategoryName: target.targetCategoryName ?? '不限房型',
    itemName: target.itemName,
    tier: target.tier,
    vip: Boolean(target.vip),
    priorityProtected: Boolean(target.priorityProtected),
    vipEnabled,
    createdAt: target.createdAt,
    heldAt: target.heldAt,
    waitedMinutes: waitedMinutesAt(target.createdAt, at.getTime()),
    createdByName: metaRow.createdByName,
    heldRoom,
    serverTime: at.toISOString(),
  };
}

/** 4. 包房 / 派对房开房单（支持开单即占用的派对房/轰趴房/娱乐室，以及按小时/套餐的「只开房」包房） */
export async function roomUsageForPrint(db: Db, deps: Deps, spaceId: number, actor: Actor): Promise<RoomUsagePrintData> {
  const store = currentStoreId();
  const { at, today } = await printClock(db, deps);
  const statusOnly = printStatusOnly(actor);

  const facts = await loadRoomFacts(db, today, [spaceId]);
  const f = facts.get(spaceId);
  if (!f) throw notFound('未找到这间房，可能已被移除或不在本店');
  const cat = await roomCategoryOf(db, f.space);

  // 优先查找开着的使用单（派对房 / 轰趴房 / 娱乐室）
  const [openUsage] = await db<{ id: number; memberId: number | null; memberName: string | null; guestLabel: string; tagCode: string; openedByName: string }[]>`
    SELECT u.id, v.member_id, m.name AS member_name, v.guest_label, h.code AS tag_code, coalesce(st.display_name, st.username, '前台') AS opened_by_name
    FROM space_usages u
    JOIN visits v ON v.id = ${roomDocumentVisitSql(db)} JOIN hand_tags h ON h.id = v.tag_id
    LEFT JOIN members m ON m.id = v.member_id
    LEFT JOIN staff st ON st.id = u.opened_by
    WHERE u.space_id = ${spaceId} AND u.store_id = ${store} AND u.closed_at IS NULL
    ORDER BY u.id DESC LIMIT 1`;

  if (openUsage) {
    const u = await getUsage(db, Number(openUsage.id));
    const coTags = (u.people ?? []).filter((p) => !p.leftAt).map((p) => p.tagCode);
    let pricingLabel = '不另收房费';
    let feeLabel: string | null = null;
    let plannedEnd: string | null = null;
    let overtimeHint: string | null = null;

    if (u.price) {
      const picked = u.price.tierHours ? u.price.tiers.find((t) => t.hours === u.price!.tierHours) : null;
      pricingLabel = picked ? `${picked.hours} 小时套餐` : u.price.round || '按房间价格表计费';
      feeLabel = picked ? formatYuan(picked.price) : u.price.amount !== null ? formatYuan(u.price.amount) : null;
      if (picked) plannedEnd = new Date(new Date(u.openedAt).getTime() + picked.hours * 3_600_000).toISOString();
      overtimeHint = u.price.text || '超出套餐时长按门店价格表续算';
    } else if (u.catalog && u.catalog.tiers.length > 0) {
      const first = u.catalog.tiers[0]!;
      pricingLabel = `价目表档位（${u.catalog.tiers.map((t) => `${t.label} ${formatYuan(t.priceCents)}`).join(' / ')}）`;
      feeLabel = `${formatYuan(first.priceCents)} 起`;
      overtimeHint = '结束使用时按实际占用时长匹配对应档位';
    } else if (u.pricing) {
      pricingLabel = pricingText(u.pricing, formatYuan);
      feeLabel = `${formatYuan(u.pricing.hourPrice)} / 小时`;
      overtimeHint = `起步 ${u.pricing.minMinutes} 分钟，之后每 ${u.pricing.stepMinutes} 分钟计一次`;
    } else if (u.priced) {
      pricingLabel = '按业态计时收费';
    }

    const mins = usageMinutes(u, at.getTime());
    return {
      mode: 'usage',
      docNo: u.usageNo,
      spaceId,
      ...roomHead(f.space, cat.name),
      businessType: f.space.businessType,
      guestsCount: u.guests,
      openedAt: u.openedAt,
      tagCode: openUsage.tagCode,
      guestName: printName(actor, openUsage),
      memberGradeLabel: await printGrade(db, actor, openUsage.memberId, today),
      coTags: [...new Set([openUsage.tagCode, ...coTags])],
      pricingLabel,
      feeLabel,
      plannedEnd,
      overtimeHint,
      statusText: `计时中 · 已用 ${mins} 分钟`,
      note: statusOnly ? '' : u.note,
      operatorName: statusOnly ? '康美接待台' : openUsage.openedByName,
      serverTime: at.toISOString(),
    };
  }

  // 其次查找「只开房」（kind = room）或包房计费中的在用房间
  if (f.guests.length === 0) throw notFound('这间房当前未开房，无法打印包房开房单');
  const [rules, usageRules] = await Promise.all([loadRoomCenterRules(db), loadUsageRules(db)]);
  const kind = roomKindOf(f.space.businessType, usageRules.businessTypes);
  const feeCards = await roomFeeCards(db, rules, facts, at, true);
  const feeCard = feeCards.cardOf(f, kind, cat.key);
  const primary = f.guests[0]!;
  const reg = primary.registration;

  return {
    mode: 'room_only',
    docNo: kmDocNo(today, reg ? Number(reg.id) : spaceId),
    spaceId,
    ...roomHead(f.space, cat.name),
    businessType: f.space.businessType,
    guestsCount: f.guests.length,
    openedAt: reg?.openedAt ?? at.toISOString(),
    tagCode: primary.visit.tagCode,
    guestName: printName(actor, primary.visit),
    memberGradeLabel: await printGrade(db, actor, primary.visit.memberId, today),
    coTags: f.guests.map((g) => g.visit.tagCode),
    pricingLabel: feeCard?.status === 'running' ? feeCard.round || '房费计费中' : feeCard?.startText || '按包房规则计费（暂未开始计时）',
    feeLabel: feeCard?.status === 'running' && feeCard.amount > 0 ? formatYuan(feeCard.amount) : null,
    plannedEnd: feeCard?.until ?? null,
    overtimeHint: feeCard?.text || '如需房内加做康美项目或点单，直接报房号办理',
    statusText: feeCard?.status === 'running' ? '计费中' : '已开房 · 暂未计费',
    note: statusOnly
      ? ''
      : f.guests
          .map((g) => g.registration?.note)
          .filter(Boolean)
          .join('；'),
    operatorName: (statusOnly ? '' : [reg?.sellerNo, reg?.sellerName].filter(Boolean).join(' ').trim()) || '康美接待台',
    serverTime: at.toISOString(),
  };
}

/** 5. 80mm 留夜确认单（开房勾选「过夜」时系统直打签字联） */
export async function roomOvernightForPrint(db: Db, deps: Deps, spaceId: number, visitId: number, actor: Actor): Promise<RoomOvernightPrintData> {
  const { at, today } = await printClock(db, deps);
  const facts = await loadRoomFacts(db, today, [spaceId]);
  const f = facts.get(spaceId);
  if (!f) throw notFound('未找到这间房，可能已被移除或不在本店');
  const guest = f.guests.find((g) => Number(g.visit.id) === visitId);
  if (!guest?.registration) throw notFound('未找到这位客人在本房间的登记记录');
  if (!guest.registration.overnight) throw notFound('这位客人当前未勾选过夜，无需打印留夜确认单');

  const cat = await roomCategoryOf(db, f.space);
  const statusOnly = printStatusOnly(actor);
  const items = statusOnly
    ? []
    : [...guest.sessions.map((s) => `${s.itemName}${s.clocks > 1 ? ` ×${s.clocks}` : ''}`), ...(guest.registration.pendingItemName ? [`${guest.registration.pendingItemName}（候排）`] : [])];

  return {
    docNo: kmDocNo(today, Number(guest.registration.id)),
    spaceId,
    ...roomHead(f.space, cat.name),
    visitId,
    tagCode: guest.visit.tagCode,
    guestName: printName(actor, guest.visit),
    memberGradeLabel: await printGrade(db, actor, guest.visit.memberId, today),
    openedAt: guest.registration.openedAt,
    businessDate: today,
    itemSummary: items.length ? items.join('、') : '过夜留宿',
    sellerText: (statusOnly ? '' : [guest.registration.sellerNo, guest.registration.sellerName].filter(Boolean).join(' ').trim()) || '康美接待台',
    serverTime: at.toISOString(),
  };
}

export function registerRoomPrintRoutes(app: FastifyInstance, deps: Deps) {
  const roomPrintRead = guardAny('room.arrange', 'room.dispatch', 'room.session', 'technician.dispatch', 'room.operate');

  app.get('/api/print/rooms/open', { preHandler: roomPrintRead }, async (req) => {
    const { spaces } = parse(SpacesQuery, req.query);
    return readSnapshot(deps.sql, (tx) => roomOpenForPrint(tx, deps, spaces, req.actor));
  });

  app.get('/api/print/rooms/wait/:id', { preHandler: roomPrintRead }, async (req) => {
    const { id } = parse(idParam, req.params);
    return readSnapshot(deps.sql, (tx) => roomWaitForPrint(tx, deps, id, req.actor));
  });

  app.get('/api/print/rooms/usage/:id', { preHandler: roomPrintRead }, async (req) => {
    const { id } = parse(idParam, req.params);
    return readSnapshot(deps.sql, (tx) => roomUsageForPrint(tx, deps, id, req.actor));
  });

  app.get('/api/print/rooms/overnight/:spaceId/:visitId', { preHandler: roomPrintRead }, async (req) => {
    const { spaceId, visitId } = parse(OvernightParams, req.params);
    return readSnapshot(deps.sql, (tx) => roomOvernightForPrint(tx, deps, spaceId, visitId, req.actor));
  });
}
