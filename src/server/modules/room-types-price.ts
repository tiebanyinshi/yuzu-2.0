// 价目表「房间价格」→ 房态中心的房型与房间（店主 2026-12-11：「模版房间价格的表里会有一列是说明房型的，按房型分，备注是指房间号或者其他信息，
// 涉及房间号的就按备注的房间号去创建」；docs/CRM_ROOM_FLOW.md 第 27、28 节，PENDING_DECISIONS RF33、RF34）。
// 切换生效以后另起一个事务（与自动设台位一样，没写成不影响已经生效的价目表）。表里一行是房态页上的一类（大类，迁移 981 的 group_name）：
//   · 这一类的房型：名字（不分大小写、不管空格）是已有房型的就是它；是已有房型的大类的（按摩房 = 按摩中式房 + 按摩泰式房），这一类就是那个大类；
//     都不是的，写到的房间已经都在某个大类里的一个房型（情侣足浴房）就是它，名字里含着那个大类（足浴情侣房 ⊃ 足浴）的建在那个大类下，否则自己是一类；
//   · 备注里「头疗:S328—S336」这样写的：那几间归「头疗房」，放进这一类（SPA 房这一类里分 SPA 房和头疗房）；「单人间：…」记几人间（轰趴房的「4人位」同样）；
//   · 房间：已经在这一类里另一个房型的（按摩中式房）不动；别的归这一类的房型——没有的新建（楼层先看备注里「2楼：V999」、再按房号推、再看同类房间），
//     归在别处、停用着的改归、启用；
//   · 以新表为准导入的（迁移 984 replace_rooms）：表里写到的这几类里、表里没有的房间停用（T301…）；大厅类、有人用着的不停用、写明原因；
//     客房的由后面客房那一步按表停（room-catalog-sync.ts，店主 2026-12-12）；
//     没写到的类（休息大厅……）不动。不是以新表为准的只加不减；房型上的收费参考等五样不改。
// 写法、加锁与房型台账导入的「覆盖房型」共用（room-types.ts 的 planRows / writeRoomTypeRows，docs/LOCKING.md 第 5 节）：
// 空间台账的咨询锁 → 房型的咨询锁 → 要改、要停用的空间（id 升序，排他）→ 拿到锁以后再核对占用。每次写一条房型台账导入记录与审计。

import { createHash, randomUUID } from 'node:crypto';
import { businessTypeOfName, capacityOfLabel, DEFAULT_ROOM_TYPE_MODULE, labelOfCapacity, MAX_ROOM_TYPE_NAME, type RoomTypeRow, type RoomTypeSyncResult } from '@shared/room-types';
import type { Db } from '../db';
import { writeAudit } from '../lib/audit';
import type { Deps, OpContext } from '../lib/context';
import { currentStoreId } from '../lib/store-context';
import { setTxTimeouts } from '../lib/tx';
import { activePriceCatalog, floorHintsOf, roomLabelsOf } from './price-catalog/index';
import { isLobbyBusinessType } from '@shared/room-center';
import { busyRooms, floorByDigit, loadState, planRows, writeRoomTypeRows, type Plan, type PlanOpts, type State } from './room-types';
import { isDiningRoomEntry } from './dining-catalog-sync';
import { lockLedger } from './spaces';
import { lockCategories } from './table-types';

type Cat = State['all'][number];
type Room = State['rooms'][number];

