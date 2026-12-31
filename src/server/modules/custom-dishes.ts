// 临时项目（菜单上没有的、手动填名称和金额）进厨房的公共部分：
//   · 前台「加项目」的手动项目选了出品档口（8.2.4，docs/V8224_DINING.md 第 1 节），frontdesk/bills.ts；
//   · 点单页 F6（docs/FRONTLINE_ORDER_API.md 第 4 项），挂手牌走 frontdesk/bills.ts、记到桌台走 tables.ts。
// 都要「手动输入消费金额」权限，再按档口属于哪一处核对下单权限。没有菜品：不扣沽清、不扣料、不折自助与赠饮。只读、不加锁。

import { z } from 'zod';
import { DEFAULT_DINING_RULES, MAX_BILL_LINE_QUANTITY, MAX_DISH_NOTE, stationOutletOf, type DiningOutlet, type DiningRules } from '@shared/dining';
import { MAX_CUSTOM_DISH_NAME, MAX_CUSTOM_DISH_PRICE, MAX_CUSTOM_DISHES } from '@shared/dining-custom';
import { formatYuan } from '@shared/money';
import { can } from '@shared/permissions';
import type { Db } from '../db';
import type { Actor } from '../lib/context';
import { forbidden, notFound, unprocessable } from '../lib/errors';
import { settingRow } from '../lib/store-settings';
import { positiveCents } from '../lib/validate';
import { KitchenFlagFields, type KitchenFlags } from './dish-lines';

/** 一行临时项目除名称、金额、档口以外能带的：几份、口味备注、等叫加急打包；都不带时与升级前的请求完全相同（幂等摘要不变） */
export const CustomLineExtras = {
  quantity: z
    .number('份数不正确')
    .int('份数要是整数')
    .min(1, '数量至少为 1')
    .max(MAX_BILL_LINE_QUANTITY, `单项数量最多 ${MAX_BILL_LINE_QUANTITY}`)
    .nullish()
    .transform((v) => v ?? undefined)
    .optional(),
  note: z
    .string()
    .trim()
    .max(MAX_DISH_NOTE, `口味备注最多 ${MAX_DISH_NOTE} 字`)
    .nullish()
    .transform((v) => v || undefined)
    .optional(),
  hold: KitchenFlagFields.hold,
  urgent: KitchenFlagFields.urgent,
  takeaway: KitchenFlagFields.takeaway,
};

/** 点单页一单里的临时项目：必须选档口、单价有上限；没有的当没带 */
export const CustomDishesField = z
  .array(
    z.object({
      name: z.string().trim().min(1, '请填写临时项目的名称').max(MAX_CUSTOM_DISH_NAME, `临时项目名称最多 ${MAX_CUSTOM_DISH_NAME} 字`),
      /** 单价（分） */
      amount: positiveCents('单价').max(MAX_CUSTOM_DISH_PRICE, `临时项目单价最多 ${formatYuan(MAX_CUSTOM_DISH_PRICE)}，更贵的请到收银台「下单」里手动输入`),
      stationId: z.number('请选临时项目的出品档口').int('出品档口不正确').positive('出品档口不正确'),
      ...CustomLineExtras,
    }),
  )
  .max(MAX_CUSTOM_DISHES, `一单最多 ${MAX_CUSTOM_DISHES} 样临时项目`)
  .nullish()
  .transform((v) => (v && v.length ? v : undefined))
  .optional();
export type CustomDishInput = NonNullable<z.output<typeof CustomDishesField>>[number];

export interface CustomStation {
  id: number;
  name: string;
  /** 属于哪一处（后台档口上设的，没设的照名字） */
  outlet: DiningOutlet;
}

/** 临时项目选的档口：餐饮功能开着、档口存在而且在用；不行的整笔拒绝 */
export async function loadCustomStations(db: Db, stationIds: readonly number[]): Promise<Map<number, CustomStation>> {
  const ids = [...new Set(stationIds)];
  if (ids.length === 0) return new Map();
  // 直接读设置：不引 dining.ts，它引着点单核对（dining-order-v8115.ts），会绕成一圈
  const rules = { ...DEFAULT_DINING_RULES, ...(await settingRow<Partial<DiningRules>>(db, 'dining_rules'))?.value };
  if (!rules.enabled) throw unprocessable('DINING_DISABLED', '餐饮功能已关闭，临时项目不能选出品档口；请刷新页面');
  const rows = await db<{ id: number; name: string; active: boolean; outlet: string | null }[]>`SELECT id, name, active, outlet FROM kitchen_stations WHERE id IN ${db(ids)}`;
  if (rows.length !== ids.length) throw notFound('出品档口不存在，请刷新后重新选');
  const off = rows.find((r) => !r.active);
  if (off) throw unprocessable('STATION_INACTIVE', `档口「${off.name}」已停用，临时项目请换一个档口`);
  return new Map(rows.map((r) => [r.id, { id: r.id, name: r.name, outlet: stationOutletOf(r) }]));
}

export function assertCanCustomAmount(actor: Actor) {
  if (!can(actor, 'consume.customAmount')) throw forbidden('当前岗位不能手动输入金额，请从项目中选择');
}

/** 出品单上标的等叫、加急、打包 */
export const customFlagsOf = (l: { hold?: boolean | undefined; urgent?: boolean | undefined; takeaway?: boolean | undefined }): KitchenFlags => ({
  hold: !!l.hold,
  urgent: !!l.urgent,
  takeaway: !!l.takeaway,
});

/** 审计里逐行写临时项目的金额（8.1.37）：几份、进哪个档口 */
export const customAudit = (lines: readonly { name: string; amount: number; quantity?: number | undefined; stationId?: number | undefined }[], stations: ReadonlyMap<number, CustomStation>) =>
  lines.map((l) => ({
    name: l.name,
    amount: l.amount,
    ...((l.quantity ?? 1) > 1 ? { quantity: l.quantity } : {}),
    ...(l.stationId ? { station: stations.get(l.stationId)!.name } : {}),
  }));
