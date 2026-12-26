// 组头「开房派不派技师」（店主 2026-12-18，docs/ROOM_PRICE_TABLE.md 第 7 节、docs/PENDING_DECISIONS.md JG57）：
// 价格表的房间类型选了「派」的，这一组的房间也能派钟——与技师服务类业态（SPA、按摩……6 种）、休息大厅床位、开着使用单的轰趴房
// 一起算（@shared/room-center 的 takesSessions）。只加不减：组头选「不派」的，业态是那 6 种的照旧能派。
// 这间归哪个房型照房态中心的归法：直接指定的（在用）在先，其次按业态归的第一个在用房型（room-center.ts 的 categoryOf、usage-price.ts 同一条）；
// 房型不在组里、组停用或删了的不算。
// 价格表的写入（改组头、改一行、导入）、房型树（改房型管的业态、停用房型、按房号改归）、《房间与房价》导入、客房移到别的房型，都可能让房不再算派技师：写之前取一次「现在算派技师的房」（groupDispatchIds），写完再取一次，
// 少了的房里还有派不了钟的钟单整笔拒绝（assertSessionsKept）。
// 锁：派钟先给这一间加共享锁再另起一句读组头（lockServiceSpace）；价格表写完以后照 id 升序给少了的那几间加排他锁再看钟单。
// 两边在空间一行上排队，不会派进一间刚改成不派的房、又漏看那张钟单。
import { takesSessions } from '@shared/room-center';
import type { Db } from '../db';
import { conflict } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';

/** 这间房现在归的房型 id（没有为空）：空间表的别名要写成 sp */
const categoryOfSql = (db: Db) => db`coalesce(
    (SELECT c1.id FROM room_categories c1 WHERE c1.id = sp.room_category_id AND c1.active AND c1.deleted_at IS NULL),
    (SELECT c2.id FROM room_categories c2 WHERE c2.store_id = sp.store_id AND c2.active AND c2.deleted_at IS NULL AND sp.business_type = ANY(c2.business_types)
     ORDER BY c2.sort_order, c2.id LIMIT 1))`;

/** 这间房的房间类型组头选了「派」技师：空间表的别名要写成 sp */
export const groupDispatchSql = (db: Db) => db`coalesce((
  SELECT g.dispatch_technician FROM room_categories gc JOIN room_groups g ON g.id = gc.group_id AND g.active AND g.deleted_at IS NULL
  WHERE gc.id = ${categoryOfSql(db)}), false)`;

/** 一间房的组头派不派技师（派钟、改业态时核对用；调用方已锁住这一间） */
export async function groupDispatchOf(db: Db, spaceId: number): Promise<boolean> {
  const [r] = await db<{ dispatch: boolean }[]>`SELECT ${groupDispatchSql(db)} AS dispatch FROM spaces sp WHERE sp.id = ${spaceId}`;
  return r?.dispatch ?? false;
}

/** 现在算组头派技师的在用房间（本店）：价格表写入之前取一次，写完交给 assertSessionsKept */
export async function groupDispatchIds(db: Db): Promise<Set<number>> {
  const rows = await db<{ id: number }[]>`
    SELECT sp.id FROM spaces sp WHERE sp.store_id = ${currentStoreId()} AND sp.active AND sp.deleted_at IS NULL AND ${groupDispatchSql(db)}`;
  return new Set(rows.map((r) => Number(r.id)));
}

/**
 * 价格表写完以后：写之前算组头派技师（before）、现在不算的房里还有没结束的钟单（客人在店）、又不是别的派得了钟的
 * （技师服务类业态、休息大厅床位、开着使用单的轰趴房）的整笔拒绝——与空间台账改业态（spaces.ts SPACE_HAS_SESSIONS）、每日自检同一条。
 * 调用方已取房型咨询锁、锁了价格表那几行；这里照 id 升序锁住少了的那几间再看
 */
export async function assertSessionsKept(tx: Db, before: ReadonlySet<number>): Promise<void> {
  if (!before.size) return;
  const after = await groupDispatchIds(tx);
  const spaceIds = [...before].filter((id) => !after.has(id)).sort((a, b) => a - b);
  if (!spaceIds.length) return;
  await tx`SELECT id FROM spaces WHERE id IN ${tx(spaceIds)} ORDER BY id FOR UPDATE`;
  const rows = await tx<{ ref: string; businessType: string; partyOpen: boolean }[]>`
    SELECT s.session_no || ' ' || coalesce(sp.bed_no, sp.code) AS ref, sp.business_type,
           EXISTS (SELECT 1 FROM space_usages u WHERE u.space_id = sp.id AND u.status = 'open') AS party_open
    FROM technician_sessions s JOIN visits v ON v.id = s.visit_id JOIN spaces sp ON sp.id = s.space_id
    WHERE s.space_id IN ${tx(spaceIds)} AND s.status IN ('waiting', 'serving') AND v.status = 'open'
    ORDER BY s.id`;
  const stranded = rows.filter((r) => !takesSessions(r.businessType, r.partyOpen, false));
  if (stranded.length) {
    throw conflict(
      'ROOM_GROUP_HAS_SESSIONS',
      `${stranded.length} 张没结束的钟单在这些房里（如 ${stranded
        .slice(0, 3)
        .map((r) => r.ref)
        .join('、')}），这样改以后这些房不再算派技师、派不了钟：等下钟后再改，或在钟房把钟单换到别的房间`,
      { sessions: stranded.map((r) => r.ref) },
    );
  }
}
