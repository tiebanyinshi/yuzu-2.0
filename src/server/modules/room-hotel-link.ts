// 房间第 2 批 2e（店主 2026-12-15 FJ23、FJ28，docs/ROOM_BILLING_1215.md 第 10 节）：客房这一类的房型挂客房房型、客房房间跟着房型走。
//   · 选客房房型：PUT /api/admin/room-categories/:id/hotel-room-type —— 只有种类是「客房」的房型能选；在用的客房房型，一个只给一个在用的房型；带版本号。
//   · 客房归到这个房型：PUT /api/admin/room-categories/:id/hotel-rooms —— 几间客房房间移过来（客房房型改成这个房型选的，空间记成按房号归这个房型），
//     「客房」业态还没有客房房间的空间就地建房间（停用着的房间改回在用，取消过挂接的同一房号也是，JG63），建好就能入住；客房房型要改的那几间有人住的整批拒绝。
//     移到它现在归的房型就是「对上」：只把客房房型改成房型选的那个。
//   · 在这个房型下批量建客房：走空间台账的按数量新建（spaces.ts，带 categoryId），建空间的同一个事务里用这里的 createHotelRooms 建客房房间。
// 读：GET /api/admin/room-categories 的 hotel（loadHotelLink）：客房房型、每间客房归哪个房型、对不上的（房间的客房房型与房型选的不一样）、还没建房间的「客房」空间。
// 「新房费计价」打开以前客房照旧按客房房型收（rooms.ts 的入住、夜审），这里不碰计费；第 4 批随「房间 → 客房」的手工挂接一起收掉。
// 加锁（docs/LOCKING.md 第 5 节）：选客房房型 房型咨询锁 → 这个房型一行（FOR UPDATE，带版本号）→ 客房房型一行（FOR SHARE）；
// 归房型 台账咨询锁 → 房型咨询锁 → 客房房间（id 升序 FOR UPDATE）→ 客房房型（FOR SHARE）→ 空间（id 升序 FOR UPDATE），
// 与导入《房间列表》建客房（台账锁 → 房间 → 客房房型 → 空间）、入住（房间 → 房型）同向，锁住房间以后再核对有没有人住。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { RoomCategoriesAdmin, RoomCategory } from '@shared/room-center';
import { hotelCategoryOf, type HotelLinkAdmin, type HotelRoomTypeOption } from '@shared/room-hotel-link';
import { MAX_ROOM_FLOOR } from '@shared/rooms';
import { ROOM_BUSINESS_TYPE } from '@shared/spaces';
import type { Db, Tx } from '../db';
import { guardAny } from '../auth/guard';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import { takenAs } from '../lib/taken';
import { withTx } from '../lib/tx';
import { idParam, parse } from '../lib/validate';
import { roomCategoriesAdmin } from './room-center';
import { stoppedRoomsOf } from './room-codes';
import { assertSessionsKept, groupDispatchIds } from './room-dispatch';
import { loadRoomRules } from './rooms';
import { lockLedger } from './spaces';
import { lockCategories } from './table-types';

/** 一次最多移、建几间 */
export const MAX_HOTEL_PLACE = 200;

const hotelOff = () => conflict('HOTEL_OFF', '客房功能没有开启：先在「房间 → 客房」里开启，再建客房房间');

