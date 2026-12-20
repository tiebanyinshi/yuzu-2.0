// 按摩项目分类（店主 2026-12-18：「每个项目能配置到对应的项目分类」「项目还可以调整项目分类，项目分类可以增加可以改名字」；
// 设计见 docs/ITEM_ROOM_GROUPS.md，迁移 1022）：
//   · 项目分类就是「房间 → 项目与房间」那张表的行，全公司一份；后台「价目与套餐 → 按摩项目分类」新增、改名、排先后、删除，把要技师的项目归到哪一类；
//   · 只管排房（前台先选房间列哪些项目、先选项目列哪些房间、自动排房先排首选，服务端核对同一个口径，见 @shared/room-waits 的 roomGroupOf）；
//     收银项目原来的分类（提成、券的适用分类、部门营业额、数字快捷键按它算）不动；
//   · 没归的项目照原来的分类排房（升级前一样）；与项目分类同名的并成一行；
//   · 房态中心规则里房型能做、首选的项目分类按名字存（各店一份）：改名时各店的一起改，项目分类带着原来的设置走；
//     新名字在规则里留着别的设置（以前存过、现在没有项目的行）的，先去掉再改；删除时没有项目再照这个名字排房的，各店规则里一起去掉。
//
// 加锁（docs/LOCKING.md「按摩项目分类」）：项目分类的保存一律串行——全公司的「项目分类」咨询锁 → 这个项目分类一行 →
// 涉及的收银项目（id 升序 FOR UPDATE）→ 规则设置的锁（lockSettings，改名、删除要改各店规则时）→ 各店的房态中心规则那一行。
// 与菜品、技师那几处「先锁项目行、再取规则锁」同一个方向；排房只读，不加锁。配置写入不带操作编号：
// 改名带页面看到的原名（对不上拒绝，已经是新名字的照样回成功），归类、排序、删除重提结果一样。
//
// 只列价目表的，其余停用（店主 2026-12-18，XF7）：本店（编号 1）有生效的全品类价目表时，这一页与「项目与房间」只列对接了
// 「按摩及助浴价格」里在用一项的技师项目（收银项目的名称、分类、停用本来就只跟编号 1 的价目表走，materialize.ts）。
// 其余在用的技师项目单列，「停用这几个」与价目核对（price-audit）同一做法：取本店价目表的门店锁 → 这几个收银项目 id 升序
// FOR NO KEY UPDATE → 在锁里重算是不是在价目表里、是不是「开单即占用」在用的 → 停用（不删）、记审计。重提时已停用的跳过。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  listsMention,
  MAX_ITEM_ROOM_GROUP_ASSIGN,
  MAX_ITEM_ROOM_GROUP_NAME,
  MAX_ITEM_ROOM_GROUPS,
  renameInCategoryLists,
  type ItemRoomGroupItem,
  type ItemRoomGroupsAdmin,
} from '@shared/item-room-groups';
import { priceNameKey, type PriceCatalogEntry } from '@shared/price-catalog';
import { ROOM_CENTER_RULES_KEY } from '@shared/room-center-rules';
import type { Db, Tx } from '../db';
import { guard, guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { wakeGuestMassageCatalogWatchers } from './guest-massage-live';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { lockSettings } from '../lib/rule-settings';
import { DEFAULT_STORE_ID, runInStore } from '../lib/store-context';
import { idParam, parse } from '../lib/validate';
import { entriesOf, lockStoreCatalog, syncGroupAssignToMassageTypes, usageItemIds } from './price-catalog';

/** 项目分类的保存（加、改名、排序、删除、归类）串行：全公司一把 */
const lockGroups = (tx: Tx) => tx`SELECT pg_advisory_xact_lock(hashtext('item_room_groups'))`;

const GroupName = z.string('请填写项目分类名称').trim().min(1, '请填写项目分类名称').max(MAX_ITEM_ROOM_GROUP_NAME, `项目分类名称最多 ${MAX_ITEM_ROOM_GROUP_NAME} 个字`);

const AddInput = z.object({ name: GroupName });
/** 改名：from 是页面上看到的原名（别人先改过就对不上） */
const RenameInput = z.object({ name: GroupName, from: z.string('请刷新后再改').trim().min(1, '请刷新后再改') });
const OrderInput = z.object({ ids: z.array(z.number().int().positive()).min(1, '没有要排的项目分类').max(MAX_ITEM_ROOM_GROUPS) });
const AssignInput = z.object({
  itemIds: z
    .array(z.number().int().positive())
    .min(1, '请选择项目')
    .max(MAX_ITEM_ROOM_GROUP_ASSIGN, `一次最多改 ${MAX_ITEM_ROOM_GROUP_ASSIGN} 个项目`)
    .transform((ids) => [...new Set(ids)]),
  /** null = 不归项目分类，照原来的分类排房 */
  groupId: z.number().int().positive().nullable(),
});
/** 停用不在价目表里的：页面列出来、店主确认过的那几个 */
const StopOutsideInput = z.object({
  itemIds: z
    .array(z.number().int().positive())
    .min(1, '请选择要停用的项目')
    .max(MAX_ITEM_ROOM_GROUP_ASSIGN, `一次最多停用 ${MAX_ITEM_ROOM_GROUP_ASSIGN} 个项目`)
    .transform((ids) => [...new Set(ids)]),
});

/** 本店（编号 1）生效中的全品类价目表与「按摩及助浴价格」里在用的项：哪个收银项目对接了哪一项 */
interface PriceList {
  id: number;
  title: string;
  byItem: Map<number, PriceCatalogEntry>;
}

/**
 * 价目表里的技师项目（XF7）：收银项目全公司一份，名称、分类、停用只跟编号 1 的价目表走（materialize.ts），所以按编号 1 认；
 * 没有生效的价目表为 null（演示库、刚装好的：照旧列全部）
 */
async function priceListOf(db: Db): Promise<PriceList | null> {
  const [set] = await db<{ id: number; title: string }[]>`SELECT id::int AS id, title FROM price_catalog_sets WHERE store_id = ${DEFAULT_STORE_ID} AND status = 'active'`;
  if (!set) return null;
  const entries = new Map((await entriesOf(db, set.id)).filter((e) => e.sheet === 'massage' && e.active).map((e) => [priceNameKey(e), e]));
  const links = await db<{ entryKey: string; itemId: number }[]>`SELECT entry_key, item_id::int AS item_id FROM price_catalog_links WHERE store_id = ${DEFAULT_STORE_ID}`;
  const byItem = new Map<number, PriceCatalogEntry>();
  for (const l of links) {
    const e = entries.get(l.entryKey);
    if (e) byItem.set(l.itemId, e);
  }
  return { id: set.id, title: set.title, byItem };
}

/**
 * 「项目与房间」那张表的行、房型能勾的项目分类（需求 4）：按摩项目分类（按设的先后，没有项目的也列）在前；
 * 还没归到项目分类的在用、要技师的项目按原来的分类接在后面（按项目排在最前的那一个排），与项目分类同名的并成一行
 */
export async function itemCategoryOptions(db: Db): Promise<string[]> {
  // 有生效的价目表时只看价目表里的项目（XF7）：不在价目表里的项目不出行（它们在「按摩项目分类」页单列、停用）
  const list = await priceListOf(db);
  const only = list ? db`AND id = ANY(${[...list.byItem.keys()]}::bigint[])` : db``;
  const rows = await db<{ category: string }[]>`
    SELECT name AS category FROM (
      SELECT name, 0 AS tier, sort_order::bigint AS ord FROM item_room_groups
      UNION ALL
      SELECT btrim(category), 1, min(coalesce(catalog_sort, sort_order))::bigint FROM service_items
      WHERE active AND technician_required AND room_group_id IS NULL AND btrim(category) <> '' ${only} GROUP BY 1
    ) x
    GROUP BY name ORDER BY min(tier), min(ord), name`;
  return rows.map((r) => r.category);
}

/**
 * 后台那一页：项目分类（按先后）与在用、要技师、没删的项目。有生效的价目表时 items 只列价目表里的（板块、名称照价目表），
 * 其余放进 outside（XF7）
 */
export async function itemRoomGroupsAdmin(db: Db): Promise<ItemRoomGroupsAdmin> {
  const groups = await db<{ id: number; name: string; sortOrder: number; items: number }[]>`
    SELECT g.id::int AS id, g.name, g.sort_order,
      (SELECT count(*)::int FROM service_items i WHERE i.room_group_id = g.id AND i.active AND i.technician_required AND i.dish_deleted_at IS NULL) AS items
    FROM item_room_groups g ORDER BY g.sort_order, g.id`;
  const rows = await db<{ id: number; name: string; category: string; groupId: number | null; section: string | null }[]>`
    SELECT i.id::int AS id, i.name, btrim(i.category) AS category, i.room_group_id::int AS group_id,
      CASE WHEN i.catalog_category_code LIKE 'massage.%' THEN i.catalog_category_name END AS section
    FROM service_items i
    WHERE i.active AND i.technician_required AND i.dish_deleted_at IS NULL
    ORDER BY coalesce(i.catalog_sort, i.sort_order), i.sort_order, i.id`;
  const list = await priceListOf(db);
  if (!list) return { groups, items: rows.map((r) => ({ ...r, entryName: null })), priceList: null, outside: [] };
  const items: ItemRoomGroupItem[] = [];
  const out: (typeof rows)[number][] = [];
  for (const r of rows) {
    const e = list.byItem.get(r.id);
    if (e) items.push({ ...r, section: e.section || r.section, entryName: e.name });
    else out.push(r);
  }
  const kept = await usageItemIds(db);
  const sold = out.length
    ? new Map(
        (
          await db<{ itemId: number; at: Date }[]>`
            SELECT item_id::int AS item_id, max(posted_at) AS at FROM bill_lines WHERE item_id = ANY(${out.map((r) => r.id)}::bigint[]) GROUP BY item_id`
        ).map((x) => [x.itemId, new Date(x.at).toISOString()]),
      )
    : new Map<number, string>();
  return {
    groups,
    items,
    priceList: { id: list.id, title: list.title },
    outside: out.map((r) => ({ id: r.id, name: r.name, category: r.category, groupId: r.groupId, lastSoldAt: sold.get(r.id) ?? null, kept: kept.has(r.id) })),
  };
}

type StoredRules = { storeId: number | null; value: unknown };
type NameChange = { from: string; to: string | null };

const listsOf = (raw: unknown): Record<string, string[]> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === 'string');
  return out;
};

