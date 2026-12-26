// 房间价格表 5d-2（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 3、7 节，JG2、JG16）：价格表上的房号格子与单间设置。
//   · 房号格子照店里的写法 `M303、M307、M308`，也能写 `F301–F307`（尾号 4 跳过，@shared/room-types 的 expandRoomList）。
//     改房号先预览、再确认：新建哪几间（区域默认跟这一行别的房间一样）、从哪一行移过来、停用哪几间、恢复哪几间（停用或删了的同一房号按原来那间恢复，迁移 987）；
//     有人在用的不能移、不能停，整格不写。确认时带回预览看到的样子，在锁里重算一遍，对不上拒绝（期间有人改过）。
//   · 单间设置：显示名、几人间、楼层区域、点单开关；停用走房号格子；「不参加自动排房」照旧用房态规则的接口（room-center-futian.ts，FJ22）。
//   · 删一行（店主 2026-12-18）：这一行标删除（停用 + 删除标记，迁移 987），这一行的房照房号格子清空的算法一起停用；
//     有人在用、挂着客房房间的整笔拒绝。确认时带回看到的那几间，在锁里重算，对不上拒绝。
// 配置写入不带操作编号（与房型树改房号、归房型一样）：带房型、空间的版本号，锁住以后核对。
// 锁顺序（docs/LOCKING.md「房间价格表」）：台账咨询锁（lockLedger）→ 房型咨询锁（lockCategories）→ 这一行与涉及的别的行（房型 id 升序 FOR UPDATE）
//   → 涉及的空间（id 升序 FOR UPDATE）→ 再核对有没有人在用 → 写入 → 改动记录与审计。与房型树「房间归房型」同序（台账锁 → 房型锁 → 空间）。
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ORDER_SWITCHES, type OrderSwitch } from '@shared/room-orders';
import { expandRoomList } from '@shared/room-types';
import { MAX_ROOM_DISPLAY_NAME, type RoomCellPlan } from '@shared/room-groups';
import { MAX_BUSINESS_TYPE, ROOM_BUSINESS_TYPE, ROOM_UNLINK_HINT, SPACE_CODE_RE } from '@shared/spaces';
import { guardAny } from '../auth/guard';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import { withTx } from '../lib/tx';
import type { Db } from '../db';
import { idParam, parse } from '../lib/validate';
import { productWrite } from './product-library-hook';
import { roomCategoriesAdmin } from './room-center';
import { bedCodeReason, bedCodesTaken, roomNoIn } from './room-codes';
import { loadRoomPriceTable, lockRows, planOfCols, priceTableSpaces, recordRoomPriceChange } from './room-price-table';
import { busySpaceIds } from './room-types';
import { lockLedger } from './spaces';
import { lockCategories } from './table-types';

interface SpaceRow {
  id: number;
  code: string;
  floorId: number;
  zoneId: number | null;
  businessType: string;
  roomCategoryId: number | null;
  active: boolean;
  deletedAt: Date | null;
  version: number;
}

const CellInput = z.object({
  /** 房号格子写的：M303、M307、F301–F307 */
  rooms: z.string('请填房号').max(2000, '房号太长，请分几次改'),
  /** 新建的房放哪一层、哪个区域；不给 = 跟这一行别的房间一样 */
  floorId: z.number().int().positive().nullable().default(null),
  zoneId: z.number().int().positive().nullable().default(null),
});
const CellApplyInput = CellInput.extend({
  version: z.number('缺少版本号，请刷新').int().min(1),
  /** 预览看到的：新建、恢复、移过来、停用的房号（排好序）；与锁里重算的对不上拒绝 */
  expect: z.object({ create: z.array(z.string()), restore: z.array(z.string()), move: z.array(z.string()), disable: z.array(z.string()) }),
});

interface CellState {
  plan: RoomCellPlan;
  spaces: Map<string, SpaceRow>;
  floorId: number | null;
  zoneId: number | null;
  businessType: string;
  capacity: number;
  current: Set<number>;
}

