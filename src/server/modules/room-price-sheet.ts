// 《房间与房价》导入导出（店主 2026-12-15 FJ25，docs/ROOM_BILLING_1215.md 第 7 节、第 10 节 2f；读法在 @shared/room-price-sheet）：
//   · 导出 GET /api/admin/room-categories/price-sheet：每个在用的房型一行（含客房、休息大厅、虫洞），房间按现在归的房型
//     （客房照 2e 的 hotelCategoryOf），收费四列照收费方案（没设的空着），板块写这个房型现在在哪个板块；
//   · 导入走空间台账导入同一个入口（space-import.ts 按表头认出是这张）：预览、写入都是房型台账那一套（room-types.ts 的
//     planRows / applyRoomTypeImport：操作编号 → 台账咨询锁 → 房型咨询锁 → 要改的空间 id 升序 FOR UPDATE），
//     房型上的收费参考、费用备注、区域不改（keepFields），大类、板块、种类、备注、收费方案照表写；
//   · 种类要改的、房间要换房型或新建的，先核对房间的业态在门店里按哪一类开（与房型树上「归哪个房型」同一条：开单即占用的业态才是开房计时房，
//     虫洞房型只收虫洞位的业态，客房只放「客房」），对不上的是那一行的问题；
//   · 客房这一类的行：写好以后另起一个事务照 2e 的「移到」对上这个房型选的客房房型、给还没有客房房间的空间建房间（room-hotel-link.ts 的
//     placeHotelRooms，锁顺序照它）；没选客房房型、客房功能没开、有人住的写明原因，房间已经导好的不撤。

import type { FastifyInstance } from 'fastify';
import { DEPARTMENT_NAMES, categoryDepartmentOf, departmentOfModule, isWormholeType, type RoomCenterRules, type RoomDepartment } from '@shared/room-center-rules';
import { ROOM_SOURCE_LABELS, roomKindOf, type RoomSource } from '@shared/room-center';
import { FEE_COLUMNS, feeCellsOf } from '@shared/room-fees';
import { hotelCategoryOf } from '@shared/room-hotel-link';
import { ROOM_PRICE_COLUMNS, ROOM_PRICE_FILE, ROOM_PRICE_SHEET, ROOM_PRICE_WIDTHS, parseRoomPriceSheet, roomCellsOf, roomPriceHeaderKey } from '@shared/room-price-sheet';
import type { HotelImportResult } from '@shared/space-import';
import { ROOM_BUSINESS_TYPE } from '@shared/spaces';
import type { Db } from '../db';
import { guardAny } from '../auth/guard';
import type { Deps, OpContext } from '../lib/context';
import { AppError } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import type { Sheet } from '../lib/sheet-read';
import { currentStoreId } from '../lib/store-context';
import { writeXlsx } from '../spreadsheets/run';
import { xlsxReply } from '../lib/xlsx-reply';
import { loadRoomCenterRules } from './room-center-fees';
import { MAX_HOTEL_PLACE, placeHotelRooms } from './room-hotel-link';
import { businessTypeOfList, loadState, planRows, type Plan, type PlanOpts, type State } from './room-types';
import { loadRoomRules } from './rooms';
import { loadUsageRules } from './usages';

type Category = State['all'][number];
type Room = State['rooms'][number];

/** 房型现在在哪个板块（与后台房型树同一条：客房这一类在康美养生） */
const departmentOf = (rules: Pick<RoomCenterRules, 'leisure'>, c: Category): RoomDepartment =>
  c.source === 'hotel' ? 'kangmei' : categoryDepartmentOf(rules, { id: Number(c.id), businessTypes: c.businessTypes, department: departmentOfModule(c.crmModule) });

/** 一间房现在归哪个房型：客房照 2e（按房号直接指定的 → 挂的客房房型选了它的 → 管「客房」业态的），别的照房型台账（state.typeOf） */
async function roomHomes(db: Db): Promise<NonNullable<PlanOpts['typeOf']>> {
  const rows = await db<{ spaceId: number; roomTypeId: number }[]>`
    SELECT space_id, room_type_id FROM rooms WHERE store_id = ${currentStoreId()} AND active AND space_id IS NOT NULL`;
  const typeOfSpace = new Map(rows.map((r) => [Number(r.spaceId), Number(r.roomTypeId)]));
  return (room: Room, state: State) =>
    room.businessType === ROOM_BUSINESS_TYPE
      ? (hotelCategoryOf(
          state.categories.map((c) => ({ ...c, id: Number(c.id), hotelRoomTypeId: c.hotelRoomTypeId === null ? null : Number(c.hotelRoomTypeId) })),
          { roomTypeId: typeOfSpace.get(Number(room.id)) ?? null, roomCategoryId: room.roomCategoryId === null ? null : Number(room.roomCategoryId) },
        ) ?? null)
      : state.typeOf(room);
}