/**
 * 各店存的房态中心规则里，房型能做、首选的项目分类按 changes 依次改名或去掉（调用方已持「项目分类」锁与涉及的项目行）。
 * 先取规则设置的锁，再锁各店那一行；没提到这些名字的店不动。返回改了几家店
 */
async function renameInRules(tx: Tx, changes: readonly NameChange[], staffId: number): Promise<number> {
  await lockSettings(tx);
  const rows = [
    ...(await tx<StoredRules[]>`SELECT NULL::bigint AS store_id, value FROM settings WHERE key = ${ROOM_CENTER_RULES_KEY} FOR UPDATE`),
    ...(await tx<StoredRules[]>`SELECT store_id, value FROM store_settings WHERE key = ${ROOM_CENTER_RULES_KEY} ORDER BY store_id FOR UPDATE`),
  ];
  let stores = 0;
  for (const row of rows) {
    const v = row.value;
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    let allowed = listsOf((v as { itemCategories?: unknown }).itemCategories);
    let preferred = listsOf((v as { itemPreferred?: unknown }).itemPreferred);
    if (!changes.some((c) => listsMention(allowed, c.from) || listsMention(preferred, c.from))) continue;
    for (const c of changes) {
      allowed = renameInCategoryLists(allowed, c.from, c.to);
      preferred = renameInCategoryLists(preferred, c.from, c.to);
    }
    // 首选的一定能做：只去掉首选里已经空了的房型（能做的空列表 = 一样都不做，照旧保留）
    preferred = Object.fromEntries(Object.entries(preferred).filter(([, l]) => l.length > 0));
    const next = { ...(v as Record<string, unknown>), itemCategories: allowed, itemPreferred: preferred };
    if (row.storeId === null) {
      await tx`UPDATE settings SET value = ${tx.json(next as never)}, updated_at = now(), updated_by = ${staffId} WHERE key = ${ROOM_CENTER_RULES_KEY}`;
    } else {
      await tx`
        UPDATE store_settings SET value = ${tx.json(next as never)}, updated_at = now(), updated_by = ${staffId}
        WHERE store_id = ${row.storeId} AND key = ${ROOM_CENTER_RULES_KEY}`;
    }
    stores += 1;
  }
  return stores;
}

