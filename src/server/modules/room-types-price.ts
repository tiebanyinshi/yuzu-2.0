// 价目表「房间价格」→ 房态中心的房型与房间（店主 2026-12-11：「模版房间价格的表里会有一列是说明房型的，按房型分，备注是指房间号或者其他信息，
// 涉及房间号的就按备注的房间号去创建」；docs/CRM_ROOM_FLOW.md 第 27 节，PENDING_DECISIONS RF33）。
// 切换生效以后另起一个事务（与自动设台位一样，没写成不影响已经生效的价目表）：生效中的价目表「房间价格」每一行是一个房型，备注里认出的房号是它的房间——
//   · 房型按名字认（不分大小写，与房型台账导入同一口径 SL1）；没有的新建，停用着的重新启用；
//   · 房间按房号认：没有的新建（楼层先看备注里「2楼：V999、V888」，再按房号推 SL2，再看这个房型已有房间的楼层；都推不出的那一行不写、写明原因），
//     归在别的房型、停用着的改归这个房型并启用；已经在这个房型里的不动；
//   · 只加不减：表里没写的房型、房间不停用；房型上的收费参考等五样、房间的几人房与容量不改（那些归房型台账导入管）。
// 写法、加锁与房型台账导入的「覆盖房型」共用（room-types.ts 的 planRows / writeRoomTypeRows，docs/LOCKING.md 第 5 节）：
// 空间台账的咨询锁 → 房型的咨询锁 → 要改的空间（id 升序，排他）。每次写一条房型台账导入记录（方式「覆盖房型」，文件名写价目表的名字）与审计。

import { createHash, randomUUID } from 'node:crypto';
import { businessTypeOfName, DEFAULT_ROOM_TYPE_MODULE, MAX_ROOM_TYPE_NAME, type RoomTypeIssue, type RoomTypeRow, type RoomTypeSyncResult } from '@shared/room-types';
import type { Db } from '../db';
import { writeAudit } from '../lib/audit';
import type { Deps, OpContext } from '../lib/context';
import { currentStoreId } from '../lib/store-context';
import { setTxTimeouts } from '../lib/tx';
import { activePriceCatalog, floorHintsOf } from './price-catalog/index';
import { floorByDigit, planRows, writeRoomTypeRows, type Plan, type PlanOpts, type State } from './room-types';
import { lockLedger } from './spaces';
import { lockCategories } from './table-types';