// ───────────────────────── 导出 ─────────────────────────

export async function roomPriceExport(db: Db): Promise<Buffer> {
  const state = await loadState(db);
  const rules = await loadRoomCenterRules(db);
  const typeOf = await roomHomes(db);
  const { feePlans } = state;
  const rows = state.categories.map((c) => {
    const mine = state.rooms.filter((r) => r.active && Number(typeOf(r, state)?.id ?? -1) === Number(c.id));
    // 几人间照房间上记的（没记的空着，导回来不改）；一样的几间排在一起
    const labels = [...new Set(mine.map((r) => r.roomKind))];
    const cells = roomCellsOf(labels.map((label) => ({ label, rooms: mine.filter((r) => r.roomKind === label).map((r) => r.code) })));
    const plan = feePlans.get(Number(c.id));
    const fee = plan ? feeCellsOf(plan) : null;
    return [c.name, c.groupName, DEPARTMENT_NAMES[departmentOf(rules, c)], ROOM_SOURCE_LABELS[c.source], cells.rooms, cells.kind, ...FEE_COLUMNS.map((k) => fee?.[k] ?? ''), c.otherNote];
  });
  return writeXlsx({ name: ROOM_PRICE_SHEET, columns: ROOM_PRICE_COLUMNS.map((header, i) => ({ header, width: ROOM_PRICE_WIDTHS[i] })), rows });
}

// ───────────────────────── 导入：算计划 ─────────────────────────

/** 一间房的业态在门店里按哪一类开（虫洞房型照大厅一类开、另要是虫洞位的业态），归到这个种类的房型对不对得上；对不上返回怎么改 */
function fitProblem(source: RoomSource, businessType: string, usageTypes: readonly string[], wormhole: (t: string) => boolean): string | null {
  const actual = roomKindOf(businessType, usageTypes);
  const want = source === 'wormhole' ? 'hall' : source;
  if (actual === want) {
    if (source === 'wormhole' && !wormhole(businessType)) return `「${businessType}」不是虫洞位的业态：先在「房间 → 规则」的「虫洞位的业态」里加上`;
    return null;
  }
  const how =
    source === 'party' && actual === 'hall'
      ? `：要按开房计时开，先在「房间 → 规则」的「派对房等」里把「${businessType}」加进开单即占用`
      : source === 'hotel' || actual === 'hotel'
        ? '：客房只放在客房这一类的房型里'
        : '';
  return `「${businessType}」在门店里按${ROOM_SOURCE_LABELS[actual]}开，归不到${ROOM_SOURCE_LABELS[source]}${how}`;
}

export type RoomPricePlan = Plan & { notices: string[] };