type LockedItem = { id: number; name: string; active: boolean; category: string; roomGroupId: number | null };

/**
 * 改名、删除要碰的收银项目一次锁齐（id 升序 FOR UPDATE，不分两批锁、免得与别处按 id 升序锁几行的成环）：
 * 归在这个项目分类里的，加上没归项目分类、照原来的分类叫这几个名字排房的要技师的项目（active：在用、没删）
 */
async function lockGroupItems(tx: Tx, groupId: number, names: readonly string[]): Promise<LockedItem[]> {
  return tx<LockedItem[]>`
    SELECT id::int AS id, name, active AND dish_deleted_at IS NULL AS active, btrim(category) AS category, room_group_id::int AS room_group_id
    FROM service_items
    WHERE room_group_id = ${groupId}
       OR (room_group_id IS NULL AND technician_required AND dish_deleted_at IS NULL AND btrim(category) IN ${tx(names)})
    ORDER BY id FOR UPDATE`;
}

/** 没归项目分类、照原来的分类叫这个名字排房的（在 lockGroupItems 锁住的里挑） */
const fallbackOf = (items: readonly LockedItem[], name: string) => items.filter((i) => i.roomGroupId === null && i.category === name);

const namesText = (rows: readonly { name: string }[]) =>
  `${rows
    .slice(0, 5)
    .map((r) => `「${r.name}」`)
    .join('')}${rows.length > 5 ? ` 等 ${rows.length} 个项目` : ''}`;

