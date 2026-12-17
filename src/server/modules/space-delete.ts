// 空间台账「删除」（店主 2026-12-12，docs/CRM_ROOM_FLOW.md 第 46 节）：停用的房间（空间）与停用的房型能多选删除。
// 空间挂着历史单据、钟单、房间事件，数据库不许物理删除（032 的触发器）；「删除」= 记下删除时刻与经办人（迁移 987）：
// 空间台账、房态房型、停用列表都不再列，历史单据照旧按空间编号显示原房号；删了的空间以后导入房型台账写到同一个房号时按原来那间恢复，
// 删了的房型不恢复、名字可以给新房型用。在用的不能删（先停用）；已经删了的不再算（刚才没收到结果的那次已经生效，原样重提照样成功）。
//   · 删停用的空间：POST /api/admin/spaces/delete —— 台账咨询锁 → 这几个空间（id 升序 FOR UPDATE，带版本号）；
//     挂着客房房间的、里面有人用着的（登记、钟单、使用单、虫洞休息、排着的钟）整批拒绝并列出房号；
//   · 删停用的房型：POST /api/admin/room-categories/delete —— 房型咨询锁 → 这几个房型（id 升序 FOR UPDATE，带版本号）。
// 不带操作编号：与批量设几人间一样靠版本号，删除本身可以重复做（docs/LOCKING.md 第 5 节）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { RoomCategoriesAdmin } from '@shared/room-center';
import type { SpaceLedger } from '@shared/spaces';
import { guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';
import { setTxTimeouts } from '../lib/tx';
import { parse } from '../lib/validate';
import { roomCategoriesAdmin } from './room-center';
import { unbindTerminalsOfRoomsTx } from './room-terminal-unbind';
import { busySpaceIds } from './room-types';
import { lockCategories } from './table-types';
import { lockLedger, spaceLedger } from './spaces';

/** 一次最多删几个（停用列表全选也在这个数以内） */
export const MAX_DELETE = 500;

const picked = (what: string) =>
  z
    .array(
      z.object({
        id: z.number(`${what}不正确`).int(`${what}不正确`).positive(`${what}不正确`),
        version: z.number('缺少版本号，请刷新后重试').int('缺少版本号，请刷新后重试').min(1, '缺少版本号，请刷新后重试'),
      }),
      `请先勾选要删的${what}`,
    )
    .min(1, `请先勾选要删的${what}`)
    .max(MAX_DELETE, `一次最多删 ${MAX_DELETE} 个${what}`)
    .refine((list) => new Set(list.map((x) => x.id)).size === list.length, `勾选的${what}有重复，请刷新后重试`);

const SpacesInput = z.object({ spaces: picked('空间') });
const CategoriesInput = z.object({ categories: picked('房型') });

/** 几个名字列一行（多了写省略号） */
const some = (names: string[]) => `${names.slice(0, 6).join('、')}${names.length > 6 ? `等 ${names.length} 个` : ''}`;

export async function deleteSpaces(deps: Deps, raw: unknown, ctx: OpContext): Promise<SpaceLedger> {
  const input = parse(SpacesInput, raw);
  const want = new Map(input.spaces.map((s) => [s.id, s.version]));
  const ids = [...want.keys()].sort((a, b) => a - b);
  await deps.sql.begin(async (tx) => {
    await lockLedger(tx);
    const rows = await tx<{ id: number; code: string; active: boolean; deleted: boolean; version: number }[]>`
      SELECT id, code, active, deleted_at IS NOT NULL AS deleted, version FROM spaces
      WHERE id IN ${tx(ids)} AND store_id = ${currentStoreId()} ORDER BY id FOR UPDATE`;
    if (rows.length !== ids.length) throw notFound('有空间不存在，请刷新后重试');
    const todo = rows.filter((r) => !r.deleted);
    const changed = todo.filter((r) => r.version !== want.get(Number(r.id)));
    if (changed.length) {
      throw conflict('SPACE_STALE', `空间 ${some(changed.map((r) => r.code))} 刚被修改过（可能有人刚启用了它），这次没有删；请刷新后看一下再删`);
    }
    const live = todo.filter((r) => r.active);
    if (live.length) throw conflict('SPACE_ACTIVE', `在用的空间不能删：${some(live.map((r) => r.code))}；先停用再删`);
    if (todo.length === 0) return;
    const todoIds = todo.map((r) => Number(r.id));
    const linked = await tx<{ code: string; roomNo: string }[]>`
      SELECT s.code, r.room_no FROM rooms r JOIN spaces s ON s.id = r.space_id WHERE r.space_id IN ${tx(todoIds)} ORDER BY s.code`;
    if (linked.length) {
      throw conflict('SPACE_HAS_ROOM', `${some(linked.map((r) => `${r.code}（客房 ${r.roomNo}）`))} 还挂着客房房间，不能删；先在后台「房间 → 客房」里取消挂接`);
    }
    const busy = await busySpaceIds(tx, deps, todoIds);
    if (busy.size) {
      throw conflict('SPACE_IN_USE', `${some(todo.filter((r) => busy.has(Number(r.id))).map((r) => r.code))} 里还有人用着（登记、钟单、使用单或排着的钟），不能删；先处理完再删`);
    }
    await tx`
      UPDATE spaces SET deleted_at = ${ctx.at ?? new Date()}, deleted_by = ${ctx.actor.id}, version = version + 1, updated_at = now()
      WHERE id IN ${tx(todoIds)}`;
    // 停用时已经解绑；这次改动以前停用、还绑着终端的，删的时候补上（5e-3d）
    await unbindTerminalsOfRoomsTx(tx, todoIds, { actorId: ctx.actor.id, at: ctx.at ?? new Date(), ip: ctx.ip, reason: '空间台账删除' });
    const codes = todo.map((r) => r.code);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'space_saved',
      targetType: 'space',
      detail: { summary: `删除 ${codes.length} 个停用的空间（${some(codes)}）`, change: 'delete', codes },
      ip: ctx.ip,
    });
  });
  return spaceLedger(deps.sql);
}

