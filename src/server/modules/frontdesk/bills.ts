// 共同账单挂账：登记项目（价格随明细留存）、作废更正。
//
// 挂账不等于收款：本阶段只写账单明细与账单合计，不写 consumptions / ledger_entries，不改会员余额。

import { z } from 'zod';
import { PRICE_TIERS, type ClockKind, type PriceTier } from '@shared/catalog';
import { can } from '@shared/permissions';
import { MAX_MOVE_LINES, normalizeTagCode, TAG_CODE_PATTERN, ZONE_LABELS, type BillSource } from '@shared/frontdesk';
import { CALL_TYPES, canServe, gradeLabel, TECH_TIER_LABELS, technicianText, tierFor, type CallType } from '@shared/technicians';
import { clockCategoryText, EXTEND_MODES, itemClockCategory, quoteExtension, type ExtendMode } from '@shared/clockroom';
import { MAX_BILL_LINE_QUANTITY, MAX_DISH_NOTE } from '@shared/dining';
import { MAX_CUSTOM_DISHES } from '@shared/dining-custom';
import { writeAudit } from '../../lib/audit';
import type { Tx } from '../../db';
import type { Deps, OpContext } from '../../lib/context';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { parse, positiveCents } from '../../lib/validate';
import { assertBillUnlocked, assertCanFix, assertOpen, businessDate, hashRequest, loadFrontdeskRules, lockVisits, runIdempotent, saveKey, setTxTimeouts } from './common';
import { loadPricedItems, priceLine } from '../pricing';
import { loadTechnicianRules, loadTechnicians } from '../technicians';
import { attachSessions, loadClockroomRules, lockQueue, syncSessionAfterVoid, type SessionPostOptions } from '../clockroom';
import { cancelKitchenItem, createKitchenItems, kitchenStationsOf, takeDishLimits } from '../dining';
import { authorizeLineVoid } from '../dining-808';
import { assertOrderOutlets, assertStationOutlets, DeliverRoomField, OrderNoteField, VoidBlameField } from '../dining-order-v8115';
import { DishLineFields, KitchenFlagFields, kitchenFlagsOf, kitchenPartsOf, limitLinesOf, planDishLines, type ComboPartPlan, type KitchenFlags } from '../dish-lines';
import { assertCanCustomAmount, customAudit, customFlagsOf, CustomLineExtras, loadCustomStations } from '../custom-dishes';
import { applyPriceMode, PriceModeFields } from '../dish-price-mode';
import { lockAddonLines, voidAddonLines, WithAddonsField } from '../dish-addon-void';
import { assertAfterVisits, backfillDetail, BackfillInput, recordBackfill, resolveBackfill, type Backfill } from './backfill';
import { getVisit } from './visits';
import { recordSupplement } from './guest-tx';
import { locateCharges, locateSession } from '../locations';
import { currentStoreId } from '../../lib/store-context';
import { assertNotAwayLocked, assertVisitWritable } from './away-lock';
import { FREE_FRUIT_REASON, insertAutoDiscount, isFreeCup, revokeBuffetOfMeal } from './line-discounts';
import { applyWaterGift } from '../dining-meals';
import { assertNotSettling } from './desk-presence';
import { assertNoRepeat } from './repeat-order';
import { assertVisitAddable } from './who-did';
import { defaultPassItemId, loadPlayPass, loadPlayPassRules, MANUAL_PASS_REASON, zeroForPlayPass } from '../play-pass-data';

export const PostInput = z
  .object({
    clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
    lines: z
      .array(
        z
          .object({
            itemId: z.number().int().positive(),
            quantity: z.number().int().min(1, '数量至少为 1').max(MAX_BILL_LINE_QUANTITY, `单项数量最多 ${MAX_BILL_LINE_QUANTITY}`),
            /** 价格档；不带时按项目的默认档计价（升级前留下的待确认请求不带这一项） */
            tier: z.enum(PRICE_TIERS, '价格档不正确').optional(),
            /** 技师与点钟 / 轮钟（v0.7.0，需要技师的项目）；不带时与升级前的请求完全相同（幂等摘要不变） */
            technicianId: z
              .number()
              .int()
              .positive()
              .nullish()
              .transform((v) => v ?? undefined),
            callType: z
              .enum(CALL_TYPES, '上钟方式应为轮钟、点钟或扩钟')
              .nullish()
              .transform((v) => v ?? undefined),
            /** 口味备注（v0.7.2 餐饮：少辣、不要香菜），只给进厨房的菜；不带时与升级前的请求完全相同（幂等摘要不变） */
            note: z
              .string()
              .trim()
              .max(MAX_DISH_NOTE, `口味备注最多 ${MAX_DISH_NOTE} 字`)
              .nullish()
              .transform((v) => v || undefined),
            /** 8.1.17（docs/DISHES_V8117.md）：选的做法、加料挂在哪一行主菜上；不带时与升级前的请求完全相同（幂等摘要不变） */
            ...DishLineFields,
            /** 8.1.39：时价 / 杂项填的价、称重的斤数与每斤单价（docs/V8139.md 第 2 节）；不带时与升级前的请求完全相同 */
            ...PriceModeFields,
            /** 8.3.46：下单时一起标等叫、加急、打包（只给进厨房的菜）；没标的不带，与升级前的请求完全相同 */
            ...KitchenFlagFields,
            /** 单双钟加钟方式（2026-12-15 需求 2）：仅加钟时认，single 加单钟 / double 加双钟；不带时与升级前完全相同 */
            extendMode: z.enum(EXTEND_MODES, '加钟方式应为加单钟或加双钟').optional(),
          })
          .refine((l) => (l.technicianId === undefined) === (l.callType === undefined), '选了技师时请同时选择点钟或轮钟'),
      )
      .max(30, '一次最多登记 30 项')
      .default([]),
    customLines: z
      .array(
        z.object({
          name: z.string().trim().min(1, '请填写项目名称').max(32, '项目名称最多 32 字'),
          amount: positiveCents('金额'),
          /** 8.2.4（docs/V8224_DINING.md 第 1 节）：临时项目选了出品档口的照常出厨房单；不带时与升级前的请求完全相同（幂等摘要不变） */
          stationId: z
            .number('出品档口不正确')
            .int('出品档口不正确')
            .positive('出品档口不正确')
            .nullish()
            .transform((v) => v ?? undefined),
          /** 点单页临时项目（F6）带的份数、口味备注、等叫加急打包；带了份数时金额是单价 */
          ...CustomLineExtras,
        }),
      )
      .max(MAX_CUSTOM_DISHES)
      .default([]),
    /** 店员确认时看到的本次合计；与服务端按当前价格计算的不一致时拒绝，避免改价后挂错金额 */
    expectedTotal: positiveCents('本次合计'),
    /** 按实际时间补录纸质单（R1.9）：纸质单号与实际时间；平时不带 */
    backfill: BackfillInput,
    /**
     * 收银台「补单」（8.2.33，店主 2026-11-29；2026-12-16 收银台一律只记账）：客人做完、吃完了才补挂的，只记账——
     * 餐饮的菜不出厨房单（后厨已经做过，免得再做一遍）：出品单一建就是已上桌，不看售卖时段、不扣今天的沽清（与补录纸质单同一个做法），用料照样扣；
     * 选了技师的技师项目钟单直接记为已下钟（不进钟房、不动排位，clockroom.ts `attachSessions` 的 supplement）。
     * 只有收银台挂账接口认（`PostOptions.supplement`）；不带时与升级前的请求完全相同（幂等摘要不变）
     */
    noKitchen: z.literal(true).optional(),
    /**
     * 补单台的技师项目只记账、不派钟（1206-01，店主 2026-12-06）：客人准备买单离场，没选技师的技师项目不用再安排——
     * 挂上的那一行记 `no_dispatch`，不进钟房「待派钟」、不能补派，也不受「挂账必须选技师」限制。
     * 与 `noKitchen` 一样只有收银台挂账接口认；不带时与升级前的请求完全相同（幂等摘要不变）
     */
    techNone: z.literal(true).optional(),
    /**
     * 1205-08 的「先不选技师、交给钟房补派」：页面 1206-01 起不再带。店主 2026-12-16 收银台一律不派钟——升级前在途的请求带了照收
     * （摘要不变，原样重提拿回第一次的结果），没入过账的按 `techNone` 记成只记账、不派钟
     */
    techLater: z.literal(true).optional(),
    /** 8.1.15（块 B3）：整单备注、送达房号，写进这一单每道菜的出品单；不带时与升级前的请求完全相同（幂等摘要不变） */
    orderNote: OrderNoteField,
    deliverRoom: DeliverRoomField,
  })
  .refine((v) => v.lines.length + v.customLines.length > 0, '请至少选择一个项目');