async function addGroup(deps: Deps, raw: unknown, ctx: OpContext) {
  const { name } = parse(AddInput, raw);
  await deps.sql.begin(async (tx) => {
    await lockGroups(tx);
    const [dup] = await tx<{ id: number }[]>`SELECT id FROM item_room_groups WHERE name = ${name}`;
    if (dup) throw conflict('ITEM_GROUP_NAME_TAKEN', `已有项目分类「${name}」`);
    const [n] = await tx<{ n: number; next: number }[]>`SELECT count(*)::int AS n, coalesce(max(sort_order), 0)::int + 1 AS next FROM item_room_groups`;
    if (n!.n >= MAX_ITEM_ROOM_GROUPS) throw unprocessable('ITEM_GROUP_LIMIT', `项目分类最多 ${MAX_ITEM_ROOM_GROUPS} 个，不用的请删掉`);
    const [row] = await tx<{ id: number }[]>`INSERT INTO item_room_groups (name, sort_order) VALUES (${name}, ${n!.next}) RETURNING id`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'item_room_group_saved',
      targetType: 'item_room_group',
      targetId: Number(row!.id),
      detail: { summary: `新加项目分类「${name}」` },
      ip: ctx.ip,
    });
  });
}

/**
 * 改名：各店「项目与房间」里这一行的设置跟着走；没归项目分类、照原来的分类叫旧名字排房的项目一起归到这一类（不然改完它们就掉到另一行）。
 * 新名字已经是「项目与房间」里另一行（有没归类的项目照原来的分类叫这个名字）的拒绝，免得两行的设置混在一起
 */