/** 《房间与房价》→ 导入计划（预览、导入共用；导入时在锁里算） */
export async function planRoomPrices(db: Db, sheet: Sheet): Promise<RoomPricePlan> {
  const parsed = parseRoomPriceSheet(sheet.header, sheet.rows);
  const rules = await loadRoomCenterRules(db);
  const usage = await loadUsageRules(db);
  const typeOf = await roomHomes(db);
  const hasGroup = sheet.header.some((h) => roomPriceHeaderKey(h) === '大类');
  const sourceOf = (row: { price?: { source: RoomSource | null } }) => row.price?.source ?? null;
  const fieldsOf: NonNullable<PlanOpts['fieldsOf']> = (row, cat) => {
    const out: { crmModule?: string; otherNote?: string } = {};
    const want = row.price?.department;
    // 板块只在与现在在的不一样时改（没单独设、按业态在这个板块的不算改）
    if (want && (!cat || departmentOf(rules, cat) !== want)) out.crmModule = DEPARTMENT_NAMES[want];
    if (row.price?.note !== undefined) out.otherNote = row.price.note;
    return out;
  };
  // 新房间的业态：客房这一类的是「客房」，别的照《房间列表》的推法
  const businessTypeOf = (row: Parameters<typeof businessTypeOfList>[0], state: State) => {
    const source = row.price?.source ?? state.all.find((c) => c.name.toLowerCase() === row.name.toLowerCase())?.source;
    return source === 'hotel' ? ROOM_BUSINESS_TYPE : businessTypeOfList(row, state);
  };
  const p = await planRows(db, parsed, sheet.sha256, {
    keepFields: true,
    withFee: true,
    sourceOf,
    fieldsOf,
    typeOf,
    businessTypeOf,
    groupOf: hasGroup ? (row) => row.price?.group ?? '' : undefined,
  });
  const state = p.state;
  const issues = [...p.issues];
  const wormhole = (t: string) => isWormholeType(rules, t);
  const sourceFor = (r: Plan['rows'][number]): RoomSource => sourceOf(r) ?? r.category?.source ?? roomKindOf(r.businessType, usage.businessTypes);
  const hotelRows: Plan['rows'] = [];
  for (const r of p.rows) {
    const source = sourceFor(r);
    if (source === 'hotel') hotelRows.push(r);
    if (source === 'hotel' && r.price?.department === 'leisure') issues.push({ row: r.row, message: '客房这一类的房型在康美养生板块：板块写康美养生或空着' });
    const cat = r.category;
    const retyped = !!cat && cat.source !== source;
    if (retyped) {
      // 改种类：与房型详情里改种类同一套核对（迁移 910 起房型可以只按房号管房间）
      const timed = source === 'wormhole' ? cat.businessTypes.filter((t) => usage.businessTypes.includes(t)) : [];
      if (timed.length) issues.push({ row: r.row, message: `种类改成虫洞：管的业态「${timed.join('」「')}」在开单即占用里，门店里按开房计时开，先在「房间 → 规则」的「派对房等」里去掉` });
      const wrong = cat.businessTypes.filter((t) => fitProblem(source, t, usage.businessTypes, (x) => wormhole(x) || cat.businessTypes.includes(x)) !== null);
      if (wrong.length) issues.push({ row: r.row, message: `种类改成${ROOM_SOURCE_LABELS[source]}：这个房型管的业态「${wrong.join('」「')}」不合，先在房型详情里去掉` });
    }
    // 要归进来的房间（新建、换房型、重新启用的；改种类时这一行的全部与表里没写、还留在这个房型里的）
    const listed = new Set(r.rooms.map((x) => x.code));
    const staying = retyped && cat ? state.rooms.filter((x) => x.active && !listed.has(x.code) && Number(typeOf(x, state)?.id ?? -1) === Number(cat.id)) : [];
    const checking = [
      ...r.rooms.filter((x) => retyped || x.state !== 'same').map((x) => ({ code: x.code, businessType: state.roomOf(x.code)?.businessType ?? r.businessType })),
      ...staying.map((x) => ({ code: x.code, businessType: x.businessType })),
    ];
    const byProblem = new Map<string, string[]>();
    for (const x of checking) {
      const problem = fitProblem(source, x.businessType, usage.businessTypes, (t) => wormhole(t) || (source === 'wormhole' && !!cat?.businessTypes.includes(t)));
      if (problem) byProblem.set(problem, [...(byProblem.get(problem) ?? []), x.code]);
    }
    for (const [problem, codes] of byProblem) issues.push({ row: r.row, message: `${codes.join('、')}：${problem}` });
  }

  // 客房这一类：导入以后要对上客房房型、建客房房间的，预览先写明做不成的
  const notices: string[] = [];
  if (hotelRows.some((r) => r.rooms.length)) {
    const enabled = (await loadRoomRules(db)).enabled;
    for (const r of hotelRows.filter((x) => x.rooms.length)) {
      const codes = r.rooms.map((x) => x.code).join('、');
      if (!r.category || r.category.hotelRoomTypeId === null)
        notices.push(`「${r.name}」还没选客房房型：${codes} 导入后只归到这个房型，客房房间没对上。导好以后在房型详情里「选客房房型」，再点「全部对上」「建客房房间」`);
      else if (!enabled && r.rooms.some((x) => x.state === 'new' || !state.roomOf(x.code)))
        notices.push(
          `客房功能没开：「${r.name}」的新房间 ${r.rooms
            .filter((x) => x.state === 'new')
            .map((x) => x.code)
            .join('、')} 只建空间，不建客房房间`,
        );
    }
  }
  const hotelNames = new Set(hotelRows.map((r) => r.name.toLowerCase()));
  return {
    ...p,
    issues,
    keepFields: true,
    fieldsOf,
    sourceOf,
    groupOf: hasGroup ? (row) => row.price?.group ?? '' : undefined,
    hotelPlace: (rows) => rows.filter((r) => hotelNames.has(r.name.toLowerCase())).map((r) => ({ name: r.name, codes: r.rooms.map((x) => x.code) })),
    notices,
  };
}