export type PostInputData = z.input<typeof PostInput>;

/** 钟房派钟、加钟时附带的钟单选项（前台挂账不带：需要技师的明细照样建钟单，等钟房上钟；收银台补单的直接记已下钟，见 `supplement`） */
export interface PostOptions {
  session?: Omit<SessionPostOptions, 'backfill' | 'supplement'>;
  /** 房态排队的钟（8.3.57 FL3，房2）：需要技师的项目这时先不选技师（前一个下钟时才派），不受「挂账必须选技师」限制 */
  queued?: boolean;
  /** 点单页下单：只能点进厨房的菜（其他项目、手动金额请到前台登记） */
  dining?: { onlyKitchen: boolean };
  /**
   * 送到客房（8.0.20 客房点餐）：出品单写「客房 W301」。给的是「怎么查这位客人现在住哪间」，在挂账的事务里、核对完操作编号之后才查——
   * 摘要里只算「送到客房」这件事（提交上来的、不会变的），不算查出来的房号：点单已经生效但回复丢了以后客人换了房、退了房，
   * 按原样重提照样认得出是同一笔、返回第一次的结果，不会被说成另一笔或「没有在住的客房」（合并前 Codex 审查 b850838）。
   */
  toRoom?: (tx: Tx) => Promise<string>;
  /**
   * 送到桌上，账照旧只记在手牌上；出品单写哪张桌，与平板自己下单同一个口径。桌名在来访锁住以后才查（刚转了台写新桌名）：
   *   · 这张手牌开着的桌（平板刷手牌开的台，试营业前排查 2026-12-31）：sessionId 是点单页提交上来的那次开台，算进摘要；
   *     没带、单里有餐厅的菜自动带上的不算；
   *   · 自助桌（店主 2027-01-02 MX14，另收费的酒水）：buffetTableId 是点单页选的桌，算进摘要；桌开着的话带回是哪次自助开台
   */
  toTable?: { sessionId?: number; buffetTableId?: number; at: (tx: Tx) => Promise<DeliverTable> };
  /**
   * 发卡台「加项目」（8.1.17 BW-3，docs/FRONTDESK_V8117.md 第 3 节）：进厨房的菜按出品口的下单权限逐行核对（与点单页同一个函数 assertOrderOutlets），
   * 不进厨房的项目不受影响。点单页在事务外已经核对过；钟房、渠道入口、平板点餐不带
   */
  outlets?: boolean;
  /** 手动金额（没选档口的）记在哪个部门（8.2.8：餐厅入口的餐费记在餐饮）；不带的照旧记在洗浴 */
  customSource?: 'dining';
  /**
   * 收银台挂账接口（frontdesk/routes.ts）：认请求里的 `noKitchen`（8.2.33）、`techNone`（1206-01）。
   * 别的入口（点单页、房态、钟房、渠道……）共用这份请求格式，带了一律拒绝，
   * 免得只有点单权限的人让菜跳过沽清与厨房、直接记已上菜（Codex 安全审查 d26bceb 的 P2），或让技师项目不派钟、直接记已下钟
   */
  supplement?: boolean;
  /** 事务的第一步，锁来访之前（只有 postCharges 认）：钟房派钟选了房间的先锁房态行、核对人数（clockroom-rooms.ts） */
  before?: (tx: Tx) => Promise<void>;
}

export type PostInputParsed = z.output<typeof PostInput>;

/** 出品单上「送到哪张桌」：桌名；自助桌开着台的带上是哪次自助开台 */
export interface DeliverTable {
  name: string;
  buffetSessionId?: number | null;
}

/** 这一次挂账的编号与摘要；渠道入口（小程序扫码点餐，v0.7.28）另带限制 */
export interface PostTxMeta {
  key: string;
  requestHash: string;
  backfill: Backfill | null;
  /**
   * 渠道入口：不按 input.expectedTotal 核对（入口带了预期合计才核对）；份数、金额有上限；
   * 出品单写送到哪张桌；锁住来访后核对还是这位会员的在店手牌
   */
  channel?: { expectedTotal: number | null; maxQuantity: number; maxTotal: number; deliverTo: string; memberId: number };
  /** 平板点餐（8.0.10）：出品单写送到哪张桌（服务员输点单密码确认的，不走渠道入口的限制） */
  deliverTo?: string;
  /**
   * 这个编号记成哪种业务（8.1.15）：平时是挂账 bill_post；发牌后的「超时加收」也走这里挂一条手动金额的明细，
   * 编号记成 visit_incident（查回、作废都按那一类），不带时与以前完全一样
   */
  opType?: 'bill_post' | 'visit_incident' | 'room_order_water' | 'room_order_fruit' | 'meal_entry';
  /** 自助桌的一单拆成两张账（buffet-drinks.ts，店主 2027-01-02）：编号由调用方记一次，这里不记。别的入口不带，照旧在这里记 */
  keyless?: true;
}

export interface PostedLine {
  lineId: number;
  itemId: number | null;
  name: string;
  unitPrice: number;
  quantity: number;
  amount: number;
  note: string;
}

export interface PostResult {
  visitId: number;
  /** 进厨房的菜的出品单号（没有进厨房的为空） */
  orderNo: string | null;
  total: number;
  lines: PostedLine[];
}

export async function postCharges(deps: Deps, visitId: number, raw: PostInputData, ctx: OpContext, options: PostOptions = {}) {
  const input = parse(PostInput, raw);
  const { clientKey: key, ...payload } = input;
  // 派钟选的房间（v0.7.16）、按哪张预约派（8.0.8）也算进摘要：同一个操作编号换了房间、预约重发会被拒绝；都没有时摘要与升级前完全相同
  const spaceId = options.session?.dispatch?.spaceId;
  const bookingId = options.session?.dispatch?.bookingId;
  // 送到客房（8.0.20 客房点餐）也算进摘要——只算提交上来的「送到客房」，不算查出来的房号；没有时摘要与升级前完全相同
  const requestHash = hashRequest({
    visitId,
    ...payload,
    ...(spaceId === undefined ? {} : { spaceId }),
    ...(bookingId === undefined ? {} : { bookingId }),
    ...(options.toRoom ? { toRoom: true } : {}),
    ...(options.toTable?.sessionId ? { tagTable: options.toTable.sessionId } : {}),
    ...(options.toTable?.buffetTableId ? { deliverTable: options.toTable.buffetTableId } : {}),
  });
  // 补录纸质单：明细按纸质单上的实际时间登记（营业日按实际时间归属）；带出单员的是补单（8.2.3），只有挂账能补单
  const backfill = resolveBackfill(input.backfill, ctx.actor, undefined, 'charges');
  await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    // 查过编号以后才核对：入过账的原样重提拿回第一次的结果，不因为权限后来被收走而被拒
    if (input.customLines.length > 0) assertCanCustomAmount(ctx.actor);
    await options.before?.(tx);
    return (await postChargesTx(tx, deps, visitId, input, { key, requestHash, backfill }, ctx, options)).visitId;
  });
  return getVisit(deps.sql, visitId, deps.config.timezone);
}

/**
 * 挂账（调用方的事务里；前台、点单页、钟房经 postCharges 的幂等外壳调用，小程序扫码点餐经 mp-entries.ts 调用，
 * 平板点餐经 emenu/core.ts 调用（8.0.10：经办人是输点单密码的服务员））。
 * 锁：来访 → 账单 →（技师队列 → 钟单 → 技师状态）→ 沽清 → 出品单
 */