async function renameGroup(deps: Deps, id: number, raw: unknown, ctx: OpContext) {
  const { name, from } = parse(RenameInput, raw);
  await deps.sql.begin(async (tx) => {
    await lockGroups(tx);
    const [cur] = await tx<{ name: string }[]>`SELECT name FROM item_room_groups WHERE id = ${id} FOR UPDATE`;
    if (!cur) throw notFound('项目分类不存在，请刷新');
    if (cur.name === name) return;
    if (cur.name !== from) throw conflict('VERSION_CONFLICT', `这个项目分类刚被改成「${cur.name}」了，请刷新后再改`);
    const [dup] = await tx<{ id: number }[]>`SELECT id FROM item_room_groups WHERE name = ${name}`;
    if (dup) throw conflict('ITEM_GROUP_NAME_TAKEN', `已有项目分类「${name}」`);
    const locked = await lockGroupItems(tx, id, [name, cur.name]);
    const others = fallbackOf(locked, name).filter((i) => i.active);
    if (others.length) {
      throw conflict('ITEM_GROUP_NAME_IN_USE', `「项目与房间」里已经有「${name}」这一行：${namesText(others)}还没归项目分类、照原来的分类在那一行。先把它们归到项目分类里，或换个名字`);
    }
    const followers = fallbackOf(locked, cur.name);
    if (followers.length) {
      await tx`UPDATE service_items SET room_group_id = ${id}, updated_at = now() WHERE id IN ${tx(followers.map((f) => f.id))}`;
    }
    await tx`UPDATE item_room_groups SET name = ${name}, updated_at = now() WHERE id = ${id}`;
    // 新名字在规则里留着的（以前存过、现在没有项目的行）先去掉，项目分类带着自己原来的设置走
    const stores = await renameInRules(
      tx,
      [
        { from: name, to: null },
        { from: cur.name, to: name },
      ],
      ctx.actor.id,
    );
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'item_room_group_saved',
      targetType: 'item_room_group',
      targetId: id,
      detail: {
        summary: `项目分类「${cur.name}」改名为「${name}」${followers.length ? `，${followers.length} 个照原来分类排房的项目一起归进来` : ''}${stores ? `，${stores} 家店的「项目与房间」跟着改` : ''}`,
        before: cur.name,
        after: name,
        followers: followers.map((f) => f.id),
      },
      ip: ctx.ip,
    });
  });
}

/**
 * 删除：还有在用的项目归在这一类的不能删（先归到别的类）；停用的项目改回照原来的分类。
 * 没有项目再照这个名字排房的，各店「项目与房间」里这一行的设置一起去掉
 */
async function deleteGroup(deps: Deps, id: number, ctx: OpContext) {
  await deps.sql.begin(async (tx) => {
    await lockGroups(tx);
    const [cur] = await tx<{ name: string }[]>`SELECT name FROM item_room_groups WHERE id = ${id} FOR UPDATE`;
    if (!cur) return;
    const locked = await lockGroupItems(tx, id, [cur.name]);
    const items = locked.filter((i) => i.roomGroupId === id);
    const live = items.filter((i) => i.active);
    if (live.length) throw conflict('ITEM_GROUP_HAS_ITEMS', `项目分类「${cur.name}」里还有 ${namesText(live)}，先把它们归到别的项目分类再删`);
    if (items.length) await tx`UPDATE service_items SET room_group_id = NULL, updated_at = now() WHERE id IN ${tx(items.map((i) => i.id))}`;
    await tx`DELETE FROM item_room_groups WHERE id = ${id}`;
    const stillUsed = fallbackOf(locked, cur.name).some((i) => i.active);
    const stores = stillUsed ? 0 : await renameInRules(tx, [{ from: cur.name, to: null }], ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'item_room_group_deleted',
      targetType: 'item_room_group',
      targetId: id,
      detail: {
        summary: `删掉项目分类「${cur.name}」${items.length ? `（${items.length} 个停用的项目改回照原来的分类）` : ''}${stores ? `，${stores} 家店「项目与房间」里这一行的设置一起去掉` : ''}`,
      },
      ip: ctx.ip,
    });
  });
}

