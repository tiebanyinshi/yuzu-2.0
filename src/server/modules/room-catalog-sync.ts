// 价目表「房间价格」切换生效、房型与房间写完以后再做的两样（店主 2026-12-12：「为什么客房间数对不上，而且为什么没有按照我导入的表格导入并覆盖，
// 还有休息大厅床位我的表格信息也是有分区的（即第几排），这里也没有显示」；docs/CRM_ROOM_FLOW.md 第 39 节，PENDING_DECISIONS RF46、RF47）：
//   · 休息大厅的床位按表里的「第几排」分区：房间备注里一行一排（《各房间类型及价格》写「共8排……以客人动线排为：L101～L109（8张）、L201～L212……」，
//     照写的先后是第一排、第二排……；那一行自己写了「第一排：」「A区：」这种名字的用它的名字）。没有的分区新建（排序照先后）；
//     以新表为准的把床位放进表里的那一排（原来在别的分区的也改），只追加的只放还没分区的床位。
//   · 客房：「大房间：G301」「小房间：G302-G308」→ 客房的房型（按名字认；没有的按表里的过夜价新建；以新表为准的把每晚房价改成表里的）与客房房间
//     （挂上同号的「客房」空间；没有房间的新建，挂着别的房型的改过来，停用着的启用）。原来客房的房间要在「客房 → 房间」里一间间加、挂接，
//     房态页「客房」页签只数这些房间，所以导入建了 G301–G308 的空间，房态页上还是演示的 W301–W306。
//     以新表为准的停用表里没有的客房房间与表里没有的「客房」空间（W301…；有人住、有人用着的不停、写明原因；表里的一间都没建成的不停）；
//     停用的空间上挂着的（已停用的）房间一起取消挂接（挂着客房的空间不能停用，与后台改空间同一条）。
//     客房功能没开的不做（没有「客房」页签）。钟点价（399/3小时）不另建房型：
//     一间客房只有一个房型（按晚或按钟点二选一），写明在后台「客房 → 房型」里另设。
// 各在自己的事务里做（与房型、台位一样，没做成不影响已经生效的价目表）。都已经一样的什么都不写。
// 加锁（docs/LOCKING.md 第 5 节）：分区 台账咨询锁 → 床位（id 升序 FOR NO KEY UPDATE，与后台批量设分区同）；
// 客房 台账咨询锁 → 客房房间（id 升序 FOR UPDATE）→ 客房房型（id 升序 FOR UPDATE）→ 空间（表里的、挂着的与所有「客房」空间，id 升序 FOR UPDATE），
// 与入住（房间 → 房型）、客房后台改房间（房间 → 空间）同向，拿到锁以后再核对有没有人住。

import { isLobbyBusinessType } from '@shared/room-center';
import { formatYuan } from '@shared/money';
import { MAX_ROOM_FLOOR } from '@shared/rooms';
import type { PriceCatalogEntry } from '@shared/price-catalog';
import type { RoomTypeSyncResult } from '@shared/room-types';
import { ROOM_BUSINESS_TYPE } from '@shared/spaces';
import type { Db } from '../db';
import { writeAudit } from '../lib/audit';
import type { Deps, OpContext } from '../lib/context';
import { currentStoreId } from '../lib/store-context';
import { setTxTimeouts } from '../lib/tx';
import { activePriceCatalog, roomCodesNoFour, roomLabelsOf } from './price-catalog/index';
import { businessDate } from './frontdesk';
import { loadRoomFacts, statusOfFacts } from './room-center-core';
import { loadRoomRules } from './rooms';
import { lockLedger } from './spaces';

const nameKey = (name: string) => name.replace(/\s+/g, '').toLowerCase();
const CN = '一二三四五六七八九';
/** 1 → 一，10 → 十，12 → 十二，21 → 二十一（排数不会过百） */
export function cnNumber(n: number): string {
  if (n < 10) return CN[n - 1] ?? String(n);
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  return `${tens === 1 ? '' : (CN[tens - 1] ?? '')}十${ones ? CN[ones - 1] : ''}`;
}

/** 分区名最多 12 个字（后台「休息大厅分区」同） */
const MAX_ZONE = 12;
/** 一行开头自己写了名字的：「第一排：L101～L109」「A区：…」 */
const ZONE_LABEL = /^\s*([^\s:：\d][^\s:：]{0,11}?[排区])\s*[:：]/;