export async function postChargesTx(tx: Tx, deps: Deps, visitId: number, input: PostInputParsed, meta: PostTxMeta, ctx: OpContext, options: PostOptions = {}): Promise<PostResult> {
  const { key, requestHash, backfill, channel } = meta;
  if (input.noKitchen && !options.supplement) throw badRequest('这个入口不能用「不出厨房单」（只有收银台补单可以）', { field: 'noKitchen' });
  // 升级前在途的 techLater（1205-08）按 techNone 记：收银台一律不派钟（店主 2026-12-16）
  const techNone = input.techNone === true || input.techLater === true;
  if (techNone && !options.supplement) throw badRequest('这个入口要选技师（只有收银台补单可以只记账、不派钟）', { field: input.techNone ? 'techNone' : 'techLater' });
  // 收银台补单选了技师的直接记成已下钟、算提成：等于钟房的派钟 + 上钟 + 下钟一步做完，所以要有钟房派钟的权限
  // （Codex 安全审查 ce09ae4 的 P1：只有「前台操作」的部门员工不能凭空给技师记钟）。补录纸质单另按补录权限核对（resolveBackfill）
  if (input.noKitchen && !backfill && input.lines.some((l) => l.technicianId != null) && !can(ctx.actor, 'technician.dispatch')) {
    throw forbidden('补单选技师要有「钟房派钟」权限（记成已做完的钟单算提成）；没有的请不选技师、只记账，或请钟房补派');
  }
  const at = backfill?.at ?? ctx.at ?? new Date();
  // ③ 来访 → 账单
  const visit = (await lockVisits(tx, [visitId])).get(visitId)!;
  // 结账锁单（8.3.27 I04）：客人核对过账单以后什么都不能再挂（含异常处置的加收），要挂先解锁。写明是谁刚结了账、锁了单（防并发 BK15）
  await assertVisitAddable(tx, visit, ctx, { at: ctx.at ?? new Date(), timeZone: deps.config.timezone });
  // 锁牌外出（8.2.7）：客人外出、牌锁着期间不能挂账；发牌后的异常处置（加收）照旧能记
  if (meta.opType !== 'visit_incident') await assertNotAwayLocked(tx, visit.id);
  if (channel && Number(visit.memberId) !== channel.memberId) {
    throw conflict('VISIT_CHANGED', '这张手牌刚刚换了客人，请重新下单');
  }
  if (backfill) await assertAfterVisits(tx, at, [visit.id], 'charges', deps.config.timezone);
  const [bill] = await tx<{ id: number; status: string; amountCents: number; lineCount: number }[]>`
    SELECT id, status, amount_cents, line_count FROM bills WHERE id = ${visit.billId} FOR UPDATE`;
  if (bill!.status !== 'open') throw conflict('BILL_CLOSED', '账单已结束，不能再挂账');
  // 送到客房：来访锁住以后才查住哪间（读入住单不加锁）；没在住的在这里拒绝
  const toTable = await options.toTable?.at(tx);
  const deliverTo = meta.deliverTo ?? (options.toRoom ? await options.toRoom(tx) : toTable?.name);
  // 项目价格以服务端为准，按所选价格档计价；只限某一性别的项目（如私汤木桶浴仅女宾）按客人分区核对
  const items = await loadPricedItems(
    tx,
    input.lines.map((l) => l.itemId),
  );
  // 技师（v0.7.0）：功能开启时，需要技师的项目记下技师与点钟 / 轮钟；价格跟等级时按技师等级取价
  const techRules = await loadTechnicianRules(tx);
  const techs = await loadTechnicians(
    tx,
    input.lines.flatMap((l) => (l.technicianId === undefined ? [] : [l.technicianId])),
  );
  // 餐饮（S5 第一步）：功能开启时，挂在出品档口上的菜记在「餐饮」，同时建出品单进厨房（8.1.39：按这一刻的档口时段选档口）
  const clock = { at, timeZone: deps.config.timezone };
  const stations = await kitchenStationsOf(
    tx,
    input.lines.map((l) => l.itemId),
    clock,
  );
  // 发卡台「加项目」（8.1.17 BW-3）：这一单进厨房的菜按出品口的下单权限核对，有一道不行整单拒绝（403 OUTLET_FORBIDDEN）；只读、不加锁
  if (options.outlets) await assertOrderOutlets(tx, ctx.actor, [...stations.keys()]);
  type Line = {
    itemId: number | null;
    name: string;
    tier: PriceTier | null;
    unitPrice: number;
    quantity: number;
    amount: number;
    source: BillSource;
    technicianId: number | null;
    callType: CallType | null;
    techText: string | null;
    /** 挂账时技师的星级（8.2.2，提成按星级取规则用） */
    techStar: number | null;
    /** 只记账、不派钟（1206-01）：补单台没选技师的技师项目 */
    noDispatch: boolean;
    stationId: number | null;
    note: string;
    /** 加料（8.1.17）：同一次挂账里主菜那一行的下标 */
    addonOf: number | null;
    /** 套餐（8.1.17 BW7）：这一份含的几样（拆子项单、扣子项的沽清） */
    parts: ComboPartPlan[] | null;
    /** 单双钟加钟选择（迁移 686）：加单钟 / 加双钟；非加钟或未区分时为空 */
    clockExtendMode: ExtendMode | null;
    /** 计划总时长（分钟，迁移 686）：用于双钟加单钟半时长等；空时按项目默认时长×数量 */
    plannedMinutes: number | null;
  };
  const hasExtendMode = input.lines.some((l) => l.extendMode !== undefined);
  if (hasExtendMode && options.session?.extendId === undefined) {
    throw unprocessable('EXTEND_MODE_NOT_EXTENSION', '单双钟加钟方式只能用于加钟');
  }
  const clockRulesForExtend = hasExtendMode ? await loadClockroomRules(tx) : null;
  // 单双钟（店主 2026-12-15）：项目标了钟型的按标的，没标的按时长与分界（itemClockCategory）；只读，不加锁
  const extendItems = hasExtendMode
    ? new Map(
        (
          await tx<{ id: number; durationMinutes: number | null; clockKind: ClockKind | null }[]>`
            SELECT id, duration_minutes, clock_kind FROM service_items WHERE id IN ${tx([...new Set(input.lines.map((l) => l.itemId))])}`
        ).map((r) => [Number(r.id), r]),
      )
    : null;
  /**
   * 加钟（挂到上钟中的钟单）：只能加钟单本身的项目（店主 2026-12-15 做法二），价格档跟原钟单走、由 extensionLine 定好带来，
   * 不按技师此刻的等级改档（店主 2026-12-15「客人做的专业就只能按自己做的项目价格加」）。原钟单没有档位的旧数据照原来按技师等级核对
   */
  const extending = options.session?.extendId !== undefined;
  const lines: Line[] = [];
  // 8.1.39：现场定价、称重的那几行（写进出品单备注与审计）
  const priceNotes = new Map<number, string>();
  const priceModeDetails: Record<string, unknown>[] = [];
  for (const l of input.lines) {
    const item = items.get(l.itemId);
    if (item?.gender && item.gender !== visit.zone) {
      throw unprocessable('ITEM_GENDER', `「${item.name}」仅限${ZONE_LABELS[item.gender].title}，这位客人是${ZONE_LABELS[visit.zone].title}`);
    }
    const withTech = !!item && techRules.enabled && item.technicianRequired;
    let tier = l.tier;
    let tech: { id: number; techNo: string; name: string; star: number | null } | null = null;
    if (item && l.technicianId !== undefined) {
      if (!techRules.enabled) throw unprocessable('TECHNICIAN_DISABLED', '技师功能已关闭，请刷新页面后重新登记');
      if (!item.technicianRequired) throw unprocessable('TECHNICIAN_NOT_NEEDED', `「${item.name}」不需要技师，请刷新页面后重新登记`);
      const t = techs.get(l.technicianId);
      if (!t) throw notFound('技师不存在，请刷新后重新选择');
      // 加钟带着原钟单的档位：技师上钟以后改了等级也照原档加（客人做的专业就按专业价加），等级只在新派的钟上起作用
      const keepTier = extending && l.tier !== undefined;
      const why = canServe(t, item, techRules.tierByGrade && !keepTier);
      if (why) throw unprocessable('TECHNICIAN_UNAVAILABLE', `${t.techNo} 号 ${t.name}：${why}，请换一位技师`);
      const chosen = keepTier ? l.tier! : tierFor(t, item, l.tier ?? item.prices[0]!.tier, techRules.tierByGrade);
      if (l.tier && l.tier !== chosen) {
        throw conflict('TECHNICIAN_TIER', `${t.techNo} 号 ${t.name}是${gradeLabel(t.grade)}，「${item.name}」按${TECH_TIER_LABELS[chosen]}档计价，请刷新后重新确认`);
      }
      tier = chosen;
      tech = t;
    } else if (withTech && techRules.requireTechnician && !options.queued && !techNone) {
      throw unprocessable('TECHNICIAN_REQUIRED', `「${item!.name}」需要选技师与上钟方式（轮钟、点钟或扩钟）`);
    }
    const listed = priceLine(item, tier, l.quantity, '有项目已停用，请刷新后重新选择');
    const stationId = withTech ? null : (stations.get(l.itemId) ?? null);
    if (options.dining?.onlyKitchen && stationId === null) {
      throw unprocessable('DISH_NOT_KITCHEN', `「${item!.name}」不是点单的菜，请到前台登记`);
    }
    if (l.note && stationId === null) throw unprocessable('DISH_NOTE_NOT_ALLOWED', `「${item!.name}」不进厨房，不用写口味备注`);
    if ((l.hold || l.urgent || l.takeaway) && stationId === null) throw unprocessable('DISH_FLAG_NOT_ALLOWED', `「${item!.name}」不进厨房，不用标等叫、加急、打包`);
    // 8.1.39：时价 / 杂项、称重的菜按点的时候填的价、斤数计（小程序扫码点餐、平板电子菜单点不了，请服务员点）
    const mode = applyPriceMode(item!.priceMode, listed, l, { channel: !!channel || meta.deliverTo !== undefined });
    let priced = mode.line;
    let clockExtendMode: ExtendMode | null = null;
    let plannedMinutes: number | null = null;
    if (l.extendMode !== undefined && clockRulesForExtend) {
      const spec = extendItems?.get(l.itemId);
      const itemMinutes = spec?.durationMinutes ?? clockRulesForExtend.defaultMinutes;
      const clockKind = spec?.clockKind ?? null;
      const cat = itemClockCategory(itemMinutes, clockRulesForExtend.singleClockMaxMinutes, clockKind);
      if (cat === 'single' && l.extendMode === 'double') {
        throw unprocessable(
          'EXTEND_MODE_SINGLE_ONLY',
          `「${priced.name}」是单钟项目（${clockCategoryText(itemMinutes, clockRulesForExtend.singleClockMaxMinutes, clockKind)}），只能整个项目加：加单钟（原价、原时长）`,
        );
      }
      // 半价按客人这一档的价算（priced 已按原钟单的档位取价）：专业的加专业价的一半，资深的加资深价的一半
      const q = quoteExtension(itemMinutes, priced.unitPrice, l.extendMode, clockRulesForExtend.singleClockMaxMinutes, clockKind);
      clockExtendMode = q.mode;
      plannedMinutes = q.minutes * l.quantity;
      const suffix = cat === 'double' && q.mode === 'single' ? '（加单钟）' : '';
      const nextName = suffix ? `${priced.name.slice(0, 48 - suffix.length)}${suffix}` : priced.name;
      priced = { ...priced, name: nextName, unitPrice: q.unitPrice, amount: q.unitPrice * l.quantity };
    }
    if (mode.detail) priceModeDetails.push({ name: priced.name, ...mode.detail });
    priceNotes.set(lines.length, mode.note);
    lines.push({
      ...priced,
      source: withTech ? 'therapist' : stationId !== null ? 'dining' : 'bath',
      technicianId: tech?.id ?? null,
      callType: l.callType ?? null,
      techText: tech ? technicianText({ ...tech, callType: l.callType }) : null,
      techStar: tech?.star ?? null,
      // 1206-01：补单台没选技师的技师项目只记账、不派钟
      noDispatch: withTech && tech === null && techNone,
      stationId,
      note: l.note ?? '',
      addonOf: null,
      parts: null,
      clockExtendMode,
      plannedMinutes,
    });
  }
  // 8.2.4：选了档口的临时项目照常出厨房单（记在「餐饮」、建出品单；没有菜品，不扣沽清、不扣料）。只读档口，不加锁
  const customStations = await loadCustomStations(
    tx,
    input.customLines.flatMap((l) => (l.stationId === undefined ? [] : [l.stationId])),
  );
  if (options.outlets) {
    assertStationOutlets(
      ctx.actor,
      input.customLines.flatMap((l) => (l.stationId === undefined ? [] : [{ name: l.name, outlet: customStations.get(l.stationId)!.outlet }])),
    );
  }
  const customFlags = new Map<Line, KitchenFlags>();
  for (const l of input.customLines) {
    const stationId = l.stationId ?? null;
    if (l.note && stationId === null) throw unprocessable('DISH_NOTE_NOT_ALLOWED', `「${l.name}」不进厨房，不用写口味备注`);
    if ((l.hold || l.urgent || l.takeaway) && stationId === null) throw unprocessable('DISH_FLAG_NOT_ALLOWED', `「${l.name}」不进厨房，不用标等叫、加急、打包`);
    const quantity = l.quantity ?? 1;
    const line: Line = {
      itemId: null,
      name: l.name,
      tier: null,
      unitPrice: l.amount,
      quantity,
      amount: l.amount * quantity,
      source: stationId === null ? (options.customSource ?? 'bath') : 'dining',
      technicianId: null,
      callType: null,
      techText: null,
      techStar: null,
      noDispatch: false,
      stationId,
      note: l.note ?? '',
      addonOf: null,
      parts: null,
      clockExtendMode: null,
      plannedMinutes: null,
    };
    lines.push(line);
    customFlags.set(line, customFlagsOf(l));
  }
  // 8.1.17（docs/DISHES_V8117.md）：做法（分组、加价、必选）与加料（挂在主菜那一行上），点单页、桌台、平板与这里同一个核对；
  // 加价按份加进单价（明细上的单价、金额就是收的钱），做法与「配 主菜」写进出品单的备注。点单页、平板查必选，前台加项目、小程序扫码点餐不查
  const plans = await planDishLines(tx, input.lines, {
    strict: !!options.dining && !channel,
    isDish: (i) => lines[i]!.stationId !== null,
    nameOf: (id) => items.get(id)?.name ?? '这道菜',
  });
  plans.forEach((p, i) => {
    const line = lines[i]!;
    line.unitPrice += p.extra;
    line.amount = line.unitPrice * line.quantity;
    line.note = [priceNotes.get(i) ?? '', p.note].filter(Boolean).join('，');
    line.addonOf = p.addonOf;
    line.parts = p.parts;
  });
  const total = lines.reduce((s, l) => s + l.amount, 0);
  const expectedTotal = channel ? channel.expectedTotal : input.expectedTotal;
  if (expectedTotal !== null && total !== expectedTotal) {
    throw conflict('PRICE_CHANGED', '项目价格刚刚有调整，本次合计与确认时不同，请核对后重新确认', { total });
  }
  if (channel) {
    const quantity = lines.reduce((s, l) => s + l.quantity, 0);
    if (quantity > channel.maxQuantity || total > channel.maxTotal) {
      throw unprocessable('MP_ORDER_LIMIT', `一单最多 ${channel.maxQuantity} 份、¥${channel.maxTotal / 100}，这一单 ${quantity} 份、¥${total / 100}；多的请服务员点`, { quantity, total });
    }
  }
  // 别处正在给这张手牌结账：加单先问一句（防并发 BK13）
  await assertNotSettling(tx, { visitId: visit.id, ctx });
  // 重复下单提醒（防并发 BK7）：别处刚点过同样的先问一句；补录纸质单按纸上的时间记、异常处置的加收不问
  if (!backfill && meta.opType !== 'visit_incident') await assertNoRepeat(tx, { billId: bill!.id, where: '手牌', lines, extendId: options.session?.extendId, at, ctx });

  const date = await businessDate(tx, deps, at);
  // 钟单（v0.7.1）：每条技师明细建一张钟单（或加到正在上钟的钟单），排在来访、账单之后拿技师队列锁
  const techLines = lines.filter((l) => l.technicianId !== null);
  const sessionIds = new Map<Line, number>();
  if (techLines.length > 0) {
    const [tag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${visit.tagId}`;
    const ids = await attachSessions(tx, deps, {
      visitId: visit.id,
      tagCode: tag!.code,
      lines: techLines.map((l) => ({
        itemId: l.itemId!,
        quantity: l.quantity,
        technicianId: l.technicianId!,
        callType: l.callType!,
        // 客人点了档的带上（lines 的前几行就是 input.lines 那几行）；没点的不带，l.tier 是按技师定出来的，不算客人点的
        tier: input.lines[lines.indexOf(l)]?.tier,
        ...(l.plannedMinutes !== null ? { plannedMinutes: l.plannedMinutes } : {}),
        ...(l.clockExtendMode !== null ? { extendMode: l.clockExtendMode } : {}),
      })),
      date,
      at,
      actor: ctx.actor,
      // 收银台补单（店主 2026-12-16）：选了技师的记为已下钟、不进钟房；同时开着补录纸质单的按纸质单的时刻补录
      options: { ...options.session, backfill: !!backfill, supplement: !backfill && input.noKitchen === true },
    });
    techLines.forEach((l, i) => sessionIds.set(l, ids[i]!));
  } else if (options.session?.extendId !== undefined || options.session?.dispatch) {
    throw unprocessable('TECHNICIAN_REQUIRED', '派钟、加钟要选技师');
  }
  // 沽清（技师队列之后、建出品单之前）：今天还剩的份数不够整笔拒绝；补录纸质单的菜早已上过，不扣沽清。
  // 套餐的子项各扣各的（8.1.17 BW7，与单点的同一道菜合起来按项目 id 升序锁）
  const dishLines = lines.filter((l) => l.stationId !== null);
  // 临时项目（8.2.4，没有菜品）不扣沽清
  const menuDishes = dishLines.filter((l) => l.itemId !== null);
  // 收银台补单（8.2.33）的菜同样已经做过：不扣沽清、不进厨房
  const served = !!backfill || input.noKitchen === true;
  const limited = menuDishes.length > 0 && !served ? await takeDishLimits(tx, limitLinesOf(menuDishes.map((l) => ({ ...l, itemId: l.itemId! }))), date, clock) : new Set<number>();
  const lineIds = new Map<Line, number>();
  for (const l of lines) {
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO bill_lines (bill_id, source, item_id, tier, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at,
                              technician_id, call_type, session_id, addon_of, clock_extension, tech_star, clock_extend_mode, planned_minutes, no_dispatch, posted_login)
      VALUES (${bill!.id}, ${l.source}, ${l.itemId}, ${l.tier}, ${l.name}, ${l.unitPrice}, ${l.quantity}, ${l.amount}, ${key}, ${date},
              ${ctx.actor.id}, ${at}, ${l.technicianId}, ${l.callType}, ${sessionIds.get(l) ?? null},
              ${l.addonOf === null ? null : lineIds.get(lines[l.addonOf]!)!}, ${options.session?.extendId !== undefined && l.technicianId !== null}, ${l.techStar},
              ${l.clockExtendMode}, ${l.plannedMinutes}, ${l.noDispatch}, ${ctx.login ?? null})
      RETURNING id`;
    lineIds.set(l, row!.id);
  }
  // 8.3.46：下单时标的等叫、加急、打包（前几行是 input.lines 的那几行，临时项目在后面、标在自己那一行）；加料跟着主菜
  const flags = kitchenFlagsOf(
    input.lines,
    lines.slice(0, input.lines.length).map((l) => l.addonOf),
  );
  const flagOf = new Map([...flags.map((f, i) => [lines[i]!, f] as const), ...customFlags]);
  const orderNo = await createKitchenItems(tx, {
    visitId: visit.id,
    tableSessionId: null,
    deliverTo: channel?.deliverTo ?? deliverTo ?? '',
    lines: dishLines.map((l) => ({
      billLineId: lineIds.get(l)!,
      itemId: l.itemId,
      stationId: l.stationId!,
      quantity: l.quantity,
      note: l.note,
      limitTaken: l.itemId !== null && limited.has(l.itemId),
      ...kitchenPartsOf(l.parts, limited),
      ...(flagOf.has(l) ? { flags: flagOf.get(l)! } : {}),
    })),
    date,
    at,
    actor: ctx.actor,
    backfill: served,
    orderNote: input.orderNote,
    deliverRoom: input.deliverRoom,
    fromChannel: meta.deliverTo !== undefined || !!channel,
    buffetSessionId: toTable?.buffetSessionId,
  });
  await tx`
    UPDATE bills SET amount_cents = amount_cents + ${total}, line_count = line_count + ${lines.length} WHERE id = ${bill!.id}`;
  // 实时位置（v0.7.17）：客人在项目配的区域（几个不同区域按项目多的；补录的不记）
  await locateCharges(
    tx,
    visit.id,
    lines.map((l) => ({ lineId: lineIds.get(l)!, itemId: l.itemId })),
    { at, staffId: ctx.actor.id, backfill: !!backfill },
  );
  // 派钟马上上钟（或加钟）的钟单：技师与客人在钟单记的房间（记在消费之后，房间比项目的区域更准）
  for (const id of new Set(sessionIds.values())) await locateSession(tx, id, 'session_start', { at, staffId: ctx.actor.id, backfill: !!backfill });
  if (backfill) await recordBackfill(tx, backfill, { kind: 'charges', opKey: key, visitId: visit.id, businessDate: date, actor: ctx.actor });
  // 补单（8.2.3）：记下出单员（明细上标「补单 · 出单员」）
  if (backfill?.issuerId) await recordSupplement(tx, { opKey: key, visitId: visit.id, issuerId: backfill.issuerId, at, staffId: ctx.actor.id });
  // 水吧赠饮（店主 2026-12-13 WG1–WG8，取代 8.2.19 的首杯免费）：门票客人每 2 小时免一杯（挂到手牌上的入口都走）
  {
    const drinks = lines.flatMap((l) => (l.itemId !== null && l.source === 'dining' ? [{ lineId: lineIds.get(l)!, itemId: l.itemId, unitPrice: l.unitPrice, amount: l.amount }] : []));
    if (drinks.length) {
      const { applyFruitFree, applyWaterGift } = await import('../dining-meals');
      await applyWaterGift(tx, { visitId: visit.id, billId: visit.billId, date, at, opKey: key, staffId: ctx.actor.id, lines: drinks });
      await applyFruitFree(tx, { billId: visit.billId, date, at, opKey: key, staffId: ctx.actor.id, lines: drinks });
    }
    // 水吧取餐号（8.2.19）：这一单有水吧饮品的发一个当天的号（送到水吧档口的临时项目也算）。收银台补单、补录纸质单的已经做过、上过，不发号
    // （2026-12-04 收银需求 13：收银台下单等于补单，接待台、后厨档口不出单；原来厨房不出单，水吧照样叫号）
    const customWater = input.customLines.some((l) => l.stationId !== undefined && customStations.get(l.stationId)!.outlet === 'water');
    if (!served && (drinks.length || customWater)) {
      const { issuePickup } = await import('../dining-pickup');
      await issuePickup(tx, { orderNo, visitId: visit.id, date, at, itemIds: drinks.map((d) => d.itemId), customWater });
    }
  }
  // 畅玩券（店主 2026-12-10，WQ6）：新生乐园门票随门票结（记原价、折成 0；录了的那张票结账时一定收一张畅玩券）。只认后台设的那一项。
  // 单独买的畅玩卷（店主 2026-12-11，WQ15）同样随门票结、买单时核算：一份的那一行折成 0，结账时那张票收一张（按套餐收的不另收）；
  // 一次挂好几份的照价收（一张票最多配一张，多的不替客人猜是给哪张票的）。分几次各挂一份的，每份都折成 0、结账时按份数算：
  // 落在同一张票里的只配一张，多出来的照价收（ticket-pick.ts 的 passOf；转单转过来的同样，验收 2026-12-11 P1）
  {
    const passRules = await loadPlayPassRules(tx);
    const parkId = passRules.enabled ? passRules.parkItemId : null;
    const passId = passRules.enabled ? (passRules.passItemId ?? (await defaultPassItemId(tx))) : null;
    const parks = parkId === null ? [] : lines.filter((l) => l.itemId === parkId);
    const passes = passId === null ? [] : lines.filter((l) => l.itemId === passId && l.quantity === 1);
    if (parks.length || passes.length) {
      const cfg = await loadPlayPass(tx);
      const base = { visitId: visit.id, billId: visit.billId, date, at, opKey: key, staffId: ctx.actor.id };
      const zero = (ls: Line[], reason?: string) => zeroForPlayPass(tx, cfg, { ...base, lines: ls.map((l) => ({ lineId: lineIds.get(l)!, amount: l.amount })), ...(reason ? { reason } : {}) });
      if (parks.length) await zero(parks);
      // 规则里认出来的畅玩券必须就是这一项（价目表里有两个「畅玩」项目时只认那一个）
      if (passes.length && cfg.passItem?.id === passId) await zero(passes, MANUAL_PASS_REASON);
    }
  }
  if (!meta.keyless) await saveKey(tx, key, meta.opType ?? 'bill_post', requestHash, visit.id, ctx.actor.id);
  await writeAudit(tx, {
    staffId: ctx.actor.id,
    action: 'frontdesk_post',
    targetType: 'visit',
    targetId: visit.id,
    detail: {
      visitNo: visit.visitNo,
      total,
      lines: lines.map((l) => `${l.name}×${l.quantity}${l.techText ? `（${l.techText}）` : ''}${l.note ? `（${l.note}）` : ''}`),
      // 8.1.37：手动金额逐行记金额（以前只有名称×数量和合计）
      ...(input.customLines.length ? { manualLines: customAudit(input.customLines, customStations) } : {}),
      // 8.1.39：现场定价、称重的那几行（填的价、斤数、价目的价）
      ...(priceModeDetails.length ? { pricedOnSite: priceModeDetails } : {}),
      ...backfillDetail(backfill),
    },
    ip: ctx.ip,
    businessDate: date,
  });
  return {
    visitId: visit.id,
    orderNo,
    total,
    lines: lines.map((l) => ({ lineId: lineIds.get(l)!, itemId: l.itemId, name: l.name, unitPrice: l.unitPrice, quantity: l.quantity, amount: l.amount, note: l.note })),
  };
}

export const VoidInput = z.object({
  reason: z.string().trim().min(2, '请填写作废原因（至少 2 个字）').max(200, '原因最多 200 字'),
  /** 退超过小额上限的菜时值班经理及以上的当场授权（8.0.8，B02） */
  grantId: z.uuid('授权编号不正确').optional(),
  /** 退菜的责任岗位（8.1.15 块 B2：点单页退菜时选，记在审计里，不改明细表） */
  blame: VoidBlameField,
  /** 退主菜时连同它的加料一起退（8.1.17 BW8） */
  withAddons: WithAddonsField,
});

export async function voidLine(deps: Deps, lineId: number, raw: unknown, ctx: OpContext) {
  const input = parse(VoidInput, raw);
  const [peek] = await deps.sql<{ visitId: number }[]>`
    SELECT v.id AS visit_id FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE l.id = ${lineId}`;
  if (!peek) throw notFound('账单明细不存在');
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const at = ctx.at ?? new Date();
    // ③ 来访 → 账单 → 明细
    const visit = (await lockVisits(tx, [peek.visitId])).get(peek.visitId)!;
    assertOpen(visit);
    assertBillUnlocked(visit);
    await tx`SELECT id FROM bills WHERE id = ${visit.billId} FOR UPDATE`;
    const [line] = await tx<
      { id: number; name: string; source: string; quantity: number; amount: number; status: string; postedBy: number; postedAt: string; voidedByName: string | null; sessionId: number | null }[]
    >`
      SELECT l.id, l.name, l.source, l.quantity, l.amount, l.status, l.posted_by, l.posted_at, s.display_name AS voided_by_name, l.session_id
      FROM bill_lines l LEFT JOIN staff s ON s.id = l.voided_by WHERE l.id = ${lineId} FOR UPDATE OF l`;
    if (line!.status === 'voided') {
      throw conflict('ALREADY_VOIDED', `这项明细已由${line!.voidedByName ?? '其他人'}作废，不会重复冲减`);
    }
    // 第 3 批 3b（Codex 安全审查 #686）：房间计费单挂的房费不能单条作废——房间结束以后计费单已经收尾，作废了没人补回来。
    // 开始计费不久的在房态「撤销计费」（超过 15 分钟要值班经理及以上），要少收用免房费或单项打折（都留痕）
    const [runFee] = await tx<{ runId: number }[]>`SELECT run_id FROM room_fee_charges WHERE bill_line_id = ${line!.id} AND run_id IS NOT NULL LIMIT 1`;
    if (runFee) {
      throw unprocessable('ROOM_FEE_RUN_LINE', `「${line!.name}」是房间计费单挂的房费，不能单条作废：开始计费不久的到房态点「撤销计费」；要少收请用免房费或单项打折`);
    }
    // 8.1.17（BW8）：退主菜带加料——主菜那一行之后按 id 升序锁它没退的加料行
    const addons = input.withAddons ? await lockAddonLines(tx, line!.id) : [];
    // 8.0.8（B02）：餐饮的菜小额直接退；超过的经理、当场授权或本人 15 分钟内（其他明细照旧）
    const approval = await authorizeLineVoid(tx, { line: line!, actor: ctx.actor, at, grantId: input.grantId, what: '这项明细' });
    await tx`
      UPDATE bill_lines SET status = 'voided', void_reason = ${input.reason}, voided_by = ${ctx.actor.id}, voided_at = ${at}
      WHERE id = ${line!.id}`;
    await tx`UPDATE bills SET amount_cents = amount_cents - ${line!.amount}, line_count = line_count - 1 WHERE id = ${visit.billId}`;
    // 技师明细：钟单按剩下的钟数改，一条不剩时钟单作废、技师按规则回到原位（明细 → 技师队列 → 钟单）
    if (line!.sessionId !== null) {
      await lockQueue(tx);
      await syncSessionAfterVoid(tx, deps, line!.sessionId, input.reason, ctx.actor, at);
    }
    // 餐饮明细（退菜）：出品单改为已退，扣过沽清的按原份数加回
    await cancelKitchenItem(tx, line!.id, `退菜：${input.reason}`, ctx.actor, at);
    // 8.2.8（Codex 安全审查）：餐厅入口的餐费作废了，这一餐带出来的自助折扣一并撤下（不然餐费、菜都成了 0）
    await revokeBuffetOfMeal(tx, { mealLineId: line!.id, billId: visit.billId, staffId: ctx.actor.id, at });
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_void',
      targetType: 'visit',
      targetId: visit.id,
      detail: { visitNo: visit.visitNo, lineId: line!.id, name: line!.name, quantity: line!.quantity, amount: line!.amount, reason: input.reason, blame: input.blame, ...approval },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
    await voidAddonLines(tx, addons, {
      billId: visit.billId,
      main: line!,
      mainApproval: approval,
      reason: input.reason,
      actor: ctx.actor,
      at,
      businessDate: await businessDate(tx, deps, at),
      ip: ctx.ip,
      audit: { action: 'frontdesk_void', targetType: 'visit', targetId: visit.id, detail: { visitNo: visit.visitNo, blame: input.blame } },
    });
  });
  return getVisit(deps.sql, peek.visitId, deps.config.timezone);
}