/** 排先后：带全部项目分类的 id（按新的先后）；少了、多了、重复的拒绝（页面没刷新，别人刚加过或删过） */
async function reorderGroups(deps: Deps, raw: unknown, ctx: OpContext) {
  const { ids } = parse(OrderInput, raw);
  await deps.sql.begin(async (tx) => {
    await lockGroups(tx);
    const have = await tx<{ id: number; name: string }[]>`SELECT id::int AS id, name FROM item_room_groups ORDER BY sort_order, id`;
    const same = new Set(ids).size === ids.length && ids.length === have.length && have.every((h) => ids.includes(h.id));
    if (!same) throw conflict('ITEM_GROUPS_CHANGED', '项目分类刚被别人加过或删过，请刷新后再排');
    for (const [i, gid] of ids.entries()) {
      await tx`UPDATE item_room_groups SET sort_order = ${i + 1}, updated_at = now() WHERE id = ${gid} AND sort_order <> ${i + 1}`;
    }
    const names = ids.map((gid) => have.find((h) => h.id === gid)!.name);
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'item_room_group_saved', targetType: 'item_room_group', detail: { summary: `项目分类排先后：${names.join('、')}` }, ip: ctx.ip });
  });
}

/** 把几个项目归到一个项目分类（groupId 为 null：不归，照原来的分类排房）。只管要技师的项目；只管以后新安排的，已经在做的不动 */
async function assignItems(deps: Deps, raw: unknown, ctx: OpContext) {
  const { itemIds, groupId } = parse(AssignInput, raw);
  await deps.sql.begin(async (tx) => {
    await lockGroups(tx);
    let groupName: string | null = null;
    if (groupId !== null) {
      const [g] = await tx<{ name: string }[]>`SELECT name FROM item_room_groups WHERE id = ${groupId} FOR SHARE`;
      if (!g) throw notFound('这个项目分类已经删了，请刷新');
      groupName = g.name;
    }
    const items = await tx<{ id: number; name: string; technicianRequired: boolean; roomGroupId: number | null }[]>`
      SELECT id::int AS id, name, technician_required, room_group_id::int AS room_group_id FROM service_items
      WHERE id IN ${tx(itemIds)} AND dish_deleted_at IS NULL ORDER BY id FOR UPDATE`;
    if (items.length !== itemIds.length) throw notFound('有项目已经删了，请刷新');
    const notTech = items.filter((i) => !i.technicianRequired);
    if (notTech.length) throw unprocessable('ITEM_GROUP_NOT_TECH', `${namesText(notTech)}不要技师，不用归项目分类`);
    const changed = items.filter((i) => i.roomGroupId !== groupId);
    if (!changed.length) return;
    await tx`UPDATE service_items SET room_group_id = ${groupId}, updated_at = now() WHERE id IN ${tx(changed.map((i) => i.id))}`;
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'item_room_group_assigned',
      targetType: 'item_room_group',
      targetId: groupId ?? undefined,
      detail: {
        summary: `${namesText(changed)}${groupName === null ? '改回照原来的分类排房' : `归到项目分类「${groupName}」`}`,
        items: changed.map((i) => ({ id: i.id, from: i.roomGroupId })),
        to: groupId,
      },
      ip: ctx.ip,
    });
  });
  await syncGroupAssignToMassageTypes(deps, ctx, itemIds);
}

/**
 * 停用不在价目表里的技师项目（XF7「只列价目表的，其余停用」）：与价目核对 --apply、价目表切换生效同一个顺序——本店价目表的门店锁 →
 * 这几个收银项目 id 升序 FOR NO KEY UPDATE → 锁里重算。已经停用的跳过（重提结果一样）；这会儿已在价目表里、不要技师了、
 * 被「开单即占用」规则当房费用着的拒绝（页面刷新后再选）。不删：已开的单、改价记录、券、次卡照旧指着它们
 */