/**
 * 休息大厅房间备注里的「第几排」：一行认出床位号的算一排，照写的先后是第一排、第二排……（那一行自己写了「第一排：」「A区：」的用它的名字）；
 * 只认这一行的床位号（价目表已经去掉尾号 4 的那份），说明的几行（「共8排」「以客人动线排为：」）没有床位号，不算。
 * 房间备注只写了床位号的（价目表不另存原文），按床位号的字母加第一位数字分排（L101、L109 一排，L201 下一排），照出现的先后
 */
export function hallRowsOf(note: string, beds: readonly string[]): { zone: string; codes: string[] }[] {
  const mine = new Set(beds);
  const seen = new Set<string>();
  const out: { zone: string; codes: string[] }[] = [];
  for (const line of note.split('\n')) {
    const codes = roomCodesNoFour(line).filter((c) => mine.has(c) && !seen.has(c));
    if (!codes.length) continue;
    for (const c of codes) seen.add(c);
    const named = ZONE_LABEL.exec(line)?.[1];
    out.push({ zone: (named ?? `第${cnNumber(out.length + 1)}排`).slice(0, MAX_ZONE), codes });
  }
  if (out.length || !beds.length) return out;
  const byRow = new Map<string, string[]>();
  for (const c of beds) {
    const key = /^[A-Za-z]+\d/.exec(c)?.[0] ?? c;
    byRow.set(key, [...(byRow.get(key) ?? []), c]);
  }
  return byRow.size > 1 ? [...byRow.values()].map((codes, i) => ({ zone: `第${cnNumber(i + 1)}排`, codes })) : [];
}

const isHallEntry = (e: PriceCatalogEntry) => e.sheet === 'room' && e.roomNumbers.length > 0 && [e.name, e.roomArea ?? ''].some((n) => n && isLobbyBusinessType(n));
const isHotelEntry = (e: PriceCatalogEntry) => e.sheet === 'room' && e.roomNumbers.length > 0 && e.variants.some((v) => v.unit === '晚');

async function catalog(db: Db) {
  const { set, entries } = await activePriceCatalog(db);
  const [flags] = set ? await db<{ replaceRooms: boolean }[]>`SELECT replace_rooms FROM price_catalog_sets WHERE id = ${set.id}` : [];
  return { set, entries, replace: !!flags?.replaceRooms };
}

// ───────────────────────── 休息大厅的分区 ─────────────────────────