/**
 * 转单带走免费的饮品、水果（试营业前排查，2026-12-31）：原来一律拒「打过单项折扣，请先恢复原价」，自动免的又恢复不了，赠的那一杯挂错手牌就转不走。
 * 果吧免费的照原样免。水吧赠饮按收的那张手牌重新算：照这一杯下单的时刻，那位客人轮得到就免，轮不到（没门票、几小时内免过）照价；
 * 原手牌少了这一杯赠的，等于没送，下一单照免（WG6，与作废一样）
 */
async function moveFreeCups(
  tx: Tx,
  a: {
    lineIds: number[];
    movedTo: Map<number, number>;
    lines: { id: number; itemId: number | null; unitPrice: number; amount: number; postedAt: Date | string }[];
    to: { id: number; billId: number };
    date: string;
    at: Date;
    key: string;
    staffId: number;
  },
) {
  const free = await tx<{ lineId: number; rule: 'water_gift' | 'first_cup' | 'buffet'; finalAmount: number }[]>`
    SELECT d.line_id, d.rule, d.final_amount FROM bill_line_discounts d
    WHERE d.line_id IN ${tx(a.lineIds)} AND d.status = 'active' AND d.tier = 'auto' AND ${isFreeCup(tx)} ORDER BY d.line_id`;
  const base = { billId: a.to.billId, date: a.date, opKey: a.key, staffId: a.staffId };
  for (const f of free) {
    const old = a.lines.find((l) => Number(l.id) === Number(f.lineId))!;
    const lineId = a.movedTo.get(Number(f.lineId))!;
    if (f.rule === 'buffet') {
      await insertAutoDiscount(tx, { ...base, lineId, amount: old.amount, finalAmount: Number(f.finalAmount), rule: 'buffet', reason: FREE_FRUIT_REASON, at: a.at });
    } else if (old.itemId !== null) {
      await applyWaterGift(tx, { ...base, visitId: a.to.id, at: new Date(old.postedAt), lines: [{ lineId, itemId: Number(old.itemId), unitPrice: old.unitPrice, amount: old.amount }] });
    }
  }
}