async function stopOutside(deps: Deps, raw: unknown, ctx: OpContext): Promise<void> {
  const { itemIds } = parse(StopOutsideInput, raw);
  const ids = [...itemIds].sort((a, b) => a - b);
  await runInStore(DEFAULT_STORE_ID, () =>
    deps.sql.begin(async (tx) => {
      await lockStoreCatalog(tx);
      const rows = await tx<{ id: number; name: string; active: boolean; technicianRequired: boolean }[]>`
        SELECT id::int AS id, name, active, technician_required FROM service_items WHERE id IN ${tx(ids)} AND dish_deleted_at IS NULL ORDER BY id FOR NO KEY UPDATE`;
      if (rows.length !== ids.length) throw notFound('有项目已经删了，请刷新');
      const list = await priceListOf(tx);
      if (!list) throw conflict('PRICE_LIST_NOT_ACTIVE', '全品类价目表还没有生效，认不出哪些不在价目表里；先在「全品类价目表」切换生效');
      const live = rows.filter((r) => r.active);
      const inList = live.filter((r) => list.byItem.has(r.id) || !r.technicianRequired);
      if (inList.length) throw conflict('ITEM_OUTSIDE_CHANGED', `${namesText(inList)}已经在价目表里或不要技师了，请刷新后再选`);
      const kept = await usageItemIds(tx);
      const held = live.filter((r) => kept.has(r.id));
      if (held.length) throw unprocessable('ITEM_OUTSIDE_KEPT', `${namesText(held)}在「开单即占用」规则里当房费、开台费用着，不停用`);
      if (!live.length) return;
      await tx`UPDATE service_items SET active = false, updated_at = clock_timestamp() WHERE id IN ${tx(live.map((r) => r.id))}`;
      await writeAudit(tx, {
        staffId: ctx.actor.id,
        action: 'price_catalog',
        targetType: 'price_catalog_set',
        targetId: String(list.id),
        detail: {
          action: 'outside_stop',
          label: `按摩项目分类：停用 ${live.length} 个不在价目表里的技师项目（${namesText(live)}）`,
          items: live.map((r) => ({ itemId: r.id, name: r.name })),
        },
        ip: ctx.ip,
      });
    }),
  );
}

export function registerItemRoomGroupRoutes(app: FastifyInstance, deps: Deps) {
  // 读：价目与套餐、房间那两页都看；改：系统设置（与「项目与房间」那张表同一个权限，改的都是排房）
  const read = { preHandler: guardAny('settings.manage', 'catalog.manage') };
  const write = { preHandler: guard('settings.manage') };
  app.get('/api/admin/item-room-groups', read, async () => itemRoomGroupsAdmin(deps.sql));
  app.post('/api/admin/item-room-groups', write, async (req) => {
    await addGroup(deps, req.body, ctxOf(req));
    wakeGuestMassageCatalogWatchers();
    return itemRoomGroupsAdmin(deps.sql);
  });
  app.put('/api/admin/item-room-groups/order', write, async (req) => {
    await reorderGroups(deps, req.body, ctxOf(req));
    wakeGuestMassageCatalogWatchers();
    return itemRoomGroupsAdmin(deps.sql);
  });
  app.put('/api/admin/item-room-groups/items', write, async (req) => {
    await assignItems(deps, req.body, ctxOf(req));
    wakeGuestMassageCatalogWatchers();
    return itemRoomGroupsAdmin(deps.sql);
  });
  app.put('/api/admin/item-room-groups/:id', write, async (req) => {
    await renameGroup(deps, parse(idParam, req.params).id, req.body, ctxOf(req));
    wakeGuestMassageCatalogWatchers();
    return itemRoomGroupsAdmin(deps.sql);
  });
  // 停用收银项目：与「消费项目」里停用同一个权限
  app.post('/api/admin/item-room-groups/stop-outside', { preHandler: guard('catalog.manage') }, async (req) => {
    await stopOutside(deps, req.body, ctxOf(req));
    wakeGuestMassageCatalogWatchers();
    return itemRoomGroupsAdmin(deps.sql);
  });
  app.post('/api/admin/item-room-groups/:id/delete', write, async (req) => {
    await deleteGroup(deps, parse(idParam, req.params).id, ctxOf(req));
    wakeGuestMassageCatalogWatchers();
    return itemRoomGroupsAdmin(deps.sql);
  });
}