export async function deleteRoomCategories(deps: Deps, raw: unknown, ctx: OpContext): Promise<RoomCategoriesAdmin> {
  const input = parse(CategoriesInput, raw);
  const want = new Map(input.categories.map((c) => [c.id, c.version]));
  const ids = [...want.keys()].sort((a, b) => a - b);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockCategories(tx);
    const rows = await tx<{ id: number; name: string; active: boolean; deleted: boolean; version: number }[]>`
      SELECT id, name, active, deleted_at IS NOT NULL AS deleted, version FROM room_categories
      WHERE id IN ${tx(ids)} AND store_id = ${currentStoreId()} ORDER BY id FOR UPDATE`;
    if (rows.length !== ids.length) throw notFound('有房型不存在，请刷新后重试');
    const todo = rows.filter((r) => !r.deleted);
    const changed = todo.filter((r) => r.version !== want.get(Number(r.id)));
    if (changed.length) {
      throw conflict('CATEGORY_STALE', `房型「${some(changed.map((r) => r.name))}」刚被改过（可能有人刚启用了它），这次没有删；请刷新后看一下再删`);
    }
    const live = todo.filter((r) => r.active);
    if (live.length) throw conflict('CATEGORY_ACTIVE', `在用的房型不能删：「${some(live.map((r) => r.name))}」；先停用再删`);
    if (todo.length === 0) return;
    const at = ctx.at ?? new Date();
    await tx`
      UPDATE room_categories SET deleted_at = ${at}, deleted_by = ${ctx.actor.id}, version = version + 1, updated_by = ${ctx.actor.id}, updated_at = ${at}
      WHERE id IN ${tx(todo.map((r) => Number(r.id)))}`;
    const names = todo.map((r) => r.name);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'room_category',
      targetType: 'room_category',
      detail: { change: 'delete', summary: `删除 ${names.length} 个停用的房型（${some(names)}）`, names },
      ip: ctx.ip,
    });
  });
  return roomCategoriesAdmin(deps.sql);
}

export function registerSpaceDeleteRoutes(app: FastifyInstance, deps: Deps) {
  // 与空间台账、房态房型同一组权限
  const admin = guardAny('settings.manage', 'catalog.manage');
  app.post('/api/admin/spaces/delete', { preHandler: admin }, async (req) => deleteSpaces(deps, req.body, ctxOf(req)));
  app.post('/api/admin/room-categories/delete', { preHandler: admin }, async (req) => deleteRoomCategories(deps, req.body, ctxOf(req)));
}