/**
 * 转单带走随门票结的那几行（畅玩券，店主 2026-12-11 WQ21）：原来那一行作废（折扣跟着作废的行不再算），在那张手牌上按原来的原因重新折成 0；
 * 结账时顺着转单记录（bill_line_moves）找回最初那一行的使用单、挂上的时间（play-pass-data.ts，使用单的计费只追加、不改指向）；
 * 那张手牌没选票种、规则此刻不生效的不折（照价收，与 R39 一致）。调用方已按「来访 → 账单 → 明细」锁好
 */
async function moveZeroedForPlayPass(
  tx: Tx,
  a: { lineIds: number[]; movedTo: Map<number, number>; lines: { id: number; amount: number }[]; to: { id: number; billId: number }; date: string; at: Date; key: string; staffId: number },
) {
  const zeroed = await tx<{ lineId: number; reason: string }[]>`
    SELECT line_id, reason FROM bill_line_discounts
    WHERE line_id IN ${tx(a.lineIds)} AND status = 'active' AND tier = 'auto' AND rule = 'play_pass' ORDER BY line_id`;
  if (zeroed.length === 0) return;
  const amountOf = new Map(a.lines.map((l) => [Number(l.id), l.amount]));
  const byReason = new Map<string, { lineId: number; amount: number }[]>();
  for (const z of zeroed) {
    const oldId = Number(z.lineId);
    const newId = a.movedTo.get(oldId)!;
    byReason.set(z.reason, [...(byReason.get(z.reason) ?? []), { lineId: newId, amount: amountOf.get(oldId)! }]);
  }
  const cfg = await loadPlayPass(tx);
  for (const [reason, lines] of byReason) {
    await zeroForPlayPass(tx, cfg, { visitId: a.to.id, billId: a.to.billId, date: a.date, at: a.at, opKey: a.key, staffId: a.staffId, lines, reason });
  }
}