/** 算房号格子改成这样要做什么（只读）；有问题的进 blocked */
async function planCell(deps: Deps, db: Db, categoryId: number, input: z.infer<typeof CellInput>): Promise<CellState> {
  const [cat] = await db<{ id: number; name: string; source: string; groupId: number | null; capacity: number | null; hotelRoomTypeId: number | null; version: number }[]>`
    SELECT id, name, source, group_id, capacity, hotel_room_type_id, version FROM room_categories WHERE id = ${categoryId} AND store_id = ${currentStoreId()} AND deleted_at IS NULL`;
  if (!cat) throw notFound('这一行不存在或已删除，请刷新');
  // 空着 = 这一行不要房了（都停用）；「待补充」照空着算
  const blank = !input.rooms.trim() || input.rooms.trim() === '待补充';
  const parsed = blank ? { rooms: [] as string[], error: null } : expandRoomList(input.rooms);
  const plan: RoomCellPlan = { rooms: [], create: [], restore: [], move: [], disable: [], keep: [], blocked: [], notes: [], version: Number(cat.version) };
  if (parsed.error) plan.blocked.push({ code: '', reason: parsed.error });
  const codes = [...new Set(parsed.rooms)];
  plan.rooms = codes;
  // 每间房归哪一行照价格表的归法（客房照客房的归法，priceTableSpaces）：这一行现在有哪几间、别的行的叫什么
  const admin = await roomCategoriesAdmin(db);
  const homes = await priceTableSpaces(db, admin);
  const current = new Set(homes.filter((h) => h.categoryId === categoryId).map((h) => h.spaceId));
  const currentRows = current.size
    ? await db<SpaceRow[]>`SELECT id, coalesce(bed_no, code) AS code, floor_id, zone_id, business_type, room_category_id, active, deleted_at, version FROM spaces WHERE id IN ${db([...current])}`
    : [];
  // 照价格表上显示的房号认、只认本店的，与导入同一套（room-codes.ts）：设了床位号的认床位号，没设的认空间编码
  const named = codes.length
    ? await db<SpaceRow[]>`
        SELECT id, coalesce(bed_no, code) AS code, floor_id, zone_id, business_type, room_category_id, active, deleted_at, version
        FROM spaces WHERE ${roomNoIn(db, codes)}`
    : [];
  const spaces = new Map([...currentRows, ...named].map((s) => [s.code, s]));
  const otherOwner = new Map<number, string>();
  const catName = new Map(admin.categories.map((c) => [c.id, c.name]));
  for (const h of homes) if (h.categoryId !== categoryId) otherOwner.set(h.spaceId, catName.get(h.categoryId) ?? '');
  for (const code of codes) {
    const s = spaces.get(code);
    if (!s) plan.create.push(code);
    else if (!s.active) plan.restore.push(code);
    else if (current.has(Number(s.id))) plan.keep.push(code);
    else plan.move.push({ code, from: otherOwner.get(Number(s.id)) ?? '' });
  }
  for (const s of currentRows) if (!codes.includes(s.code)) plan.disable.push(s.code);
  // 找不到、要新建的才查写法：床位号可以是数字开头（迁移 773）
  for (const c of plan.create) if (!SPACE_CODE_RE.test(c)) plan.blocked.push({ code: c, reason: `房号「${c}」写法不对（字母开头、2–8 位字母或数字）` });
  // 要新建的是某张床位的空间编码：照写会撞上空间编码唯一索引；要的是这张床位就写床位号（与导入同一条）
  for (const [code, bedNo] of await bedCodesTaken(db, plan.create)) plan.blocked.push({ code, reason: bedCodeReason(code, bedNo) });
  // 新建的放哪：给了的照给的；没给的跟这一行别的房间一样（取最多的那个楼层区域）
  const ref = currentRows.filter((s) => s.active);
  const pick = <T>(xs: T[]) => {
    const n = new Map<string, { v: T; c: number }>();
    for (const x of xs) {
      const k = JSON.stringify(x);
      n.set(k, { v: x, c: (n.get(k)?.c ?? 0) + 1 });
    }
    return [...n.values()].sort((a, b) => b.c - a.c)[0]?.v;
  };
  const place = pick(ref.map((s) => ({ floorId: Number(s.floorId), zoneId: s.zoneId === null ? null : Number(s.zoneId) })));
  const floorId = input.floorId ?? place?.floorId ?? null;
  const zoneId = input.floorId !== null ? input.zoneId : (place?.zoneId ?? null);
  if (plan.create.length && floorId === null) plan.blocked.push({ code: plan.create.join('、'), reason: '这一行还没有房间，新建的房要选放在哪一层' });
  if (input.zoneId !== null && input.floorId === null) plan.blocked.push({ code: '', reason: '选了区域要一起选楼层' });
  if (floorId !== null) {
    const [f] = await db<{ id: number }[]>`SELECT id FROM floors WHERE id = ${floorId} AND active`;
    if (!f) plan.blocked.push({ code: '', reason: '选的楼层不在用，请刷新' });
    if (zoneId !== null) {
      const [z2] = await db<{ id: number }[]>`SELECT id FROM zones WHERE id = ${zoneId} AND floor_id = ${floorId} AND active`;
      if (!z2) plan.blocked.push({ code: '', reason: '选的区域不在这一层或已停用，请刷新' });
    }
  }
  // 业态：组头设了的照组头；没设的跟这一行别的房间一样
  let businessType = '';
  if (cat.groupId !== null) {
    const [g] = await db<{ businessType: string }[]>`SELECT business_type FROM room_groups WHERE id = ${cat.groupId}`;
    businessType = g?.businessType ?? '';
  }
  businessType ||= pick(ref.map((s) => s.businessType)) ?? '';
  if (plan.create.length && !businessType) plan.blocked.push({ code: plan.create.join('、'), reason: '组头还没设业态、这一行也还没有房间：先在组头设业态再新建房间' });
  if (businessType.length > MAX_BUSINESS_TYPE) plan.blocked.push({ code: '', reason: `业态最多 ${MAX_BUSINESS_TYPE} 个字` });
  // 有人在用的不能移、不能停
  const touched = [...plan.move.map((m) => spaces.get(m.code)!), ...plan.disable.map((c) => spaces.get(c)!)];
  const busy = await busySpaceIds(
    db,
    deps,
    touched.map((s) => Number(s.id)),
  );
  for (const m of plan.move) if (busy.has(Number(spaces.get(m.code)!.id))) plan.blocked.push({ code: m.code, reason: `${m.code} 有人在用，不能从「${m.from}」移过来` });
  for (const c of plan.disable) if (busy.has(Number(spaces.get(c)!.id))) plan.blocked.push({ code: c, reason: `${c} 有人在用，不能停用` });
  // 客房（店主 2026-12-18：客房那几行改房号写进去了也看不见）：「客房」业态的房按客房的归法归行，只认按客房收的行；入住单挂在客房房间上
  const hotelRow = cat.source === 'hotel';
  // 改好以后的业态：新建、恢复、移过来的照组头（没设的跟这一行别的房间，apply 里的 bt）；留着的不改
  const changing = new Set([...plan.create, ...plan.restore, ...plan.move.map((m) => m.code)]);
  const finalType = (code: string) => (changing.has(code) ? businessType : '') || spaces.get(code)?.businessType || '';
  const existingIds = [...spaces.values()].map((x) => Number(x.id));
  // 停用着、还挂着空间的客房房间一样算挂着（JG63）：放行以后空间停用、改业态了它还挂着，每日自检「客房房间与空间台账挂接一致」变红
  const roomOf = new Map(
    (existingIds.length ? await db<{ spaceId: number; roomNo: string; active: boolean }[]>`SELECT space_id, room_no, active FROM rooms WHERE space_id IN ${db(existingIds)}` : []).map(
      (r) => [Number(r.spaceId), r] as const,
    ),
  );
  const linkedRoom = (code: string) => (spaces.has(code) ? roomOf.get(Number(spaces.get(code)!.id)) : undefined);
  // 挂着客房房间的：这里停了客房房间还在（还能入住），与空间台账停用同一条（SPACE_HAS_ROOM）；换到不按客房收的行、改成别的业态，客房房间就挂在不是客房的空间上
  for (const c of plan.disable) {
    const r = linkedRoom(c);
    if (r) plan.blocked.push({ code: c, reason: `${c} 挂着客房房间「${r.roomNo}」，不能在这里停用：${ROOM_UNLINK_HINT}` });
  }
  for (const c of [...plan.restore, ...plan.move.map((m) => m.code)]) {
    const r = linkedRoom(c);
    if (r && (!hotelRow || finalType(c) !== ROOM_BUSINESS_TYPE))
      plan.blocked.push({ code: c, reason: `${c} 挂着客房房间「${r.roomNo}」，只能放在按客房收、业态是「客房」的行；要放在这里，${ROOM_UNLINK_HINT}` });
  }
  // 业态是「客房」的只归按客房收的行（hotelCategoryOf）：放进别的行价格表、房态上都看不见
  const wrongHotel = hotelRow ? [] : [...plan.create, ...plan.restore, ...plan.move.map((m) => m.code)].filter((c) => finalType(c) === ROOM_BUSINESS_TYPE);
  if (wrongHotel.length) plan.blocked.push({ code: wrongHotel.join('、'), reason: `${wrongHotel.join('、')} 的业态是「客房」，只能放在怎么收是「客房」的行：这一行放进来价格表、房态上都看不见` });
  // 提醒：改好以后这一行没有在用的客房房间的客房（前台还不能入住），不挡保存
  if (hotelRow) {
    const bare = codes.filter((c) => finalType(c) === ROOM_BUSINESS_TYPE && !linkedRoom(c)?.active);
    if (bare.length) {
      const enabled = admin.hotel.enabled;
      plan.notes.push(
        `${bare.join('、')} 还没有客房房间，前台还不能入住：${enabled ? '' : '先在「房间 → 规则 → 客房」里开启客房功能，'}到本页下面「原来的配置」的房型树里打开「${cat.name}」，${cat.hotelRoomTypeId === null ? '先「选客房房型」，再' : ''}点「建客房房间」`,
      );
    }
  }
  plan.create.sort();
  plan.restore.sort();
  plan.move.sort((a, b) => a.code.localeCompare(b.code));
  plan.disable.sort();
  return { plan, spaces, floorId, zoneId, businessType, capacity: cat.capacity === null ? 1 : Number(cat.capacity), current };
}

