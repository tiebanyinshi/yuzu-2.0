// 餐厅第 1 批（店主 2026-12-06，docs/DINING_BUFFET_ROOM.md 第 4 节）：厨房打印与防漏单。
//
// · 先登记、后派发：下单的同一个事务里给有出单打印机的档口各插一行厨房单（kitchen_tickets，registerKitchenTickets）——单子下成功就一定有这一行，
//   之后重启、打印机离线、断网都只会晚打。下单的事务不碰打印机的锁。派发任务（dispatchKitchenTickets）跟在每 2 秒的设备心跳后面，
//   把还没交出去的厨房单排好内容、交给那台打印机的按台队列（与结账单同一套：离线、故障进「等打印机恢复」，恢复后按顺序补打）。
// · 厨房单不过期（ZB7）：等打印机恢复多久都不放弃（devices.ts 的 resumeWaitingJobs 不让它过期），只有人点「不用打了」才不打。
// · 缺纸回补（ZB6）：打印机收下了不等于打出来了——某台打印机变成缺纸时，它前 2 分钟内打完的厨房单再排一次，换好纸一起补打，单头写「可能重复」。
// · 发了一半、重启时还在发的（DEVICE_INTERRUPTED）自动重打一次（单头写「上一次可能没打完」）；还不行进横幅等人处理。
// · 横幅（kitchenPrintAlerts，跟着厨房看板 5 秒取一次）：没打出来的厨房单与档口打印机的问题；每张只有「补打」「不用打了」两个键（ZB9）。
// · 档口是全公司一套的分类，打印机按店分：出单打印机配在「门店 + 档口」上（kitchen_station_printers），两家店各配各的（Codex #275 第 1 轮）。
// · 第 2 批（docs/DINING_BUFFET_ROOM.md 第 5 节）：总档口出总单、分档口一道菜一张；传菜方案「传菜口」「区域」各多出一张（kitchen_pass_*、kitchen_area_printers）；
//   退菜、加急、起菜给打过这道菜的每张原单补一张小单（registerKitchenChanges，ZB17）。每种单都走上面同一套：登记、派发、等恢复、缺纸回补、横幅。
// 锁的顺序（docs/LOCKING.md 第 1、5 节）：厨房单一行（FOR UPDATE）→ 打印机（FOR SHARE，几台按 id 升序）→ 原来的打印任务（FOR UPDATE，
// 与发送线程「打印机 FOR SHARE → 任务」同序，按锁住以后的状态决定取消还是拒绝）→ 插入打印任务与打印记录。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DEVICE_ERROR_LABELS, isWebUsbPrinter, NETWORK_CONNECTIONS, PRINT_PAYLOAD_MAX_BYTES, type DeviceErrorCode, type DeviceStatus } from '@shared/devices';
import { isDiningOutlet, stationOutletByName, type BarMasterConfig, type DiningOutlet } from '@shared/dining';
import { mergeCopyTasks } from '@shared/dish-print-stations';
import { INSTANCE_LABELS } from '@shared/instance';
import {
  BAR_MASTER_AREA,
  BAR_MASTER_STATION_NAME,
  KITCHEN_AREA_OTHER,
  KITCHEN_AREA_OTHER_LABEL,
  KITCHEN_TICKET_SCAN_MS,
  KITCHEN_TICKET_STATE_LABELS,
  KITCHEN_TICKET_STUCK_MS,
  KITCHEN_TICKET_UNSENT_MS,
  kitchenTicketHeading,
  kitchenTicketRef,
  kitchenTicketTitle,
  PAPER_OUT_LOOKBACK_MS,
  type KitchenChangeKind,
  type KitchenPassMode,
  type KitchenPrintAlerts,
  type KitchenPrintReason,
  type KitchenPrinterIssue,
  type KitchenTicketAlert,
  type KitchenTicketKind,
  type KitchenTicketRoute,
  type KitchenTicketState,
} from '@shared/kitchen-print';
import { guardAny } from '../auth/guard';
import type { Db, Sql, Tx } from '../db';
import type { PrintType } from '@shared/print-design';
import { publishedPrints } from './print-design';
import { buildKitchenTicket, kitchenWhere, type KitchenTicketDoc, type KitchenTicketLine } from '../devices/kitchen-slip';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { lockOpKey } from '../lib/fences';
import { auditOp } from '../lib/op-audit';
import { currentStoreId, DEFAULT_STORE_ID } from '../lib/store-context';
import { idParam, parse } from '../lib/validate';
import { enqueueJob } from './devices';
import { registerKitchenWebUsbRoutes } from './kitchen-webusb';
import {
  assertSlipPrinter,
  dispatchSlips,
  insertSlipPrint,
  KITCHEN_SLIP,
  latestSlipPrint,
  settleLatestJob,
  shareSlipPrinters,
  slipPrinterOptions,
  slipPrinterProblem,
  type DispatchOptions,
  type PrintLog,
  type SlipJob,
  type SlipPrinter,
} from './kitchen-ticket-jobs';
import { loadSettings } from './settings';

// ───────────────────────── 下单时登记 ─────────────────────────

/** 这一单在这家店要登记的一张厨房单 */
interface TicketPlan {
  kind: Exclude<KitchenTicketKind, 'change'>;
  route: KitchenTicketRoute;
  stationId: number | null;
  stationIds: number[] | null;
  itemId: number | null;
  kitchenItemId: number | null;
  area: string | null;
}

/**
 * 下单的事务里（出品单写完以后）：这一单要出哪几张厨房单，配了打印机的各登记一张（第 1 批：独立档口一单一张；第 2 批：
 * 总档口出总单——它和它管着的分档口的菜；分档口一道菜一张，同一单同一道菜 1 张写份数（ZB12）；传菜方案「传菜口」再给总档口的传菜口打印机一张总单，
 * 「区域」给这桌所在区域的打印机一张整单（ZB15，没桌号、没分区或区域没配的打到「其他」，ZB16））。
 * 打印方式是「本机打印」的不登记（ZB11）。只读档口、设置、出品单，不锁打印机；档口的上下级、传菜方案按下单这一刻的算，之后改了只影响新下的单。
 */