export const MoveLinesInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  lineIds: z.array(z.number().int().positive(), '请选择要转的明细').min(1, '请选择要转的明细').max(MAX_MOVE_LINES, `一次最多转 ${MAX_MOVE_LINES} 条`),
  toTagCode: z
    .string('请填写转到哪张手牌')
    .transform((v) => normalizeTagCode(v))
    .pipe(z.string().min(1, '请填写转到哪张手牌').regex(TAG_CODE_PATTERN, '牌号格式不正确（例如 A023、1088）')),
  reason: z.string('请填写转单原因').trim().min(2, '请填写转单原因（至少 2 个字）').max(100, '原因最多 100 字'),
});

/**
 * 转单（v0.7.6）：挂错手牌时，把在店客人账单上的一条或几条有效明细转到另一位在店客人的手牌上。
 * 原明细作废（原因写明转到哪张手牌），目标账单新增一条同样的明细（来源、项目、名称、档位、单价、数量、技师不变，
 * 挂账人记办理的人），并记下转单记录。权限与作废明细相同（自己挂的、规定分钟内；其他由有「前台更正」的岗位）。
 * 房费（随入住单走）、钟房派的钟（有钟单）、门票不能转。餐饮的菜 8.1.39 起能转（R11）：出品单跟着改指向新手牌的明细与来访，
 * 厨房照常出、送到新手牌的客人；主菜带着它没退的加料一起转（加料不能单独转）。
 * 加锁：两位客人的来访（id 升序）→ 账单（id 升序）→ 明细（id 升序）
 */
