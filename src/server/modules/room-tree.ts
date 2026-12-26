// 后台「房间 → 房型与房价」树状管理（店主 2026-12-10，docs/CRM_ROOM_FLOW.md 第 22 节）：板块 → 大类 → 房型 → 房间逐级查看、增删查改，
// 休闲娱乐下另有「台位 → 业态 → 台位」（PS5、台球、乒乓球……）。读还是 GET /api/admin/room-categories 与空间台账；这里是树上新加的几样写入：
//   · 改房号：POST /api/admin/spaces/:id/recode —— 空间编码建好后原来不能改（032 的触发器），983 起只在这里放行；
//     旧房号记成这间的「旧名」别名（搜得到），历史单据、钟单按空间编号关联、不回写；有客人在用照样能改，回一句提醒（与床位号同一个做法）；
//     挂着客房房间的不在这里改（客房房号跟着空间编码，先在「房间 → 客房」取消挂接）。
//   · 房间归哪个房型：PUT /api/admin/room-categories/spaces/:id/category —— 按房号直接指定（迁移 910 的 room_category_id），null 改回按业态归；
//     来源与业态对不上的拒绝（技师服务类的房间只能归技师服务的房型……），台位不归房型。
//   · 大类改名 / 解散：PUT /api/admin/room-categories/groups —— 一个大类里的几个房型一起改，带着看到的版本号，少了多了、刚被改过都拒绝。
//   · 页签的先后（店主 2026-12-12）：PUT /api/admin/room-categories/order —— 房态页上拖好页签，按新的先后改这几个房型的「排序」（tabSortOrders），全店一样。
//   · 哪些业态是台位：PUT /api/admin/room-categories/table-types —— 写进「开单即占用」规则的 leisureTypes（休闲娱乐页「台位」只列这些），
//     不在开单即占用里的顺手加进去（计费照旧在「房间 → 规则 → 派对房等」里设）；还在房型里的业态不能设成台位（一种业态只能是房间或台位）。
// 加锁（docs/LOCKING.md 第 5 节）：改房号 台账锁 → 空间一行；归房型 台账锁 → 房型锁 → 空间一行；大类、页签先后 房型锁 → 那几个房型（id 升序）；
// 台位业态 规则锁 → 房型锁（只读核对房型与直接指定的房间）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { categoryProblem, MAX_CATEGORY_GROUP, MAX_CATEGORY_NAME, tabSortOrders, type RoomCategoriesAdmin, type RoomSource } from '@shared/room-center';
import { isWormholeType } from '@shared/room-center-rules';
import { MAX_BUSINESS_TYPE, ROOM_BUSINESS_TYPE, type SpaceLedger } from '@shared/spaces';
import type { UsageRules } from '@shared/usages';
import { guard, guardAny } from '../auth/guard';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { saveRuleSetting } from '../lib/rule-settings';
import { currentStoreId } from '../lib/store-context';
import { takenAs } from '../lib/taken';
import { withTx } from '../lib/tx';
import { idParam, parse } from '../lib/validate';
import { roomCategoriesAdmin } from './room-center';
import { loadRoomCenterRules } from './room-center-fees';
import { assertSessionsKept, groupDispatchIds } from './room-dispatch';
import { assertNewTableTypes, assertTableTypeKind, lockCategories } from './table-types';
import { lockLedger, SpaceCodeSchema, spaceLedger } from './spaces';
import { loadUsageRules } from './usages';

const versionField = z.number('缺少版本号，请刷新后重试').int('缺少版本号，请刷新后重试').min(1, '缺少版本号，请刷新后重试');
const staleSpace = (code: string) => conflict('SPACE_STALE', `房间 ${code} 刚被修改过（可能是刚才没收到结果的那次提交已经生效，或有人同时在改），这次没有保存；请刷新后看一下再改`);

// ───────────────────────── 改房号 ─────────────────────────

const RecodeInput = z.object({ code: SpaceCodeSchema, version: versionField });

export interface RecodeResult {
  ledger: SpaceLedger;
  /** 改好以后要知道的（有客人在用、底图上还是旧房号）；没有为空 */
  notes: string[];
}