// ───────────────────────── 导入以后：客房对上客房房型 ─────────────────────────

interface HotelSpace {
  spaceId: number;
  code: string;
  roomId: number | null;
  roomTypeId: number | null;
}

/**
 * 写好以后，客房这一类的行里的房间照 2e 的「移到」对上这个房型选的客房房型、给还没有客房房间的空间建房间。
 * 每个房型、对上与建房各一个事务（placeHotelRooms 自己锁：台账 → 房型 → 客房房间 → 客房房型 → 空间）；做不成的写原因，不撤已经导好的房间
 */
export async function placeImportedHotelRooms(deps: Deps, ctx: OpContext, list: readonly { name: string; codes: string[] }[]): Promise<HotelImportResult> {
  const out: HotelImportResult = { created: [], updated: [], removed: [], blocked: [] };
  const store = currentStoreId();
  for (const item of list) {
    if (!item.codes.length) continue;
    const [cat] = await deps.sql<{ id: number; hotelRoomTypeId: number | null }[]>`
      SELECT id, hotel_room_type_id FROM room_categories
      WHERE store_id = ${store} AND active AND deleted_at IS NULL AND source = 'hotel' AND lower(name) = lower(${item.name})`;
    if (!cat) continue;
    const spaces: HotelSpace[] = await deps.sql<HotelSpace[]>`
      SELECT s.id AS space_id, s.code, r.id AS room_id, r.room_type_id
      FROM spaces s LEFT JOIN rooms r ON r.space_id = s.id AND r.active
      WHERE s.store_id = ${store} AND s.active AND s.business_type = ${ROOM_BUSINESS_TYPE} AND s.code IN ${deps.sql(item.codes)}
      ORDER BY s.code`;
    if (cat.hotelRoomTypeId === null) {
      if (spaces.length) out.blocked.push(`「${item.name}」还没选客房房型：${spaces.map((s) => s.code).join('、')} 的客房房间没对上，在房型详情里「选客房房型」以后点「全部对上」「建客房房间」`);
      continue;
    }
    const retype = spaces.filter((s) => s.roomId !== null && Number(s.roomTypeId) !== Number(cat.hotelRoomTypeId));
    const bare = spaces.filter((s) => s.roomId === null);
    const step = async (what: 'retype' | 'create', rooms: readonly HotelSpace[], body: (ids: number[]) => { roomIds: number[]; spaceIds: number[] }, done: string[]) => {
      for (let i = 0; i < rooms.length; i += MAX_HOTEL_PLACE) {
        const part = rooms.slice(i, i + MAX_HOTEL_PLACE);
        try {
          await placeHotelRooms(deps, Number(cat.id), body(part.map((s) => Number(what === 'retype' ? s.roomId : s.spaceId))), ctx);
          done.push(...part.map((s) => s.code));
        } catch (e) {
          const why = e instanceof AppError ? e.message : '服务器出错';
          out.blocked.push(`「${item.name}」${part.map((s) => s.code).join('、')} ${what === 'retype' ? '没对上客房房型' : '没建客房房间'}（${why}）：房间已经导好了，在房型详情里再点一次`);
        }
      }
    };
    await step('retype', retype, (roomIds) => ({ roomIds, spaceIds: [] }), out.updated);
    if (bare.length && !(await loadRoomRules(deps.sql)).enabled) {
      out.blocked.push(`客房功能没开：「${item.name}」${bare.map((s) => s.code).join('、')} 只建了空间，没建客房房间`);
      continue;
    }
    await step('create', bare, (spaceIds) => ({ roomIds: [], spaceIds }), out.created);
  }
  return out;
}

export function registerRoomPriceSheetRoutes(app: FastifyInstance, deps: Deps) {
  const admin = guardAny('settings.manage', 'catalog.manage');
  app.get('/api/admin/room-categories/price-sheet', { preHandler: admin }, async (req, reply) => {
    const file = await roomPriceExport(deps.sql);
    await auditOp(deps.sql, req, { action: 'export', targetType: 'room_price_sheet' });
    return xlsxReply(reply, ROOM_PRICE_FILE, file);
  });
}