/** 按表里的排给休息大厅的床位分区；result 里记新建的分区、放进去的床位数，没做成的写进 blocked */
export async function syncHallZonesFromCatalog(deps: Deps, ctx: OpContext, out: RoomTypeSyncResult): Promise<void> {
  const first = await catalog(deps.sql);
  if (!first.entries.some((e) => isHallEntry(e) && hallRowsOf(e.roomNote ?? e.note, e.roomNumbers).length > 0)) return;
  const store = currentStoreId();
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockLedger(tx);
    const { set, entries, replace } = await catalog(tx);
    const rows = entries.filter(isHallEntry).flatMap((e) => hallRowsOf(e.roomNote ?? e.note, e.roomNumbers));
    const codes = [...new Set(rows.flatMap((r) => r.codes))];
    if (!codes.length) return;
    const beds = await tx<{ id: number; code: string; bedNo: string | null; businessType: string; hallZoneId: number | null }[]>`
      SELECT id, code, bed_no, business_type, hall_zone_id FROM spaces
      WHERE store_id = ${store} AND active AND (code IN ${tx(codes)} OR bed_no IN ${tx(codes)}) ORDER BY id FOR NO KEY UPDATE`;
    const lobby = beds.filter((b) => isLobbyBusinessType(b.businessType));
    // 床位号在先（L101 是床位号、空间编码另有的），再认空间编码
    const bedOf = (code: string) => lobby.find((b) => b.bedNo === code) ?? lobby.find((b) => b.code === code && !b.bedNo);
    const zones = await tx<{ id: number; name: string }[]>`SELECT id, name FROM hall_zones WHERE store_id = ${store} AND active ORDER BY sort_order, id`;
    const created: string[] = [];
    const zoneIdOf = new Map<string, number>();
    for (const [i, r] of rows.entries()) {
      if (zoneIdOf.has(r.zone)) continue;
      const have = zones.find((z) => nameKey(z.name) === nameKey(r.zone));
      if (have) zoneIdOf.set(r.zone, Number(have.id));
      else {
        const [row] = await tx<{ id: number }[]>`INSERT INTO hall_zones (name, sort_order, active) VALUES (${r.zone}, ${(i + 1) * 10}, true) RETURNING id`;
        zoneIdOf.set(r.zone, Number(row!.id));
        created.push(r.zone);
      }
    }
    const missing: string[] = [];
    const moves: { id: number; code: string; zone: string; to: number; from: number | null }[] = [];
    for (const r of rows) {
      for (const code of r.codes) {
        const bed = bedOf(code);
        if (!bed) {
          missing.push(code);
          continue;
        }
        const to = zoneIdOf.get(r.zone)!;
        const from = bed.hallZoneId === null ? null : Number(bed.hallZoneId);
        // 只追加的不动已经分了区的床位；以新表为准的照表里的排放
        if (from === to || (!replace && from !== null)) continue;
        moves.push({ id: Number(bed.id), code, zone: r.zone, to, from });
      }
    }
    if (missing.length) out.blocked.push({ name: '休息大厅分区', reason: `${missing.join('、')} 在空间台账里没有这张床位（或已停用），没放进分区` });
    out.hallZones = { created, beds: moves.length };
    if (!moves.length && !created.length) return;
    for (const m of moves) await tx`UPDATE spaces SET hall_zone_id = ${m.to} WHERE id = ${m.id}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'hall_zone_saved',
      targetType: 'hall_zone',
      targetId: 'catalog',
      detail: {
        summary: `价目表「${set?.title ?? ''}」切换生效按表里的排分区：${created.length ? `新建分区 ${created.join('、')}，` : ''}放进分区 ${moves.length} 张床位`,
        source: 'price_catalog_activate',
        priceSetId: set?.id ?? null,
        replace,
        createdZones: created,
        beds: moves.map((m) => ({ code: m.code, zone: m.zone, from: m.from })),
      },
      ip: ctx.ip,
    });
  });
}

// ───────────────────────── 客房 ─────────────────────────

type HotelPlan = { code: string; label: string };

/**
 * 客房那一行的房间与房型：备注里「大房间：G301」「小房间：G302-G308」的名字就是客房的房型，没写名字的房间归这一行的名字（「客房」）；
 * 每晚房价按「大房间 699/晚」这一档，名字对不上的按这一行最低的过夜价
 */
export function hotelPlanOf(e: Pick<PriceCatalogEntry, 'name' | 'roomNumbers' | 'roomNote' | 'note' | 'variants' | 'priceCents'>): { rooms: HotelPlan[]; prices: Map<string, number | null> } {
  const mine = new Set(e.roomNumbers);
  const labelOf = new Map<string, string>();
  for (const l of roomLabelsOf(e.roomNote || e.note)) for (const c of l.codes) if (mine.has(c) && !labelOf.has(c)) labelOf.set(c, l.label);
  const rooms = e.roomNumbers.map((code) => ({ code, label: labelOf.get(code) ?? e.name }));
  const night = new Map(e.variants.filter((v) => v.unit === '晚').map((v) => [nameKey(v.label.replace(/\s*过夜$/, '')), v.priceCents]));
  const prices = new Map([...new Set(rooms.map((r) => r.label))].map((label) => [label, night.get(nameKey(label)) ?? e.priceCents ?? null]));
  return { rooms, prices };
}

/** 这些空间里有人用着的（登记单、钟单、使用单、虫洞休息、排着的钟；与房型台账「以新表为准」停用前的核对同一套） */
export async function busySpaceIds(db: Db, deps: Deps, ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const [now] = await db<{ now: string }[]>`SELECT now() AS now`;
  const facts = await loadRoomFacts(db, await businessDate(db, deps, new Date(now!.now)), ids);
  const busy = new Set([...facts.values()].filter((f) => statusOfFacts(f).inUse).map((f) => Number(f.space.id)));
  for (const r of await db<{ spaceId: number }[]>`
    SELECT space_id FROM wormhole_stays WHERE status = 'open' AND space_id IN ${db(ids)}
    UNION SELECT space_id FROM queued_clocks WHERE status = 'queued' AND space_id IN ${db(ids)}`)
    busy.add(Number(r.spaceId));
  return busy;
}

/** 客房按表建房型与房间（以新表为准的停用表里没有的）；result 里记新建、改了、停用的房间与新建或改了房价的房型 */
export async function syncHotelRoomsFromCatalog(deps: Deps, ctx: OpContext, out: RoomTypeSyncResult): Promise<void> {
  const first = await catalog(deps.sql);
  if (!first.entries.some(isHotelEntry)) return;
  // 客房功能没开的门店没有「客房」页签、不用入住单，表里的客房只是空间台账里的房间（房型那一步已经建好），这里不做
  if (!(await loadRoomRules(deps.sql)).enabled) return;
  const store = currentStoreId();
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockLedger(tx);
    const { set, entries, replace } = await catalog(tx);
    const hotelEntries = entries.filter(isHotelEntry);
    const plans = hotelEntries.map(hotelPlanOf);
    const skipped = new Set(hotelEntries.filter((e) => out.blocked.some((b) => b.name === e.name)).flatMap((e) => e.roomNumbers));
    const wanted = new Map<string, string>();
    for (const p of plans) for (const r of p.rooms) if (!wanted.has(r.code)) wanted.set(r.code, r.label);
    const prices = new Map<string, number | null>();
    for (const p of plans) for (const [label, cents] of p.prices) if (!prices.has(label)) prices.set(label, cents);
    const blocked: string[] = [];

    // ① 客房房间（id 升序）→ ② 客房房型（id 升序）：与入住（房间 → 房型）同向
    const rooms = await tx<{ id: number; roomNo: string; roomTypeId: number; active: boolean; spaceId: number | null; sortOrder: number }[]>`
      SELECT id, room_no, room_type_id, active, space_id, sort_order FROM rooms WHERE store_id = ${store} ORDER BY id FOR UPDATE`;
    // 客房房型全部锁住：按名字认，没有的新建；以新表为准的把每晚房价改成表里的。
    // 用到时才写（这个房型的房间在空间台账里一间都没有的不建、不改）
    const types = await tx<{ id: number; name: string; kind: string; price: number; active: boolean; sortOrder: number }[]>`
      SELECT id, name, kind, price, active, sort_order FROM room_types WHERE store_id = ${store} ORDER BY id FOR UPDATE`;
    const typeIdOf = new Map<string, number | null>();
    const touchedTypes: string[] = [];
    let sort = Math.max(0, ...types.map((t) => t.sortOrder));
    const typeFor = async (label: string): Promise<number | null> => {
      if (typeIdOf.has(label)) return typeIdOf.get(label)!;
      const cents = prices.get(label) ?? null;
      const have = types.find((t) => t.active && nameKey(t.name) === nameKey(label)) ?? types.find((t) => nameKey(t.name) === nameKey(label));
      let id: number | null = null;
      if (!have) {
        if (cents === null || cents <= 0) blocked.push(`房型「${label}」表里没有每晚的价，没建（写「${label} 599/晚」）`);
        else {
          sort += 10;
          const [row] = await tx<{ id: number }[]>`
            INSERT INTO room_types (name, kind, price, block_minutes, sort_order, active, created_by) VALUES (${label}, 'daily', ${cents}, NULL, ${sort}, true, ${ctx.actor.id}) RETURNING id`;
          id = Number(row!.id);
          touchedTypes.push(`新建 ${label}（每晚 ${formatYuan(cents)}）`);
        }
      } else {
        id = Number(have.id);
        let price = have.price;
        if (replace && have.kind === 'daily' && cents !== null && cents > 0 && cents !== have.price) {
          // 会员价要低于门市价（后台改房型同一条）：会员价不低于表里的价的不改
          const [top] = await tx<{ price: number | null }[]>`SELECT max(price)::int AS price FROM room_type_member_prices WHERE room_type_id = ${have.id}`;
          if (top?.price != null && top.price >= cents) blocked.push(`房型「${have.name}」的会员价不低于表里的每晚 ${formatYuan(cents)}，房价没改：先在「客房 → 房型」里改会员价`);
          else price = cents;
        }
        if (!have.active || price !== have.price) {
          await tx`UPDATE room_types SET active = true, price = ${price}, updated_at = now() WHERE id = ${have.id}`;
          touchedTypes.push(have.active ? `改房价 ${have.name}（每晚 ${formatYuan(price)}）` : `重新启用 ${have.name}`);
        }
        if (have.kind !== 'daily' && cents !== null) blocked.push(`房型「${have.name}」是按钟点计的，表里写的每晚价没改它`);
      }
      typeIdOf.set(label, id);
      return id;
    };

    // ③ 空间（id 升序；表里的、挂着的与所有「客房」空间），锁住以后再核对有没有人住
    const spaceRows = await tx<{ id: number; code: string; businessType: string; active: boolean; floor: string }[]>`
      SELECT s.id, s.code, s.business_type, s.active, coalesce(regexp_replace(f.code, '^L', ''), '') AS floor FROM spaces s LEFT JOIN floors f ON f.id = s.floor_id
      WHERE s.store_id = ${store}
        AND (s.business_type = ${ROOM_BUSINESS_TYPE} OR s.code IN ${tx([...wanted.keys()])} OR s.id = ANY(${rooms.flatMap((r) => (r.spaceId === null ? [] : [Number(r.spaceId)]))}::int[]))
      ORDER BY s.id FOR UPDATE OF s`;
    const occupied = new Set(
      (await tx<{ roomId: number }[]>`SELECT room_id FROM room_stays WHERE status = 'open' AND room_id = ANY(${rooms.map((r) => Number(r.id))}::int[])`).map((r) => Number(r.roomId)),
    );
    const spaceOf = (code: string) => spaceRows.find((s) => s.code === code && s.active && s.businessType === ROOM_BUSINESS_TYPE);
    const created: string[] = [];
    const updated: string[] = [];
    /** 表里有的房间（按 id）与「客房」空间（按 id）：以新表为准时这些不停 */
    const keptRooms = new Set<number>();
    const keptSpaces = new Set<number>();
    let order = Math.max(0, ...rooms.map((r) => r.sortOrder));
    const noSpace: string[] = [];
    for (const [code, label] of wanted) {
      const space = spaceOf(code);
      if (space) keptSpaces.add(Number(space.id));
      // 先认挂着这个空间的房间，再认同房号的（房号全店不重复，停用的也算）
      const room = (space && rooms.find((r) => r.spaceId !== null && Number(r.spaceId) === Number(space.id))) ?? rooms.find((r) => nameKey(r.roomNo) === nameKey(code));
      if (room) keptRooms.add(Number(room.id));
      if (!space) {
        // 房型那一步已经写明没建这一行的（推不出楼层……）不再重复报
        if (!skipped.has(code)) noSpace.push(code);
        continue;
      }
      const typeId = await typeFor(label);
      if (typeId === null) continue;
      if (!room) {
        order += 10;
        await tx`
          INSERT INTO rooms (room_no, floor, room_type_id, sort_order, active, created_by, space_id)
          VALUES (${code}, ${space.floor.slice(0, MAX_ROOM_FLOOR)}, ${typeId}, ${Math.min(order, 9999)}, true, ${ctx.actor.id}, ${space.id})`;
        created.push(code);
        continue;
      }
      const busy = occupied.has(Number(room.id));
      const relink = room.spaceId === null || Number(room.spaceId) !== Number(space.id);
      // 有人住的不换挂（房费明细上的房号要与入住时一致，与后台改房间同一条）
      if (relink && busy) {
        blocked.push(`${room.roomNo} 有人住，没挂到空间台账的 ${code} 上：退房以后再切换生效一次`);
        continue;
      }
      if (room.roomNo !== code && rooms.some((x) => x.id !== room.id && nameKey(x.roomNo) === nameKey(code))) {
        blocked.push(`房号 ${code} 已经是另一间房的，${room.roomNo} 没改成 ${code}：到「客房 → 房间」里核对`);
        continue;
      }
      const retype = Number(room.roomTypeId) !== typeId;
      if (retype && busy) blocked.push(`${code} 有人住，房型没改成「${label}」：退房以后再切换生效一次`);
      const nextType = retype && !busy ? typeId : Number(room.roomTypeId);
      if (room.active && !relink && nextType === Number(room.roomTypeId) && room.roomNo === code) continue;
      await tx`UPDATE rooms SET room_no = ${code}, room_type_id = ${nextType}, active = true, space_id = ${space.id}, updated_at = now() WHERE id = ${room.id}`;
      updated.push(code);
    }

    if (noSpace.length) blocked.push(`${noSpace.join('、')} 在空间台账里没有在用的「客房」空间，没建客房房间：先在「房态房型」里建好这几间（业态「${ROOM_BUSINESS_TYPE}」）`);

    // 以新表为准：表里没有的客房房间停用，表里没有的「客房」空间一起停（有人住、有人用着的不停）。
    // 表里的客房一间都没建成的不停（不然客房全停了），写明
    const removed: string[] = [];
    /** 随空间停用取消挂接的房间（房间已停用） */
    const unlinked: string[] = [];
    const inPlace = keptRooms.size + created.length > 0;
    if (replace && !inPlace) blocked.push('表里的客房一间都没建成，原来的客房房间没停用');
    if (replace && inPlace) {
      const busySpaces = await busySpaceIds(
        tx,
        deps,
        spaceRows.filter((s) => s.active && !keptSpaces.has(Number(s.id))).map((s) => Number(s.id)),
      );
      const skip = new Set<number>();
      for (const r of rooms.filter((x) => x.active && !keptRooms.has(Number(x.id)))) {
        const sp = r.spaceId === null ? undefined : spaceRows.find((s) => Number(s.id) === Number(r.spaceId));
        if (occupied.has(Number(r.id)) || (sp && busySpaces.has(Number(sp.id)))) {
          blocked.push(`${r.roomNo} 不在表里，但有人住，没停用：退房以后再切换生效一次，或到「客房 → 房间」里停`);
          if (sp) skip.add(Number(sp.id));
          continue;
        }
        await tx`UPDATE rooms SET active = false, updated_at = now() WHERE id = ${r.id}`;
        removed.push(r.roomNo);
      }
      // 「客房」空间：表里没有、没挂着表里的房间、没人用的停用（挂着停用了的房间的一起停）
      const keepSpaceOfRoom = new Set(rooms.filter((r) => keptRooms.has(Number(r.id)) && r.spaceId !== null).map((r) => Number(r.spaceId)));
      for (const sp of spaceRows.filter((s) => s.active && s.businessType === ROOM_BUSINESS_TYPE && !keptSpaces.has(Number(s.id)) && !keepSpaceOfRoom.has(Number(s.id)))) {
        if (skip.has(Number(sp.id))) continue;
        if (busySpaces.has(Number(sp.id))) {
          blocked.push(`空间 ${sp.code} 不在表里，但有人用着，没停用：用完以后再切换生效一次`);
          continue;
        }
        await tx`UPDATE spaces SET active = false, version = version + 1, updated_at = now() WHERE id = ${sp.id}`;
        // 挂着的房间（上面已停用，或原来就停用着的）一起取消挂接：挂着客房的空间不能停用（后台改空间同一条，先取消挂接），
        // 不然 check「客房房间与空间台账挂接一致」判为挂接不符（2026-12-12 demo 启用价目草稿后 W301–W306 复现）
        const off = await tx<{ roomNo: string }[]>`UPDATE rooms SET space_id = NULL, updated_at = now() WHERE space_id = ${sp.id} AND NOT active RETURNING room_no`;
        unlinked.push(...off.map((r) => r.roomNo));
        if (!removed.includes(sp.code)) removed.push(sp.code);
      }
    }
    if (blocked.length) out.blocked.push(...blocked.map((reason) => ({ name: '客房', reason })));
    out.hotel = { created, updated, removed, types: touchedTypes };
    if (!created.length && !updated.length && !removed.length && !touchedTypes.length) return;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'room_saved',
      targetType: 'room',
      targetId: 'catalog',
      detail: {
        summary:
          `价目表「${set?.title ?? ''}」切换生效按表建客房：` +
          [
            touchedTypes.length ? `房型 ${touchedTypes.join('、')}` : '',
            created.length ? `新建 ${created.join('、')}` : '',
            updated.length ? `挂上 / 改房型 / 启用 ${updated.join('、')}` : '',
            removed.length ? `停用表里没有的 ${removed.join('、')}` : '',
            unlinked.length ? `取消挂接 ${unlinked.join('、')}` : '',
          ]
            .filter(Boolean)
            .join('；'),
        source: 'price_catalog_activate',
        priceSetId: set?.id ?? null,
        replace,
        types: touchedTypes,
        created,
        updated,
        removed,
        unlinked,
      },
      ip: ctx.ip,
    });
  });
}