export async function moveLines(deps: Deps, raw: unknown, ctx: OpContext) {
  const input = parse(MoveLinesInput, raw);
  const lineIds = [...new Set(input.lineIds)].sort((a, b) => a - b);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ ...payload, lineIds });
  const peek = await deps.sql<{ visitId: number }[]>`
    SELECT DISTINCT v.id AS visit_id FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE l.id IN ${deps.sql(lineIds)}`;
  if (peek.length === 0) throw notFound('账单明细不存在');
  if (peek.length > 1) throw badRequest('一次只能转同一位客人账单上的明细');
  const fromVisitId = peek[0]!.visitId;
  await runIdempotent(deps, { key, opType: 'line_move', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const [target] = await tx<{ id: number; tagId: number }[]>`
      SELECT v.id, v.tag_id FROM visits v JOIN hand_tags t ON t.id = v.tag_id WHERE t.code = ${input.toTagCode} AND v.status = 'open' AND t.store_id = ${currentStoreId()}`;
    if (!target) throw conflict('TAG_NOT_IN_STORE', `手牌 ${input.toTagCode} 没有在店客人，请核对牌号`);
    if (target.id === fromVisitId) throw badRequest(`这些明细就在手牌 ${input.toTagCode} 上，不用转`);
    // 来访（id 升序）→ 账单（id 升序）→ 明细（id 升序）
    const visits = await lockVisits(tx, [fromVisitId, target.id]);
    const from = visits.get(fromVisitId)!;
    const to = visits.get(target.id)!;
    assertOpen(from);
    assertOpen(to);
    // 读到目标客人之后、锁好之前，这位客人可能刚在别的终端换了牌：牌号对不上就拒绝，不把明细转给已不在这张牌上的客人
    if (to.tagId !== target.tagId) throw conflict('TAG_CHANGED', `手牌 ${input.toTagCode} 刚刚换过牌，请刷新后重新填写转到哪张手牌`);
    // 8.2.7：锁牌外出的客人不能挂账，转单转进去也一样；8.3.27：锁了单的转出、转入都不行
    assertBillUnlocked(from);
    await assertVisitWritable(tx, to.id, input.toTagCode);
    const bills = await tx<{ status: string }[]>`SELECT status FROM bills WHERE id IN ${tx([from.billId, to.billId])} ORDER BY id FOR UPDATE`;
    if (bills.some((b) => b.status !== 'open')) throw conflict('BILL_CLOSED', '账单已结束，不能再转单');
    const lines = await tx<
      {
        id: number;
        billId: number;
        source: BillSource;
        itemId: number | null;
        tier: PriceTier | null;
        name: string;
        unitPrice: number;
        quantity: number;
        amount: number;
        status: string;
        postedBy: number;
        postedAt: string;
        technicianId: number | null;
        callType: CallType | null;
        sessionId: number | null;
        ticketTypeId: number | null;
        gender: 'male' | 'female' | null;
        addonOf: number | null;
        clockExtension: boolean;
        techStar: number | null;
      }[]
    >`
      SELECT l.id, l.bill_id, l.source, l.item_id, l.tier, l.name, l.unit_price, l.quantity, l.amount, l.status, l.posted_by, l.posted_at,
             l.technician_id, l.call_type, l.session_id, l.ticket_type_id, si.gender, l.addon_of, l.clock_extension, l.tech_star
      FROM bill_lines l LEFT JOIN service_items si ON si.id = l.item_id
      WHERE l.id IN ${tx(lineIds)} ORDER BY l.id FOR UPDATE OF l`;
    if (lines.length !== lineIds.length || lines.some((l) => l.billId !== from.billId)) throw notFound('有明细不存在，请刷新后重试');
    const rules = await loadFrontdeskRules(tx);
    // 8.2.8（Codex 审查）：餐厅入口登记的餐费跟着那一次进餐登记（自助资格、厨房自检都认它），不能转；挂错了作废后在餐厅入口重新登记
    const mealLines = new Set((await tx<{ lineId: number }[]>`SELECT line_id FROM meal_entries WHERE line_id IN ${tx(lineIds)}`).map((r) => Number(r.lineId)));
    for (const l of lines) {
      if (l.status !== 'active') throw conflict('ALREADY_VOIDED', `「${l.name}」已作废，不能再转`);
      if (mealLines.has(Number(l.id))) throw unprocessable('LINE_NOT_MOVABLE', `「${l.name}」是餐厅入口登记的餐费，不能转；挂错了请作废后在餐厅入口给那位客人重新登记`);
      if (l.source === 'room') throw unprocessable('LINE_NOT_MOVABLE', `「${l.name}」是房费，随入住单走，不能转`);
      // 8.1.39（R11）：餐饮的菜能转；加料跟着主菜走
      if (l.addonOf !== null && !lineIds.includes(l.addonOf)) throw unprocessable('LINE_NOT_MOVABLE', `「${l.name}」是加料，请连同它的主菜一起转`);
      if (l.sessionId !== null) throw unprocessable('LINE_NOT_MOVABLE', `「${l.name}」是钟房派的钟（有钟单），不能转；请在钟房处理`);
      if (l.ticketTypeId !== null) throw unprocessable('LINE_NOT_MOVABLE', `「${l.name}」是门票，不能转`);
      if (l.gender && l.gender !== to.zone) {
        throw unprocessable('ITEM_GENDER', `「${l.name}」仅限${ZONE_LABELS[l.gender].title}，手牌 ${input.toTagCode} 是${ZONE_LABELS[to.zone].title}`);
      }
      assertCanFix(ctx.actor, l.postedBy, l.postedAt, rules, at, `「${l.name}」`);
    }
    // 单项打过折的（8.2.1）：折扣跟着这一行在原账单上，转过去会变回原价；先恢复原价再转（到那张手牌上再打）。
    // 随门票结（畅玩券，店主 2026-12-11 WQ21）的那几行不用：没法恢复原价，转过去在那张手牌上照样随门票结（下面重新折）；免费的饮品、水果同理
    const discounted = await tx<{ name: string }[]>`
      SELECT l.name FROM bill_line_discounts d JOIN bill_lines l ON l.id = d.line_id
      WHERE d.line_id IN ${tx(lineIds)} AND d.status = 'active' AND NOT (d.tier = 'auto' AND (d.rule = 'play_pass' OR ${isFreeCup(tx)})) LIMIT 1`;
    if (discounted.length) throw unprocessable('LINE_NOT_MOVABLE', `「${discounted[0]!.name}」打过单项折扣，请先在收银台恢复原价再转，转过去以后再打`);
    // 主菜转了、它没退的加料没选的：一起选上（不然加料留在原手牌、挂着已经转走的主菜）
    const left = await tx<{ name: string }[]>`
      SELECT name FROM bill_lines WHERE addon_of IN ${tx(lineIds)} AND status = 'active' AND NOT (id IN ${tx(lineIds)}) LIMIT 1`;
    if (left.length) throw unprocessable('LINE_NOT_MOVABLE', `主菜的加料「${left[0]!.name}」也要一起转，请一起选上`);
    const date = await businessDate(tx, deps, at);
    const [fromTag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${from.tagId}`;
    const voidReason = `转到手牌 ${input.toTagCode}：${input.reason}`;
    // 出品单跟着走（迁移 312 只在这个事务里放开改指向）；主菜在前（id 升序），加料挂到转过去的主菜上
    if (lines.some((l) => l.source === 'dining')) await tx`SELECT set_config('yuzu.kitchen_transfer', 'on', true)`;
    const movedTo = new Map<number, number>();
    const total = lines.reduce((t, l) => t + l.amount, 0);
    for (const l of lines) {
      await tx`
        UPDATE bill_lines SET status = 'voided', void_reason = ${voidReason}, voided_by = ${ctx.actor.id}, voided_at = ${at} WHERE id = ${l.id}`;
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO bill_lines (bill_id, source, item_id, tier, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at,
                                technician_id, call_type, addon_of, clock_extension, tech_star)
        VALUES (${to.billId}, ${l.source}, ${l.itemId}, ${l.tier}, ${l.name}, ${l.unitPrice}, ${l.quantity}, ${l.amount}, ${key}, ${date},
                ${ctx.actor.id}, ${at}, ${l.technicianId}, ${l.callType}, ${l.addonOf === null ? null : (movedTo.get(l.addonOf) ?? null)},
                ${l.clockExtension}, ${l.techStar})
        RETURNING id`;
      movedTo.set(l.id, row!.id);
      if (l.source === 'dining') {
        await tx`UPDATE kitchen_items SET bill_line_id = ${row!.id}, visit_id = ${to.id} WHERE bill_line_id = ${l.id}`;
      }
      await tx`
        INSERT INTO bill_line_moves (op_key, from_line_id, to_line_id, from_visit_id, to_visit_id, reason, operator_id, business_date, created_at)
        VALUES (${key}, ${l.id}, ${row!.id}, ${from.id}, ${to.id}, ${input.reason}, ${ctx.actor.id}, ${date}, ${at})`;
    }
    await tx`UPDATE bills SET amount_cents = amount_cents - ${total}, line_count = line_count - ${lines.length} WHERE id = ${from.billId}`;
    await tx`UPDATE bills SET amount_cents = amount_cents + ${total}, line_count = line_count + ${lines.length} WHERE id = ${to.billId}`;
    await moveZeroedForPlayPass(tx, { lineIds, movedTo, lines, to, date, at, key, staffId: ctx.actor.id });
    await moveFreeCups(tx, { lineIds, movedTo, lines, to, date, at, key, staffId: ctx.actor.id });
    await saveKey(tx, key, 'line_move', requestHash, from.id, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'frontdesk_move',
      targetType: 'visit',
      targetId: from.id,
      detail: { visitNo: from.visitNo, from: fromTag!.code, to: input.toTagCode, toVisitNo: to.visitNo, total, lines: lines.map((l) => `${l.name}×${l.quantity}`), reason: input.reason },
      ip: ctx.ip,
      businessDate: date,
    });
    return from.id;
  });
  return getVisit(deps.sql, fromVisitId, deps.config.timezone);
}