export async function registerKitchenTickets(tx: Tx, a: { orderNo: string; date: string; at: Date; actorId: number; delivery?: boolean }) {
  // 这一单的菜（套餐在别的档口单独出的子项也算那个档口的一道菜）；临时项目没有菜品，按出品单算一道
  const dishes = await tx<{ kitchenItemId: number; itemId: number | null; stationId: number }[]>`
    SELECT k.id AS kitchen_item_id, k.item_id, k.station_id FROM kitchen_items k WHERE k.order_no = ${a.orderNo} AND k.store_id = yuzu_store()
    UNION ALL
    SELECT k.id, p.item_id, p.station_id FROM kitchen_item_parts p JOIN kitchen_items k ON k.id = p.kitchen_item_id
    WHERE k.order_no = ${a.orderNo} AND k.store_id = yuzu_store() AND p.split
    ORDER BY 1`;
  if (dishes.length === 0) return;
  // 同时出单档口（店主 2026-12-14，第 5.4 节）：只进档口出单打印机的厨房单、总单、分单，不进传菜单、区域单
  const copies = await tx<{ itemId: number; stationId: number }[]>`
    SELECT k.item_id, c.station_id FROM kitchen_item_copies c JOIN kitchen_items k ON k.id = c.kitchen_item_id
    WHERE k.order_no = ${a.orderNo} AND k.store_id = yuzu_store() ORDER BY c.id`;
  // 这家店（与厨房单 store_id 的默认值同一个 yuzu_store()）配的打印机：档口的出单打印机、传菜方案与传菜口、区域打印机、水吧果吧送房/平板总单机
  const [stationPrinters0, [pass], passPrinters0, [head], [barMaster0], settings] = await Promise.all([
    tx<{ stationId: number; deviceId: number; webusb: boolean }[]>`
      SELECT sp.station_id, sp.device_id,
             (d.kind = 'printer' AND d.connection = 'none' AND coalesce((d.options->>'webusb')::boolean, false)) AS webusb
      FROM kitchen_station_printers sp JOIN devices d ON d.id = sp.device_id
      WHERE sp.store_id = yuzu_store()`,
    tx<{ mode: KitchenPassMode }[]>`SELECT mode FROM kitchen_pass_settings WHERE store_id = yuzu_store()`,
    tx<{ stationId: number; webusb: boolean }[]>`
      SELECT pp.station_id,
             (d.kind = 'printer' AND d.connection = 'none' AND coalesce((d.options->>'webusb')::boolean, false)) AS webusb
      FROM kitchen_pass_printers pp JOIN devices d ON d.id = pp.device_id
      WHERE pp.store_id = yuzu_store()`,
    tx<{ area: string; isDelivery: boolean }[]>`
      SELECT coalesce(dt.area, '') AS area,
             (k.table_session_id IS NOT NULL OR btrim(k.deliver_room) <> '' OR btrim(k.deliver_to) <> '') AS is_delivery
      FROM kitchen_items k
      LEFT JOIN table_sessions ts ON ts.id = k.table_session_id LEFT JOIN dining_tables dt ON dt.id = ts.table_id
      WHERE k.order_no = ${a.orderNo} AND k.store_id = yuzu_store() ORDER BY k.id LIMIT 1`,
    tx<{ deviceId: number | null; webusb: boolean }[]>`
      SELECT d.id AS device_id,
             (d.kind = 'printer' AND d.connection = 'none' AND coalesce((d.options->>'webusb')::boolean, false)) AS webusb
      FROM settings st JOIN devices d ON d.id = (st.value->>'deviceId')::bigint
      WHERE st.key = 'bar_master_printer:' || yuzu_store()`,
    loadSettings(tx),
  ]);
  const localPrint = settings.printMode === 'local';
  const stationPrinters = localPrint ? stationPrinters0.filter((r) => r.webusb) : stationPrinters0;
  const passPrinters = localPrint ? passPrinters0.filter((r) => r.webusb) : passPrinters0;
  const barMaster = localPrint && !barMaster0?.webusb ? undefined : barMaster0;
  const mode = pass?.mode ?? 'none';
  const area = head?.area ?? KITCHEN_AREA_OTHER;
  const [areaPrinter0] =
    mode === 'area'
      ? await tx<{ area: string; webusb: boolean }[]>`
          SELECT ap.area, (d.kind = 'printer' AND d.connection = 'none' AND coalesce((d.options->>'webusb')::boolean, false)) AS webusb
          FROM kitchen_area_printers ap JOIN devices d ON d.id = ap.device_id
          WHERE ap.store_id = yuzu_store() AND ap.area IN ${tx([area, KITCHEN_AREA_OTHER])} LIMIT 1`
      : [];
  const areaPrinter = localPrint && !areaPrinter0?.webusb ? undefined : areaPrinter0;
  const stationPrinterOf = new Map(stationPrinters.map((r) => [Number(r.stationId), Number(r.deviceId)]));
  const printing = new Set(stationPrinterOf.keys());
  const passing = new Set(mode === 'pass' ? passPrinters.map((r) => Number(r.stationId)) : []);
  const barMasterDeviceId = barMaster?.deviceId == null ? null : Number(barMaster.deviceId);
  if (printing.size === 0 && passing.size === 0 && !areaPrinter && barMasterDeviceId === null) return;
  // 档口的上下级（全公司几十行）；总档口停用了，它下面的分档口照独立档口出
  const parentOf = new Map<number, number | null>();
  const outletOf = new Map<number, DiningOutlet>();
  for (const s of await tx<{ id: number; name: string; outlet: string | null; parentId: number | null }[]>`
    SELECT s.id, s.name, s.outlet, CASE WHEN p.active THEN s.parent_id END AS parent_id FROM kitchen_stations s LEFT JOIN kitchen_stations p ON p.id = s.parent_id`) {
    const sid = Number(s.id);
    parentOf.set(sid, s.parentId === null ? null : Number(s.parentId));
    outletOf.set(sid, isDiningOutlet(s.outlet) ? s.outlet : stationOutletByName(s.name));
  }
  const hasChildren = new Set([...parentOf.values()].filter((p): p is number => p !== null));
  const topOf = (s: number) => parentOf.get(s) ?? s;
  const plans: TicketPlan[] = [];
  const base = { stationIds: null, itemId: null, kitchenItemId: null, area: null };
  // 总档口（没有上级的）：这一单落到它和它管着的分档口的，出一张总单（独立档口出第 1 批那样的一单一张）。
  // 同时出单档口只算进档口出单打印机的那张（copyTops），传菜口照旧只看主档口的菜（tops）
  const tops = new Map<number, Set<number>>();
  const copyTops = new Map<number, Set<number>>();
  const addTo = (map: Map<number, Set<number>>, s: number) => map.set(topOf(s), (map.get(topOf(s)) ?? new Set([topOf(s)])).add(s));
  for (const d of dishes) addTo(tops, Number(d.stationId));
  for (const c of copies) addTo(copyTops, Number(c.stationId));
  const sortedIds = (set: Iterable<number>) => [...set].sort((x, y) => x - y);
  for (const top of sortedIds(new Set([...tops.keys(), ...copyTops.keys()]))) {
    const members = tops.get(top);
    const master = hasChildren.has(top);
    const printed = new Set([...(members ?? []), ...(copyTops.get(top) ?? [])]);
    const scope = master ? { kind: 'master' as const, stationIds: sortedIds(printed) } : { kind: 'station' as const, stationIds: null };
    if (printing.has(top)) plans.push({ ...base, ...scope, route: 'station', stationId: top });
    // 传菜口：一样的总单（只有主档口的菜）
    if (members && passing.has(top)) plans.push({ ...base, kind: 'master', stationIds: sortedIds(members), route: 'pass', stationId: top });
  }
  // 分档口（有上级的）：一道菜一张
  const seen = new Set<string>();
  for (const d of dishes) {
    const s = Number(d.stationId);
    if (parentOf.get(s) == null || !printing.has(s)) continue;
    const key = d.itemId === null ? `k${d.kitchenItemId}` : `i${d.itemId}`;
    if (seen.has(`${s}:${key}`)) continue;
    seen.add(`${s}:${key}`);
    plans.push({
      ...base,
      kind: 'dish',
      route: 'station',
      stationId: s,
      itemId: d.itemId === null ? null : Number(d.itemId),
      kitchenItemId: d.itemId === null ? Number(d.kitchenItemId) : null,
    });
  }
  // 同时出单档口是分档口的：这道菜在那里也一张分单（同一单同一道菜一张，与上面同一个去重）
  for (const c of copies) {
    const s = Number(c.stationId);
    if (parentOf.get(s) == null || !printing.has(s)) continue;
    const key = `i${c.itemId}`;
    if (seen.has(`${s}:${key}`)) continue;
    seen.add(`${s}:${key}`);
    plans.push({ ...base, kind: 'dish', route: 'station', stationId: s, itemId: Number(c.itemId) });
  }
  // 区域：一单全部的菜合成一张（区域记桌台当时的，打的时候区域没配就打到「其他」）
  if (areaPrinter) plans.push({ ...base, kind: 'order', route: 'area', stationId: null, area });
  // 水吧果吧送房/平板总单（店主 2026-12-30 A1）：只在包房、平板或桌台下单且含水吧/果吧商品时，把这一单的水吧与果吧合成一张总单打到配好的总单机
  // （吧台现场手牌自取单不出总单；若整单只有一个独立水吧档口且该档口已配在同一台总单机上，不重复吐第二张完全一样的单）
  const isDelivery = Boolean(a.delivery || head?.isDelivery);
  if (barMasterDeviceId !== null && isDelivery) {
    const barStations = sortedIds(
      new Set(
        dishes
          .map((d) => Number(d.stationId))
          .filter((id) => {
            const o = outletOf.get(id);
            return o === 'water' || o === 'fruit';
          }),
      ),
    );
    if (barStations.length > 0) {
      const single = barStations.length === 1 ? barStations[0]! : null;
      const singleAlreadyOnMaster = single !== null && !hasChildren.has(single) && stationPrinterOf.get(single) === barMasterDeviceId;
      if (!singleAlreadyOnMaster && !plans.some((p) => p.kind === 'master' && p.route === 'area' && p.area === BAR_MASTER_AREA)) {
        plans.push({ ...base, kind: 'master', route: 'area', stationId: null, stationIds: barStations, area: BAR_MASTER_AREA });
      }
    }
  }
  for (const p of plans) {
    await tx`
      INSERT INTO kitchen_tickets (order_no, station_id, business_date, created_by, created_at, kind, route, station_ids, item_id, kitchen_item_id, area)
      VALUES (${a.orderNo}, ${p.stationId}, ${a.date}, ${a.actorId}, ${a.at}, ${p.kind}, ${p.route},
              ${p.stationIds === null ? null : tx`${p.stationIds}::bigint[]`}, ${p.itemId}, ${p.kitchenItemId}, ${p.area})`;
  }
}

/**
 * 退菜、加急、起菜以后（ZB17）：这几道菜打到过的每张原单（做它的档口、总档口、传菜口、区域）各补一张小单，内容是这一刻的快照。
 * 打到原单实际交出去过的那几台（Codex #288 第 1 轮）：按原单的打印任务记下打印机（device_id），不按现在的配置找——原单打出去以后后台改了打印机、
 * 或者原单补打到了别台，小单照样到原来出纸的那台；一张原单交给过几台就补几张，同一单在同一台上内容一样的只出一张（一次传进几单的，各单各出）。
 * 原单还没交给打印机的不补（原单打出来就是最新的）。在调用方的事务里、出品单已锁住以后：原单按 id 升序 FOR SHARE——派发、补打正锁着它的等它们交完，
 * 这样「派发按旧内容排好了单」与「这里看到原单还没交出去」不会同时发生。
 */