/** 一组值里最多的那个（一样多取先出现的）；空的为 null */
function mostCommon(values: string[]): string | null {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** 现在归在这个房型（按名字，不分大小写）里的在用房间 */
const roomsOfType = (state: State, name: string) => state.rooms.filter((r) => r.active && state.typeOf(r)?.name.toLowerCase() === name.toLowerCase());

/** 房型名比较时不分大小写、不管空格（价目表的「spa房」就是默认房型「SPA 房」，与价目表同名比较的口径一样） */
const nameKey = (name: string) => name.replace(/\s+/g, '').toLowerCase();

/** 生效中的价目表「房间价格」里写了房号的每一行 → 房型台账的一行（几人房、收费参考这些不带）；房型名换成系统里已有的那个写法 */
async function catalogRows(db: Db) {
  const { set, entries } = await activePriceCatalog(db);
  const list = entries.filter((e) => e.sheet === 'room');
  const withRooms = list.filter((e) => e.roomNumbers.length > 0);
  const known = new Map<string, string>();
  for (const c of await db<{ name: string }[]>`SELECT name FROM room_categories WHERE store_id = ${currentStoreId()} ORDER BY active DESC, id`) {
    if (!known.has(nameKey(c.name))) known.set(nameKey(c.name), c.name);
  }
  const rows: RoomTypeRow[] = withRooms.map((e, i) => ({
    row: i + 1,
    name: known.get(nameKey(e.name)) ?? e.name,
    total: e.roomNumbers.length,
    feeRef: '',
    feeNote: '',
    area: '',
    module: DEFAULT_ROOM_TYPE_MODULE,
    groups: [{ label: '', capacity: null, rooms: e.roomNumbers, skipped: [] }],
    otherNote: '',
  }));
  const issues: RoomTypeIssue[] = [];
  const names = new Map<string, string>();
  const owner = new Map<string, string>();
  for (const r of rows) {
    const key = nameKey(r.name);
    if ([...r.name].length > MAX_ROOM_TYPE_NAME) issues.push({ row: r.row, message: `房型名超过 ${MAX_ROOM_TYPE_NAME} 个字，房态中心放不下：在价目表里改短再切换生效` });
    if (names.has(key)) issues.push({ row: r.row, message: `「${names.get(key)}」写了两行：同一个房型只写一行` });
    names.set(key, r.name);
    const dup = r.groups[0]!.rooms.filter((c) => owner.has(c));
    if (dup.length) issues.push({ row: r.row, message: `房号 ${dup.join('、')} 在「${owner.get(dup[0]!)}」里也写了：一间房只能归一个房型` });
    for (const c of r.groups[0]!.rooms) if (!owner.has(c)) owner.set(c, r.name);
  }
  const hints = new Map(withRooms.map((e, i) => [i + 1, floorHintsOf(e.note)]));
  const opts: PlanOpts = {
    keepFields: true,
    // 已有房型的新房间照它已有房间的业态（最多的那种）；新房型按房型名推
    businessTypeOf: (row, state) => mostCommon(roomsOfType(state, row.name).map((r) => r.businessType)) ?? businessTypeOfName(row.name),
    floorOf: (row, code, state) => {
      const hint = hints.get(row.row)?.get(code);
      if (hint !== undefined && state.floors.has(`L${hint}`)) return `L${hint}`;
      // 按房号推；R01、V999 这种推不出（或没有那一层）的放在这个房型已有房间最多的那一层
      return floorByDigit(code, state) ?? mostCommon(roomsOfType(state, row.name).map((r) => r.floorCode));
    },
  };
  const sha256 = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  return { set, rows, issues, opts, sha256, noRooms: list.filter((e) => e.roomNumbers.length === 0).map((e) => e.name) };
}

const FLOOR_TIP = '（也可以在价目表「房间价格」的备注里写楼层，如「3楼：R01-R08」）';

/** 有问题的行写成原因；要写的是没问题、又有变化的行 */
function split(p: Plan) {
  const bad = new Map<number, string[]>();
  for (const i of p.issues) bad.set(i.row, [...(bad.get(i.row) ?? []), i.message.includes('推不出楼层') ? `${i.message}${FLOOR_TIP}` : i.message]);
  return {
    blocked: p.rows.filter((r) => bad.has(r.row)).map((r) => ({ name: r.name, reason: bad.get(r.row)!.join('；') })),
    ok: p.rows.filter((r) => !bad.has(r.row)),
    todo: p.rows.filter((r) => !bad.has(r.row) && r.change !== 'unchanged'),
  };
}

/**
 * 价目表切换生效以后按「房间价格」的房号写房型与房间。都已经一样的什么都不写（再做一遍不写记录、不写审计）。
 * 由切换生效的接口调（要 catalog.manage；房型台账导入同样认 catalog.manage），调用方接住异常、不影响价目表生效
 */
export async function syncRoomTypesFromCatalog(deps: Deps, ctx: OpContext): Promise<RoomTypeSyncResult> {
  const out: RoomTypeSyncResult = { types: [], createdTypes: [], reactivatedTypes: [], createdRooms: [], movedRooms: [], blocked: [], noRooms: [] };
  const first = await catalogRows(deps.sql);
  out.noRooms = first.noRooms;
  if (first.rows.length === 0) return out;
  const quick = split(await planRows(deps.sql, first, first.sha256, first.opts));
  out.blocked = quick.blocked;
  out.types = quick.ok.map((r) => r.name);
  if (quick.todo.length === 0) return out;

  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockLedger(tx);
    await lockCategories(tx);
    const src = await catalogRows(tx);
    const p = await planRows(tx, src, src.sha256, src.opts);
    // 新房号已经是哪张床的床位号：那一行不写（不让两个空间叫同一个号）
    const newCodes = p.rows.flatMap((r) => r.rooms.filter((x) => x.state === 'new').map((x) => x.code));
    if (newCodes.length) {
      for (const b of await tx<{ code: string; bedNo: string }[]>`
        SELECT code, bed_no FROM spaces WHERE store_id = ${currentStoreId()} AND bed_no IN ${tx(newCodes)} ORDER BY bed_no`) {
        const row = p.rows.find((r) => r.rooms.some((x) => x.state === 'new' && x.code === b.bedNo))!;
        p.issues.push({ row: row.row, message: `房号 ${b.bedNo} 已经是床位 ${b.code} 的床位号，请换一个` });
      }
    }
    const { blocked, ok, todo } = split(p);
    out.blocked = blocked;
    out.types = ok.map((r) => r.name);
    if (todo.length === 0) return;
    const byCode = new Map(p.state.rooms.map((x) => [x.code, x]));
    const touched = [...new Set(todo.flatMap((r) => r.rooms.filter((x) => x.changes.length).map((x) => Number(byCode.get(x.code)!.id))))].sort((a, b) => a - b);
    if (touched.length) await tx`SELECT id FROM spaces WHERE id IN ${tx(touched)} ORDER BY id FOR UPDATE`;
    const title = src.set?.title ?? '';
    const { counts, created, moved } = await writeRoomTypeRows(tx, p, todo, ctx.actor, { note: `价目表「${title}」切换生效按房号建`, keepFields: true });
    const skipped = blocked.map((b) => b.name);
    const [imp] = await tx<{ id: number }[]>`
      INSERT INTO room_type_imports (mode, file_name, file_sha256, type_count, created_types, updated_types, unchanged_types, removed_types,
                                     created_rooms, updated_rooms, removed_rooms, skipped_types, client_key, request_hash, created_by)
      VALUES ('overlay', ${`价目表「${title}」切换生效`.slice(0, 200)}, ${src.sha256}, ${todo.length}, ${counts.createdTypes}, ${counts.updatedTypes}, ${counts.unchangedTypes}, 0,
              ${counts.createdRooms}, ${counts.updatedRooms}, 0, ${skipped}, ${randomUUID()}, ${src.sha256}, ${ctx.actor.id})
      RETURNING id`;
    out.createdTypes = todo.filter((r) => r.isNew && !r.category).map((r) => r.name);
    out.reactivatedTypes = todo.filter((r) => r.isNew && r.category).map((r) => r.name);
    out.createdRooms = created;
    out.movedRooms = moved;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'space_import',
      targetType: 'room_type_import',
      targetId: Number(imp!.id),
      detail: {
        summary: `价目表「${title}」切换生效按房号写房型：新建 ${counts.createdTypes} 个房型、${counts.createdRooms} 间房，改归房型 ${counts.updatedRooms} 间${skipped.length ? `；没写：${skipped.join('、')}` : ''}`,
        source: 'price_catalog_activate',
        priceSetId: src.set?.id ?? null,
        createdTypes: out.createdTypes,
        reactivatedTypes: out.reactivatedTypes,
        createdRooms: created,
        movedRooms: moved,
        blocked,
      },
      ip: ctx.ip,
    });
  });
  return out;
}