export async function recodeSpace(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<RecodeResult> {
  const input = parse(RecodeInput, raw);
  const store = currentStoreId();
  const notes: string[] = [];
  await deps.sql.begin(async (tx) => {
    await lockLedger(tx);
    const [cur] = await tx<{ code: string; bedNo: string | null; businessType: string; active: boolean; version: number }[]>`
      SELECT code, bed_no, business_type, active, version FROM spaces WHERE id = ${id} AND store_id = ${store} FOR UPDATE`;
    if (!cur) throw notFound('房间不存在，请刷新');
    if (cur.version !== input.version) throw staleSpace(cur.code);
    if (!cur.active) throw conflict('SPACE_INACTIVE', `房间 ${cur.code} 已停用：先启用再改房号`);
    if (input.code === cur.code) throw unprocessable('SPACE_CODE_SAME', `房号已经是 ${cur.code}，不用改`);
    const [room] = await tx<{ roomNo: string }[]>`SELECT room_no FROM rooms WHERE space_id = ${id}`;
    if (cur.businessType === ROOM_BUSINESS_TYPE || room) {
      throw conflict('SPACE_HAS_ROOM', `${cur.code} 是客房${room ? `（挂着房间「${room.roomNo}」）` : ''}：客房的房号跟着「房间 → 客房」的挂接走，不在这里改`);
    }
    const [dup] = await tx<{ active: boolean; businessType: string }[]>`SELECT active, business_type FROM spaces WHERE store_id = ${store} AND code = ${input.code} AND id <> ${id}`;
    if (dup) throw conflict('SPACE_CODE_TAKEN', `房号 ${input.code} 已经是另一间「${dup.businessType}」的${dup.active ? '' : '（已停用）'}：换一个，或先把那一间改成别的房号`);
    const [bed] = await tx<{ code: string }[]>`SELECT code FROM spaces WHERE store_id = ${store} AND bed_no = ${input.code} AND id <> ${id}`;
    if (bed) throw conflict('SPACE_CODE_TAKEN', `房号 ${input.code} 已是床位 ${bed.code} 的床位号，请换一个`);
    // 983：只有这里放行改编码（事务结束自动失效）
    await tx`SELECT set_config('yuzu.space_recode', 'on', true)`;
    await tx`UPDATE spaces SET code = ${input.code}, version = version + 1, updated_at = now() WHERE id = ${id}`.catch(
      takenAs(null, () => conflict('SPACE_CODE_TAKEN', `房号 ${input.code} 刚被别人用了，请刷新后换一个`)),
    );
    await tx`SELECT set_config('yuzu.space_recode', 'off', true)`;
    // 旧房号记成「旧名」别名：搜旧房号还找得到这一间（同一个空间不会有两条一样的在用别名）
    const [had] = await tx`SELECT 1 FROM space_aliases WHERE space_id = ${id} AND active AND lower(btrim(alias)) = lower(${cur.code})`;
    if (!had) await tx`INSERT INTO space_aliases (space_id, alias, kind, created_by) VALUES (${id}, ${cur.code}, 'legacy', ${ctx.actor.id})`;
    const [busy] = await tx<{ n: number }[]>`
      SELECT ((SELECT count(*) FROM room_registrations r JOIN visits v ON v.id = r.visit_id WHERE r.space_id = ${id} AND r.status = 'open' AND v.status = 'open')
            + (SELECT count(*) FROM technician_sessions t JOIN visits v ON v.id = t.visit_id WHERE t.space_id = ${id} AND t.status IN ('waiting', 'serving') AND v.status = 'open')
            + (SELECT count(*) FROM space_usages u WHERE u.space_id = ${id} AND u.status = 'open'))::int AS n`;
    if (busy && busy.n > 0) notes.push(`这间现在有人在用：房态卡片马上换成 ${input.code}，之前打的单据照旧写 ${cur.code}`);
    if (cur.bedNo) notes.push(`这是床位，卡片上显示的是床位号 ${cur.bedNo}，不跟着变`);
    const [plan] = await tx`
      SELECT 1 FROM floorplan_rooms r JOIN floorplan_batches b ON b.id = r.batch_id
      WHERE b.status = 'active' AND b.store_id = ${store} AND r.code = ${cur.code} LIMIT 1`;
    if (plan) notes.push(`在用的底图上这间还标着 ${cur.code}：平面图上要等重新上传、启用底图才对得上`);
    await auditOp(tx, ctx, {
      action: 'space_saved',
      targetType: 'space',
      targetId: id,
      detail: { summary: `改房号 ${cur.code} → ${input.code}（旧房号留作别名）`, code: input.code, from: cur.code, to: input.code },
    });
  });
  return { ledger: await spaceLedger(deps.sql), notes };
}

// ───────────────────────── 房间归哪个房型 ─────────────────────────

const AssignInput = z.object({
  /** 直接归到这个房型；null 改回按业态归 */
  categoryId: z.number('房型不正确').int('房型不正确').positive('房型不正确').nullable(),
  version: versionField,
});

export async function assignSpaceCategory(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<RoomCategoriesAdmin> {
  const input = parse(AssignInput, raw);
  const store = currentStoreId();
  await deps.sql.begin(async (tx) => {
    await lockLedger(tx);
    await lockCategories(tx);
    const [sp] = await tx<{ code: string; businessType: string; roomCategoryId: number | null; active: boolean; version: number }[]>`
      SELECT coalesce(bed_no, code) AS code, business_type, room_category_id, active, version FROM spaces WHERE id = ${spaceId} AND store_id = ${store} FOR UPDATE`;
    if (!sp) throw notFound('房间不存在，请刷新');
    if (sp.version !== input.version) throw staleSpace(sp.code);
    if (!sp.active) throw conflict('SPACE_INACTIVE', `房间 ${sp.code} 已停用：先启用再改房型`);
    if (sp.businessType === ROOM_BUSINESS_TYPE) throw unprocessable('SPACE_IS_HOTEL', '客房在客房这一类房型的「客房房间」里移（客房房型跟着改），不在这里改');
    const tables = (await loadUsageRules(tx)).leisureTypes ?? [];
    if (tables.includes(sp.businessType)) {
      throw unprocessable('SPACE_IS_TABLE', `${sp.code} 是台位（${sp.businessType}），不归房型；要当房间用，先在「台位」里把「${sp.businessType}」去掉`);
    }
    let name = '按业态归';
    if (input.categoryId !== null) {
      const [c] = await tx<{ name: string; source: RoomSource; active: boolean }[]>`
        SELECT name, source, active FROM room_categories WHERE id = ${input.categoryId} AND store_id = ${store}`;
      if (!c) throw notFound('房型不存在，请刷新');
      if (!c.active) throw conflict('CATEGORY_INACTIVE', `房型「${c.name}」已停用：先启用，或选别的房型`);
      if (c.source === 'hotel') throw unprocessable('CATEGORY_TYPES', '「客房」这一类的房型只管客房，别的房间不能归进去');
      const problem = categoryProblem(c.source, [sp.businessType]);
      if (problem) throw unprocessable('CATEGORY_TYPES', `${sp.code} 归不到「${c.name}」：${problem}`);
      // 虫洞（2d）：虫洞位按业态认（「虫洞位的业态」或种类是虫洞的房型管的业态），别的业态的房间归进来门店里也不按虫洞开
      if (c.source === 'wormhole' && !isWormholeType(await loadRoomCenterRules(tx), sp.businessType)) {
        throw unprocessable('CATEGORY_TYPES', `${sp.code} 是「${sp.businessType}」，不是虫洞位：要归到「${c.name}」，先把「${sp.businessType}」加进这个房型管的业态`);
      }
      name = c.name;
    }
    const before = sp.roomCategoryId === null ? null : Number(sp.roomCategoryId);
    if (before === input.categoryId) return;
    // 组头派技师（JG57）：换到不派的、或改回按业态归以后派不了钟，房里有没结束的钟单就拒绝
    const dispatching = await groupDispatchIds(tx);
    await tx`UPDATE spaces SET room_category_id = ${input.categoryId}, version = version + 1, updated_at = now() WHERE id = ${spaceId}`;
    await assertSessionsKept(tx, dispatching);
    await auditOp(tx, ctx, {
      action: 'room_category',
      targetType: 'space',
      targetId: spaceId,
      detail: { summary: `房间 ${sp.code} 改归${input.categoryId === null ? '「按业态归」' : `房型「${name}」`}`, room: sp.code, from: before, to: input.categoryId },
    });
  });
  return roomCategoriesAdmin(deps.sql);
}

// ───────────────────────── 大类改名、解散 ─────────────────────────

const GroupInput = z.object({
  /** 现在的大类名（没单独写大类的房型，大类就是房型自己的名字） */
  from: z.string('大类不正确').trim().min(1, '大类不正确').max(Math.max(MAX_CATEGORY_GROUP, MAX_CATEGORY_NAME), '大类不正确'),
  /** 新名字；空 = 解散（里面的房型各自一个页签） */
  to: z.string('大类不正确').trim().max(MAX_CATEGORY_GROUP, `大类最多 ${MAX_CATEGORY_GROUP} 字`),
  /** 看到的这个大类里的在用房型与版本号：少了、多了、刚被改过都拒绝 */
  categories: z
    .array(z.object({ id: z.number().int().positive(), version: z.number().int().min(1) }), '缺少房型，请刷新后重试')
    .min(1, '缺少房型，请刷新后重试')
    .max(200),
});

export async function renameCategoryGroup(deps: Deps, raw: unknown, ctx: OpContext): Promise<RoomCategoriesAdmin> {
  const input = parse(GroupInput, raw);
  if (input.to === input.from) throw unprocessable('GROUP_SAME', `大类已经叫「${input.from}」，不用改`);
  const store = currentStoreId();
  await withTx(deps.sql, async (tx) => {
    await lockCategories(tx);
    const rows = await tx<{ id: number; name: string; groupName: string; version: number }[]>`
      SELECT id, name, group_name, version FROM room_categories
      WHERE store_id = ${store} AND active AND coalesce(nullif(group_name, ''), name) = ${input.from}
      ORDER BY id FOR UPDATE`;
    const seen = new Map(input.categories.map((c) => [c.id, c.version]));
    if (rows.length !== seen.size || rows.some((r) => seen.get(Number(r.id)) !== r.version)) {
      throw conflict('CATEGORY_STALE', `大类「${input.from}」里的房型刚被别人改过，请刷新后再改`);
    }
    const at = ctx.at ?? new Date();
    await tx`
      UPDATE room_categories SET group_name = ${input.to}, version = version + 1, updated_by = ${ctx.actor.id}, updated_at = ${at}
      WHERE id IN ${tx(rows.map((r) => Number(r.id)))}`;
    await auditOp(tx, ctx, {
      action: 'room_category',
      targetType: 'room_category',
      detail: {
        change: input.to ? 'group_rename' : 'group_dissolve',
        summary: input.to ? `大类「${input.from}」改名「${input.to}」` : `解散大类「${input.from}」（房型各自一个页签）`,
        ids: rows.map((r) => Number(r.id)),
        names: rows.map((r) => r.name),
        from: input.from,
        to: input.to,
      },
    });
  });
  return roomCategoriesAdmin(deps.sql);
}

// ───────────────────────── 页签的先后 ─────────────────────────

const TabOrderInput = z.object({
  /** 这一页页签上的房型，按新的先后（大类里的几个房型挨着） */
  ids: z.array(z.number('房型不正确').int('房型不正确').positive('房型不正确'), '缺少页签，请刷新后重试').min(1, '缺少页签，请刷新后重试').max(200),
});

/**
 * 房态页签的先后（店主 2026-12-12，docs/CRM_ROOM_FLOW.md 第 38 节）：照页签的新先后改房型的「排序」，别的房型位置不动（tabSortOrders）。
 * 只改排序，不看版本号（先后是整份给的，后到的为准）；改到的房型版本号加 1，开着修改框的人再存会被拦下、刷新后再改。
 * 少了的房型（刚被删了）拒绝；先后没变的什么都不写
 */
export async function saveTabOrder(deps: Deps, raw: unknown, ctx: OpContext): Promise<RoomCategoriesAdmin> {
  const { ids } = parse(TabOrderInput, raw);
  if (new Set(ids).size !== ids.length) throw unprocessable('TAB_ORDER_DUPLICATE', '页签里有重复的房型，请刷新后再排');
  const store = currentStoreId();
  await withTx(deps.sql, async (tx) => {
    await lockCategories(tx);
    const all = await tx<{ id: number; name: string; sortOrder: number }[]>`SELECT id, name, sort_order FROM room_categories WHERE store_id = ${store} AND deleted_at IS NULL`;
    const rows = all.map((c) => ({ ...c, id: Number(c.id) }));
    const next = tabSortOrders(rows, ids);
    if (!next) throw conflict('CATEGORY_STALE', '页签里的房型刚被别人改过（删了或换了），请刷新后再排');
    if (next.size === 0) return;
    const changed = [...next.keys()].sort((a, b) => a - b);
    await tx`SELECT id FROM room_categories WHERE id IN ${tx(changed)} ORDER BY id FOR UPDATE`;
    const at = ctx.at ?? new Date();
    for (const id of changed) {
      await tx`UPDATE room_categories SET sort_order = ${next.get(id)!}, version = version + 1, updated_by = ${ctx.actor.id}, updated_at = ${at} WHERE id = ${id}`;
    }
    const names = new Map(rows.map((c) => [c.id, c.name]));
    await auditOp(tx, ctx, {
      action: 'room_category',
      targetType: 'room_category',
      detail: {
        change: 'tab_order',
        summary: `调整房态页签的先后：${ids.map((id) => names.get(id)).join('、')}`,
        ids,
        sortOrders: Object.fromEntries(changed.map((id) => [id, { from: rows.find((c) => c.id === id)!.sortOrder, to: next.get(id)! }])),
      },
    });
  });
  return roomCategoriesAdmin(deps.sql);
}

// ───────────────────────── 哪些业态是台位 ─────────────────────────

const TableTypesInput = z.object({
  types: z
    .array(z.string('业态不正确').trim().min(1, '业态不能为空').max(MAX_BUSINESS_TYPE, `业态最多 ${MAX_BUSINESS_TYPE} 字`), '请选择业态')
    .max(20, '台位的业态最多 20 种')
    .transform((list) => [...new Set(list)]),
});

/** 设台位的业态（整份）：新加的先核对不在房型里、没有按房号直接归到房型的房间；不在开单即占用里的加进去 */
export async function saveTableTypes(deps: Deps, raw: unknown, ctx: OpContext): Promise<RoomCategoriesAdmin> {
  const { types } = parse(TableTypesInput, raw);
  for (const t of types) assertTableTypeKind(t);
  await saveRuleSetting<UsageRules>(
    deps.sql,
    'usage_rules',
    loadUsageRules,
    async (cur, tx) => {
      const before = cur.leisureTypes ?? [];
      await assertNewTableTypes(
        tx,
        types.filter((t) => !before.includes(t)),
      );
      const businessTypes = [...cur.businessTypes];
      for (const t of types) if (!businessTypes.includes(t)) businessTypes.push(t);
      if (businessTypes.length > 20) throw conflict('USAGE_TYPES_FULL', '开单即占用的业态最多 20 个，请先到「房间 → 规则」去掉不用的');
      return { businessTypes, pricing: cur.pricing, ...(types.length ? { leisureTypes: types } : {}) };
    },
    ctx,
  );
  return roomCategoriesAdmin(deps.sql);
}

export function registerRoomTreeRoutes(app: FastifyInstance, deps: Deps) {
  // 店主、店总：与空间台账、房态房型同一组权限；台位业态改的是「开单即占用」规则，与那张卡片一样只给能改经营规则的
  const admin = guardAny('settings.manage', 'catalog.manage');
  app.post('/api/admin/spaces/:id/recode', { preHandler: admin }, async (req) => recodeSpace(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.put('/api/admin/room-categories/spaces/:id/category', { preHandler: admin }, async (req) => assignSpaceCategory(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.put('/api/admin/room-categories/groups', { preHandler: admin }, async (req) => renameCategoryGroup(deps, req.body, ctxOf(req)));
  app.put('/api/admin/room-categories/order', { preHandler: admin }, async (req) => saveTabOrder(deps, req.body, ctxOf(req)));
  app.put('/api/admin/room-categories/table-types', { preHandler: guard('settings.manage') }, async (req) => saveTableTypes(deps, req.body, ctxOf(req)));
}