/** 后台房型接口里的「客房」那一块；categories 是房型清单（含停用的，归房型只看在用的） */
export async function loadHotelLink(db: Db, categories: readonly RoomCategory[]): Promise<HotelLinkAdmin> {
  const store = currentStoreId();
  const types = await db<HotelRoomTypeOption[]>`
    SELECT id, name, kind, price, block_minutes, active FROM room_types WHERE store_id = ${store} ORDER BY active DESC, sort_order, id`;
  const rows = await db<{ roomId: number; roomNo: string; spaceId: number | null; typeId: number; typeName: string; roomCategoryId: number | null; inUse: boolean }[]>`
    SELECT r.id AS room_id, r.room_no, r.space_id, r.room_type_id AS type_id, t.name AS type_name, s.room_category_id,
           EXISTS (SELECT 1 FROM room_stays st WHERE st.room_id = r.id AND st.status = 'open') AS in_use
    FROM rooms r JOIN room_types t ON t.id = r.room_type_id LEFT JOIN spaces s ON s.id = r.space_id
    WHERE r.active AND r.store_id = ${store}
    ORDER BY r.sort_order, r.room_no`;
  const bare = await db<{ spaceId: number; code: string; roomCategoryId: number | null }[]>`
    SELECT s.id AS space_id, s.code, s.room_category_id FROM spaces s
    WHERE s.store_id = ${store} AND s.active AND s.deleted_at IS NULL AND s.business_type = ${ROOM_BUSINESS_TYPE}
      AND NOT EXISTS (SELECT 1 FROM rooms r WHERE r.space_id = s.id AND r.active)
    ORDER BY s.code`;
  const num = (v: number | null) => (v === null ? null : Number(v));
  return {
    enabled: (await loadRoomRules(db)).enabled,
    types: types.map((t) => ({ ...t, id: Number(t.id), price: Number(t.price), blockMinutes: num(t.blockMinutes) })),
    rooms: rows.map((r) => {
      const c = hotelCategoryOf(categories, { roomTypeId: Number(r.typeId), roomCategoryId: num(r.roomCategoryId) });
      return {
        roomId: Number(r.roomId),
        roomNo: r.roomNo,
        spaceId: num(r.spaceId),
        typeId: Number(r.typeId),
        typeName: r.typeName,
        categoryId: c?.id ?? null,
        mismatch: !!c && c.hotelRoomTypeId !== null && Number(c.hotelRoomTypeId) !== Number(r.typeId),
        inUse: r.inUse,
      };
    }),
    bare: bare.map((b) => ({ spaceId: Number(b.spaceId), code: b.code, categoryId: hotelCategoryOf(categories, { roomTypeId: null, roomCategoryId: num(b.roomCategoryId) })?.id ?? null })),
  };
}

/** 房态看板：每间客房房间挂的客房房型与空间按房号归的房型（归哪个房型的页签用 hotelCategoryOf） */
export async function hotelRoomHomes(db: Db): Promise<Map<number, { roomTypeId: number; roomCategoryId: number | null }>> {
  const rows = await db<{ id: number; roomTypeId: number; roomCategoryId: number | null }[]>`
    SELECT r.id, r.room_type_id, s.room_category_id FROM rooms r LEFT JOIN spaces s ON s.id = r.space_id WHERE r.store_id = ${currentStoreId()}`;
  return new Map(rows.map((r) => [Number(r.id), { roomTypeId: Number(r.roomTypeId), roomCategoryId: r.roomCategoryId === null ? null : Number(r.roomCategoryId) }]));
}

// ───────────────────────── 选客房房型 ─────────────────────────

const LinkInput = z.object({
  /** 选这个客房房型；null 不选 */
  roomTypeId: z.number('客房房型不正确').int('客房房型不正确').positive('客房房型不正确').nullable(),
  version: z.number('缺少版本号，请刷新后重试').int().min(1, '缺少版本号，请刷新后重试'),
});

/** 在用、本店的客房房型；拿共享锁（入住、夜审照它收，选好以后才不会被同时停用） */
async function activeType(tx: Tx, typeId: number) {
  const [t] = await tx<{ name: string; active: boolean }[]>`SELECT name, active FROM room_types WHERE id = ${typeId} AND store_id = ${currentStoreId()} FOR SHARE`;
  if (!t) throw notFound('客房房型不存在，请刷新后重试');
  if (!t.active) throw conflict('ROOM_TYPE_INACTIVE', `客房房型「${t.name}」已停用：先在「房间 → 客房」里启用，或换一个`);
  return t;
}