export async function registerKitchenChanges(
  tx: Tx,
  a: {
    kitchenItemIds: number[];
    kind: KitchenChangeKind;
    note?: string | null;
    at: Date;
    actorId: number;
    /**
     * 包房套餐单道起菜（2026-12-12，RS4）：只补这几张子项单（套餐那一行不补）；kitchenItemIds 是它们的套餐。
     * 不带时整道起菜：单独还在等叫的子项单不写（它们起菜时再补）
     */
    partIds?: number[];
  },
): Promise<number> {
  const ids = [...new Set(a.kitchenItemIds)].sort((x, y) => x - y);
  if (ids.length === 0) return 0;
  const items = await tx<{ id: number; orderNo: string; itemId: number | null; stationId: number; name: string; quantity: number; note: string; storeId: number }[]>`
    SELECT k.id, k.order_no, k.item_id, k.station_id, bl.name, k.quantity, k.note, k.store_id
    FROM kitchen_items k JOIN bill_lines bl ON bl.id = k.bill_line_id WHERE k.id IN ${tx(ids)} ORDER BY k.id`;
  if (items.length === 0) return 0;
  const parts = await tx<{ kitchenItemId: number; itemId: number; stationId: number; name: string; quantity: number }[]>`
    SELECT kitchen_item_id, item_id, station_id, name, quantity FROM kitchen_item_parts
    WHERE kitchen_item_id IN ${tx(ids)} AND split ${a.partIds ? tx`AND id IN ${tx(a.partIds.length ? a.partIds : [0])}` : tx``}
      ${a.kind === 'fire' && !a.partIds ? tx`AND NOT hold` : tx``} ORDER BY id`;
  // 同时出单档口（第 5.4 节）：整道菜的小单也补到那几个档口出过的单上（只补子项单的不算）
  const copies = a.partIds
    ? []
    : await tx<{ kitchenItemId: number; stationId: number; task: string; mainName: string }[]>`
        SELECT c.kitchen_item_id, c.station_id, c.task, s.name AS main_name
        FROM kitchen_item_copies c JOIN kitchen_items k ON k.id = c.kitchen_item_id JOIN kitchen_stations s ON s.id = k.station_id
        WHERE c.kitchen_item_id IN ${tx(ids)} ORDER BY c.id`;
  const orders = [...new Set(items.map((k) => k.orderNo))].sort();
  const refs = await tx<(Pick<TicketRow, 'id' | 'orderNo' | 'storeId' | 'kind' | 'route' | 'stationId' | 'stationIds' | 'itemId' | 'kitchenItemId' | 'area'> & { businessDate: string })[]>`
    SELECT t.id, t.order_no, t.store_id, t.kind, t.route, t.station_id, t.station_ids, t.item_id, t.kitchen_item_id, t.area, t.business_date::text AS business_date
    FROM kitchen_tickets t
    WHERE t.order_no IN ${tx(orders)} AND t.kind <> 'change' AND t.dismissed_at IS NULL
    ORDER BY t.id FOR SHARE`;
  if (refs.length === 0) return 0;
  // 原单交出去过的打印机：没取消的打印任务（排着、等恢复的打出来也是当时的内容；人点补打改打到的别台也算）
  const sentTo = new Map<number, number[]>();
  for (const p of await tx<{ ticketId: number; deviceId: number }[]>`
    SELECT DISTINCT p.ticket_id, j.device_id FROM kitchen_ticket_prints p JOIN device_jobs j ON j.id = p.job_id
    WHERE p.ticket_id IN ${tx(refs.map((r) => r.id))} AND j.status <> 'canceled' ORDER BY p.ticket_id, j.device_id`) {
    sentTo.set(Number(p.ticketId), [...(sentTo.get(Number(p.ticketId)) ?? []), Number(p.deviceId)]);
  }
  const seen = new Set<string>();
  let made = 0;
  for (const r of refs) {
    // 原单已经交给打印机了（打出来的是当时的内容），才需要补一张
    const devices = sentTo.get(Number(r.id)) ?? [];
    if (devices.length === 0) continue;
    const scope = r.stationIds?.map(Number) ?? [];
    const lines: KitchenChangeLine[] = [];
    for (const k of items.filter((x) => x.orderNo === r.orderNo && Number(x.storeId) === Number(r.storeId))) {
      const s = Number(k.stationId);
      const direct =
        r.kind === 'order' ||
        (r.kind === 'master' && scope.includes(s)) ||
        (r.kind === 'station' && s === Number(r.stationId)) ||
        (r.kind === 'dish' && s === Number(r.stationId) && (r.itemId !== null ? Number(k.itemId) === Number(r.itemId) : Number(k.id) === Number(r.kitchenItemId)));
      if (direct && !a.partIds) lines.push({ name: k.name, quantity: k.quantity, note: k.note });
      // 同时出单档口的那一行：只在档口出单打印机的单上（总单里主档口也在这张单管的档口里的不重复；
      // 这张总单管着其中几个的，也只列一行，这边做什么合在一起，TS4）
      if (r.route === 'station') {
        const hits = copies.filter((c) => {
          if (Number(c.kitchenItemId) !== Number(k.id)) return false;
          const cs = Number(c.stationId);
          return (
            (r.kind === 'master' && scope.includes(cs) && !scope.includes(s)) ||
            (r.kind === 'station' && cs === Number(r.stationId)) ||
            (r.kind === 'dish' && cs === Number(r.stationId) && r.itemId !== null && Number(k.itemId) === Number(r.itemId))
          );
        });
        if (hits.length) lines.push({ name: k.name, quantity: k.quantity, note: k.note, copy: { task: mergeCopyTasks(hits.map((c) => c.task)), main: hits[0]!.mainName } });
      }
      // 套餐在别的档口单独出的子项：那个档口的单子上是单独一行（只补子项单的，整单那张上也写这几道）
      if (r.kind === 'order' && !a.partIds) continue;
      for (const p of parts.filter((x) => Number(x.kitchenItemId) === Number(k.id))) {
        const ps = Number(p.stationId);
        const hit =
          r.kind === 'order' ||
          (r.kind === 'master' && scope.includes(ps)) ||
          (r.kind === 'station' && ps === Number(r.stationId)) ||
          (r.kind === 'dish' && ps === Number(r.stationId) && Number(p.itemId) === Number(r.itemId));
        if (hit) lines.push({ name: p.name, quantity: p.quantity, note: k.note, comboOf: k.name });
      }
    }
    if (lines.length === 0) continue;
    for (const deviceId of devices) {
      // 同一单在同一台打印机上内容一样的只出一张（总单和区域单配了同一台之类）；内容不一样的各出一张，宁多不漏。
      // 键里带门店和单号：整桌起菜、批量加急一次传进几单，两单点了一样的菜也各出各的（Codex #288 第 3 轮）
      const key = `${r.storeId}:${r.orderNo}:${deviceId}:${JSON.stringify(lines)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      await tx`
        INSERT INTO kitchen_tickets (store_id, order_no, station_id, business_date, created_by, created_at, kind, route, area, ref_ticket_id, change_kind, change_lines, change_note, device_id)
        VALUES (${r.storeId}, ${r.orderNo}, ${r.stationId}, ${r.businessDate}, ${a.actorId}, ${a.at}, 'change', ${r.route}, ${r.area}, ${r.id}, ${a.kind},
                ${tx.json(lines as never)}, ${a.note ? a.note.slice(0, 200) : null}, ${deviceId})`;
      made += 1;
    }
  }
  return made;
}

// ───────────────────────── 排单子的内容 ─────────────────────────

/** 小单（退菜、加急、起菜）里的一行：登记时的快照 */
interface KitchenChangeLine {
  name: string;
  quantity: number;
  note: string;
  comboOf?: string;
  /** 同时出单档口的那一行（第 5.4 节）：这边做什么、主档口 */
  copy?: { task: string; main: string };
}

interface TicketRow {
  id: number;
  storeId: number;
  orderNo: string;
  kind: KitchenTicketKind;
  route: KitchenTicketRoute;
  stationId: number | null;
  stationName: string | null;
  stationIds: number[] | null;
  itemId: number | null;
  kitchenItemId: number | null;
  area: string | null;
  changeKind: KitchenChangeKind | null;
  changeLines: KitchenChangeLine[] | null;
  changeNote: string | null;
  printerDeviceId: number | null;
  createdBy: number;
  createdAt?: Date;
  dismissedAt: Date | null;
}

const ticketStationNameSql = (db: Db) => db`CASE WHEN t.route = 'area' AND t.area = ${BAR_MASTER_AREA} THEN ${BAR_MASTER_STATION_NAME} ELSE s.name END`;

/**
 * 这张厨房单现在该打到哪台（别名 t）：小单打到登记时记下的那台（原单交出去过的）；别的按路线现查这家店配的——
 * 档口的出单打印机 / 总档口的传菜口打印机 / 区域打印机（水吧果吧专属标记走送房总单机，其余这个区域没配的用「其他」那台）。后台改了打印机，还没交出去的单打到新配的那台
 */
const printerOf = (db: Db) => db`
  coalesce(t.device_id, CASE t.route
     WHEN 'station' THEN (SELECT x.device_id FROM kitchen_station_printers x WHERE x.store_id = t.store_id AND x.station_id = t.station_id)
     WHEN 'pass' THEN (SELECT x.device_id FROM kitchen_pass_printers x WHERE x.store_id = t.store_id AND x.station_id = t.station_id)
     ELSE CASE
       WHEN t.area = ${BAR_MASTER_AREA} THEN (SELECT (st.value->>'deviceId')::bigint FROM settings st WHERE st.key = 'bar_master_printer:' || t.store_id)
       ELSE coalesce((SELECT x.device_id FROM kitchen_area_printers x WHERE x.store_id = t.store_id AND x.area = t.area),
                     (SELECT x.device_id FROM kitchen_area_printers x WHERE x.store_id = t.store_id AND x.area = ''))
     END
   END)`;

/** 厨房单与它的档口、这会儿该打到哪台（锁的时候 FOR UPDATE OF t） */
const ticketSelect = (db: Db) => db`
  SELECT t.id, t.store_id, t.order_no, t.kind, t.route, t.station_id, ${ticketStationNameSql(db)} AS station_name, t.station_ids, t.item_id, t.kitchen_item_id, t.area,
         t.change_kind, t.change_lines, t.change_note, ${printerOf(db)} AS printer_device_id, t.created_by, t.created_at, t.dismissed_at
  FROM kitchen_tickets t LEFT JOIN kitchen_stations s ON s.id = t.station_id`;

/** 横幅、打印任务上写的这一张：中厨 · 总单（第 1 批的独立档口只写档口名） */
function ticketLabel(t: Pick<TicketRow, 'kind' | 'route' | 'stationName' | 'area' | 'changeKind'>): string {
  const heading = kitchenTicketHeading(t);
  return t.kind === 'station' && t.route === 'station' ? heading : `${heading} · ${kitchenTicketTitle(t)}`;
}

/** 这张单管的出品单（别名 k）：独立档口按档口、总单按下单时算进来的档口、分单按档口 + 菜、整单全部 */
const scopeOfItems = (db: Db, t: Pick<TicketRow, 'kind' | 'stationId' | 'stationIds' | 'itemId' | 'kitchenItemId'>) =>
  t.kind === 'order'
    ? db`true`
    : t.kind === 'master'
      ? db`k.station_id IN ${db((t.stationIds ?? []).map(Number))}`
      : t.kind === 'dish'
        ? t.itemId !== null
          ? db`k.station_id = ${t.stationId} AND k.item_id = ${t.itemId}`
          : db`k.station_id = ${t.stationId} AND k.id = ${t.kitchenItemId}`
        : db`k.station_id = ${t.stationId}`;

/** 这张单管的、套餐在别的档口单独出的子项（别名 p，单独一行）：整单把套餐整份列着（含的几样全写上），子项不另列 */
const scopeOfParts = (db: Db, t: Pick<TicketRow, 'kind' | 'stationId' | 'stationIds' | 'itemId'>) =>
  t.kind === 'order'
    ? db`false`
    : t.kind === 'master'
      ? db`p.station_id IN ${db((t.stationIds ?? []).map(Number))}`
      : t.kind === 'dish'
        ? t.itemId !== null
          ? db`p.station_id = ${t.stationId} AND p.item_id = ${t.itemId}`
          : db`false`
        : db`p.station_id = ${t.stationId}`;

/**
 * 这张单管的同时出单档口那几行（别名 c，出品单 k；第 5.4 节）：只在档口出单打印机的单上——独立档口、分档口按档口（分档口再按菜），
 * 总单按下单时算进来的档口、主档口也在里面的不重复列；传菜单、区域单不列
 */
const scopeOfCopies = (db: Db, t: Pick<TicketRow, 'kind' | 'route' | 'stationId' | 'stationIds' | 'itemId'>) =>
  t.route !== 'station' || t.kind === 'order' || t.kind === 'change'
    ? db`false`
    : t.kind === 'master'
      ? db`c.station_id IN ${db((t.stationIds ?? []).map(Number))} AND k.station_id NOT IN ${db((t.stationIds ?? []).map(Number))}`
      : t.kind === 'dish'
        ? t.itemId !== null
          ? db`c.station_id = ${t.stationId} AND k.item_id = ${t.itemId}`
          : db`false`
        : db`c.station_id = ${t.stationId}`;

type DocTicket = Pick<
  TicketRow,
  'storeId' | 'orderNo' | 'kind' | 'route' | 'stationId' | 'stationName' | 'stationIds' | 'itemId' | 'kitchenItemId' | 'area' | 'changeKind' | 'changeLines' | 'changeNote' | 'createdAt'
>;

/** 一张厨房单的内容：这张单管的菜（退了的不打），加上套餐在这个档口单独出的几样；小单是登记时的快照。没有可打的返回 null */
export async function kitchenTicketDoc(db: Db, t: DocTicket, reason: KitchenPrintReason): Promise<KitchenTicketDoc | null> {
  const [head] = await db<
    {
      tagCode: string | null;
      tableName: string | null;
      deliverRoom: string;
      deliverTo: string;
      guest: string | null;
      postedBy: string;
      orderedAt: Date;
      pickupNo: number | null;
      orderNote: string;
      offlineAt: Date | null;
    }[]
  >`
    SELECT h.code AS tag_code, dt.name AS table_name, k.deliver_room, k.deliver_to,
           (SELECT pt.pickup_no FROM pickup_tickets pt WHERE pt.order_no=k.order_no AND pt.store_id=k.store_id) AS pickup_no,
           coalesce(m.name, nullif(v.guest_label, ''), tm.name, nullif(ts.guest_label, '')) AS guest,
           p.display_name AS posted_by, k.created_at AS ordered_at, k.order_note, eo.placed_at AS offline_at
    FROM kitchen_items k JOIN staff p ON p.id = k.created_by
    LEFT JOIN visits v ON v.id = k.visit_id LEFT JOIN hand_tags h ON h.id = v.tag_id LEFT JOIN members m ON m.id = v.member_id
    LEFT JOIN table_sessions ts ON ts.id = k.table_session_id LEFT JOIN dining_tables dt ON dt.id = ts.table_id LEFT JOIN members tm ON tm.id = ts.member_id
    -- 断网补单（第 3b 批）：平板只填桌号的单记在开台上，按开台（有索引）与单号找这一单在平板上是几点下的
    LEFT JOIN emenu_orders eo ON eo.table_session_id = k.table_session_id AND eo.order_no = k.order_no
    WHERE k.order_no = ${t.orderNo} AND k.store_id = ${t.storeId} ORDER BY k.id LIMIT 1`;
  if (!head) return null;
  const common = {
    stationName: kitchenTicketHeading(t),
    title: kitchenTicketTitle(t),
    where: kitchenWhere(head),
    ...(head.pickupNo == null ? {} : { pickupNo: Number(head.pickupNo) }),
    guest: head.guest,
    orderNo: t.orderNo,
    orderedAt: new Date(head.orderedAt),
    postedBy: head.postedBy,
    orderNote: head.orderNote,
    offlineAt: head.offlineAt ? new Date(head.offlineAt) : null,
    reason,
  };
  if (t.kind === 'change') {
    const lines = (t.changeLines ?? []).map((l) => ({
      name: l.name,
      quantity: l.quantity,
      note: l.note,
      urgent: false,
      hold: false,
      takeaway: false,
      parts: [],
      comboOf: l.comboOf,
      ...(l.copy ? { copy: l.copy } : {}),
    }));
    if (lines.length === 0) return null;
    return { ...common, change: { kind: t.changeKind ?? 'void', note: t.changeNote ?? '' }, ...(t.createdAt ? { changedAt: new Date(t.createdAt) } : {}), lines };
  }
  // 水吧赠饮（WG3）与免费水果（店主 2026-12-30）：这一行此刻有效的赠饮或果吧免费折扣，出品单上标【赠】、写原价与实收
  const items = await db<{ id: number; name: string; quantity: number; note: string; urgent: boolean; hold: boolean; takeaway: boolean; amount: number; giftFinal: number | null }[]>`
    SELECT k.id, bl.name, k.quantity, k.note, k.urgent, k.hold, k.takeaway, bl.amount,
           (SELECT d.final_amount FROM bill_line_discounts d
             WHERE d.line_id = bl.id AND d.status = 'active'
               AND (d.rule IN ('water_gift', 'first_cup') OR (d.rule = 'buffet' AND d.reason = '免费水果'))
             ORDER BY d.id DESC LIMIT 1) AS gift_final
    FROM kitchen_items k JOIN bill_lines bl ON bl.id = k.bill_line_id
    WHERE k.order_no = ${t.orderNo} AND k.store_id = ${t.storeId} AND ${scopeOfItems(db, t)} AND k.status <> 'cancelled'
    ORDER BY k.id`;
  const parts = items.length
    ? await db<{ kitchenItemId: number; name: string; quantity: number }[]>`
        SELECT kitchen_item_id, name, quantity FROM kitchen_item_parts
        WHERE kitchen_item_id IN ${db(items.map((i) => i.id))} AND (NOT split OR ${t.kind === 'order'}) AND status <> 'cancelled' ORDER BY id`
    : [];
  const splits = await db<{ name: string; quantity: number; comboName: string; note: string; urgent: boolean; hold: boolean; takeaway: boolean }[]>`
    SELECT p.name, p.quantity, bl.name AS combo_name, k.note, k.urgent, (k.hold OR p.hold) AS hold, k.takeaway
    FROM kitchen_item_parts p JOIN kitchen_items k ON k.id = p.kitchen_item_id JOIN bill_lines bl ON bl.id = k.bill_line_id
    WHERE k.order_no = ${t.orderNo} AND k.store_id = ${t.storeId} AND p.split AND ${scopeOfParts(db, t)} AND p.status <> 'cancelled'
    ORDER BY p.id`;
  const copies = await db<{ kitchenItemId: number; name: string; quantity: number; note: string; urgent: boolean; hold: boolean; takeaway: boolean; task: string; main: string }[]>`
    SELECT c.kitchen_item_id, bl.name, k.quantity, k.note, k.urgent, k.hold, k.takeaway, c.task, ms.name AS main
    FROM kitchen_item_copies c JOIN kitchen_items k ON k.id = c.kitchen_item_id JOIN bill_lines bl ON bl.id = k.bill_line_id
    JOIN kitchen_stations ms ON ms.id = k.station_id
    WHERE k.order_no = ${t.orderNo} AND k.store_id = ${t.storeId} AND ${scopeOfCopies(db, t)} AND k.status <> 'cancelled'
    ORDER BY c.id`;
  // 总单管着同一道菜的几个同时出单档口：只列一行（TS4），这边做什么合在一起
  const copyLines = new Map<number, (typeof copies)[number] & { tasks: string[] }>();
  for (const c of copies) {
    const line = copyLines.get(Number(c.kitchenItemId));
    if (line) line.tasks.push(c.task);
    else copyLines.set(Number(c.kitchenItemId), { ...c, tasks: [c.task] });
  }
  const lines: KitchenTicketLine[] = [
    ...items.map((i) => ({
      name: i.name,
      quantity: i.quantity,
      note: i.note,
      urgent: i.urgent,
      hold: i.hold,
      takeaway: i.takeaway,
      parts: parts.filter((p) => Number(p.kitchenItemId) === Number(i.id)).map((p) => ({ name: p.name, quantity: p.quantity })),
      ...(i.giftFinal === null ? {} : { gift: { amount: Number(i.amount), finalAmount: Number(i.giftFinal) } }),
    })),
    ...splits.map((p) => ({ name: p.name, quantity: p.quantity, note: p.note, urgent: p.urgent, hold: p.hold, takeaway: p.takeaway, parts: [], comboOf: p.comboName })),
    ...[...copyLines.values()].map((c) => ({
      name: c.name,
      quantity: c.quantity,
      note: c.note,
      urgent: c.urgent,
      hold: c.hold,
      takeaway: c.takeaway,
      parts: [],
      copy: { task: mergeCopyTasks(c.tasks), main: c.main },
    })),
  ];
  if (lines.length === 0) return null;
  return { ...common, lines };
}

// ───────────────────────── 交给打印机 ─────────────────────────

/**
 * 给一张厨房单建一次打印（事务里，厨房单已锁、打印机已 FOR SHARE）：排好内容、插打印任务与打印记录。
 * 打印机离线、故障的直接进「等打印机恢复」。返回要交给发送队列的任务（等恢复的由心跳补打，不用交）
 */
async function insertPrint(tx: Tx, deps: Deps, t: TicketRow, d: SlipPrinter, reason: KitchenPrintReason, by: { staffId: number | null; clientKey?: string; now?: Date }): Promise<SlipJob | null> {
  const doc = await kitchenTicketDoc(tx, t, reason);
  if (!doc) return null;
  const paperWidth = d.options.paperWidth === 58 ? 58 : 80;
  const designType: PrintType = doc.change
    ? 'kitchen_change'
    : doc.stationName === BAR_MASTER_STATION_NAME
      ? 'water'
      : /果吧/.test(doc.stationName)
        ? 'fruit'
        : /水吧/.test(doc.stationName)
          ? 'water'
          : 'kitchen';
  // 80mm 纸宽下：只要门店在「标签与票据」发布了对应版式即生效（水吧/果吧/后厨出品单/后厨变更单）
  const layout = paperWidth === 80 ? (await publishedPrints(tx, [designType], t.storeId))[designType] : undefined;
  const payload = buildKitchenTicket(doc, {
    layout,
    instanceLabel: INSTANCE_LABELS[deps.config.instance],
    production: deps.config.instance === 'prod',
    timeZone: deps.config.timezone,
    touchill: d.options.touchill,
    paperWidth,
    printedAt: by.now ?? new Date(),
  });
  if (payload.length > PRINT_PAYLOAD_MAX_BYTES) throw unprocessable('PRINT_TOO_LONG', '这张厨房单太长，打不到小票机上');
  return insertSlipPrint(tx, KITCHEN_SLIP, t, d, { ref: kitchenTicketRef(t.id), label: `${ticketLabel(t)} ${doc.where}`, payload, reason }, by);
}

interface Candidate {
  ticketId: number;
  storeId: number;
  reason: Exclude<KitchenPrintReason, 'manual'>;
  /** 找到它时最近一次打印是哪一条（第一次打的为空）：事务里核对没变才打，别人刚处理过的不重复 */
  latestPrintId: number | null;
  /** 补打打回上一次那台；第一次打按档口现在配的 */
  deviceId: number | null;
}

/** 还有可打的菜（没全退）：这张单管的出品单，或套餐在它管的档口单独出的子项，或同时出单档口的那一行（与 kitchenTicketDoc 的 scopeOfItems、scopeOfParts、scopeOfCopies 同一套）；小单是快照，总能打 */
const liveSql = (db: Db) => db`
  (t.kind = 'change'
   OR EXISTS (SELECT 1 FROM kitchen_items k WHERE k.order_no = t.order_no AND k.store_id = t.store_id AND k.status <> 'cancelled'
              AND CASE t.kind
                    WHEN 'order' THEN true
                    WHEN 'master' THEN k.station_id = ANY (t.station_ids)
                    WHEN 'dish' THEN k.station_id = t.station_id AND (k.item_id = t.item_id OR k.id = t.kitchen_item_id)
                    ELSE k.station_id = t.station_id
                  END)
   OR EXISTS (SELECT 1 FROM kitchen_item_parts p JOIN kitchen_items k ON k.id = p.kitchen_item_id
              WHERE k.order_no = t.order_no AND k.store_id = t.store_id AND p.split AND p.status <> 'cancelled'
              AND CASE t.kind
                    WHEN 'order' THEN false
                    WHEN 'master' THEN p.station_id = ANY (t.station_ids)
                    WHEN 'dish' THEN p.station_id = t.station_id AND p.item_id = t.item_id
                    ELSE p.station_id = t.station_id
                  END)
   OR (t.route = 'station' AND EXISTS (
         SELECT 1 FROM kitchen_item_copies c JOIN kitchen_items k ON k.id = c.kitchen_item_id
         WHERE k.order_no = t.order_no AND k.store_id = t.store_id AND k.status <> 'cancelled'
         AND CASE t.kind
               WHEN 'order' THEN false
               WHEN 'master' THEN c.station_id = ANY (t.station_ids) AND NOT (k.station_id = ANY (t.station_ids))
               WHEN 'dish' THEN c.station_id = t.station_id AND k.item_id = t.item_id
               ELSE c.station_id = t.station_id
             END)))`;

const webusbSql = (db: Db) => db`(d.connection = 'none' AND coalesce((d.options->>'webusb')::boolean, false))`;

/** 按单据所在门店（storeExpr）读取有效打印方式：分店在 store_settings 覆写过的用分店值，否则落回全公司 settings，默认 'local' */
const storePrintModeSql = (db: Db, storeExpr: ReturnType<Db>) => db`
  coalesce(
    CASE WHEN ${storeExpr} <> ${DEFAULT_STORE_ID} THEN (SELECT ss.value #>> '{}' FROM store_settings ss WHERE ss.store_id = ${storeExpr} AND ss.key = 'print_mode') END,
    (SELECT st.value #>> '{}' FROM settings st WHERE st.key = 'print_mode'),
    'local'
  )`;

/**
 * 打印机现在能收厨房单（与 slipPrinterProblem 同一套条件，事务里锁住以后还会再核对一遍）：
 * 停用的、不是小票机、没配好地址的、不是这家店的不进候选——不然它们每一轮都被选中又被跳过，占满一页，后面的单子轮不到（Codex #275 第 1 轮）。
 * 浏览器 WebUSB 直连小票机不受「本机打印」限制；网口小票机按单据所在门店自己的 print_mode 过滤；离线、缺纸照样进：交给打印机的「等恢复」队列。
 */
const printerReady = (db: Db) => db`
  (d.enabled AND d.kind = 'printer' AND d.store_id = t.store_id
   AND (${webusbSql(db)}
        OR (${storePrintModeSql(db, db`t.store_id`)} <> 'local'
            AND d.connection IN ${db([...NETWORK_CONNECTIONS])}
            AND d.host IS NOT NULL AND d.port IS NOT NULL)))`;

/** 派发任务要处理的一页（厨房单 id 大于 after）：首次派发不过期；已有打印记录的自动回补只看最近 24 小时。 */
async function findCandidates(sql: Sql, now: Date, after: number, limit: number): Promise<Candidate[]> {
  const since = new Date(now.getTime() - KITCHEN_TICKET_SCAN_MS);
  const rows = await sql<{ ticketId: number; storeId: number; latestPrintId: number | null; deviceId: number; reason: Exclude<KitchenPrintReason, 'manual'> }[]>`
    WITH latest AS (
      SELECT DISTINCT ON (p.ticket_id) p.ticket_id, p.id, p.reason, p.job_id
      FROM kitchen_ticket_prints p JOIN kitchen_tickets t ON t.id = p.ticket_id
      WHERE t.id > ${after} AND t.created_at > ${since} AND t.dismissed_at IS NULL
      ORDER BY p.ticket_id, p.id DESC)
    SELECT * FROM (
      -- 还没交出去的：交给这家店按路线配的那台（档口、传菜口、区域）
      SELECT t.id AS ticket_id, t.store_id, NULL::bigint AS latest_print_id, d.id AS device_id, 'first' AS reason
      FROM kitchen_tickets t
      JOIN devices d ON d.id = ${printerOf(sql)}
      WHERE t.id > ${after} AND t.dismissed_at IS NULL AND ${printerReady(sql)}
        AND NOT EXISTS (SELECT 1 FROM kitchen_ticket_prints p WHERE p.ticket_id = t.id) AND ${liveSql(sql)}
      UNION ALL
      -- 打过的：补打打回上一次那台
      SELECT l.ticket_id, t.store_id, l.id AS latest_print_id, j.device_id,
             CASE
               -- 发了一半、重启时还在发的：自动重打一次（上一次就是自动重打的不再打，等人处理）
               WHEN j.status = 'failed' AND j.error_code = 'DEVICE_INTERRUPTED' AND l.reason <> 'interrupted' THEN 'interrupted'
               -- 这台打印机现在缺纸，而这张是缺纸前 2 分钟以来打完的（含心跳发现缺纸时正在发、之后才发完的）：可能还在打印机里没出来
               WHEN j.status = 'done' AND d.status = 'error' AND d.status_code = 'DEVICE_PAPER_OUT'
                    AND j.finished_at > d.status_changed_at - make_interval(secs => ${PAPER_OUT_LOOKBACK_MS / 1000})
                 THEN 'paper_out'
             END AS reason
      FROM latest l JOIN kitchen_tickets t ON t.id = l.ticket_id JOIN device_jobs j ON j.id = l.job_id JOIN devices d ON d.id = j.device_id
      WHERE ${printerReady(sql)} AND ${liveSql(sql)}) x
    WHERE reason IS NOT NULL
    ORDER BY ticket_id LIMIT ${limit}`;
  return rows.map((r) => ({
    ticketId: Number(r.ticketId),
    storeId: Number(r.storeId),
    reason: r.reason,
    latestPrintId: r.latestPrintId === null ? null : Number(r.latestPrintId),
    deviceId: Number(r.deviceId),
  }));
}

/** 处理一张：锁住厨房单，核对还是那个情况（没被点「不用打了」、最近一次打印没变），再交给打印机 */
async function dispatchOne(deps: Deps, c: Candidate, now: Date): Promise<SlipJob | null> {
  return deps.sql.begin(async (tx) => {
    const [t] = await tx<TicketRow[]>`${ticketSelect(tx)} WHERE t.id = ${c.ticketId} FOR UPDATE OF t`;
    if (!t || t.dismissedAt !== null) return null;
    const latest = await latestSlipPrint(tx, KITCHEN_SLIP, t.id);
    if ((latest?.printId ?? null) !== c.latestPrintId) return null;
    const deviceId = c.reason === 'first' ? t.printerDeviceId : c.deviceId;
    if (deviceId === null) return null;
    const d = (await shareSlipPrinters(tx, [deviceId])).get(Number(deviceId));
    if (!isWebUsbPrinter(d) && (await loadSettings(tx)).printMode === 'local') return null;
    // 打印机不能用的（停用了、没配好）：不建任务，横幅里写为什么，等人处理
    if (slipPrinterProblem(KITCHEN_SLIP, d, Number(t.storeId))) return null;
    return insertPrint(tx, deps, t, d!, c.reason, { staffId: null, now });
  });
}

/** 派发任务（跟在每 2 秒的设备心跳后面）：还没交出去的厨房单交给打印机，缺纸回补、上次没打完的自动再排一次 */
export const dispatchKitchenTickets = (deps: Deps, opts: DispatchOptions = {}) =>
  dispatchSlips(
    deps,
    KITCHEN_SLIP,
    opts,
    (now, after, limit) => findCandidates(deps.sql, now, after, limit),
    (c, now) => dispatchOne(deps, c, now),
  );

// ───────────────────────── 横幅 ─────────────────────────

/** 厨房屏、后厨总览顶上的横幅：没打出来的厨房单、档口打印机的问题（当前门店；跟着看板 5 秒取一次） */
export async function kitchenPrintAlerts(db: Db, now = new Date()): Promise<KitchenPrintAlerts> {
  const storeId = currentStoreId();
  const since = new Date(now.getTime() - KITCHEN_TICKET_SCAN_MS);
  // 这家店配的打印机：档口的出单打印机；第 2 批按现在的传菜方案，加上传菜口、区域打印机（横幅里「影响哪几个」写成 传菜口 · 中厨、区域 · 散桌）
  // 注意项（店主 2026-12-15《后厨&吧台功能优化需求》第 1、3 条）：还要设备编号与这个状态从什么时候开始的（停用的记最近一次改设置的时刻）
  const stationPrinters = await db<
    { stationName: string; deviceId: number; code: string; name: string; enabled: boolean; status: DeviceStatus; statusCode: DeviceErrorCode | null; webusb: boolean; since: Date | null }[]
  >`
    SELECT station_name, device_id, code, name, enabled, status, status_code, webusb,
           CASE WHEN enabled THEN coalesce(status_changed_at, updated_at) ELSE updated_at END AS since FROM (
      SELECT s.name AS station_name, d.id AS device_id, d.code, d.name, d.enabled, d.status, d.status_code,
             (d.kind = 'printer' AND ${webusbSql(db)}) AS webusb, d.status_changed_at, d.updated_at,
             0 AS grp, s.sort_order AS ord, s.id AS ord2
      FROM kitchen_station_printers sp JOIN kitchen_stations s ON s.id = sp.station_id JOIN devices d ON d.id = sp.device_id
      WHERE s.active AND sp.store_id = ${storeId}
      UNION ALL
      SELECT '传菜口 · ' || s.name, d.id, d.code, d.name, d.enabled, d.status, d.status_code,
             (d.kind = 'printer' AND ${webusbSql(db)}), d.status_changed_at, d.updated_at, 1, s.sort_order, s.id
      FROM kitchen_pass_printers pp JOIN kitchen_pass_settings ps ON ps.store_id = pp.store_id AND ps.mode = 'pass'
      JOIN kitchen_stations s ON s.id = pp.station_id JOIN devices d ON d.id = pp.device_id
      WHERE s.active AND s.parent_id IS NULL AND pp.store_id = ${storeId}
      UNION ALL
      SELECT '区域 · ' || CASE WHEN ap.area = '' THEN ${KITCHEN_AREA_OTHER_LABEL} ELSE ap.area END, d.id, d.code, d.name, d.enabled, d.status, d.status_code,
             (d.kind = 'printer' AND ${webusbSql(db)}), d.status_changed_at, d.updated_at, 2, 0, 0
      FROM kitchen_area_printers ap JOIN kitchen_pass_settings ps ON ps.store_id = ap.store_id AND ps.mode = 'area' JOIN devices d ON d.id = ap.device_id
      WHERE ap.store_id = ${storeId}
      UNION ALL
      SELECT ${BAR_MASTER_STATION_NAME} || ' · 总单', d.id, d.code, d.name, d.enabled, d.status, d.status_code,
             (d.kind = 'printer' AND ${webusbSql(db)}), d.status_changed_at, d.updated_at, 3, 0, 0
      FROM settings st JOIN devices d ON d.id = (st.value->>'deviceId')::bigint
      WHERE st.key = 'bar_master_printer:' || ${storeId}) x
    ORDER BY grp, ord, ord2, station_name`;
  const localMode = stationPrinters.some((p) => !p.webusb) && (await loadSettings(db)).printMode === 'local';
  const issues = new Map<number, KitchenPrinterIssue>();
  for (const p of stationPrinters) {
    const bad = !p.enabled || p.status !== 'online';
    if (!bad) continue;
    const id = Number(p.deviceId);
    const cur = issues.get(id);
    if (cur) cur.stations.push(p.stationName);
    else {
      const label = !p.enabled ? '已停用' : p.statusCode ? DEVICE_ERROR_LABELS[p.statusCode] : p.status === 'offline' ? '离线' : p.status === 'error' ? '故障' : '状态未知';
      issues.set(id, {
        deviceId: id,
        deviceCode: p.code,
        name: p.name,
        status: p.enabled ? p.status : 'disabled',
        code: p.statusCode,
        label,
        stations: [p.stationName],
        since: p.since === null ? null : new Date(p.since).toISOString(),
      });
    }
  }
  const rows = await db<
    (TicketRow & {
      createdAt: Date;
      prints: number;
      jobStatus: string | null;
      jobCreatedAt: Date | null;
      waitCode: DeviceErrorCode | null;
      errorCode: DeviceErrorCode | null;
      deviceId: number | null;
      deviceCode: string | null;
      deviceName: string | null;
    })[]
  >`
    SELECT t.id, t.store_id, t.order_no, t.kind, t.route, t.station_id, ${ticketStationNameSql(db)} AS station_name, t.station_ids, t.item_id, t.kitchen_item_id, t.area,
           t.change_kind, t.change_lines, t.change_note, ${printerOf(db)} AS printer_device_id, t.created_by, t.dismissed_at, t.created_at,
           (SELECT count(*) FROM kitchen_ticket_prints p WHERE p.ticket_id = t.id)::int AS prints,
           j.status AS job_status, j.created_at AS job_created_at, j.wait_code, j.error_code, j.device_id, d.code AS device_code, d.name AS device_name
    FROM kitchen_tickets t LEFT JOIN kitchen_stations s ON s.id = t.station_id
    LEFT JOIN LATERAL (SELECT job_id FROM kitchen_ticket_prints p WHERE p.ticket_id = t.id ORDER BY p.id DESC LIMIT 1) lp ON true
    LEFT JOIN device_jobs j ON j.id = lp.job_id LEFT JOIN devices d ON d.id = j.device_id
    WHERE t.store_id = ${storeId} AND (lp.job_id IS NULL OR t.created_at > ${since}) AND t.dismissed_at IS NULL AND ${liveSql(db)}
      AND (j.id IS NULL OR j.status IN ('waiting', 'failed', 'canceled', 'queued', 'sending'))
    ORDER BY t.id`;
  const tickets: KitchenTicketAlert[] = [];
  for (const r of rows) {
    let state: KitchenTicketState;
    if (r.jobStatus === null) {
      if (now.getTime() - new Date(r.createdAt).getTime() < KITCHEN_TICKET_UNSENT_MS) continue;
      state = 'unsent';
    } else if (r.jobStatus === 'queued' || r.jobStatus === 'sending') {
      if (now.getTime() - new Date(r.jobCreatedAt!).getTime() < KITCHEN_TICKET_STUCK_MS) continue;
      state = 'stuck';
    } else state = r.jobStatus as KitchenTicketState;
    const code = state === 'waiting' ? r.waitCode : state === 'failed' ? r.errorCode : null;
    const doc = await kitchenTicketDoc(db, { ...r, storeId: Number(r.storeId) }, 'first');
    if (!doc) continue;
    const why =
      state === 'unsent'
        ? localMode
          ? '打印方式是本机打印'
          : r.printerDeviceId === null
            ? r.route === 'station'
              ? '档口已经不出纸单'
              : r.route === 'pass'
                ? '传菜口已经不配打印机'
                : r.area === BAR_MASTER_AREA
                  ? '送房总单已经不配打印机'
                  : '区域已经不配打印机'
            : (issues.get(Number(r.printerDeviceId))?.label ?? '打印机还没准备好')
        : code
          ? DEVICE_ERROR_LABELS[code]
          : null;
    tickets.push({
      ticketId: Number(r.id),
      orderNo: r.orderNo,
      stationId: r.stationId === null ? null : Number(r.stationId),
      stationName: ticketLabel(r),
      where: doc.where,
      dishes: doc.lines.length,
      portions: doc.lines.reduce((s, l) => s + l.quantity, 0),
      createdAt: new Date(r.createdAt).toISOString(),
      state,
      code,
      detail: [KITCHEN_TICKET_STATE_LABELS[state] + (why ? `（${why}）` : ''), r.deviceName].filter(Boolean).join(' · '),
      deviceId: r.deviceId === null ? null : Number(r.deviceId),
      deviceName: r.deviceName,
      prints: r.prints,
      // 注意项按出单机归：打过的算最近打的那台，没打过的算按路线该打到的那台（编号、名称下面一次补齐）
      printerId: r.deviceId !== null ? Number(r.deviceId) : r.printerDeviceId === null ? null : Number(r.printerDeviceId),
      printerCode: r.deviceId !== null ? r.deviceCode : null,
      printerName: r.deviceId !== null ? r.deviceName : null,
    });
  }
  const unnamed = [...new Set(tickets.filter((t) => t.printerId !== null && t.printerCode === null).map((t) => t.printerId!))];
  if (unnamed.length) {
    const named = new Map((await db<{ id: number; code: string; name: string }[]>`SELECT id, code, name FROM devices WHERE id = ANY(${unnamed}::bigint[])`).map((d) => [Number(d.id), d] as const));
    for (const t of tickets) {
      const d = t.printerId === null || t.printerCode !== null ? undefined : named.get(t.printerId);
      if (d) Object.assign(t, { printerCode: d.code, printerName: d.name });
    }
  }
  const targets = tickets.length ? (await kitchenPrinterOptions(db)).filter((d) => d.enabled && d.status === 'online').map((d) => ({ id: Number(d.id), name: d.name })) : [];
  return { localMode, printers: [...issues.values()], tickets, targets };
}

// ───────────────────────── 补打、不用打了 ─────────────────────────

const ReprintInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 打到哪台：不带为上一次那台（没打过的为档口配的） */
  deviceId: z.number().int().positive().optional(),
});

async function lockTicket(tx: Tx, id: number): Promise<TicketRow> {
  const [t] = await tx<TicketRow[]>`${ticketSelect(tx)} WHERE t.id = ${id} AND t.store_id = ${currentStoreId()} FOR UPDATE OF t`;
  if (!t) throw notFound('这张厨房单不存在');
  return t;
}

/** 人点「补打」（ZB9）：同一个操作编号只打一张；正在发送的不能补（锁住任务以后看）；排着、等恢复的那一次先取消，再按选的打印机打 */
export async function reprintKitchenTicket(deps: Deps, id: number, raw: unknown, ctx: OpContext, log?: PrintLog) {
  const input = parse(ReprintInput, raw);
  // 同一个编号原样重提返回成功、不多打；用在别的厨房单、改打到别台的拒绝
  const replay = async (db: Db) => {
    const [j] = await db<{ id: number; docRef: string | null; deviceId: number }[]>`SELECT id, doc_ref, device_id FROM device_jobs WHERE client_key = ${input.clientKey}`;
    if (!j) return null;
    if (j.docRef !== kitchenTicketRef(id) || (input.deviceId !== undefined && Number(j.deviceId) !== input.deviceId)) {
      throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一个打印任务，请刷新页面后重试');
    }
    return Number(j.id);
  };
  if ((await replay(deps.sql)) !== null) return { ok: true as const };
  const made = await deps.sql.begin(async (tx) => {
    const t = await lockTicket(tx, id);
    if ((await replay(tx)) !== null) return null;
    if (t.dismissedAt !== null) throw conflict('TICKET_DISMISSED', '这张已经点过「不用打了」');
    const latest = await latestSlipPrint(tx, KITCHEN_SLIP, t.id);
    const target = input.deviceId ?? latest?.deviceId ?? t.printerDeviceId;
    if (!target) throw unprocessable('DEVICE_NOT_CONFIGURED', '这个档口没配出单打印机，请选一台打印机');
    const printers = await shareSlipPrinters(tx, latest ? [Number(target), latest.deviceId] : [Number(target)]);
    const targetPrinter = printers.get(Number(target));
    if (!isWebUsbPrinter(targetPrinter) && (await loadSettings(tx)).printMode === 'local') {
      throw unprocessable('PRINT_MODE_LOCAL', DEVICE_ERROR_LABELS.PRINT_MODE_LOCAL);
    }
    const problem = slipPrinterProblem(KITCHEN_SLIP, targetPrinter, Number(t.storeId));
    if (problem) throw unprocessable('DEVICE_UNAVAILABLE', problem);
    if (latest) await settleLatestJob(tx, latest.jobId, ctx.actor.id, '这张正在打，等打完（或没打成）再看');
    const r = await insertPrint(tx, deps, t, targetPrinter!, 'manual', { staffId: ctx.actor.id, clientKey: input.clientKey });
    if (!r) throw conflict('TICKET_EMPTY', '这张单上的菜都退了，不用再打');
    await auditOp(tx, ctx, {
      action: 'kitchen_ticket_reprint',
      targetType: 'kitchen_ticket',
      targetId: t.id,
      detail: { orderNo: t.orderNo, station: t.stationName, deviceId: r.deviceId, jobId: r.jobId },
    });
    return r;
  });
  if (made?.queued && !made.webusb) enqueueJob(deps, made.jobId, made.deviceId, log);
  return { ok: true as const };
}

const DismissInput = z.object({ clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试') });

/**
 * 「不用打了」（厨房已照屏做了）：带操作编号，同一个编号原样重提照样成功，用在别的厨房单拒绝；
 * 只记一次（别人先点过的也算成功）；排着、等恢复的那一次一起取消，正在发的不让点（锁住任务以后看）。
 */
export async function dismissKitchenTicket(deps: Deps, id: number, raw: unknown, ctx: OpContext) {
  const input = parse(DismissInput, raw);
  await deps.sql.begin(async (tx) => {
    const t = await lockTicket(tx, id);
    const [used] = await tx<{ id: number }[]>`SELECT id FROM kitchen_tickets WHERE dismissed_key = ${input.clientKey}`;
    if (used && Number(used.id) !== Number(t.id)) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一张厨房单，请刷新页面后重试');
    if (t.dismissedAt !== null) return;
    const latest = await latestSlipPrint(tx, KITCHEN_SLIP, t.id);
    if (latest) {
      await shareSlipPrinters(tx, [latest.deviceId]);
      // 正在发的不让点：发不成会回到「等打印机恢复」，记了「不用打了」却照样打出来
      await settleLatestJob(tx, latest.jobId, ctx.actor.id, '这张正在打，等打完（或没打成）再点「不用打了」');
    }
    await tx`UPDATE kitchen_tickets SET dismissed_by = ${ctx.actor.id}, dismissed_at = now(), dismissed_key = ${input.clientKey} WHERE id = ${t.id}`;
    await auditOp(tx, ctx, {
      action: 'kitchen_ticket_dismissed',
      targetType: 'kitchen_ticket',
      targetId: t.id,
      detail: { orderNo: t.orderNo, station: t.stationName },
    });
  });
  return { ok: true as const };
}

// ───────────────────────── 后台：档口的出单打印机 ─────────────────────────

/** 后台档口页可以选的出单打印机：当前门店的小票打印机（网口、打印服务器接的） */
export const kitchenPrinterOptions = (db: Db) => slipPrinterOptions(db, KITCHEN_SLIP);

/** 档口改出单打印机时核对：当前门店的、能用的小票打印机（停用的不让选） */
export async function assertStationPrinter(tx: Tx, deviceId: number | null) {
  if (deviceId !== null) await assertSlipPrinter(tx, KITCHEN_SLIP, deviceId);
}

const barMasterKey = (storeId: number) => `bar_master_printer:${storeId}`;

interface StoredBarMaster {
  deviceId?: number | null;
  version?: number;
  opKey?: string | null;
}

/** 后台「餐饮设置」：当前门店选的水吧果吧送房/平板总单出单机（null = 不自动出） */
export async function barMasterConfig(db: Db): Promise<BarMasterConfig> {
  const [row] = await db<{ value: StoredBarMaster | null; updatedAt: Date | null; updatedBy: string | null }[]>`
    SELECT s.value, s.updated_at, st.display_name AS updated_by
    FROM settings s LEFT JOIN staff st ON st.id = s.updated_by
    WHERE s.key = ${barMasterKey(currentStoreId())}`;
  const v = row?.value;
  return {
    deviceId: v?.deviceId == null ? null : Number(v.deviceId),
    version: v?.version == null ? 0 : Number(v.version),
    updatedAt: row?.updatedAt && (v?.version ?? 0) > 0 ? new Date(row.updatedAt).toISOString() : null,
    updatedBy: (v?.version ?? 0) > 0 ? (row?.updatedBy ?? null) : null,
  };
}

const BarMasterInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  expectedVersion: z.number().int().min(0),
  deviceId: z.number().int().positive().nullable(),
});

/** 存当前门店的水吧果吧送房/平板总单出单机（带操作编号与乐观版本号，同水吧杯贴 saveCupLabelConfig） */
export async function saveBarMasterConfig(tx: Tx, raw: unknown, ctx: OpContext) {
  const input = parse(BarMasterInput, raw);
  const store = currentStoreId();
  const key = barMasterKey(store);
  await lockOpKey(tx, input.clientKey);
  await tx`
    INSERT INTO settings (key, value, updated_at, updated_by)
    VALUES (${key}, ${tx.json({ deviceId: null, version: 0, opKey: null } as never)}, now(), ${ctx.actor.id})
    ON CONFLICT (key) DO NOTHING`;
  const [beforeRow] = await tx<{ value: StoredBarMaster | null }[]>`SELECT value FROM settings WHERE key = ${key} FOR UPDATE`;
  const before = beforeRow?.value ?? {};
  const was = before.deviceId == null ? null : Number(before.deviceId);
  const ver = before.version == null ? 0 : Number(before.version);
  if (was === input.deviceId) return;
  if (before.opKey === input.clientKey) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已经用在另一次保存上了，请刷新页面后重新选');
  if (ver !== input.expectedVersion) throw conflict('VERSION_CONFLICT', '水吧果吧送房总单打印机刚被别人改过（或者之前没收到结果的那一次已经存上了），请刷新后再改');
  if (input.deviceId !== null) await assertStationPrinter(tx, input.deviceId);
  const next: StoredBarMaster = { deviceId: input.deviceId, version: ver + 1, opKey: input.clientKey };
  await tx`UPDATE settings SET value = ${tx.json(next as never)}, updated_at = now(), updated_by = ${ctx.actor.id} WHERE key = ${key}`;
  const ids = [was, input.deviceId].filter((x): x is number => x !== null);
  const names = new Map((ids.length ? await tx<{ id: number; name: string }[]>`SELECT id, name FROM devices WHERE id IN ${tx(ids)}` : []).map((d) => [Number(d.id), d.name]));
  const text = (id: number | null) => (id === null ? '不自动出' : (names.get(id) ?? `#${id}`));
  await auditOp(tx, ctx, {
    action: 'kitchen_pass_saved',
    targetType: 'store',
    targetId: store,
    detail: { summary: `水吧果吧送房总单 ${text(was)} → ${text(input.deviceId)}`.slice(0, 200) },
  });
}

export function registerKitchenPrintRoutes(app: FastifyInstance, deps: Deps) {
  const log: PrintLog = (msg, err) => app.log.error({ err }, msg);
  // 横幅跟着厨房看板（/api/kitchen 的 print）取，不另开接口
  app.post('/api/kitchen/tickets/:id/reprint', { preHandler: guardAny('dining.kitchen', 'dining.order') }, async (req) =>
    reprintKitchenTicket(deps, parse(idParam, req.params).id, req.body, ctxOf(req), log),
  );
  app.post('/api/kitchen/tickets/:id/dismiss', { preHandler: guardAny('dining.kitchen', 'dining.order') }, async (req) =>
    dismissKitchenTicket(deps, parse(idParam, req.params).id, req.body, ctxOf(req)),
  );
  registerKitchenWebUsbRoutes(app, deps);
}
