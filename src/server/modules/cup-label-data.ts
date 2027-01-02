// 杯贴的内容（CM-21，8.2.30）：一单的饮品一杯一张——品名、做法与备注、第几杯、取餐号（8.2.19 水吧的取餐号，有的话）、手牌或桌号、下单时刻。
// 只读，退了的不打。三处用同一份：浏览器的杯贴页与水吧 F7（cupLabels）、打到标签机（print.ts）、下单自动出杯贴（cup-label-print.ts）。
// 水吧下单自动出杯贴（店主 2026-12-12，docs/HARDWARE.md 第 11.4 节；2027-01-01 扩展按档口分机）：
// · 登记时按档口拆分（waterDrinkRows 返回 kitchenItemId 与 stationId）；
// · 打印单张档口杯贴时（cupLabelsOf），只输出该档口登记的几行饮品，但杯号（seq / total）按整单所有未退水吧/果吧饮品总杯数连续编号，方便送房核对总杯数。
// 打包的饮品在做法前面写「打包」（FRONTLINE_BAR 需求第 2 条）。
// 不引 dining.ts（它引着 kitchen-print、cup-label-print，会绕成一圈）：出品口照 dining.ts 的 resolveItemOutlet 直接用 diningSlotOf 算。

import { diningSlotOf, type CupLabels, type DiningOutlet, type DiningOutletDef } from '@shared/dining';
import type { Db } from '../db';
import { notFound } from '../lib/errors';
import { currentStoreId } from '../lib/store-context';
import { publishedPrints } from './print-design';
import { drinkUrls } from './drink-cards';
import { loadDiningOutlets } from './dining-v8139';

interface CupRow {
  kitchenItemId: number;
  stationId: number;
  billLineId: number;
  addonOf: number | null;
  itemId: number | null;
  name: string;
  note: string;
  quantity: number;
  takeaway: boolean;
  tagCode: string | null;
  tableName: string | null;
  deliverRoom: string;
  createdAt: Date;
  outlet: DiningOutlet | null;
}

/** 出品单的点单分类：与点单页、取餐号、厨房屏同一个算法（dining.ts 的 resolveItemOutlet）；手工的临时项目（没有菜品）为空 */
const outletOf = (
  r: { itemId: number | null; itemOutlet: string | null; itemGroup: string | null; itemCategory: string | null; itemStation: string | null },
  outlets: readonly DiningOutletDef[],
): DiningOutlet | null => (r.itemId === null ? null : diningSlotOf({ outlet: r.itemOutlet, group: r.itemGroup, category: r.itemCategory, stationName: r.itemStation }, outlets).outlet);

/** 一单还没退的出品单（当前门店），带出品口与档口；带 ids 的只看这几行 */
async function cupRows(db: Db, orderNo: string, ids?: readonly number[]): Promise<CupRow[]> {
  if (ids && ids.length === 0) return [];
  const raw = await db<(Omit<CupRow, 'outlet'> & { itemOutlet: string | null; itemGroup: string | null; itemCategory: string | null; itemStation: string | null })[]>`
    SELECT k.id AS kitchen_item_id, k.station_id, bl.id AS bill_line_id, bl.addon_of, k.item_id, bl.name, k.note, k.quantity, k.takeaway, h.code AS tag_code, dt.name AS table_name, k.deliver_room, k.created_at,
           si.dining_outlet AS item_outlet, si.dining_group AS item_group, si.category AS item_category, iss.name AS item_station
    FROM kitchen_items k JOIN bill_lines bl ON bl.id = k.bill_line_id
    LEFT JOIN service_items si ON si.id = k.item_id LEFT JOIN kitchen_stations iss ON iss.id = si.station_id
    LEFT JOIN visits v ON v.id = k.visit_id LEFT JOIN hand_tags h ON h.id = v.tag_id
    LEFT JOIN table_sessions ts ON ts.id = k.table_session_id LEFT JOIN dining_tables dt ON dt.id = ts.table_id
    WHERE k.order_no = ${orderNo} AND k.store_id = ${currentStoreId()} AND k.status <> 'cancelled'
      ${ids ? db`AND k.id IN ${db([...ids])}` : db``}
    ORDER BY k.id`;
  if (raw.length === 0) return [];
  // 水吧的饮品：与厨房屏、点单页、取餐号同一个算法（没设点单分类的按「调酒」分类、「水吧」档口等推断；Codex 审查 e383bf9）
  const outlets = await loadDiningOutlets(db);
  return raw.map(({ itemOutlet, itemGroup, itemCategory, itemStation, ...r }) => ({
    ...r,
    kitchenItemId: Number(r.kitchenItemId),
    stationId: Number(r.stationId),
    billLineId: Number(r.billLineId),
    addonOf: r.addonOf === null ? null : Number(r.addonOf),
    outlet: outletOf({ itemId: r.itemId, itemOutlet, itemGroup, itemCategory, itemStation }, outlets),
  }));
}

/**
 * 排成杯贴：一杯一张，加料写进它那杯饮品的做法里。
 * - orderDrinks：整单参与杯号连编的全部未退水吧/果吧饮品（决定 total 与每杯全局序号 seq）；
 * - include：可选筛选集合（按档口拆票时仅输出本档口的几行，同时保留整单连编的 seq 与 total）。
 */