export async function saveHotelRoomType(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<RoomCategoriesAdmin> {
  const input = parse(LinkInput, raw);
  const store = currentStoreId();
  await withTx(deps.sql, async (tx) => {
    await lockCategories(tx);
    const [c] = await tx<{ name: string; source: string; active: boolean; version: number; hotelRoomTypeId: number | null }[]>`
      SELECT name, source, active, version, hotel_room_type_id FROM room_categories WHERE id = ${id} AND store_id = ${store} AND deleted_at IS NULL FOR UPDATE`;
    if (!c) throw notFound('房型不存在或已删除，请刷新后重试');
    if (c.version !== input.version) throw conflict('CATEGORY_STALE', '这个房型刚被别人改过，请刷新后再改');
    if (c.source !== 'hotel') throw unprocessable('CATEGORY_NOT_HOTEL', `「${c.name}」不是客房：只有种类是「客房」的房型选客房房型`);
    const from = c.hotelRoomTypeId === null ? null : Number(c.hotelRoomTypeId);
    if (from === input.roomTypeId) return;
    let typeName: string | null = null;
    if (input.roomTypeId !== null) {
      typeName = (await activeType(tx, input.roomTypeId)).name;
      const [other] = await tx<{ name: string }[]>`
        SELECT name FROM room_categories WHERE store_id = ${store} AND deleted_at IS NULL AND active AND hotel_room_type_id = ${input.roomTypeId} AND id <> ${id}`;
      if (other) throw conflict('HOTEL_TYPE_TAKEN', `客房房型「${typeName}」已经给了房型「${other.name}」：一个客房房型只给一个房型，先在那边换掉`);
    }
    const [old] = from === null ? [] : await tx<{ name: string }[]>`SELECT name FROM room_types WHERE id = ${from}`;
    await tx`
      UPDATE room_categories SET hotel_room_type_id = ${input.roomTypeId}, version = version + 1, updated_by = ${ctx.actor.id}, updated_at = ${ctx.at ?? new Date()}
      WHERE id = ${id}`;
    await auditOp(tx, ctx, {
      action: 'room_category',
      targetType: 'room_category',
      targetId: id,
      detail: {
        change: 'hotel_room_type',
        summary: `房型「${c.name}」的客房房型：${old?.name ?? '没选'} → ${typeName ?? '不选'}`,
        name: c.name,
        from,
        to: input.roomTypeId,
      },
    });
  });
  return roomCategoriesAdmin(deps.sql);
}

// ───────────────────────── 客房归到这个房型 ─────────────────────────

const PlaceInput = z
  .object({
    /** 移过来的客房房间 */
    roomIds: z.array(z.number().int().positive()).max(MAX_HOTEL_PLACE, `一次最多 ${MAX_HOTEL_PLACE} 间`).default([]),
    /** 「客房」业态还没有客房房间的空间：就地建房间 */
    spaceIds: z.array(z.number().int().positive()).max(MAX_HOTEL_PLACE, `一次最多 ${MAX_HOTEL_PLACE} 间`).default([]),
  })
  .refine((v) => v.roomIds.length + v.spaceIds.length > 0, { message: '请至少选一间', path: ['roomIds'] });

/** 客房这一类、在用、选了在用客房房型的房型：归进来、在它下面建客房都要 */
export async function hotelTarget(db: Db, categoryId: number) {
  const [c] = await db<{ name: string; source: string; active: boolean; hotelRoomTypeId: number | null }[]>`
    SELECT name, source, active, hotel_room_type_id FROM room_categories WHERE id = ${categoryId} AND store_id = ${currentStoreId()} AND deleted_at IS NULL`;
  if (!c) throw notFound('房型不存在或已删除，请刷新后重试');
  if (c.source !== 'hotel') throw unprocessable('CATEGORY_NOT_HOTEL', `「${c.name}」不是客房：客房只归到种类是「客房」的房型`);
  if (!c.active) throw conflict('CATEGORY_INACTIVE', `房型「${c.name}」已停用：先启用`);
  if (c.hotelRoomTypeId === null) throw unprocessable('HOTEL_TYPE_MISSING', `房型「${c.name}」还没选客房房型：先在房型详情里选一个（入住按它收）`);
  return { name: c.name, typeId: Number(c.hotelRoomTypeId) };
}

/**
 * 在新建的「客房」空间上建客房房间（spaces.ts 按数量新建，调用前已拿台账锁、房型咨询锁并核对过 hotelTarget）：
 * 房号 = 空间编码，楼层 = 空间楼层（去掉 L），排在已有房间后面
 */
export async function createHotelRooms(tx: Tx, ctx: OpContext, typeId: number, spaces: { id: number; code: string }[], floorCode: string) {
  if (!(await loadRoomRules(tx)).enabled) throw hotelOff();
  await activeType(tx, typeId);
  const codes = spaces.map((s) => s.code.toLowerCase());
  const [dup] = await tx<{ roomNo: string }[]>`SELECT room_no FROM rooms WHERE store_id = ${currentStoreId()} AND lower(btrim(room_no)) IN ${tx(codes)} LIMIT 1`;
  if (dup) throw conflict('ROOM_NO_TAKEN', `已有客房房间「${dup.roomNo}」：换前缀或起始序号`);
  const [last] = await tx<{ order: number }[]>`SELECT coalesce(max(sort_order), 0)::int AS order FROM rooms WHERE store_id = ${currentStoreId()}`;
  const floor = floorCode.replace(/^L/, '').slice(0, MAX_ROOM_FLOOR);
  const rows = spaces.map((s, i) => ({
    room_no: s.code,
    floor,
    room_type_id: typeId,
    sort_order: Math.min(last!.order + 10 * (i + 1), 9999),
    active: true,
    created_by: ctx.actor.id,
    space_id: s.id,
  }));
  await tx`INSERT INTO rooms ${tx(rows, 'room_no', 'floor', 'room_type_id', 'sort_order', 'active', 'created_by', 'space_id')}`.catch(
    takenAs(null, () => conflict('ROOM_NO_TAKEN', '有房号刚被别的客房房间用了，请重新预览')),
  );
}

export async function placeHotelRooms(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<RoomCategoriesAdmin> {
  const input = parse(PlaceInput, raw);
  const store = currentStoreId();
  const roomIds = [...new Set(input.roomIds)];
  const spaceIds = [...new Set(input.spaceIds)];
  await withTx(deps.sql, async (tx) => {
    await lockLedger(tx);
    await lockCategories(tx);
    const target = await hotelTarget(tx, id);
    if (spaceIds.length && !(await loadRoomRules(tx)).enabled) throw hotelOff();
    // ① 客房房间（id 升序）：要移的，与要建房间的空间上已有的（停用着的改回在用）
    const rooms = await tx<{ id: number; roomNo: string; roomTypeId: number; spaceId: number | null; active: boolean }[]>`
      SELECT id, room_no, room_type_id, space_id, active FROM rooms
      WHERE store_id = ${store} AND (id = ANY(${roomIds}::bigint[]) OR space_id = ANY(${spaceIds}::bigint[]) OR ${stoppedRoomsOf(tx, spaceIds)})
      ORDER BY id FOR UPDATE`;
    const byId = new Map(rooms.map((r) => [Number(r.id), r]));
    if (roomIds.some((r) => !byId.get(r)?.active)) throw notFound('有客房房间不存在或已停用，请刷新后重试');
    // ② 客房房型（只读）
    const type = await activeType(tx, target.typeId);
    // ③ 空间（id 升序）
    const linked = rooms.flatMap((r) => (r.spaceId === null || !roomIds.includes(Number(r.id)) ? [] : [Number(r.spaceId)]));
    const allSpaces = [...new Set([...linked, ...spaceIds])].sort((a, b) => a - b);
    const spaces = await tx<{ id: number; code: string; businessType: string; active: boolean; roomCategoryId: number | null; floor: string }[]>`
      SELECT s.id, s.code, s.business_type, s.active, s.room_category_id, coalesce(f.code, '') AS floor
      FROM spaces s LEFT JOIN floors f ON f.id = s.floor_id
      WHERE s.store_id = ${store} AND s.id = ANY(${allSpaces}::bigint[]) ORDER BY s.id FOR UPDATE OF s`;
    const spaceOf = new Map(spaces.map((s) => [Number(s.id), s]));
    for (const sid of spaceIds) {
      const sp = spaceOf.get(sid);
      if (!sp || !sp.active) throw notFound('有空间不存在或已停用，请刷新后重试');
      if (sp.businessType !== ROOM_BUSINESS_TYPE) throw unprocessable('SPACE_NOT_HOTEL', `${sp.code} 是「${sp.businessType}」，不是客房`);
    }
    // 锁住房间以后再核对入住：客房房型要改的有人住的整批拒绝（入住单按入住时的房型收，退房或换房后再移）
    const changing = rooms.filter((r) => Number(r.roomTypeId) !== target.typeId && (roomIds.includes(Number(r.id)) || (r.spaceId !== null && spaceIds.includes(Number(r.spaceId)))));
    const busy = changing.length
      ? await tx<{ roomNo: string }[]>`
            SELECT DISTINCT r.room_no FROM room_stays st JOIN rooms r ON r.id = st.room_id
            WHERE st.status = 'open' AND st.room_id = ANY(${changing.map((r) => Number(r.id))}::bigint[]) ORDER BY 1`
      : [];
    if (busy.length) throw conflict('ROOM_IN_USE', `${busy.map((b) => b.roomNo).join('、')} 有人住：客房房型要改，退房或换房以后再移`);

    // 移到组头不派技师的房型：房里还有派不了钟的钟单整批拒绝（JG57，写前写后各取一次，room-dispatch.ts）
    const dispatching = await groupDispatchIds(tx);
    const moved: string[] = [];
    const created: string[] = [];
    const setSpace = async (sid: number) => {
      if (spaceOf.get(sid)?.roomCategoryId !== null && Number(spaceOf.get(sid)!.roomCategoryId) === id) return;
      await tx`UPDATE spaces SET room_category_id = ${id}, version = version + 1, updated_at = now() WHERE id = ${sid}`;
    };
    for (const rid of roomIds) {
      const r = byId.get(rid)!;
      const retype = Number(r.roomTypeId) !== target.typeId;
      if (retype) await tx`UPDATE rooms SET room_type_id = ${target.typeId}, updated_at = now() WHERE id = ${rid}`;
      const sid = r.spaceId === null ? null : Number(r.spaceId);
      const recat = sid !== null && Number(spaceOf.get(sid)?.roomCategoryId ?? 0) !== id;
      if (sid !== null) await setSpace(sid);
      if (retype || recat) moved.push(r.roomNo);
    }
    let order = (await tx<{ order: number }[]>`SELECT coalesce(max(sort_order), 0)::int AS order FROM rooms WHERE store_id = ${store}`)[0]!.order;
    for (const sid of spaceIds) {
      const sp = spaceOf.get(sid)!;
      // 停用以后取消过挂接的同一房号也按原来那间恢复（JG63，room-codes.ts）
      const had = rooms.find((r) => (r.spaceId === null ? !r.active && r.roomNo.trim().toLowerCase() === sp.code.toLowerCase() : Number(r.spaceId) === sid));
      if (had?.active && Number(had.roomTypeId) === target.typeId) {
        // 已经有房间（页面看到的是刷新前的）：只归房型
        if (Number(sp.roomCategoryId ?? 0) !== id) moved.push(had.roomNo);
      } else if (had) {
        await tx`UPDATE rooms SET active = true, room_type_id = ${target.typeId}, room_no = ${sp.code}, space_id = ${sid}, updated_at = now() WHERE id = ${had.id}`;
        created.push(sp.code);
      } else {
        const [dup] = await tx<{ roomNo: string; spaceId: number | null }[]>`
          SELECT room_no, space_id FROM rooms WHERE store_id = ${store} AND lower(btrim(room_no)) = lower(${sp.code})`;
        if (dup)
          throw conflict('ROOM_NO_TAKEN', `已有客房房间「${dup.roomNo}」${dup.spaceId === null ? '（没挂空间）' : '（挂在别的空间上）'}：先在「房间 → 客房」把它挂到 ${sp.code} 上，或改它的房号`);
        order = Math.min(order + 10, 9999);
        await tx`
          INSERT INTO rooms (room_no, floor, room_type_id, sort_order, active, created_by, space_id)
          VALUES (${sp.code}, ${sp.floor.replace(/^L/, '').slice(0, MAX_ROOM_FLOOR)}, ${target.typeId}, ${order}, true, ${ctx.actor.id}, ${sid})`;
        created.push(sp.code);
      }
      await setSpace(sid);
    }
    if (!moved.length && !created.length) return;
    await assertSessionsKept(tx, dispatching);
    await auditOp(tx, ctx, {
      action: 'room_category',
      targetType: 'room_category',
      targetId: id,
      detail: {
        change: 'hotel_rooms',
        summary: [
          moved.length ? `客房 ${moved.join('、')} 归到「${target.name}」（客房房型「${type.name}」）` : '',
          created.length ? `在「${target.name}」建客房房间 ${created.join('、')}（客房房型「${type.name}」，建好就能入住）` : '',
        ]
          .filter(Boolean)
          .join('；'),
        roomTypeId: target.typeId,
        moved,
        created,
      },
    });
  })
    .catch(takenAs('rooms_space_uq', () => conflict('SPACE_LINKED', '有空间刚被挂到别的客房房间上，请刷新后重试')))
    .catch(takenAs('rooms_no_uq', () => conflict('ROOM_NO_TAKEN', '房号刚被别的客房房间用了，请刷新后重试')));
  return roomCategoriesAdmin(deps.sql);
}

export function registerHotelLinkRoutes(app: FastifyInstance, deps: Deps) {
  // 与房型的新建、修改同一组权限
  const admin = guardAny('settings.manage', 'catalog.manage');
  app.put('/api/admin/room-categories/:id/hotel-room-type', { preHandler: admin }, async (req) => saveHotelRoomType(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.put('/api/admin/room-categories/:id/hotel-rooms', { preHandler: admin }, async (req) => placeHotelRooms(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
}
