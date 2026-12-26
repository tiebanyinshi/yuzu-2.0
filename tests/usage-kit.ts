// 娱乐、轰趴房「使用单」集成用例共用的几步：过了多久结束、把开单时刻往前挪、看挂上的房费。时间用操作时刻或改库里的时刻模拟。

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { OpContext } from '../src/server/lib/context';
import { endUsage } from '../src/server/modules/usages';
import type { RoomPricePlan } from '../src/shared/room-price-plan';
import type { UsageDetail } from '../src/shared/usages';
import { api, type TestContext } from './helpers';
import { importSpaces } from './room-kit';

/** 价格表那一行只卖套餐：4 小时 999、12 小时 1599（docs/ROOM_PRICE_TABLE.md 第 4.3 节的样子，合成价） */
export const PACKAGE_PLAN: RoomPricePlan = {
  mode: 'package',
  tiers: [
    { hours: 4, price: 99900 },
    { hours: 12, price: 159900 },
  ],
};

/** 店员这个操作人（直接调服务端函数时用） */
export const clerkActor = (ctx: TestContext) => ({ id: ctx.clerkId, username: 'clerk', displayName: '店员', role: 'clerk' as const, duties: [], mustChangePassword: false });

/** 开单之后过了 minutes 分钟结束（用操作时刻合成「用了多久」） */
export const endUsageAfter = (ctx: TestContext, u: UsageDetail, minutes: number, clientKey: string = randomUUID()) =>
  endUsage({ sql: ctx.sql, config: ctx.config }, u.id, { clientKey }, { actor: clerkActor(ctx), at: new Date(new Date(u.openedAt).getTime() + minutes * 60_000) } satisfies OpContext);

/** 账单上有效的、门票以外的明细 */
export const usageFeeLines = (ctx: TestContext, billId: number) =>
  ctx.sql<{ name: string; amount: number }[]>`
    SELECT l.name, l.amount FROM bill_lines l WHERE l.bill_id = ${billId} AND l.status = 'active' AND l.ticket_type_id IS NULL ORDER BY l.id`;

/** 把使用单的开单时刻往前挪（结账预览、看板按此刻算） */
export const ageUsage = (ctx: TestContext, id: number, minutes: number) =>
  ctx.sql.begin(async (tx) => {
    await tx`ALTER TABLE space_usages DISABLE TRIGGER USER`;
    await tx`UPDATE space_usages SET opened_at = opened_at - make_interval(mins => ${minutes}) WHERE id = ${id}`;
    await tx`ALTER TABLE space_usages ENABLE TRIGGER USER`;
  });

const PARTY_ZONES_CSV = ['楼层,区域名(中文),区域名(英文),备注', 'L2,合成派对区,Sample Party,合成样例'].join('\r\n');
const PARTY_SPACES_CSV = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', 'L2,P,P301,轰趴房,20,合成轰趴房,,合成轰趴房 P301,'].join('\r\n');
/** 价目表「轰趴房」一行（价格表归不上、改动以前开的照它收）：6 小时 2999、12 小时 2599（合成价） */
const PARTY_VARIANTS = [
  { label: '120平 6小时', minutes: 360, priceCents: 299900, unit: '', roomNumbers: ['P301'], seats: 20 },
  { label: '120平 12小时', minutes: 720, priceCents: 259900, unit: '', roomNumbers: ['P301'], seats: 20 },
];

/** 一间按价格表收的轰趴房 P301（台账、价目表那一行、价格表那一行都备好），连同 W001 起 40 块男宾手牌；返回空间编号与价格表那一行的编号 */
export async function setupPartyRoom(ctx: TestContext) {
  const { P301 } = await importSpaces(ctx, { zones: PARTY_ZONES_CSV, spaces: PARTY_SPACES_CSV });
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'W', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  const u = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', { businessTypes: ['轰趴房'], pricing: {} });
  expect(u.status, JSON.stringify(u.body)).toBe(200);
  // 价目表「轰趴房」一行（改动以前开的照它收；房态中心规则「按导入的房间价格」默认开着，宽限 10 分钟）
  const [set] = await ctx.sql<{ id: number }[]>`
    INSERT INTO price_catalog_sets (status, title, created_by, activated_by, activated_at) VALUES ('active', '合成价目表', ${ctx.ownerId}, ${ctx.ownerId}, now()) RETURNING id`;
  await ctx.sql`
    INSERT INTO price_catalog_entries (set_id, sheet, kind, name, price_mode, price_cents, duration_minutes, room_numbers, variants, sort_order)
    VALUES (${set!.id}, 'room', 'party_room', '轰趴房', 'single', 299900, 360, ${ctx.sql.array(['P301'])}, ${ctx.sql.json(PARTY_VARIANTS)}, 1)`;
  // 价格表：「轰趴房」一组、一行只卖套餐，P301 归这一行
  const [owner] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'owner'`;
  const [g] = await ctx.sql<{ id: number }[]>`INSERT INTO room_groups (name, department, created_by, updated_by) VALUES ('轰趴房', 'leisure', ${owner!.id}, ${owner!.id}) RETURNING id`;
  const [c] = await ctx.sql<{ id: number }[]>`
    INSERT INTO room_categories (name, source, sort_order, group_id, created_by, updated_by) VALUES ('合成 120㎡', 'party', 90, ${g!.id}, ${owner!.id}, ${owner!.id}) RETURNING id`;
  const categoryId = Number(c!.id);
  await ctx.sql`INSERT INTO room_category_fee_plans (category_id, updated_by, price_mode, tiers) VALUES (${categoryId}, ${owner!.id}, 'package', ${ctx.sql.json(PACKAGE_PLAN.tiers as never)})`;
  await ctx.sql`UPDATE spaces SET room_category_id = ${categoryId} WHERE id = ${P301!}`;
  return { spaceId: P301!, categoryId };
}