/** 一组值里最多的那个（一样多取先出现的）；空的为 null */
function mostCommon<T>(values: T[]): T | null {
  const counts = new Map<T, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** 房型名比较时不分大小写、不管空格（价目表的「spa房」就是默认房型「SPA 房」） */
const nameKey = (name: string) => name.replace(/\s+/g, '').toLowerCase();
/** 房型在房态页上的那一类：写了大类的是大类，没写的自己就是一类 */
const classOf = (c: Pick<Cat, 'name' | 'groupName'>) => c.groupName || c.name;
/** 「单人间」「双人间」「6人间」：给房间记几人间的那几句（不是房型名） */
const isKindLabel = (label: string) => /人[间房]$/.test(label) && capacityOfLabel(label) !== null;
/** 「更替」只停这两种来源的房型里的房间：客房按入住单、大厅类按床位，不在这里停（SL6） */
const REMOVABLE = ['service', 'party'];

interface Target {
  name: string;
  /** 新版式（区域、CRM模块那两列）写进房型的；原来的版式为空，不改 */
  area: string;
  module: string;
  /** 写进房型的大类：自己就是这一类的为空 */
  group: string;
  /** 这一类（大类）的名字：新房间的楼层、业态照这一类的房间推 */
  cls: string;
  /** 价目表第几行（withRooms 里的下标）：楼层的备注从这一行取 */
  entry: number;
  rooms: Map<string, { label: string; capacity: number | null }>;
}

/** 生效中的价目表「房间价格」→ 要写的房型（每个房型一行，几人间相同的房间一组）与要停用的房间 */
async function catalogRows(db: Db) {
  const { set, entries } = await activePriceCatalog(db);
  // 餐饮包房建在餐饮的桌台上（dining-catalog-sync.ts，店主 2026-12-12），不建房态页的房间
  const list = entries.filter((e) => e.sheet === 'room' && !isDiningRoomEntry(e));
  const withRooms = list.filter((e) => e.roomNumbers.length > 0);
  const [flags] = set ? await db<{ replaceRooms: boolean }[]>`SELECT replace_rooms FROM price_catalog_sets WHERE id = ${set.id}` : [];
  const state = await loadState(db);
  // 在用的在前：同名的停用房型只在没有在用的时候认（写入时重新启用）
  const cats = [...state.categories, ...state.all.filter((c) => !c.active)];
  const catOf = (key: string) => cats.find((c) => nameKey(c.name) === key) ?? null;
  const groupOf = (key: string) => state.categories.find((c) => c.groupName && nameKey(c.groupName) === key)?.groupName ?? null;
  const typeNow = (code: string) => {
    const r = state.roomOf(code);
    return r?.active ? state.typeOf(r) : null;
  };
  const claimed = new Set(withRooms.map((e) => catOf(nameKey(e.name))?.id).filter((id) => id !== undefined));
  const targets = new Map<string, Target>();
  const want = (name: string, cls: string, entry: number) => {
    const key = nameKey(name);
    const e = withRooms[entry]!;
    if (!targets.has(key)) targets.set(key, { name, group: nameKey(cls) === key ? '' : cls, cls, entry, area: e.roomArea ?? '', module: e.roomModule ?? '', rooms: new Map() });
    return targets.get(key)!;
  };
  // 新版式的「区域」→ 大类（店主 2026-12-11 新模版：SPA 的 spa房、头疗房，按摩区的按摩中式房、按摩泰式房）：
  // 已有的大类名、自己就是一类的房型名，与区域一样或去掉末尾「区 / 房」一样的用它（「按摩区」→ 按摩房，「SPA」→ SPA 房），都没有的就用区域本身
  const stemOf = (n: string) => nameKey(n).replace(/[区房]$/, '');
  const classNames = [...state.categories.map((c) => c.groupName).filter(Boolean), ...state.categories.filter((c) => !c.groupName).map((c) => c.name)];
  const areaClass = (area: string) => classNames.find((n) => nameKey(n) === nameKey(area)) ?? classNames.find((n) => stemOf(area).length >= 2 && stemOf(n) === stemOf(area)) ?? area;
  const covered = new Set<string>();
  const listed = new Set<string>();
  const owner = new Map<string, string>();
  const notes: { name: string; reason: string }[] = [];

  withRooms.forEach((e, i) => {
    const key = nameKey(e.name);
    // 这一行的房型（tName）与它所在的那一类（cls）
    let tName = e.name;
    let cls = e.name;
    const own = catOf(key);
    const group = groupOf(key);
    // 新版式（表头有区域、房间备注）：一行一个房型，大类按区域分，房间备注里的「名字：」都是几人间（大房间、单人间）
    const ledger = !!(e.roomArea || e.roomNote);
    if (ledger) {
      tName = own?.name ?? e.name;
      cls = e.roomArea ? areaClass(e.roomArea) : own ? classOf(own) : e.name;
    } else if (own) {
      tName = own.name;
      cls = classOf(own);
    } else if (group) {
      cls = group;
      tName = catOf(nameKey(group))?.name ?? group;
    } else {
      const now = e.roomNumbers.map(typeNow).filter((c): c is Cat => !!c);
      const only = now.length > 0 && now.every((c) => c.id === now[0]!.id) ? now[0]! : null;
      const most = mostCommon(now);
      const stem = most ? nameKey(classOf(most)).replace(/房$/, '') : '';
      if (only && only.groupName && nameKey(only.groupName) !== nameKey(only.name) && !claimed.has(only.id)) {
        // 写法不一样的同一个房型（足浴情侣房 = 情侣足浴房）：房间已经都在它里面
        tName = only.name;
        cls = only.groupName;
      } else if (most && stem.length >= 2 && key.includes(stem)) cls = classOf(most);
    }
    covered.add(nameKey(cls));
    const isClassType = nameKey(tName) === nameKey(cls);

    // 备注里「名字：房号」：房型名的那几间归那个房型（放进这一类），几人间的记下来
    const sub = new Map<string, string>();
    const kinds = new Map<string, { label: string; capacity: number | null }>();
    for (const l of roomLabelsOf(ledger ? (e.roomNote ?? '') : e.note)) {
      if (ledger || isKindLabel(l.label)) {
        for (const c of l.codes) kinds.set(c, { label: l.label, capacity: capacityOfLabel(l.label) });
        continue;
      }
      const lk = nameKey(l.label);
      const keys = lk.endsWith('房') ? [lk] : [lk, `${lk}房`];
      const name = keys.includes(nameKey(tName)) ? tName : (keys.map(catOf).find(Boolean)?.name ?? (l.label.endsWith('房') ? l.label : `${l.label}房`));
      for (const c of l.codes) sub.set(c, name);
    }
    for (const v of e.variants) if (v.seats) for (const c of v.roomNumbers ?? []) kinds.set(c, { label: labelOfCapacity(v.seats), capacity: v.seats });

    // 房间只按这一行的房号建（页面上改过房号的，备注里删掉的那几间不再建）；备注只用来分房型、记几人间
    for (const code of new Set(e.roomNumbers)) {
      if (owner.has(code)) {
        notes.push({ name: e.name, reason: `房号 ${code} 在「${owner.get(code)}」里也写了：一间房只能归一个房型，按「${owner.get(code)}」` });
        continue;
      }
      owner.set(code, e.name);
      listed.add(code);
      // 情侣房没写几人间、这间也还没填人数的，按双人间记（店主 2026-12-11：房卡都要写几人间，docs/CRM_ROOM_FLOW.md 第 30 节，RF36）
      const couple = /情侣/.test(sub.get(code) ?? tName) && !state.roomOf(code)?.capacity;
      const kind = kinds.get(code) ?? (couple ? { label: labelOfCapacity(2), capacity: 2 } : { label: '', capacity: null });
      const named = sub.get(code);
      if (named) {
        want(named, cls, i).rooms.set(code, kind);
        continue;
      }
      const now = typeNow(code);
      // 已经在这一类里另一个房型的（按摩中式房、头疗房）不动；写了几人间的照记
      // 新版式一行一个房型，写在哪一行就归哪个房型，不在此列
      if (!ledger && now && isClassType && nameKey(now.name) !== nameKey(tName) && now.groupName && nameKey(now.groupName) === nameKey(cls)) {
        if (kind.label) want(now.name, cls, i).rooms.set(code, kind);
        continue;
      }
      want(tName, cls, i).rooms.set(code, kind);
    }
  });

  const all = [...targets.values()];
  const rows: RoomTypeRow[] = all.map((t, i) => {
    const groups = new Map<string, { label: string; capacity: number | null; rooms: string[]; skipped: string[] }>();
    for (const [code, k] of t.rooms) {
      const g = groups.get(k.label) ?? { label: k.label, capacity: k.capacity, rooms: [], skipped: [] };
      g.rooms.push(code);
      groups.set(k.label, g);
    }
    return { row: i + 1, name: t.name, total: t.rooms.size, feeRef: '', feeNote: '', area: t.area, module: t.module || DEFAULT_ROOM_TYPE_MODULE, groups: [...groups.values()], otherNote: '' };
  });
  const issues = rows.filter((r) => [...r.name].length > MAX_ROOM_TYPE_NAME).map((r) => ({ row: r.row, message: `房型名超过 ${MAX_ROOM_TYPE_NAME} 个字，房态中心放不下：在价目表里改短再切换生效` }));
  const targetOf = (row: RoomTypeRow) => all[row.row - 1]!;
  const inClass = (cls: string) => state.rooms.filter((r) => r.active && nameKey(classOf(state.typeOf(r) ?? { name: '', groupName: '' })) === nameKey(cls));
  const roomsOfType = (name: string) => state.rooms.filter((r) => r.active && nameKey(state.typeOf(r)?.name ?? '') === nameKey(name));
  const hints = withRooms.map((e) => floorHintsOf([e.roomNote ?? '', e.note].join('\n')));
  // 新房间的业态照这个房型已有的（最多的那种），再照这一类的，都没有按房型名推
  const businessTypeOf = (row: RoomTypeRow) =>
    mostCommon(roomsOfType(row.name).map((r) => r.businessType)) ?? mostCommon(inClass(targetOf(row).cls).map((r) => r.businessType)) ?? businessTypeOfName(row.name);
  const opts: PlanOpts & { groupOf: (row: RoomTypeRow) => string; fieldsOf: NonNullable<PlanOpts['fieldsOf']> } = {
    keepFields: true,
    groupOf: (row) => targetOf(row).group,
    // 新版式写了区域、CRM模块的，写进房型（空的不改）；收费参考等别的几样照旧不改
    fieldsOf: (row) => ({ ...(targetOf(row).area ? { area: targetOf(row).area } : {}), ...(targetOf(row).module ? { crmModule: targetOf(row).module } : {}) }),
    businessTypeOf,
    floorOf: (row, code, st) => {
      const hint = hints[targetOf(row).entry]?.get(code);
      if (hint !== undefined && st.floors.has(`L${hint}`)) return `L${hint}`;
      const sameType = () => mostCommon(roomsOfType(row.name).map((r) => r.floorCode)) ?? mostCommon(inClass(targetOf(row).cls).map((r) => r.floorCode));
      // 休息大厅的床位号「L201」的 2 是第几排、不是楼层：放在这个房型已有床位最多的那一层，再看店里别的大厅类空间；都没有的不按号推（备注里写楼层）
      if (isLobbyBusinessType(businessTypeOf(row))) return sameType() ?? mostCommon(state.rooms.filter((r) => r.active && isLobbyBusinessType(r.businessType)).map((r) => r.floorCode));
      // 按房号推；R01、V999 这种推不出（或没有那一层）的放在这个房型、这一类已有房间最多的那一层
      return floorByDigit(code, st) ?? sameType();
    },
  };

  // 以新表为准：表里写到的这几类里、表里没有的在用房间停用（客房、大厅类不在这里停）
  const leftover = flags?.replaceRooms
    ? state.rooms.filter((r) => {
        const c = r.active && !listed.has(r.code) && !(r.bedNo && listed.has(r.bedNo)) ? state.typeOf(r) : null;
        return !!c && covered.has(nameKey(classOf(c)));
      })
    : [];
  const remove = leftover.filter((r) => REMOVABLE.includes(state.typeOf(r)!.source));
  const kept = leftover.filter((r) => !REMOVABLE.includes(state.typeOf(r)!.source));
  // 客房的房间（入住单管）由切换生效后的客房那一步按表停（room-catalog-sync.ts，店主 2026-12-12）；休息大厅的床位照旧不停
  const keptBeds = kept.filter((r) => state.typeOf(r)!.source !== 'hotel');
  if (keptBeds.length) notes.push({ name: state.typeOf(keptBeds[0]!)!.name, reason: `${keptBeds.map((r) => r.code).join('、')} 不在表里：休息大厅的床位不在这里停用，要停到「房态房型」里停` });
  // 备注里写了楼层、系统里却还没有那一层的新房间（「4楼：V777」而没建 4 楼）：原因照实写，不说「推不出楼层」
  const floorGap = (row: number): string | null => {
    const t = all[row - 1];
    const h = t ? hints[t.entry] : undefined;
    if (!t || !h) return null;
    const r = rows[row - 1];
    if (r && isLobbyBusinessType(businessTypeOf(r)) && ![...t.rooms.keys()].some((c) => h.has(c)))
      return `${r.name}的床位号推不出楼层（「L201」的 2 是第几排、不是楼层），店里也还没有大厅类的空间：在价目表「房间备注」里写上楼层（如「2楼：L101～L921」），或先在「房态房型」里建一张${r.name}的床位`;
    const miss = new Map<number, string[]>();
    for (const code of t.rooms.keys()) {
      const f = h.get(code);
      if (f !== undefined && !state.roomOf(code) && !state.floors.has(`L${f}`)) miss.set(f, [...(miss.get(f) ?? []), code]);
    }
    return miss.size ? [...miss].map(([f, codes]) => `备注写在 ${f} 楼的 ${codes.join('、')}，系统里还没有这一层（楼层编号 L${f}）：请先在「楼层与区域」里建好`).join('；') : null;
  };
  const sha256 = createHash('sha256')
    .update(JSON.stringify({ rows, groups: rows.map((r) => opts.groupOf(r)), fields: rows.map((r) => opts.fieldsOf(r)), remove: remove.map((r) => r.code) }))
    .digest('hex');
  return { set, rows, issues, opts, sha256, remove, notes, floorGap, noRooms: list.filter((e) => e.roomNumbers.length === 0).map((e) => e.name) };
}

const FLOOR_TIP = '（也可以在价目表「房间价格」的备注里写楼层，如「3楼：R01-R08」）';

/** 有问题的行写成原因；要写的是没问题、又有变化的行 */
function split(p: Plan, floorGap: (row: number) => string | null) {
  const bad = new Map<number, string[]>();
  const why = (i: Plan['issues'][number]) => (i.message.includes('推不出楼层') ? (floorGap(i.row) ?? `${i.message}${FLOOR_TIP}`) : i.message);
  for (const i of p.issues) bad.set(i.row, [...(bad.get(i.row) ?? []), why(i)]);
  return {
    blocked: p.rows.filter((r) => bad.has(r.row)).map((r) => ({ name: r.name, reason: bad.get(r.row)!.join('；') })),
    ok: p.rows.filter((r) => !bad.has(r.row)),
    todo: p.rows.filter((r) => !bad.has(r.row) && r.change !== 'unchanged'),
  };
}

/**
 * 价目表切换生效以后按「房间价格」的房号写房型与房间（以新表为准的再停用表里没有的）。都已经一样的什么都不写（再做一遍不写记录、不写审计）。
 * 由切换生效的接口调（要 catalog.manage；房型台账导入同样认 catalog.manage），调用方接住异常、不影响价目表生效
 */
export async function syncRoomTypesFromCatalog(deps: Deps, ctx: OpContext): Promise<RoomTypeSyncResult> {
  const out: RoomTypeSyncResult = { types: [], createdTypes: [], reactivatedTypes: [], createdRooms: [], movedRooms: [], groupedTypes: [], removedRooms: [], blocked: [], noRooms: [] };
  const first = await catalogRows(deps.sql);
  out.noRooms = first.noRooms;
  if (first.rows.length === 0 && first.remove.length === 0) {
    out.blocked = first.notes;
    return out;
  }
  const quick = split(await planRows(deps.sql, first, first.sha256, first.opts), first.floorGap);
  out.blocked = [...quick.blocked, ...first.notes];
  out.types = quick.ok.map((r) => r.name);
  if (quick.todo.length === 0 && first.remove.length === 0) return out;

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
    const { blocked, ok, todo } = split(p, src.floorGap);
    out.blocked = [...blocked, ...src.notes];
    out.types = ok.map((r) => r.name);
    // 要改的、要停用的空间按 id 升序锁住，锁住以后再核对占用：有人用着的不停用
    const byCode = { get: p.state.roomOf };
    const touched = [...new Set([...todo.flatMap((r) => r.rooms.filter((x) => x.changes.length).map((x) => Number(byCode.get(x.code)!.id))), ...src.remove.map((x) => Number(x.id))])].sort(
      (a, b) => a - b,
    );
    if (touched.length) await tx`SELECT id FROM spaces WHERE id IN ${tx(touched)} ORDER BY id FOR UPDATE`;
    const busy = await busyRooms(tx, deps, src.remove, p.state);
    const busyCodes = new Set(busy.flatMap((b) => b.rooms));
    for (const b of busy) out.blocked.push({ name: b.type, reason: `${b.rooms.join('、')} 不在表里，但有人用着，没停用：用完以后再切换生效一次，或到「房态房型」里停` });
    const remove: Room[] = src.remove.filter((x) => !busyCodes.has(x.code));
    if (todo.length === 0 && remove.length === 0) return;
    const title = src.set?.title ?? '';
    const { counts, created, moved } = await writeRoomTypeRows(tx, p, todo, ctx.actor, {
      note: `价目表「${title}」切换生效按房号建`,
      keepFields: true,
      groupOf: src.opts.groupOf,
      fieldsOf: src.opts.fieldsOf,
    });
    if (remove.length) await tx`UPDATE spaces SET active = false, version = version + 1, updated_at = now() WHERE id IN ${tx(remove.map((x) => Number(x.id)))}`;
    const skipped = blocked.map((b) => b.name);
    const [imp] = await tx<{ id: number }[]>`
      INSERT INTO room_type_imports (mode, file_name, file_sha256, type_count, created_types, updated_types, unchanged_types, removed_types,
                                     created_rooms, updated_rooms, removed_rooms, skipped_types, client_key, request_hash, created_by)
      VALUES ('overlay', ${`价目表「${title}」切换生效`.slice(0, 200)}, ${src.sha256}, ${todo.length}, ${counts.createdTypes}, ${counts.updatedTypes}, ${counts.unchangedTypes}, 0,
              ${counts.createdRooms}, ${counts.updatedRooms}, ${remove.length}, ${skipped}, ${randomUUID()}, ${src.sha256}, ${ctx.actor.id})
      RETURNING id`;
    out.createdTypes = todo.filter((r) => r.isNew && !r.category).map((r) => r.name);
    out.reactivatedTypes = todo.filter((r) => r.isNew && r.category).map((r) => r.name);
    out.groupedTypes = todo
      .filter((r) => src.opts.groupOf(r) && (r.isNew ? (r.category?.groupName ?? '') !== src.opts.groupOf(r) : r.changes.includes('大类')))
      .map((r) => `${r.name} → ${src.opts.groupOf(r)}`);
    out.createdRooms = created;
    out.movedRooms = moved;
    out.removedRooms = remove.map((x) => x.code);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'space_import',
      targetType: 'room_type_import',
      targetId: Number(imp!.id),
      detail: {
        summary:
          `价目表「${title}」切换生效按房号写房型：新建 ${counts.createdTypes} 个房型、${counts.createdRooms} 间房，改归房型 ${counts.updatedRooms} 间` +
          `${remove.length ? `，停用表里没有的 ${remove.length} 间` : ''}${skipped.length ? `；没写：${skipped.join('、')}` : ''}`,
        source: 'price_catalog_activate',
        priceSetId: src.set?.id ?? null,
        createdTypes: out.createdTypes,
        reactivatedTypes: out.reactivatedTypes,
        groupedTypes: out.groupedTypes,
        createdRooms: created,
        movedRooms: moved,
        removedRooms: out.removedRooms,
        blocked: out.blocked,
      },
      ip: ctx.ip,
    });
  });
  return out;
}