/** 预览：改成这样要做什么（只读、不加锁） */
export async function previewRoomCell(deps: Deps, categoryId: number, raw: unknown): Promise<RoomCellPlan> {
  return (await planCell(deps, deps.sql, categoryId, parse(CellInput, raw))).plan;
}

const sameList = (a: readonly string[], b: readonly string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

/** 确认：照预览写（锁里重算，跟预览看到的不一样拒绝） */
export async function applyRoomCell(deps: Deps, categoryId: number, raw: unknown, ctx: OpContext): Promise<RoomCellPlan> {
  const input = parse(CellApplyInput, raw);
  return deps.sql.begin(async (tx) => {
    await lockLedger(tx);
    await lockCategories(tx);
    const [cat] = await tx<{ id: number; name: string; groupId: number | null; version: number }[]>`
      SELECT id, name, group_id, version FROM room_categories WHERE id = ${categoryId} AND store_id = ${currentStoreId()} AND deleted_at IS NULL FOR UPDATE`;
    if (!cat) throw notFound('这一行不存在或已删除，请刷新');
    if (Number(cat.version) !== input.version) throw conflict('ROOM_PRICE_ROW_STALE', `「${cat.name}」刚被别人改过，请刷新后再改房号`);
    // 先按预览算一遍知道要锁哪些空间，锁住以后再算一遍（有人在用、归属都以锁住以后为准）
    const first = await planCell(deps, tx, categoryId, input);
    const ids = [...first.spaces.values()].map((s) => Number(s.id)).sort((a, b) => a - b);
    if (ids.length) await tx`SELECT id FROM spaces WHERE id IN ${tx(ids)} ORDER BY id FOR UPDATE`;
    const s = await planCell(deps, tx, categoryId, input);
    const p = s.plan;
    if (p.blocked.length) throw conflict('ROOM_CELL_BLOCKED', p.blocked.map((b) => b.reason).join('；'), { blocked: p.blocked });
    const e = input.expect;
    if (
      !sameList(e.create, p.create) ||
      !sameList(e.restore, p.restore) ||
      !sameList(
        e.move,
        p.move.map((m) => m.code),
      ) ||
      !sameList(e.disable, p.disable)
    )
      throw conflict('ROOM_CELL_CHANGED', '房间刚被别人动过，跟确认时看到的不一样，这次没有改；请刷新后重新确认');
    if (!p.create.length && !p.restore.length && !p.move.length && !p.disable.length) return p;
    for (const code of p.create) {
      await tx`
        INSERT INTO spaces (code, floor_id, zone_id, business_type, capacity, display_name, room_category_id, sellable, verify_status, verified_by, verified_at, note, created_by)
        VALUES (${code}, ${s.floorId}, ${s.zoneId}, ${s.businessType}, ${s.capacity}, ${code}, ${categoryId}, true, 'confirmed', ${ctx.actor.id}, now(),
                ${`价格表「${cat.name}」新建`}, ${ctx.actor.id})`;
    }
    const idOf = (code: string) => Number(s.spaces.get(code)!.id);
    const restoreIds = p.restore.map(idOf);
    // 恢复、移过来的照组头的业态（JG16：业态跟着房间类型走；组头没设的照旧）
    const bt = s.businessType;
    if (restoreIds.length)
      await tx`UPDATE spaces SET active = true, room_category_id = ${categoryId}, business_type = ${bt || tx`business_type`}, version = version + 1, updated_at = now() WHERE id IN ${tx(restoreIds)}`;
    const moveIds = p.move.map((m) => idOf(m.code));
    if (moveIds.length) await tx`UPDATE spaces SET room_category_id = ${categoryId}, business_type = ${bt || tx`business_type`}, version = version + 1, updated_at = now() WHERE id IN ${tx(moveIds)}`;
    const disableIds = p.disable.map(idOf);
    if (disableIds.length) await tx`UPDATE spaces SET active = false, version = version + 1, updated_at = now() WHERE id IN ${tx(disableIds)}`;
    await tx`UPDATE room_categories SET version = version + 1, updated_by = ${ctx.actor.id}, updated_at = now() WHERE id = ${categoryId}`;
    const before = [...p.keep, ...p.disable].sort();
    await recordRoomPriceChange(
      tx,
      {
        groupId: cat.groupId === null ? null : Number(cat.groupId),
        categoryId,
        action: 'edit',
        fields: ['房号'],
        before: { 房号: before },
        after: { 房号: [...p.rooms].sort() },
        note: [
          p.create.length ? `新建 ${p.create.join('、')}` : '',
          p.restore.length ? `恢复 ${p.restore.join('、')}` : '',
          p.move.length ? `移过来 ${p.move.map((m) => `${m.code}（${m.from ? `原「${m.from}」` : '原来没归到哪一行'}）`).join('、')}` : '',
          p.disable.length ? `停用 ${p.disable.join('、')}` : '',
        ]
          .filter(Boolean)
          .join('；')
          .slice(0, 200),
      },
      ctx,
    );
    await auditOp(tx, ctx, {
      action: 'room_price_table',
      targetType: 'room_category',
      targetId: categoryId,
      detail: { summary: `价格表「${cat.name}」改房号：新建 ${p.create.length}、恢复 ${p.restore.length}、移过来 ${p.move.length}、停用 ${p.disable.length}`, plan: p },
    });
    return p;
  });
}

// ───────────────────────── 删一行 ─────────────────────────

const RowDeleteInput = z.object({
  version: z.number('缺少版本号，请刷新').int().min(1),
  /** 收费方案的版本号；这一行还没有收费方案的为 null */
  planVersion: z.number('缺少版本号，请刷新').int().min(1).nullable(),
  /** 确认框里看到的、要一起停用的房号；与锁里重算的对不上拒绝 */
  disable: z.array(z.string()).max(2000),
});

/** 删这一行之前看一下：要一起停用哪几间、有没有拦住的（只读、不加锁；与房号格子清空同一个算法） */
export async function previewRowDelete(deps: Deps, categoryId: number): Promise<RoomCellPlan> {
  return (await planCell(deps, deps.sql, categoryId, { rooms: '', floorId: null, zoneId: null })).plan;
}

/**
 * 删一行：这一行的房一起停用（与改房号清空一样，停用的同一房号以后写回来按原来那间恢复），房型标删除（停用 + 删除标记，迁移 987：
 * 价格表、房态、选房都不再有它，历史单据、报表照旧显示；删了的不恢复，名字可以给新的一行用）。
 * 锁顺序与改房号同序：台账咨询锁 → 房型咨询锁 → 这一行与它的收费方案（带两个版本号）→ 先算一遍知道涉及哪些空间，再锁这些空间（id 升序）
 * → 锁住以后重算：有人在用、挂着客房房间的整笔拒绝，跟确认时看到的那几间不一样拒绝 → 停用房、删这一行 → 改动记录与审计
 */
export async function deleteRoomPriceRow(deps: Deps, categoryId: number, raw: unknown, ctx: OpContext): Promise<RoomCellPlan> {
  const input = parse(RowDeleteInput, raw);
  return withTx(deps.sql, async (tx) => {
    await lockLedger(tx);
    await lockCategories(tx);
    const { cats, plans } = await lockRows(tx, [categoryId]);
    const c = cats.get(categoryId);
    if (!c) throw notFound('这一行不存在或已删除，请刷新');
    const fee = plans.get(categoryId);
    if (input.version !== Number(c.version) || input.planVersion !== (fee ? Number(fee.version) : null)) {
      throw conflict('ROOM_PRICE_ROW_STALE', `「${c.name}」刚被别人改过，请刷新后看一下再删`);
    }
    const blank = { rooms: '', floorId: null, zoneId: null };
    const first = await planCell(deps, tx, categoryId, blank);
    const ids = [...first.spaces.values()].map((s) => Number(s.id)).sort((a, b) => a - b);
    if (ids.length) await tx`SELECT id FROM spaces WHERE id IN ${tx(ids)} ORDER BY id FOR UPDATE`;
    const s = await planCell(deps, tx, categoryId, blank);
    const p = s.plan;
    if (p.blocked.length) throw conflict('ROOM_ROW_DELETE_BLOCKED', `「${c.name}」先不能删：${p.blocked.map((b) => b.reason).join('；')}`, { blocked: p.blocked });
    if (!sameList(input.disable, p.disable)) throw conflict('ROOM_CELL_CHANGED', `「${c.name}」的房号刚被别人动过，跟确认时看到的不一样，这次没有删；请刷新后重新确认`);
    const at = ctx.at ?? new Date();
    const disableIds = p.disable.map((code) => Number(s.spaces.get(code)!.id));
    if (disableIds.length) await tx`UPDATE spaces SET active = false, version = version + 1, updated_at = now() WHERE id IN ${tx(disableIds)}`;
    await tx`
      UPDATE room_categories SET active = false, deleted_at = ${at}, deleted_by = ${ctx.actor.id}, version = version + 1, updated_by = ${ctx.actor.id}, updated_at = ${at}
      WHERE id = ${categoryId}`;
    // 改动记录留下删之前的名称、房号、收费：要再建一行时照着填
    const plan = fee ? planOfCols(fee) : null;
    await recordRoomPriceChange(
      tx,
      {
        groupId: c.groupId === null ? null : Number(c.groupId),
        categoryId,
        action: 'delete',
        fields: ['房间名称', '房号', '收费'],
        before: { 房间名称: c.name, 房号: p.disable, 收费: plan },
        after: { 房间名称: null, 房号: [], 收费: null },
        note: (p.disable.length ? `删这一行，房号 ${p.disable.join('、')} 一起停用` : '删这一行').slice(0, 200),
      },
      ctx,
    );
    await auditOp(tx, ctx, {
      action: 'room_price_table',
      targetType: 'room_category',
      targetId: categoryId,
      detail: { summary: `价格表删一行「${c.name}」${p.disable.length ? `，停用 ${p.disable.length} 间` : ''}`, rooms: p.disable, plan },
    });
    return p;
  });
}

// ───────────────────────── 单间设置 ─────────────────────────

const RoomInput = z.object({
  displayName: z.string('显示名不正确').trim().max(MAX_ROOM_DISPLAY_NAME, `显示名最多 ${MAX_ROOM_DISPLAY_NAME} 个字`),
  capacity: z.number('几人间不正确').int('几人间要是整数').min(1, '几人间至少 1').max(99, '几人间最多 99'),
  floorId: z.number('请选楼层').int().positive('请选楼层'),
  zoneId: z.number().int().positive().nullable(),
  /** 点单开关；null = 跟这一行 */
  orderOutlets: z.array(z.enum(ORDER_SWITCHES)).max(3).nullable(),
  version: z.number('缺少版本号，请刷新').int().min(1),
});

/** 单间设置：显示名、几人间、楼层区域、点单开关。台账锁 → 空间一行（带版本号） */
export async function saveRoomSpace(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(RoomInput, raw);
  await deps.sql.begin(async (tx) => {
    await lockLedger(tx);
    const [s] = await tx<(SpaceRow & { displayName: string; capacity: number; orderOutlets: OrderSwitch[] | null })[]>`
      SELECT id, coalesce(bed_no, code) AS code, floor_id, zone_id, business_type, room_category_id, active, deleted_at, version, display_name, capacity, order_outlets
      FROM spaces WHERE id = ${spaceId} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!s || !s.active) throw notFound('这间房不存在或已停用，请刷新');
    if (Number(s.version) !== input.version) throw conflict('SPACE_STALE', `房间 ${s.code} 刚被修改过，请刷新后再改`);
    const [f] = await tx<{ id: number }[]>`SELECT id FROM floors WHERE id = ${input.floorId} AND active`;
    if (!f) throw unprocessable('SPACE_FLOOR_INVALID', '选的楼层不在用，请刷新');
    if (input.zoneId !== null) {
      const [z2] = await tx<{ id: number }[]>`SELECT id FROM zones WHERE id = ${input.zoneId} AND floor_id = ${input.floorId} AND active`;
      if (!z2) throw unprocessable('SPACE_ZONE_INVALID', '选的区域不在这一层或已停用，请刷新');
    }
    const displayName = input.displayName || s.code;
    const before = { 显示名: s.displayName, 几人间: Number(s.capacity), 楼层: Number(s.floorId), 区域: s.zoneId === null ? null : Number(s.zoneId), 点单开关: s.orderOutlets };
    const after = { 显示名: displayName, 几人间: input.capacity, 楼层: input.floorId, 区域: input.zoneId, 点单开关: input.orderOutlets };
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    await tx`
      UPDATE spaces SET display_name = ${displayName}, capacity = ${input.capacity}, floor_id = ${input.floorId}, zone_id = ${input.zoneId},
             order_outlets = ${input.orderOutlets}, version = version + 1, updated_at = now()
      WHERE id = ${spaceId}`;
    await auditOp(tx, ctx, {
      action: 'room_price_table',
      targetType: 'space',
      targetId: spaceId,
      detail: { summary: `价格表单间设置 ${s.code}`, before, after },
    });
  });
}

export function registerRoomPriceRoomRoutes(app: FastifyInstance, deps: Deps): void {
  // 权限照现在：与房型树改房号、房间归房型同一道门
  const admin = guardAny('settings.manage', 'catalog.manage');
  app.post('/api/admin/room-price-table/rows/:id/rooms/preview', { preHandler: admin }, async (req) => previewRoomCell(deps, parse(idParam, req.params).id, req.body));
  app.put('/api/admin/room-price-table/rows/:id/rooms', { preHandler: admin }, async (req) => {
    const plan = await applyRoomCell(deps, parse(idParam, req.params).id, req.body, ctxOf(req));
    return { plan, table: await loadRoomPriceTable(deps) };
  });
  app.post('/api/admin/room-price-table/rows/:id/delete/preview', { preHandler: admin }, async (req) => previewRowDelete(deps, parse(idParam, req.params).id));
  app.post('/api/admin/room-price-table/rows/:id/delete', { preHandler: admin, ...productWrite(deps, '删房间价格表的一行') }, async (req) => {
    const plan = await deleteRoomPriceRow(deps, parse(idParam, req.params).id, req.body, ctxOf(req));
    return { plan, table: await loadRoomPriceTable(deps) };
  });
  app.put('/api/admin/room-price-table/spaces/:id', { preHandler: admin }, async (req) => {
    await saveRoomSpace(deps, parse(idParam, req.params).id, req.body, ctxOf(req));
    return loadRoomPriceTable(deps);
  });
}