async function labelsOf(db: Db, orderNo: string, orderDrinks: CupRow[], include?: ReadonlySet<number>): Promise<CupLabels> {
  const mine = include ? orderDrinks.filter((r) => include.has(r.kitchenItemId)) : orderDrinks;
  // 加料（bill_lines.addon_of，Codex 审查 e7132c4）：加料也进水吧的出品单，但不是一杯——不单独出杯贴，写进它那杯饮品的杯贴；
  // 杯数只按饮品本身算。前台挂账（frontdesk/bills.ts）与桌台点单（tables.ts）都把加料记成挂在主菜那一行上的明细
  const addons = await db<{ addonOf: number; name: string; quantity: number }[]>`
    SELECT addon_of, name, quantity FROM bill_lines WHERE addon_of IN ${db(mine.map((r) => r.billLineId))} AND status = 'active' ORDER BY id`;
  const addonText = (r: CupRow) => {
    const rowAddons = addons.filter((a) => Number(a.addonOf) === r.billLineId);
    if (!rowAddons.length) return '';
    // 加料的份数是整行的（几杯一共加了几份）：能按杯平分的写每杯几份
    return `加${rowAddons.map((a) => (a.quantity % r.quantity === 0 ? (a.quantity / r.quantity > 1 ? `${a.name}×${a.quantity / r.quantity}` : a.name) : `${a.name}（共 ${a.quantity} 份）`)).join('、')}`;
  };
  const [p] = await db<{ pickupNo: number }[]>`SELECT pickup_no FROM pickup_tickets WHERE order_no = ${orderNo} AND store_id = ${currentStoreId()}`;
  const total = orderDrinks.reduce((n, r) => n + r.quantity, 0);
  const labels: CupLabels['labels'] = [];
  const links = await drinkUrls(
    db,
    mine.flatMap((drink) => (drink.itemId !== null && drink.outlet === 'water' ? [Number(drink.itemId)] : [])),
  );
  let seq = 0;
  for (const r of orderDrinks) {
    const keep = !include || include.has(r.kitchenItemId);
    if (!keep) {
      seq += r.quantity;
      continue;
    }
    const drinkUrl = r.itemId !== null ? links.get(Number(r.itemId)) : undefined;
    const note = [r.takeaway ? '打包' : '', r.note, addonText(r)].filter(Boolean).join('，');
    for (let i = 0; i < r.quantity; i += 1) {
      seq += 1;
      labels.push({ name: r.name, note, ...(drinkUrl ? { drinkUrl } : {}), seq });
    }
  }
  const first = mine[0]!;
  const prints = await publishedPrints(db, ['compact', 'portrait']);
  return {
    orderNo,
    ...(Object.keys(prints).length ? { prints } : {}),
    pickupNo: p ? Number(p.pickupNo) : null,
    where: first.tableName ? `桌 ${first.tableName}` : first.tagCode ? `手牌 ${first.tagCode}` : '',
    ...(first.deliverRoom ? { deliverRoom: first.deliverRoom } : {}),
    createdAt: new Date(first.createdAt).toISOString(),
    total,
    labels,
  };
}

const isBarLabelOutlet = (o: DiningOutlet | null): boolean => o === 'water' || o === 'fruit';

/** 浏览器的杯贴页、吧台 F7、打到标签机：一单里有水吧或果吧的商品就只打水吧、果吧的（同一单可能还点了餐厅菜）；都没设点单分类的照全部打 */
export async function cupLabels(db: Db, orderNo: string): Promise<CupLabels> {
  const rows = (await cupRows(db, orderNo)).filter((r) => r.addonOf === null);
  if (!rows.length) throw notFound('这一单没有能打杯贴的饮品');
  const drinks = rows.some((r) => isBarLabelOutlet(r.outlet)) ? rows.filter((r) => isBarLabelOutlet(r.outlet)) : rows;
  return labelsOf(db, orderNo, drinks);
}

/** 下单自动出杯贴登记时：这一单里水吧、果吧的商品及其出品档口（按出品单 id 升序，加料不算）；没有的返回空 */
export async function waterDrinkRows(db: Db, orderNo: string): Promise<{ kitchenItemId: number; stationId: number }[]> {
  return (await cupRows(db, orderNo)).filter((r) => r.addonOf === null && isBarLabelOutlet(r.outlet)).map((r) => ({ kitchenItemId: r.kitchenItemId, stationId: r.stationId }));
}

/**
 * 下单自动出杯贴打的时候：只打登记的那几行里还没退的；都退了返回 null（不打）。
 * 当同一单按档口拆成多张杯贴任务时，按整单全部未退水吧/果吧商品计算总杯数与连编序号（例如 1/2、2/2）。
 */
export async function cupLabelsOf(db: Db, orderNo: string, ids: readonly number[]): Promise<CupLabels | null> {
  if (ids.length === 0) return null;
  const idSet = new Set(ids.map(Number));
  const allRows = (await cupRows(db, orderNo)).filter((r) => r.addonOf === null);
  const orderDrinks = allRows.filter((r) => isBarLabelOutlet(r.outlet) || idSet.has(r.kitchenItemId));
  if (!orderDrinks.some((r) => idSet.has(r.kitchenItemId))) return null;
  return labelsOf(db, orderNo, orderDrinks, idSet);
}
