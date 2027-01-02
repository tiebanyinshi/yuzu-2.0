// 点餐系统 · 平板电子菜单（8.0.10，docs/EMENU.md）：设置、图片、平板上看到的菜单、按手牌找客人、下单、结果待确认的查回与作废。
//
// 钱只在账单明细里：平板下单就是给客人挂账，与点单页、小程序扫码点餐同一条路径（frontdesk/bills.ts 的 postChargesTx，
// 同一个事务里扣沽清、建出品单、写操作编号），这里另写一行点餐单（emenu_orders：桌号、人数、备注、确认的服务员、哪台平板）。
// 经办人是输点单密码的那位服务员（emenu/pins.ts），不是平板登录的账号。
//
// 加锁（docs/LOCKING.md 第 6 节，店主 2027-01-02 起）：点单密码在事务外核对（不加锁）；带手牌的单 操作编号 → 桌台 → 开台 → 来访 → 账单 → 沽清
// → 出品单，写操作编号前照旧与「确认作废」串行（业务类型 bill_post）。读电子菜单的分类、版面、菜品都不加锁。
// 平板免密选区点单（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md）：选桌、填手牌都只读，下单这一刻才开台（没开的话）、记账、出单，一笔做完：
//   · 收费区的桌：整单照原价记在客人手牌上；
//   · 自助桌：自助菜品记这张桌的账单、折成 0，餐厅的酒水照原价记在客人手牌上（buffet-drinks.ts）；
//   · 自助桌只填桌号、没填手牌的（断网补单、升级时还开着的旧页面，餐厅第 3 批）：记在这张桌的账单上，业务类型 table_post，不收酒水。

import { sniffImage } from '../../lib/image-type';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { minuteOfDay } from '@shared/business-date';
import { defaultTier, type TierPrice } from '@shared/catalog';
import { diningOutletsOf, diningSlotOf, MAX_BILL_LINE_QUANTITY, MAX_TABLE_NAME, type DiningOutlet, type DiningOutletDef } from '@shared/dining';
import { canOrderSlot } from '@shared/dining-v8115';
import { cupLines } from '@shared/drink-cups';
import { inWindow, type DishWindow } from '@shared/dining-v8139';
import { BAR_OUTLETS, isSalePeriod, normalizeSalePeriods, type BarHours } from '@shared/menu-rules';
import type { MealPeriod } from '@shared/dining-meals';
import { can } from '@shared/permissions';
import {
  composeEmenuNote,
  DEFAULT_EMENU_RULES,
  emenuImageUrl,
  EMENU_IMAGE_BASE64_MAX,
  EMENU_IMAGE_MAX_PIXELS,
  EMENU_IMAGE_MAX_SIDE,
  EMENU_MAX_CUSTOM_NOTE,
  EMENU_MAX_DISH_NOTE,
  EMENU_MAX_GUESTS,
  EMENU_MAX_IMAGE_BYTES,
  EMENU_MAX_LINES,
  EMENU_MAX_NOTE,
  EMENU_MAX_OPTION_LENGTH,
  matchByDigits,
  matchTable,
  type EmenuCategoryView,
  type EmenuDishView,
  type EmenuGuest,
  type EmenuTableCheck,
  type EmenuLayout,
  type EmenuMenu,
  type EmenuOpLookup,
  type EmenuOrderedLine,
  type EmenuOrderResult,
  type EmenuPageView,
  type EmenuRules,
  type EmenuComboSwapPart,
  type EmenuSpecOptions,
  type EmenuSpecState,
  type EmenuDishAdmin,
} from '@shared/emenu';
import { normalizeTagCode } from '@shared/frontdesk';
import { hasCrops, type EmenuCrops } from '@shared/emenu-crops';
import { tabletMealAt } from '@shared/emenu-menus';
import { formatYuan } from '@shared/money';
import { isUniqueViolation, type Db, type Sql, type Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import { clockIn } from '../../lib/dates';
import type { Actor, Deps, OpContext } from '../../lib/context';
import { AppError, badRequest, conflict, notFound, unprocessable } from '../../lib/errors';
import { isFenced } from '../../lib/fences';
import { hashRequest } from '../../lib/idempotency';
import { imageSize } from '../../lib/image-size';
import { cents, parse, positiveCents } from '../../lib/validate';
import { loadDiningRules, saleFields } from '../dining';
import { cleanupQuarantinedAfterCommit, placeBufferBlob, readBlobBuffer, registerBlobObject, withBlobGcSharedLock } from '../blobs';
import { assertOrderOutlets } from '../dining-order-v8115';
import { waterItemIds } from '../dining-pickup';
import { DishLineFields } from '../dish-lines';
import { comboRemainingOf, dishOptionsOf } from '../dish-options';
import { postChargesTx } from '../frontdesk/bills';
import { businessDate, runIdempotent, saveKey } from '../frontdesk/common';
import { abandonFrontdeskOp } from '../frontdesk/visits';
import { pricesColumn } from '../pricing';
import { resolveWaiter } from './pins';
import { settingRow, type SettingSource } from '../../lib/store-settings';
import { currentStoreId } from '../../lib/store-context';
import { studioPublishedRef } from '../studio/published';
import { activeBuffetAreas, sessionKindFor } from '../buffet-tables';
import { assertDishLocations, itemsBlockedAt } from '../dish-locations';
import { tabletMenuId } from './tablet-menu';
import { assertMenuCovers, openSessionAt, orderMenuId, tabletMeal, tablePlaceOf, tableRevisionOf } from './tablet-tables';
import { lockDrinkGuest, postBuffetSplitTx, type DrinkGuest } from '../buffet-drinks';
import { extraChargeItems } from '../extra-charge';
import { openTagTableOf } from '../tag-tables';
import { assertNotParked, assertSessionOpen, assertTablesEnabled, lockSessions, lockTableForOpen, openSessionTx, postSessionLinesTx, type LockedSession } from '../tables';
import { assertTableUsable } from '../tables-v8115';
import { derivedKey } from '../../lib/derived-key';

// ───────────────────────── 设置 ─────────────────────────

/** 库里存着的整数被存成了文字（如 "12"）：照数字认；别的原样交给保存时的核对 */
const storedInt = (v: unknown): unknown => (typeof v === 'string' && /^\d{1,9}$/.test(v.trim()) ? Number(v.trim()) : v);

export async function loadEmenuRules(db: SettingSource): Promise<EmenuRules> {
  const row = await settingRow<Partial<EmenuRules>>(db, 'emenu_rules');
  // 电子菜单第 E4 批删掉的项（自己的早中晚、不在供应时段的分类、平板开台开关）迁移 1041 已从存着的设置里去掉
  const rules = { ...DEFAULT_EMENU_RULES, ...row?.value };
  // 店主 2026-12-15：库里氛围大图的编号存成了文字，「餐饮设置 → 平板点餐」与电子菜单的设置都存不了（报英文的 expected number）。
  // 读的时候照数字认；认不出的（不是正整数）当没有大图。没改的项不该拦住别的项保存
  const cover = storedInt(rules.coverImageId);
  return {
    ...rules,
    coverImageId: typeof cover === 'number' && Number.isSafeInteger(cover) && cover > 0 ? cover : null,
    idleMinutes: storedInt(rules.idleMinutes) as number,
  };
}

/** 平板点餐现在能不能用：自己的开关与餐饮功能都开着 */
export async function emenuEnabled(db: SettingSource): Promise<boolean> {
  return (await loadEmenuRules(db)).enabled && (await loadDiningRules(db)).enabled;
}

const disabledError = () => unprocessable('EMENU_DISABLED', '平板点餐没有开启，请店主在「后台 → 电子菜单 → 设置」里打开（还要开着餐饮功能）');

// ───────────────────────── 图片 ─────────────────────────

const ImageInput = z.object({
  mime: z.enum(['image/jpeg', 'image/png', 'image/webp'], '只能上传 JPEG、PNG、WebP 图片'),
  data: z.string('图片内容为空').min(16, '图片内容为空').max(EMENU_IMAGE_BASE64_MAX, '图片超过 10 MB，请适当压缩后再上传'),
});

/** 按文件头认图片格式（与采购单、小程序图片同样的认法） */

/** 存一张电子菜单/菜品图片（单张最大 10 MB，原图直传还原清晰度）：同一张图只存一份，返回它的编号（media 域 write 时事务外持 blob_gc 共享锁落盘） */
export async function saveEmenuImage(sql: Sql, config: object, raw: unknown, actor: Actor): Promise<{ id: number; url: string }> {
  const input = parse(ImageInput, raw);
  const buf = Buffer.from(input.data, 'base64');
  if (buf.length === 0) throw badRequest('图片内容为空');
  if (buf.length > EMENU_MAX_IMAGE_BYTES) throw unprocessable('IMAGE_TOO_LARGE', '图片超过 10 MB，请适当压缩后再上传');
  const kind = sniffImage(buf);
  if (!kind || kind !== input.mime) throw unprocessable('IMAGE_INVALID', '文件不是有效的 JPEG、PNG 或 WebP 图片');
  const dim = imageSize(kind, buf);
  if (dim && (dim.width > EMENU_IMAGE_MAX_SIDE || dim.height > EMENU_IMAGE_MAX_SIDE || dim.width * dim.height > EMENU_IMAGE_MAX_PIXELS)) {
    throw unprocessable('IMAGE_TOO_LARGE', `图片分辨率过大（${dim.width} × ${dim.height}，单边最多 ${EMENU_IMAGE_MAX_SIDE} 像素），请适当缩小后再上传`);
  }
  const sha = createHash('sha256').update(buf).digest('hex');
  const id = await withBlobGcSharedLock(sql, async (conn) => {
    const [hit] = await conn<{ id: number }[]>`SELECT id FROM emenu_images WHERE sha256 = ${sha}`;
    if (hit) return Number(hit.id);
    const storage = await placeBufferBlob(conn, config, 'media', sha, buf);
    const savedId = await conn.begin(async (tx) => {
      let row: { id: number } | undefined;
      if (storage === 'external') {
        const objectId = await registerBlobObject(tx, { domain: 'media', sha256: sha, sizeBytes: buf.length });
        [row] = await tx<{ id: number }[]>`
          INSERT INTO emenu_images (sha256, mime, data, size_bytes, created_by, storage, object_id)
          VALUES (${sha}, ${kind}, ${null}, ${buf.length}, ${actor.id}, 'external', ${objectId})
          ON CONFLICT (sha256) DO NOTHING RETURNING id`;
      } else {
        [row] = await tx<{ id: number }[]>`
          INSERT INTO emenu_images (sha256, mime, data, size_bytes, created_by) VALUES (${sha}, ${kind}, ${buf}, ${buf.length}, ${actor.id})
          ON CONFLICT (sha256) DO NOTHING RETURNING id`;
      }
      return Number(row?.id ?? (await tx<{ id: number }[]>`SELECT id FROM emenu_images WHERE sha256 = ${sha}`)[0]!.id);
    });
    if (storage === 'external') await cleanupQuarantinedAfterCommit(config, 'media', sha);
    return savedId;
  });
  return { id, url: emenuImageUrl(id)! };
}

export async function emenuImage(db: Db, config: object, id: number, staffId: number | null = null): Promise<{ mime: string; data: Buffer }> {
  const [img] = await db<{ mime: string; sizeBytes: number; data: Buffer | null; storage: 'db' | 'external'; objectKey: string | null }[]>`
    SELECT i.mime, i.size_bytes, i.data, i.storage, o.key AS object_key
    FROM emenu_images i LEFT JOIN blob_objects o ON o.id = i.object_id WHERE i.id = ${id}`;
  if (!img) throw notFound('图片不存在');
  const data = await readBlobBuffer(db, config, { storage: img.storage, data: img.data, objectKey: img.objectKey, sizeBytes: Number(img.sizeBytes) }, { staffId, via: 'emenu_image' });
  return { mime: img.mime, data };
}

// ───────────────────────── 平板上看到的菜单 ─────────────────────────

type DishRow = Omit<EmenuDishAdmin, 'version' | 'specs' | 'usedIn' | 'gone'>;

interface SpecRow {
  dishId: number;
  itemId: number;
  label: string;
  labelEn: string;
  itemActive: boolean;
  technicianRequired: boolean;
  inKitchen: boolean;
  prices: TierPrice[];
  remaining: number | null;
  /** 出品口（8.1.17：这台平板的岗位能不能在这一处下单） */
  category: string;
  diningOutlet: string | null;
  diningGroup: string;
  stationName: string | null;
  /** SKU 表的出餐时间（菜单配置 MC8 / 菜品 SKU 表）：勾的餐段、自己设的售卖时段 */
  salePeriods: string[] | null;
  saleWindows: DishWindow[] | null;
  /** 称重、时价的（要现场定价）：平板写「请找服务员点」 */
  priceMode: string;
}

/**
 * 平板上怎么显示一道菜（电子菜单第 E4 批，docs/EMENU_MENUS.md 第 8 节，MU30）：和下单核对是同一条规则——
 * 现在不在 SKU 表的出餐时间的灰显、写几点开卖；给了桌的，这张桌的出餐位置不卖的规格不显示
 */
export interface DishPlace {
  minute: number;
  rules: { mealPeriods: MealPeriod[]; barHours: BarHours };
  /** 选好的桌所在的出餐位置：不卖的规格不显示（没给桌的都显示；与下单的 assertDishLocations 同一条规则） */
  at?: { area: string; buffet: boolean };
}

/** 下一次开卖：窗口里离现在最近的开始时刻（一天里第几分钟，跨零点照算） */
const nextOpen = (windows: readonly DishWindow[] | undefined, minute: number): number | undefined => {
  if (!windows?.length) return undefined;
  return [...windows].sort((a, b) => ((a.start - minute + 1440) % 1440) - ((b.start - minute + 1440) % 1440))[0]!.start;
};

/** 一个价目项目在哪个出品口（后台没设的按默认归，与点单页同一个口径） */
const outletOf = (r: SlotRow): DiningOutlet => slotOf(r).outlet;
type SlotRow = Pick<SpecRow, 'category' | 'diningOutlet' | 'diningGroup' | 'stationName'>;
const slotOf = (r: SlotRow, outlets?: readonly DiningOutletDef[]) => diningSlotOf({ outlet: r.diningOutlet, group: r.diningGroup, category: r.category, stationName: r.stationName }, outlets);

/** 这台平板能不能点这道菜；null 为不限 */
type OrderCheck = ((r: SlotRow) => boolean) | null;
/**
 * 这台平板能点哪些菜（8.1.17 BW3）：打开平板点餐的账号（「点餐平板」岗位，或在平板上登录的员工）按自己的下单权限，
 * 与下单核对（assertOrderOutlets）同一个判断——在餐厅只能点酒水的岗位，餐品点不了、酒水能点；后台预览、工作台看菜单的不限（null）
 */
const tabletOrderCheck = (actor: Actor | null | undefined, outlets: readonly DiningOutletDef[]): OrderCheck =>
  actor && can(actor, 'emenu.view') ? (r) => canOrderSlot((p) => can(actor, p), slotOf(r, outlets)) : null;

/** 菜单上显示的价：默认价格档的，没有这一档的取第一档 */
export const defaultPrice = (prices: TierPrice[]) => {
  const tier = defaultTier(prices);
  return prices.find((p) => p.tier === tier)?.price ?? prices[0]!.price;
};

/**
 * 这几道菜在平板上的样子：图文、每个规格的价格（默认价格档）与现在能不能点。
 * 已下架：菜品图文停用、价目项目停用、不挂在启用的出品档口上、改成了需要技师，或餐饮功能关着；已售罄：今天的沽清为 0；
 * 请找服务员点（8.1.17）：orderable 给了的，这台平板的岗位不能点这道菜（tabletOrderCheck）。
 * 8.1.17（BW9）：有做法、加料的规格带上做法（分组、加价、必选）与加料（各自的价、能不能点）
 */
/**
 * 一张卡（emenu_dishes）在平板上显示的图文（菜品理顺第 2 批，迁移 929，LS10）：读它第一个规格（sort_no、item_id 最小）的那道菜，
 * 菜名是那道菜的平板菜名（没写用菜名）；几个规格合成一张卡的（大份 / 小份）菜名用卡自己的。卡上那几列只在一个规格都没有时兜底。
 * 用法：SELECT ${EMENU_CARD_COLUMNS} FROM emenu_dishes d ${EMENU_CARD_JOIN} WHERE …
 */
export const EMENU_CARD_COLUMNS = `d.id, d.active,
  CASE WHEN p.item_id IS NULL OR p.specs > 1 THEN d.name ELSE coalesce(nullif(p.dish_menu_name, ''), p.name) END AS name,
  coalesce(p.dish_name_en, d.name_en) AS name_en, coalesce(p.dish_tagline, d.tagline) AS tagline, coalesce(p.dish_intro, d.description) AS description,
  coalesce(p.dish_attrs, d.attrs) AS attrs, coalesce(nullif(p.dish_unit, ''), d.unit) AS unit, coalesce(p.dish_tagline_en, d.tagline_en) AS tagline_en,
  coalesce(p.dish_intro_en, d.description_en) AS description_en, coalesce(p.dish_attrs_en, d.attrs_en) AS attrs_en, coalesce(p.dish_unit_en, d.unit_en) AS unit_en,
  CASE WHEN p.item_id IS NULL THEN d.image_id ELSE p.dish_image_id END AS image_id,
  CASE WHEN p.item_id IS NULL THEN d.detail_image_id ELSE p.dish_detail_image_id END AS detail_image_id`;
export const EMENU_CARD_JOIN = `LEFT JOIN LATERAL (
  SELECT i.id AS item_id, i.name, i.dish_menu_name, i.dish_name_en, i.dish_unit, i.dish_unit_en, i.dish_tagline, i.dish_tagline_en, i.dish_intro, i.dish_intro_en,
         i.dish_attrs, i.dish_attrs_en, i.dish_image_id, i.dish_detail_image_id, count(*) OVER () AS specs
  FROM emenu_dish_specs sp JOIN service_items i ON i.id = sp.item_id WHERE sp.dish_id = d.id ORDER BY sp.sort_no, sp.item_id LIMIT 1
) p ON true`;

/** barClosed：此刻不在供应时间里的水吧、果吧（SM40）——这几处的菜按停售显示，下单照样由门店系统拒绝 */
export async function dishViews(
  db: Db,
  dishIds: number[],
  today: string,
  diningOn: boolean,
  orderable: OrderCheck = null,
  barClosed: ReadonlySet<DiningOutlet> = new Set(),
  place: DishPlace | null = null,
): Promise<Map<number, EmenuDishView>> {
  const ids = [...new Set(dishIds)];
  if (ids.length === 0) return new Map();
  const dishes = await db<DishRow[]>`
    SELECT ${db.unsafe(EMENU_CARD_COLUMNS)} FROM emenu_dishes d ${db.unsafe(EMENU_CARD_JOIN)} WHERE d.id IN ${db(ids)}`;
  const specs = await db<SpecRow[]>`
    SELECT sp.dish_id, sp.item_id, sp.label, sp.label_en, i.active AS item_active, i.technician_required, (st.id IS NOT NULL) AS in_kitchen, ${pricesColumn(db)} AS prices,
           (SELECT dl.remaining FROM dish_limits dl WHERE dl.item_id = i.id AND dl.business_date = ${today}) AS remaining,
           i.category, i.dining_outlet, i.dining_group, st.name AS station_name, i.sale_periods, i.sale_windows, i.price_mode
    FROM emenu_dish_specs sp JOIN service_items i ON i.id = sp.item_id LEFT JOIN kitchen_stations st ON st.id = i.station_id AND st.active
    WHERE sp.dish_id IN ${db(ids)} ORDER BY sp.dish_id, sp.sort_no, sp.item_id`;
  const blocked = place?.at
    ? await itemsBlockedAt(
        db,
        place.at,
        specs.map((s) => Number(s.itemId)),
      )
    : new Set<number>();
  const options = await specOptions(
    db,
    specs.map((s) => Number(s.itemId)),
    today,
    orderable,
  );
  // 套餐（8.1.17 BW7）：今天还能卖几份按子项里最少的（与点单页的菜单同一个算法）
  const comboLeft = await comboRemainingOf(
    db,
    [...options].filter(([, o]) => o.comboIds).map(([id]) => id),
    today,
  );
  // 自助桌上另收费的酒水（店主 2027-01-02 MX6）：和入账同一个判断。选好的桌在收费区的不标（都要收钱）；
  // 还没选桌的照标，断网时平板靠它认出点不了的酒水
  const paidTable = !!place?.at && !place.at.buffet;
  const { isExtra } = await extraChargeItems(db, paidTable ? [] : [...specs.map((s) => Number(s.itemId)), ...[...options.values()].flatMap((o) => o.view?.addons.map((a) => a.itemId) ?? [])]);
  const mark = (itemId: number) => (isExtra(itemId) ? { extraCharge: true as const } : {});
  const out = new Map<number, EmenuDishView>();
  for (const { imageId, detailImageId, active, ...dish } of dishes) {
    // 卡上每个规格都按斤卖、都是时价的：价后面写「/斤」、写「时价」（原来称重菜写成「¥288/份」，那是一斤的价；试营业前排查，2026-12-31）
    const modes = new Set(specs.filter((s) => Number(s.dishId) === dish.id).map((s) => s.priceMode));
    const only = modes.size === 1 ? [...modes][0] : null;
    out.set(dish.id, {
      ...dish,
      ...(only === 'weight' ? { unit: '斤', unitEn: '500 g' } : {}),
      ...(only === 'open' ? { marketPrice: true as const } : {}),
      imageUrl: emenuImageUrl(imageId),
      detailUrl: emenuImageUrl(detailImageId),
      specs: specs
        .filter((s) => Number(s.dishId) === dish.id)
        // 这张桌的出餐位置不卖的不显示（MU30）
        .filter((s) => !blocked.has(Number(s.itemId)))
        .map((s) => {
          const off = !diningOn || !active || !s.itemActive || s.technicianRequired || !s.inKitchen || barClosed.has(outletOf(s));
          const left = comboLeft.get(Number(s.itemId)) ?? null;
          const remaining = left === null ? s.remaining : s.remaining === null ? left : Math.min(s.remaining, left);
          // 现在不在出餐时间（与下单核对的 assertOnSale 同一套：勾的餐段、自己的售卖时段、水吧果吧的供应时间）
          const sale = place ? saleFields({ salePeriods: normalizeSalePeriods((s.salePeriods ?? []).filter(isSalePeriod)), saleWindows: s.saleWindows }, outletOf(s), place.rules, place.minute) : null;
          const closed = !!sale && 'offSale' in sale && sale.offSale === true;
          // 称重、时价的平板点不了（下单时整单被拒，连别的菜一起，SM 餐饮优化说明第 2 节）：先写「请找服务员点」，不让加进去（试营业前排查，2026-12-31）
          const ask = (orderable && !orderable(s)) || (!!place && s.priceMode !== 'fixed');
          const state: EmenuSpecState = off ? 'off' : closed ? 'closed' : ask ? 'unavailable' : remaining === 0 ? 'sold_out' : 'ok';
          const opensAt = state === 'closed' && sale && 'saleWindows' in sale ? nextOpen(sale.saleWindows, place!.minute) : undefined;
          const o = options.get(Number(s.itemId))?.view;
          return {
            itemId: Number(s.itemId),
            label: s.label,
            labelEn: s.labelEn,
            price: defaultPrice(s.prices),
            state,
            remaining,
            ...(opensAt !== undefined ? { opensAt } : {}),
            ...(o ? { options: { ...o, addons: o.addons.map((a) => ({ ...a, ...mark(a.itemId) })) } } : {}),
            ...mark(Number(s.itemId)),
          };
        }),
    });
  }
  for (const d of out.values()) if (d.specs.length > 0 && d.specs.every((x) => x.extraCharge)) d.extraCharge = true;
  return out;
}

/**
 * 规格的做法与加料（8.1.17 BW9）：做法照菜品管理里设的（分组、加价、必选）；加料只列现在能点的（在售、挂在启用的档口上），
 * 带上各自的价（默认档）、今天的沽清与这台平板能不能点（出品口）。没有做法、加料的规格不在返回里
 */
async function specOptions(db: Db, itemIds: number[], today: string, orderable: OrderCheck): Promise<Map<number, { view: EmenuSpecOptions | null; comboIds: boolean }>> {
  const sets = await dishOptionsOf(db, itemIds);
  const addonIds = [...new Set([...sets.values()].flatMap((o) => o.addons.map((a) => a.id)))];
  // 套餐可换的子项（8.1.17 BW7）：原来的与能换成的今天的沽清（不够一份套餐的算售罄）
  const swapIds = [...new Set([...sets.values()].flatMap((o) => o.combo.filter((p) => p.swaps?.length).flatMap((p) => [p.itemId, ...p.swaps!.map((w) => w.itemId)])))];
  const limits = new Map(
    swapIds.length
      ? (await db<{ itemId: number; remaining: number }[]>`SELECT item_id, remaining FROM dish_limits WHERE item_id IN ${db(swapIds)} AND business_date = ${today}`).map((r) => [
          Number(r.itemId),
          r.remaining,
        ])
      : [],
  );
  const short = (itemId: number, perCombo: number) => (limits.get(itemId) ?? Infinity) < perCombo;
  const addonRows = addonIds.length
    ? await db<{ id: number; remaining: number | null; category: string; diningOutlet: string | null; diningGroup: string; stationName: string | null }[]>`
        SELECT i.id, (SELECT dl.remaining FROM dish_limits dl WHERE dl.item_id = i.id AND dl.business_date = ${today}) AS remaining,
               i.category, i.dining_outlet, i.dining_group, s.name AS station_name
        FROM service_items i LEFT JOIN kitchen_stations s ON s.id = i.station_id WHERE i.id IN ${db(addonIds)}`
    : [];
  const out = new Map<number, { view: EmenuSpecOptions | null; comboIds: boolean }>();
  for (const [itemId, o] of sets) {
    const swaps = o.combo
      .filter((p) => p.swaps?.length)
      .map(
        (p): EmenuComboSwapPart => ({
          itemId: p.itemId,
          name: p.name,
          quantity: p.quantity,
          state: short(p.itemId, p.quantity) ? 'sold_out' : 'ok',
          choices: p.swaps!.map((w) => ({ itemId: w.itemId, name: w.name, priceDiff: w.priceDiff, state: !w.available ? 'off' : short(w.itemId, p.quantity) ? 'sold_out' : 'ok' })),
        }),
      );
    const comboIds = o.combo.length > 0;
    if (o.methods.length === 0 && o.addons.length === 0 && swaps.length === 0) {
      if (comboIds) out.set(itemId, { view: null, comboIds });
      continue;
    }
    out.set(itemId, {
      comboIds,
      view: {
        methods: o.methods,
        groups: o.groups,
        addons: o.addons.map((a) => {
          const r = addonRows.find((x) => Number(x.id) === a.id);
          const state: EmenuSpecState = r && orderable && !orderable(r) ? 'unavailable' : r?.remaining === 0 ? 'sold_out' : 'ok';
          return { itemId: a.id, name: a.name, price: a.price, state, remaining: r?.remaining ?? null };
        }),
        ...(swaps.length ? { swaps } : {}),
      },
    });
  }
  return out;
}

export async function emenuTables(db: Db): Promise<{ name: string; area: string }[]> {
  return db<{ name: string; area: string }[]>`SELECT name, area FROM dining_tables WHERE active AND store_id = ${currentStoreId()} ORDER BY sort_order, id`;
}

/**
 * 平板上的菜单：设置、分类与各页、每道菜的状态、桌台。每 15 秒取一次，价格、沽清、上下架、出餐时间、版面都跟得上。
 * 电子菜单第 E4 批起分类不再有自己的供应时段：菜现在能不能点看 SKU 表的出餐时间（规格 closed，MU30）。
 * studio：工作台的画布（不按出餐时间灰显、不按桌藏）。
 * minute：工作台预览选的门店钟点（一天里第几分钟，门店时区，设计师 2026-12-17）——出餐时间、水吧果吧供应时间与「这一餐」按它算；
 * 沽清、营业日照现在的。平板不给（/api/emenu/menu 不认这一项）
 */
export async function emenuMenu(db: Db, deps: Deps, actor?: Actor, opts: { menuId?: number; table?: string; studio?: boolean; minute?: number } = {}): Promise<EmenuMenu> {
  const now = new Date();
  const today = await businessDate(db, deps, now);
  const rules = await loadEmenuRules(db);
  const diningRules = await loadDiningRules(db);
  const diningOn = diningRules.enabled;
  const minute = opts.minute ?? minuteOfDay(now, deps.config.timezone);
  // 水吧、果吧的供应时间（SM40）：此刻不在里面的那一处的菜按停售显示
  const barClosed = new Set(BAR_OUTLETS.filter((o) => diningRules.barHours[o] && !inWindow(diningRules.barHours[o]!, minute)));
  // 电子菜单第 E2 批（docs/EMENU_MENUS.md 第 6 节）：只看平板现在用的那一份菜单（E3 服务员每餐选菜单之前：排在最前、管现在这一段的）
  // Studio 画布按菜单切换（电子菜单第 E2 批，MU34）：给了菜单看那一份（调用方已核对是这家店的），不给看平板现在用的
  const menuId = opts.menuId ?? (await tabletMenuId(db, deps, now)) ?? 0;
  const cats = await db<{ id: number; name: string; nameEn: string }[]>`
    SELECT id, name, name_en FROM emenu_categories WHERE active AND menu_id = ${menuId} ORDER BY sort_order, id`;
  const pages = await db<{ id: number; categoryId: number; layout: EmenuLayout; title: string; titleEn: string; crops: EmenuCrops | null }[]>`
    SELECT p.id, p.category_id, p.layout, p.title, p.title_en, p.crops FROM emenu_pages p JOIN emenu_categories c ON c.id = p.category_id AND c.active AND c.menu_id = ${menuId}
    ORDER BY p.category_id, p.sort_no`;
  const slots = pages.length
    ? await db<{ pageId: number; slotNo: number; dishId: number }[]>`
        SELECT page_id, slot_no, dish_id FROM emenu_page_dishes WHERE page_id IN ${db(pages.map((p) => p.id))} ORDER BY page_id, slot_no`
    : [];
  const dishes = await dishViews(
    db,
    slots.map((s) => Number(s.dishId)),
    today,
    diningOn,
    tabletOrderCheck(actor, diningOutletsOf(diningRules)),
    barClosed,
    // 平板上（工作台的画布不算）：按 SKU 表的出餐时间灰显；选好桌的按这张桌的出餐位置只显示卖的（MU30）
    !opts.studio
      ? {
          minute,
          rules: diningRules,
          ...(opts.table ? { at: await tablePlaceOf(db, opts.table) } : {}),
        }
      : null,
  );

  const categories: EmenuCategoryView[] = [];
  for (const c of cats) {
    const mine = pages.filter((p) => Number(p.categoryId) === Number(c.id));
    // 一页都没排的分类不显示（后台还在编）
    if (mine.length === 0) continue;
    const views: EmenuPageView[] = mine.flatMap((p) => {
      const mineSlots = slots.filter((s) => Number(s.pageId) === Number(p.id));
      const size = mineSlots.reduce((m, s) => Math.max(m, s.slotNo + 1), 0);
      const list: (EmenuDishView | null)[] = Array.from({ length: size }, () => null);
      // 这张桌的出餐位置一个规格都不卖的菜不显示（MU30）：空出那个位置
      for (const s of mineSlots) {
        const d = dishes.get(Number(s.dishId));
        list[s.slotNo] = d && d.specs.length > 0 ? d : null;
      }
      // 排了菜、这张桌一道都不卖的整页不显示
      if (mineSlots.length > 0 && list.every((d) => d === null)) return [];
      // 后台点图片裁过的位置（店主 2026-12-11）：带上，平板照它画；没裁过的页不带
      return [{ layout: p.layout, title: p.title, titleEn: p.titleEn, dishes: list, ...(hasCrops(p.crops ?? undefined) ? { crops: p.crops! } : {}) }];
    });
    if (views.length === 0) continue;
    categories.push({ id: Number(c.id), name: c.name, nameEn: c.nameEn, open: true, pages: views });
  }
  return {
    serverTime: now.toISOString(),
    businessDate: today,
    enabled: rules.enabled && diningOn,
    rules: {
      footerText: rules.footerText,
      footerTextEn: rules.footerTextEn,
      avoidOptions: rules.avoidOptions,
      serveOptions: rules.serveOptions,
      idleMinutes: rules.idleMinutes,
      langSwitch: rules.langSwitch,
      optionsEn: rules.optionsEn,
      motion: rules.motion,
      requirePin: rules.requirePin,
      textSize: rules.textSize,
      coverUrl: emenuImageUrl(rules.coverImageId),
      buffetAreas: await activeBuffetAreas(db),
    },
    categories,
    studio: await studioPublishedRef(db, 'emenu'),
    // 每份菜单的氛围大图（2026-12-16）：欢迎页按这一项取版面里这份菜单的图
    menuId: menuId > 0 ? menuId : null,
    tables: await emenuTables(db),
    // 第 E3 批（MU10）：平板上的「这一餐」（两段之间算下一段）；服务员选的菜单不管这一餐了，选桌页提示重新选
    meal: (opts.minute === undefined ? await tabletMeal(db, deps, now) : tabletMealAt(diningRules.mealPeriods, opts.minute))?.key ?? null,
  };
}

// ───────────────────────── 按手牌找客人、已下单 ─────────────────────────

/**
 * 这次来访在平板上看到的：手牌号、有效的餐饮明细与合计（不含会员姓名、手机号、余额与别的消费）。
 * 消费要输过点单密码才给（店主 2027-01-02 MX5：平板在客人手上，谁都能试手牌号）：没输的 ordered 是空的
 */
export async function emenuGuestOf(db: Db, visitId: number, opts: { ordered: boolean }): Promise<EmenuGuest> {
  const [v] = await db<{ id: number; billId: number; tagCode: string; checkedInAt: string }[]>`
    SELECT v.id, v.bill_id, h.code AS tag_code, v.checked_in_at FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ${visitId}`;
  if (!v) throw notFound('来访不存在');
  const lines = opts.ordered ? await orderedLinesOf(db, Number(v.billId)) : [];
  return { visitId: Number(v.id), tagCode: v.tagCode, checkedInAt: v.checkedInAt, ordered: lines, orderedTotal: lines.reduce((s, l) => s + l.amount, 0) };
}

/** 一张账单上有效的餐饮明细（平板「已下单」）：照价与要付的（自助菜品 0、赠饮折过的按折完的）；英文名跟着菜品（菜品理顺第 2 批），菜品没写的用电子菜单卡上原来的 */
export async function orderedLinesOf(db: Db, billId: number): Promise<EmenuOrderedLine[]> {
  const rows = await db<EmenuOrderedLine[]>`
    SELECT l.id AS line_id, l.item_id, l.name, coalesce(nullif(i.dish_name_en, ''), d.name_en, '') AS name_en, l.quantity, l.amount, coalesce(ld.final_amount, l.amount)::bigint AS due
    FROM bill_lines l LEFT JOIN service_items i ON i.id = l.item_id
    LEFT JOIN emenu_dish_specs sp ON sp.item_id = l.item_id LEFT JOIN emenu_dishes d ON d.id = sp.dish_id
    LEFT JOIN LATERAL (SELECT x.final_amount FROM bill_line_discounts x WHERE x.line_id = l.id AND x.status = 'active' ORDER BY x.id DESC LIMIT 1) ld ON true
    WHERE l.bill_id = ${billId} AND l.source = 'dining' AND l.status = 'active' ORDER BY l.id`;
  return rows.map((r) => ({ ...r, due: Number(r.due) }));
}

const TagInput = z.object({ tag: z.string('请输入手牌号').trim().min(1, '请输入手牌号').max(16, '手牌号太长') });

/**
 * 按输入的手牌找在店客人（DC4）：键盘只有数字，输入全是数字时与牌号的数字部分相同也算（8060 → A8060）。
 * 对不上：TAG_NOT_IN_STORE；数字对得上几张在店的牌：TAG_AMBIGUOUS（带候选，页面让客人点选）
 */
export async function findOpenTag(db: Db, tag: string): Promise<{ visitId: number; code: string }> {
  const q = normalizeTagCode(tag);
  if (!/^[A-Z0-9]+$/.test(q)) throw badRequest('手牌号只有字母与数字', { field: 'tag' });
  const open = await db<{ visitId: number; code: string }[]>`
    SELECT v.id AS visit_id, h.code FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.status = 'open' AND v.store_id = ${currentStoreId()} ORDER BY h.code`;
  const hits = matchByDigits(open, q);
  if (hits.length === 0) throw new AppError(404, 'TAG_NOT_IN_STORE', `手牌 ${q} 现在没有在店客人，请核对牌号`, { field: 'tag' });
  if (hits.length > 1) {
    throw conflict('TAG_AMBIGUOUS', `有 ${hits.length} 张在店的手牌数字是 ${q}，请点选是哪一张`, { field: 'tag', candidates: hits.map((h) => h.code) });
  }
  return { visitId: Number(hits[0]!.visitId), code: hits[0]!.code };
}

/** GET /api/emenu/guest：只回是哪张在店的手牌，不带消费（升级时还开着的旧页面、服务员的平板看板补全牌号用） */
export async function emenuGuest(db: Db, raw: unknown): Promise<EmenuGuest> {
  if (!(await emenuEnabled(db))) throw disabledError();
  const { tag } = parse(TagInput, raw);
  return emenuGuestOf(db, (await findOpenTag(db, tag)).visitId, { ordered: false });
}

// ───────────────────────── 下单 ─────────────────────────

const OrderInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请重新下单'),
  /** 0：自助餐区的桌只填桌号（餐厅第 3 批），这时 tagCode 为空 */
  visitId: z.number('请先输入手牌').int().min(0, '请先输入手牌'),
  tagCode: z.string('请先输入手牌').trim().max(16).default(''),
  tableName: z.string().trim().max(MAX_TABLE_NAME, `桌号最多 ${MAX_TABLE_NAME} 个字`).default(''),
  guests: z.number('请填写人数').int('人数是整数').min(1, '人数至少 1 位').max(EMENU_MAX_GUESTS, `人数最多 ${EMENU_MAX_GUESTS} 位`),
  lines: z
    .array(
      z.object({
        itemId: z.number('菜品编号不对').int().positive('菜品编号不对'),
        quantity: z.number('份数不对').int('份数不对').min(1, '份数至少为 1').max(MAX_BILL_LINE_QUANTITY, `一道菜一单最多 ${MAX_BILL_LINE_QUANTITY} 份`),
        /** 单道菜的备注（不带或空字符串当没带，保持旧请求摘要不变） */
        note: z
          .string()
          .trim()
          .max(EMENU_MAX_DISH_NOTE, `单品备注最多 ${EMENU_MAX_DISH_NOTE} 个字`)
          .nullish()
          .transform((v) => (v ? v : undefined))
          .optional(),
        /** 8.1.17（BW9）：选的做法、加料挂在哪一行主菜上；都不带的与以前的请求一样 */
        ...DishLineFields,
      }),
      '请先点菜',
    )
    .min(1, '请先点菜')
    .max(EMENU_MAX_LINES, `一单最多 ${EMENU_MAX_LINES} 行，多的请分两次下单`),
  avoid: z.array(z.string().trim().min(1).max(EMENU_MAX_OPTION_LENGTH)).max(12).default([]),
  serve: z.string().trim().min(1).max(EMENU_MAX_OPTION_LENGTH).nullable().default(null),
  customNote: z.string().trim().max(EMENU_MAX_CUSTOM_NOTE, `自定义备注最多 ${EMENU_MAX_CUSTOM_NOTE} 个字`).default(''),
  /** 断网时存在平板上、网通后补发的单（餐厅第 3b 批）：平板上点「下单」的那一刻（平板的时钟）；当场发的不带 */
  queuedAt: z.iso.datetime({ offset: true, message: '断网补单的时间格式不对' }).optional(),
  /**
   * 平板核对手牌与桌时门店系统答的那一刻（checkedAt，原样带回；断网补单不带）。这之后这张桌清过台、换过台的不记——
   * 那是上一拨客人的单晚到了（结果待确认原样重提、网慢），记了就挂到下一拨客人的账上（#332 buffet-order-stale-session）。旧平板带手牌的不带，照旧
   */
  seenAt: z.iso.datetime({ offset: true, message: '核对桌号的时间格式不对' }).optional(),
  tableRevision: z
    .string()
    .regex(/^[a-f0-9]{64}$/, '请重新核对桌号')
    .optional(),
  expectedTotal: positiveCents('本次合计'),
  /** 自助桌：页面上写的另收费酒水合计（没点酒水写 0，店主 2027-01-02 MX6）；收费区的桌不带 */
  expectedPaid: cents('另收费酒水合计').optional(),
  /**
   * 第 E3 批（MU10）：服务员这一餐选的菜单，与这张桌交给客人的那一刻（平板的时钟）。旧平板不带，照以前自动挑的那份；
   * 到了下一餐，上一餐交出去的桌照旧点完这一单（orderMenuId）
   */
  menuId: z.number().int().positive().optional(),
  menuSince: z.iso.datetime({ offset: true, message: '交给客人的时间格式不对' }).optional(),
});

/** 桌号（DC5）：建了桌台的只能填建过的（返回桌台的名称）；一张都没建时照输入的记 */
async function resolveTable(db: Db, input: string): Promise<string> {
  const tables = await emenuTables(db);
  if (!input) throw badRequest('请填写桌号', { field: 'tableName' });
  if (tables.length === 0) return input;
  const hits = matchTable(tables, input);
  if (hits.length === 0) throw unprocessable('TABLE_NOT_FOUND', `没有「${input}」这张桌，请核对桌号`);
  if (hits.length > 1) throw conflict('TABLE_AMBIGUOUS', `有 ${hits.length} 张桌的号码是 ${input}，请点选是哪一张`, { candidates: hits.map((t) => t.name) });
  return hits[0]!.name;
}

/**
 * GET /api/emenu/table：升级时还开着的旧页面核对桌号用。能不能只填桌号（自助餐区的桌，没开着收费台），能的话带上核对的那一刻与桌台版本。
 * 不带这张桌已经点了什么（店主 2027-01-02 MX5，要输点单密码才看）
 */
export async function checkEmenuTable(db: Db, raw: unknown): Promise<EmenuTableCheck> {
  if (!(await emenuEnabled(db))) throw disabledError();
  const { table } = parse(z.object({ table: z.string('请填写桌号').trim().min(1, '请填写桌号').max(MAX_TABLE_NAME, `桌号最多 ${MAX_TABLE_NAME} 个字`) }), raw);
  const tableName = await resolveTable(db, table);
  // 不能只填桌号的（不在自助餐区、开着收费台）：与升级前的答复完全一样
  const checkedAt = new Date().toISOString();
  const [t] = await db<{ id: number; area: string }[]>`SELECT id, area FROM dining_tables WHERE name = ${tableName} AND active AND store_id = ${currentStoreId()}`;
  if (!t || (await sessionKindFor(db, t.area)) !== 'buffet') return { tableName };
  // 先取版本再读开台：只开台不算换客（服务员可以先开），下单时持桌锁复核
  const tableRevision = await tableRevisionOf(db, Number(t.id), checkedAt);
  const open = await openSessionAt(db, Number(t.id));
  if (open && open.kind !== 'buffet') return { tableName };
  const guest = open
    ? await emenuTableGuestOf(db, open.id, { ordered: false })
    : { visitId: 0, tagCode: '', checkedInAt: checkedAt, ordered: [], orderedTotal: 0, table: { name: tableName, sessionNo: null } };
  return { tableName, buffet: true, guest, checkedAt, tableRevision };
}

/** 自助桌在平板上看到的「已下单」：这次开台全部有效的餐饮明细（点单页点的也在）；没输点单密码的不带明细 */
async function emenuTableGuestOf(db: Db, sessionId: number, opts: { ordered: boolean }): Promise<EmenuGuest> {
  const [s] = await db<{ billId: number; sessionNo: string; openedAt: string; tableName: string }[]>`
    SELECT s.bill_id, s.session_no, s.opened_at, t.name AS table_name FROM table_sessions s JOIN dining_tables t ON t.id = s.table_id WHERE s.id = ${sessionId}`;
  if (!s) throw notFound('开台记录不存在');
  const lines = opts.ordered ? await orderedLinesOf(db, Number(s.billId)) : [];
  return {
    visitId: 0,
    tagCode: '',
    checkedInAt: new Date(s.openedAt).toISOString(),
    ordered: lines,
    orderedTotal: lines.reduce((n, l) => n + l.amount, 0),
    table: { name: s.tableName, sessionNo: s.sessionNo },
  };
}

const tagRequired = (tableName: string) => unprocessable('TAG_REQUIRED', `桌 ${tableName} 不是自助餐区的桌，请输入手牌`, { field: 'tag' });

/**
 * 这几个价目项目能不能在平板上点：要在这份电子菜单上（是一道启用的菜的规格、这道菜排在这份菜单启用的分类的某一页上）。
 * 现在卖不卖（出餐时间）、这张桌卖不卖（出餐位置）由 SKU 表那一套核对（assertOnSale、assertDishLocations）；
 * 电子菜单第 E4 批起分类不再有自己的供应时段。
 * 加料（8.1.17）不一定排在电子菜单上：按主菜配的加料核对（postChargesTx 里），这里只核对菜单上点的那几道
 */
async function assertOnMenu(tx: Tx, lines: { itemId: number; addonOf?: number | undefined }[], menuId: number) {
  const itemIds = lines.filter((l) => l.addonOf === undefined).map((l) => l.itemId);
  const rows = await tx<{ itemId: number; name: string; dishActive: boolean | null; onMenu: boolean }[]>`
    SELECT i.id AS item_id, i.name, d.active AS dish_active,
           EXISTS (SELECT 1 FROM emenu_categories c JOIN emenu_pages p ON p.category_id = c.id JOIN emenu_page_dishes pd ON pd.page_id = p.id
                    WHERE c.active AND c.menu_id = ${menuId} AND pd.dish_id = d.id) AS on_menu
    FROM service_items i LEFT JOIN emenu_dish_specs sp ON sp.item_id = i.id LEFT JOIN emenu_dishes d ON d.id = sp.dish_id
    WHERE i.id IN ${tx(itemIds)}`;
  for (const id of itemIds) {
    const r = rows.find((x) => Number(x.itemId) === id);
    if (!r) throw unprocessable('DISH_NOT_ON_MENU', '有菜不在电子菜单上，请刷新后重新点');
    if (!r.dishActive || !rows.some((x) => Number(x.itemId) === id && x.dishActive && x.onMenu)) {
      throw unprocessable('DISH_NOT_ON_MENU', `「${r.name}」不在电子菜单上，请从菜单里重新点`, { itemId: id });
    }
  }
}

/** 这个编号下的单。opts.ordered：带不带这位客人已经点了的（输过点单密码的才带，MX5） */
async function orderByKey(db: Db, key: string, opts: { ordered: boolean }): Promise<Omit<EmenuOrderResult, 'replayed'> | null> {
  const [o] = await db<
    {
      visitId: number | null;
      tableSessionId: number | null;
      orderNo: string | null;
      drinksOrderNo: string | null;
      drinksTotal: number | null;
      tableName: string;
      guests: number;
      total: number;
      quantity: number;
      waiterName: string;
      freeQuantity: number;
      paidQuantity: number;
    }[]
  >`
    SELECT o.visit_id, o.table_session_id, o.order_no, o.drinks_order_no, o.drinks_total, o.table_name, o.guests, o.total, o.quantity, s.display_name AS waiter_name,
           q.free_quantity, q.paid_quantity
    FROM emenu_orders o JOIN staff s ON s.id = o.waiter_id LEFT JOIN table_sessions ts ON ts.id = o.table_session_id
    -- 两张账各几份（加料跟着主菜，不另算）：记在这次开台账单上的是自助菜品，别的（转过单也算）是酒水
    LEFT JOIN LATERAL (
      SELECT coalesce(sum(l.quantity) FILTER (WHERE l.bill_id = ts.bill_id), 0)::int AS free_quantity, coalesce(sum(l.quantity) FILTER (WHERE l.bill_id <> ts.bill_id), 0)::int AS paid_quantity
        FROM bill_lines l WHERE l.post_key = o.client_key AND l.source = 'dining' AND l.addon_of IS NULL
    ) q ON true
    WHERE o.client_key = ${key}`;
  if (!o) return null;
  return {
    orderNo: o.orderNo,
    tableName: o.tableName,
    guests: o.guests,
    total: Number(o.total),
    quantity: o.quantity,
    waiterName: o.waiterName,
    // 只填桌号的单（餐厅第 3 批）记在开台上
    guest: o.visitId === null ? await emenuTableGuestOf(db, Number(o.tableSessionId), opts) : await emenuGuestOf(db, Number(o.visitId), opts),
    ...(o.drinksTotal === null ? {} : { split: { freeQuantity: o.freeQuantity, paidQuantity: o.paidQuantity, paidTotal: Number(o.drinksTotal), drinksOrderNo: o.drinksOrderNo } }),
  };
}

/**
 * 平板下单：服务员输点单密码确认 → 菜挂到这张手牌的账单上、进厨房（出品单写送到哪张桌、整单备注）。
 * device 是平板登录的账号（要「打开平板点餐」）；经办人是点单密码对应的服务员（要「餐饮点单」+「前台挂账」）。
 * 同一个操作编号只生效一次：原样重提返回第一次的结果（重提也要输对点单密码）。
 */
export async function placeEmenuOrder(deps: Deps, raw: unknown, from: OpContext): Promise<EmenuOrderResult> {
  const device = from.actor;
  const source = from.ip ?? '';
  const input = parse(OrderInput, raw);
  const rules = await loadEmenuRules(deps.sql);
  if (!rules.enabled || !(await loadDiningRules(deps.sql)).enabled) throw disabledError();
  const itemIds = input.lines.map((l) => l.itemId);
  // 同一道菜、同一个规格、同样的做法、同样的单品备注、配在同一道菜上的合成一行（备注或做法不同的另起一行）
  const lineKeys = input.lines.map(
    (l) =>
      `${l.itemId}|${[...(l.methods ?? [])].sort().join(',')}|${l.addonOf ?? ''}|${(l.swaps ?? [])
        .map((w) => `${w.from}>${w.to}`)
        .sort()
        .join(',')}|${l.note ?? ''}`,
  );
  if (new Set(lineKeys).size !== lineKeys.length) throw badRequest('同一道菜同一个规格请合成一行');
  if (input.avoid.some((a) => !rules.avoidOptions.includes(a)) || (input.serve !== null && !rules.serveOptions.includes(input.serve))) {
    throw unprocessable('REMARK_OPTION_INVALID', '备注的选项刚刚改过，请重新选一下备注');
  }
  const avoid = rules.avoidOptions.filter((a) => input.avoid.includes(a));
  const note = composeEmenuNote(avoid, input.serve, input.customNote);
  if (note.length > EMENU_MAX_NOTE) throw unprocessable('REMARK_TOO_LONG', `备注太长了（最多 ${EMENU_MAX_NOTE} 个字），请少选几项或写短一点`);

  // 手牌与来访要么都带、要么都不带（都不带的是自助餐区的桌只填桌号，餐厅第 3 批）
  if ((input.visitId === 0) !== (input.tagCode === '')) throw badRequest('请先输入手牌', { field: 'tag' });
  // 断网补单（第 3b 批，ZB21）：断网时平板只能填桌号，补发的单只能是只填桌号的
  if (input.queuedAt !== undefined && input.visitId !== 0) throw badRequest('断网存在平板上的单只能只填桌号', { field: 'tag' });
  if (input.tableRevision !== undefined && input.seenAt === undefined) throw badRequest('请重新核对桌号', { field: 'table' });

  // 点单密码在事务外核对：密码不对、锁了、没有权限都在这里拒绝，不碰账单。
  // 后台关了「点单密码」的：不核对，经办人记这台平板登录的账号（店主 2027-01-02 MX4 起默认要）。
  // 断网补单网通了自动发，不再输密码（ZB20）：经办人记这台平板，操作记录写明没核对点单密码
  const waiter = input.queuedAt !== undefined ? device : await orderOperator(deps, rules, raw, device, source);

  if (input.visitId === 0) return placeTableOrder(deps, input, { rules, avoid, note }, waiter, from);

  return placeTagOrder(deps, input, { rules, avoid, note }, waiter, from);
}

/** 平板上这一单的桌、这次开台与客人：都锁好、核对过。没开台的这时才开（店主 2027-01-02 MX3） */
interface OrderSeat {
  tableName: string;
  area: string;
  /** 自助桌：这次开台；收费区的桌、没建桌台的为 null（整单记手牌） */
  buffet: LockedSession | null;
  guest: DrinkGuest;
  /** 桌上记的人数（开着的照它的，没开的是这一单填的） */
  guests: number;
  /** 这一单自动开的那次台 */
  opened: { sessionNo: string } | null;
}

/**
 * 桌台 → 开台 → 来访，依次锁好、核对（docs/LOCKING.md 第 6 节；选桌页换手牌、清台也是这个顺序，不会反着等）：
 *   · 收银开的收费台拒绝（MU24）；收费区的桌开着别的手牌的拒绝（刚换了手牌、给了下一位，#643 审查 P1）；
 *   · 自助桌哪张在店的手牌都能点，几位客人同桌各记各的酒水（MX12）；
 *   · 核对手牌以后这张桌清过台、换过台的不记：那是上一拨客人的单（TABLE_TURNED_OVER，#332）；
 *   · 没开台的现在开：自助区开自助桌，收费区开手牌开台。这张手牌在收费区别的桌开着台的拒绝；
 *     从这张桌换台走了、平板还写着旧桌号的照记，菜跟着新桌走（tag-tables.ts）。
 * 店里没建桌台、桌台点单关着、包房（收银开台，MU11）：照以前只记手牌、不开台
 */
async function seatForOrder(tx: Tx, deps: Deps, input: z.infer<typeof OrderInput>, waiter: Actor, at: Date): Promise<OrderSeat> {
  const tableName = await resolveTable(tx, input.tableName);
  const [row] = await tx<{ id: number; area: string; roomTypeId: number | null }[]>`
    SELECT id, area, room_type_id FROM dining_tables WHERE name = ${tableName} AND active AND store_id = ${currentStoreId()}`;
  if (!row || row.roomTypeId !== null || !(await loadDiningRules(tx)).tablesEnabled) {
    return { tableName, area: row?.area ?? '', buffet: null, guest: await lockDrinkGuest(tx, input), guests: input.guests, opened: null };
  }
  // ① 桌台
  const t = await lockTableForOpen(tx, Number(row.id));
  const turnedOver = () => conflict('TABLE_TURNED_OVER', `桌 ${t.name} 核对后变动过，菜没有记、没有发给厨房：请回选桌页重新点这张桌`, { field: 'table' });
  const revisionOk = async () => !input.seenAt || !input.tableRevision || (await tableRevisionOf(tx, t.id, input.seenAt)) === input.tableRevision;
  // ② 开台：持桌锁时别人开不了、换不进来；结账、撤台只锁开台，锁住以后再看一眼状态
  const open = await openSessionAt(tx, t.id);
  if (open?.kind === 'regular') throw conflict('TABLE_CASHIER_OPENED', `桌 ${t.name} 是收银开的收费台，平板上不能点：请在点单页点`, { field: 'table' });
  const s = open ? (await lockSessions(tx, [open.id])).get(open.id)! : null;
  if (s && s.status !== 'open') throw turnedOver();
  if (s) assertNotParked(s);
  const buffet = s ? s.kind === 'buffet' : (await sessionKindFor(tx, t.area)) === 'buffet';
  if (buffet && !(await revisionOk())) throw turnedOver();
  // ③ 来访
  const guest = await lockDrinkGuest(tx, input);
  const seat = { tableName: t.name, area: t.area, guest };
  if (s && !buffet && Number(s.visitId) !== guest.visit.id) {
    throw conflict('TABLE_TAG_CHANGED', `桌 ${t.name} 现在是别的手牌开的台，不是 ${guest.tagCode}：请回选桌页重新点这张桌`, { field: 'table' });
  }
  if (s) return { ...seat, buffet: buffet ? s : null, guests: s.guests, opened: null };
  // ④ 没开台：现在开
  if (!buffet) {
    const seated = await openTagTableOf(tx, guest.visit.id);
    if (seated) {
      const [moved] = await tx`SELECT 1 FROM table_session_moves WHERE session_id = ${seated.sessionId} AND from_table_id = ${t.id} LIMIT 1`;
      if (moved) return { ...seat, buffet: null, guests: input.guests, opened: null };
      throw conflict('TAG_SEATED', `手牌 ${guest.tagCode} 已经在桌「${seated.name}」开着台：请到那张桌接着点，或先在那张桌清台`, { field: 'tag' });
    }
    if (!(await revisionOk())) throw turnedOver();
  }
  assertTableUsable(t, '开台');
  if (input.menuId !== undefined) await assertMenuCovers(tx, input.menuId, t);
  const made = await openSessionTx(
    tx,
    deps,
    t,
    { guests: input.guests, guestLabel: `手牌 ${guest.tagCode}`, visitId: guest.visit.id, openKey: derivedKey(`emenu-open:${input.clientKey}`) },
    { actor: waiter, at },
  ).catch((e: unknown) => {
    // 两台平板同时给同一张手牌开两张桌：后到的撞上「一张手牌只开一张桌」的唯一索引（迁移 919）
    if (isUniqueViolation(e, 'table_sessions_open_tag_uq')) throw conflict('TAG_SEATED', `手牌 ${guest.tagCode} 刚刚在别的桌开了台：请到那张桌接着点`, { field: 'tag' });
    throw e;
  });
  return { ...seat, buffet: buffet ? (await lockSessions(tx, [made.id])).get(made.id)! : null, guests: input.guests, opened: made };
}

/**
 * 带手牌的平板单（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md 第 4.1 节）：开台（没开的话）、记账、出单、写编号都在一笔里。
 * 收费区的桌整单记手牌；自助桌拆成两张账。业务类型 bill_post，编号指向这次来访（查回、确认作废照旧）
 */
async function placeTagOrder(deps: Deps, input: z.infer<typeof OrderInput>, composed: { rules: EmenuRules; avoid: string[]; note: string }, waiter: Actor, from: OpContext): Promise<EmenuOrderResult> {
  const device = from.actor;
  const { rules, avoid, note } = composed;
  const { clientKey: key, ...payload } = input;
  const tagCode = normalizeTagCode(input.tagCode);
  const requestHash = hashRequest({ emenu: 1, ...payload, tagCode, avoid });
  const itemIds = input.lines.map((l) => l.itemId);
  const { replayed } = await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    const at = new Date();
    const seat = await seatForOrder(tx, deps, input, waiter, at);
    const { tableName, guest } = seat;
    await assertOnMenu(tx, input.lines, await orderMenuId(tx, deps, input.menuId, input.menuSince, at, () => tabletMenuId(tx, deps, at)));
    // 8.1.17（BW3）：按出品口核对下单权限，与点单页同一个函数——这台平板的岗位（「点餐平板」默认三处都有）；
    // 开着「点单密码」时输密码确认的服务员是经办人，也要能在那一处下单（与他在点单页下单一样）
    await assertTabletOutlets(tx, device, itemIds, 'tablet');
    if (waiter.id !== device.id) await assertTabletOutlets(tx, waiter, itemIds, 'waiter');
    const ctx = { ...from, actor: waiter, at };
    const posted = seat.buffet
      ? await postBuffetSplitTx(
          tx,
          deps,
          {
            key,
            requestHash,
            session: seat.buffet,
            tableName,
            guest,
            lines: input.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity, note: l.note || undefined, methods: l.methods, addonOf: l.addonOf, swaps: l.swaps })),
            expectedTotal: input.expectedTotal,
            expectedPaid: input.expectedPaid,
            orderNote: note || undefined,
            from: 'tablet',
          },
          ctx,
        )
      : await postPaidTable(tx, deps, input, { key, requestHash, note, seat }, ctx);
    const drinks = 'drinksTotal' in posted ? { total: posted.drinksTotal, orderNo: posted.drinksOrderNo, quantity: posted.drinksQuantity } : null;
    if (drinks) await saveKey(tx, key, 'bill_post', requestHash, guest.visit.id, waiter.id);
    const date = await businessDate(tx, deps, at);
    const quantity = posted.lines.reduce((s, l) => s + l.quantity, 0);
    await tx`
      INSERT INTO emenu_orders (client_key, visit_id, table_session_id, tag_code, table_name, guests, avoid, serve, custom_note, note, order_no, drinks_total, drinks_order_no,
                                total, line_count, quantity, waiter_id, device_staff_id, business_date, created_at)
      VALUES (${key}, ${guest.visit.id}, ${seat.buffet?.id ?? null}, ${guest.tagCode}, ${tableName}, ${seat.guests}, ${avoid}, ${input.serve ?? ''}, ${input.customNote}, ${note},
              ${posted.orderNo}, ${drinks?.total ?? null}, ${drinks?.orderNo ?? null}, ${posted.total}, ${posted.lines.length}, ${quantity}, ${waiter.id}, ${device.id}, ${date}, ${at})`;
    await writeAudit(tx, {
      staffId: waiter.id,
      action: 'emenu_order',
      targetType: 'visit',
      targetId: guest.visit.id,
      detail: {
        summary: `平板点餐：手牌 ${guest.tagCode}、桌 ${tableName}、${seat.guests} 人，${quantity} 份${
          drinks ? `，自助菜品 ¥0（照价 ${formatYuan(posted.total - drinks.total)}），另收费酒水 ${drinks.quantity} 份 ${formatYuan(drinks.total)} 记手牌` : ` ${formatYuan(posted.total)}`
        }${note ? `（${note}）` : ''}`,
        visitNo: guest.visit.visitNo,
        orderNo: posted.orderNo,
        ...(drinks ? { buffet: true, sessionNo: seat.buffet!.sessionNo, drinksTotal: drinks.total, drinksOrderNo: drinks.orderNo } : {}),
        ...(seat.opened ? { autoOpened: seat.opened.sessionNo } : {}),
        deviceStaffId: device.id,
        deviceUsername: device.username,
        ...(rules.requirePin ? {} : { noPin: true }),
      },
      ip: from.ip ?? '',
      businessDate: date,
    });
    return guest.visit.id;
  });
  // 已下单的内容只给输过点单密码的（MX5）：关了「点单密码」的店下单不问密码，也就不带
  const order = await orderByKey(deps.sql, key, { ordered: rules.requirePin });
  // 编号是点单页（不是平板）用过的：内容摘要对不上时 runIdempotent 已经拒绝；走到这里一定有点餐单
  if (!order) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一笔不同的业务，请重新下单');
  return { ...order, replayed };
}

/** 收费区的桌（和没建桌台、桌台点单关着的店）：菜和酒水都照原价记在客人手牌上 */
async function postPaidTable(tx: Tx, deps: Deps, input: z.infer<typeof OrderInput>, a: { key: string; requestHash: string; note: string; seat: OrderSeat }, ctx: OpContext & { at: Date }) {
  // 页面当它是自助桌（写着菜 ¥0）、门店系统这边已经不是（后台刚把这一区改掉了自助）：不能照原价记
  if (input.expectedPaid !== undefined && input.expectedPaid !== input.expectedTotal) {
    throw conflict('PRICE_CHANGED', `桌 ${a.seat.tableName} 现在不算自助，菜都照原价收：请核对合计后重新确认`, { total: input.expectedTotal });
  }
  const itemIds = input.lines.map((l) => l.itemId);
  await assertDishLocations(tx, { area: a.seat.area, buffet: false }, itemIds);
  // 水吧的饮品一杯一行（平板不知道哪些是饮品，在这里拆；和点单页下单拆的一样）
  const cups = await waterItemIds(tx, itemIds);
  return postChargesTx(
    tx,
    deps,
    a.seat.guest.visit.id,
    {
      clientKey: a.key,
      lines: cupLines(input.lines, (l) => cups.has(l.itemId)).map((l) => ({
        itemId: l.itemId,
        quantity: l.quantity,
        note: l.note || undefined,
        tier: undefined,
        technicianId: undefined,
        callType: undefined,
        methods: l.methods,
        addonOf: l.addonOf,
        swaps: l.swaps,
      })),
      customLines: [],
      expectedTotal: input.expectedTotal,
      backfill: undefined,
      orderNote: a.note || undefined,
    },
    { key: a.key, requestHash: a.requestHash, backfill: null, deliverTo: a.seat.tableName },
    ctx,
    { dining: { onlyKitchen: true } },
  );
}

/**
 * 自助餐区的桌只填桌号下单（餐厅第 3 批，ZB1、ZB19）：断网补单（酒水断网点不了，MX15）和升级时还开着的旧页面走这里，新页面都带手牌。
 * 记在这张桌这次开台的账单上；这桌没开台的自动开一张自助桌（人数照填的记），开着收费台的拒绝（ZB24，请填手牌或请服务员处理）。
 * 菜照价记、同一笔里折成 0「自助」，只能点餐厅的菜（ZB22、ZB23）；单里有另收费的酒水整单拒绝（DRINK_TAG_REQUIRED，extra-charge.ts）。
 * 操作编号记作桌台点单（table_post，ref 是开台），查回、作废与点单页给桌台加菜同一类。
 */
async function placeTableOrder(
  deps: Deps,
  input: z.infer<typeof OrderInput>,
  composed: { rules: EmenuRules; avoid: string[]; note: string },
  waiter: Actor,
  /** 这台平板的登录（平板登录的账号、来源、哪一处登录） */
  from: OpContext,
): Promise<EmenuOrderResult> {
  const device = from.actor;
  const source = from.ip ?? '';
  const { rules, avoid, note } = composed;
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ emenu: 1, ...payload, tagCode: '', avoid });
  const itemIds = input.lines.map((l) => l.itemId);
  const { replayed } = await runIdempotent(deps, { key, opType: 'table_post', requestHash }, async (tx) => {
    const at = new Date();
    // 断网补单（第 3b 批）：平板上点下单的那一刻；平板的钟比门店系统快的按收到的时刻算
    const placedAt = input.queuedAt === undefined ? null : new Date(Math.min(Date.parse(input.queuedAt), at.getTime()));
    // 核对桌号的那一刻（门店系统答的，晚于现在的按现在算）
    const seenAt = input.seenAt === undefined ? null : new Date(Math.min(Date.parse(input.seenAt), at.getTime()));
    await assertTablesEnabled(tx);
    const tableName = await resolveTable(tx, input.tableName);
    const [row] = await tx<{ id: number }[]>`SELECT id FROM dining_tables WHERE name = ${tableName} AND active AND store_id = ${currentStoreId()}`;
    if (!row) throw tagRequired(tableName);
    // ① 桌台
    const t = await lockTableForOpen(tx, Number(row.id));
    if ((await sessionKindFor(tx, t.area)) !== 'buffet') throw tagRequired(t.name);
    // ② 开台：这张桌开着的那一次（转挂账的不算；拼台时记到先开的那一张），没有就开一张自助桌
    const open = await openSessionAt(tx, t.id);
    // 先记下开台编号再核对。若正好撤台，随后锁原开台时还会核实状态，不能换成另一次开台。
    if (placedAt) await assertNotClearedSince(tx, deps, t, placedAt, 'offline');
    if (input.tableRevision && input.seenAt) {
      if ((await tableRevisionOf(tx, t.id, input.seenAt)) !== input.tableRevision) {
        throw conflict('TABLE_TURNED_OVER', `桌 ${t.name} 核对后变动过，菜没有记、没有发给厨房：请重新核对桌号`, { field: 'table' });
      }
    } else if (seenAt) await assertNotClearedSince(tx, deps, t, seenAt, 'online');
    let opened: { sessionNo: string } | null = null;
    let sessionId: number;
    if (open) {
      sessionId = open.id;
    } else {
      assertTableUsable(t, '开台');
      const made = await openSessionTx(tx, deps, t, { guests: input.guests, guestLabel: '', openKey: derivedKey(`emenu-buffet-open:${key}`) }, { actor: waiter, at });
      sessionId = made.id;
      opened = made;
    }
    const s = (await lockSessions(tx, [sessionId])).get(sessionId)!;
    assertSessionOpen(s);
    assertNotParked(s);
    if (s.kind !== 'buffet') {
      throw conflict('TABLE_NOT_BUFFET', `桌 ${t.name} 开的是收费台（${s.sessionNo}），只填桌号不能点：请输入手牌，或请服务员在点单页点`, { field: 'tag' });
    }
    // 断网补单按平板上下单那一刻的时段核对（断网期间换了早中晚时段的，照当时的菜单）
    await assertOnMenu(tx, input.lines, await orderMenuId(tx, deps, input.menuId, input.menuSince, placedAt ?? at, () => tabletMenuId(tx, deps, placedAt ?? at)));
    await assertTabletOutlets(tx, device, itemIds, 'tablet');
    if (waiter.id !== device.id) await assertTabletOutlets(tx, waiter, itemIds, 'waiter');
    // ③ 账单 → 沽清 → 出品单（与点单页给桌台加菜同一个核心；出品口上面已经按平板与服务员核对过）
    const posted = await postSessionLinesTx(
      tx,
      deps,
      s,
      {
        key,
        lines: input.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity, note: l.note || undefined, methods: l.methods, addonOf: l.addonOf, swaps: l.swaps })),
        expectedTotal: input.expectedTotal,
        orderNote: note || undefined,
      },
      { ...from, actor: waiter, at },
      { checkOutlets: false },
    );
    const quantity = posted.lines.reduce((n, l) => n + l.quantity, 0);
    await tx`
      INSERT INTO emenu_orders (client_key, visit_id, table_session_id, tag_code, table_name, guests, avoid, serve, custom_note, note, order_no, total, line_count, quantity,
                                waiter_id, device_staff_id, business_date, created_at, placed_at)
      VALUES (${key}, NULL, ${s.id}, '', ${t.name}, ${input.guests}, ${avoid}, ${input.serve ?? ''}, ${input.customNote}, ${note}, ${posted.orderNo},
              ${posted.total}, ${posted.lines.length}, ${quantity}, ${waiter.id}, ${device.id}, ${posted.date}, ${at}, ${placedAt})`;
    await saveKey(tx, key, 'table_post', requestHash, s.id, waiter.id);
    await writeAudit(tx, {
      staffId: waiter.id,
      action: 'emenu_order',
      targetType: 'table_session',
      targetId: s.id,
      detail: {
        summary: `${placedAt ? `断网补单${rules.requirePin ? '（没核对点单密码）' : ''}：平板 ${clockIn(deps.config.timezone, placedAt)} 下的，` : ''}平板点餐（自助桌只填桌号）：桌 ${t.name}、${input.guests} 人，${quantity} 份 ¥${(posted.total / 100).toFixed(2)}${note ? `（${note}）` : ''}`,
        sessionNo: s.sessionNo,
        orderNo: posted.orderNo,
        buffet: true,
        ...(placedAt ? { offline: true, placedAt: placedAt.toISOString() } : {}),
        ...(opened ? { autoOpened: opened.sessionNo } : {}),
        deviceStaffId: device.id,
        deviceUsername: device.username,
        ...(rules.requirePin ? {} : { noPin: true }),
      },
      ip: source,
      businessDate: posted.date,
    });
    return s.id;
  });
  const order = await orderByKey(deps.sql, key, { ordered: rules.requirePin && !input.queuedAt });
  if (!order) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一笔不同的业务，请重新下单');
  return { ...order, replayed };
}

/**
 * 断网补单（第 3b 批）：平板存下这一单以后，这张桌清过台、或者坐着的那拨客人换到别的桌去了的，不补发——那是上一拨客人点的，
 * 补发会给这张桌另开一台、或者记到后来坐下的客人账上，厨房白做。换台要单独看：换台把那一次开台整个挪到新桌上，
 * 原来这张桌上就查不到它后来清台了（table_session_moves 记着从哪张桌换走的）。
 * 拒绝后平板把这一单转进「结果待确认」，请服务员问一下客人、作废这一单。清台以后又开的台不算（同一拨客人可能是服务员在桌台页先开的）
 */
async function assertNotClearedSince(tx: Tx, deps: Deps, t: { id: number; name: string }, placedAt: Date, how: 'offline' | 'online') {
  // 旧平板只传时间，恰在同一毫秒时无法证明先后，请重新核对。断网补单仍按原来的严格大于判断。
  const after = how === 'online' ? tx`>=` : tx`>`;
  const direction = how === 'online' ? tx`(from_table_id = ${t.id} OR to_table_id = ${t.id})` : tx`from_table_id = ${t.id}`;
  const [left] = await tx<{ at: Date; moved: boolean }[]>`
    SELECT at, moved FROM (
      SELECT closed_at AS at, false AS moved FROM table_sessions WHERE table_id = ${t.id} AND closed_at ${after} ${placedAt}
      UNION ALL
      SELECT created_at AS at, true AS moved FROM table_session_moves WHERE ${direction} AND created_at ${after} ${placedAt}
    ) x ORDER BY at LIMIT 1`;
  if (!left) return;
  const tz = deps.config.timezone;
  // 在线下的单（#332）：核对桌号以后这张桌清过台、换过台，这一单才到——是上一拨客人的，不记到这张桌后来的客人账上
  if (how === 'online') {
    throw conflict(
      'TABLE_TURNED_OVER',
      `桌 ${t.name} ${clockIn(tz, new Date(left.at))} ${left.moved ? '换过台' : '清过台'}，这一单是 ${clockIn(tz, placedAt)} 核对桌号时点的，没有记、没有发给厨房：还要的请重新输入桌号再点`,
      { field: 'table' },
    );
  }
  throw conflict(
    'OFFLINE_TABLE_CLEARED',
    `桌 ${t.name} ${clockIn(tz, new Date(left.at))} ${left.moved ? '换过台（客人换到别的桌了）' : '清过台'}，平板 ${clockIn(tz, placedAt)} 存的这一单没有发给厨房：请服务员问一下客人还要不要，要的在点单页重新点`,
  );
}

/** 平板下单按出品口核对（assertOrderOutlets，与点单页同一个函数），拒绝时说清楚是这台平板还是输密码的服务员 */
async function assertTabletOutlets(tx: Tx, actor: Actor, itemIds: number[], who: 'tablet' | 'waiter') {
  try {
    await assertOrderOutlets(tx, actor, itemIds);
  } catch (e) {
    if (!(e instanceof AppError) || e.code !== 'OUTLET_FORBIDDEN') throw e;
    const items = (e.details?.items as string[] | undefined) ?? [];
    throw new AppError(
      403,
      'OUTLET_FORBIDDEN',
      who === 'tablet'
        ? `这台平板不能点${items.map((n) => `「${n}」`).join('')}（这一处没给「点餐平板」开下单权限），请从未下单里去掉，或请服务员在点单页点`
        : `${actor.displayName}不能在这一处下单（${items.map((n) => `「${n}」`).join('')}），请换一位有权限的同事输密码`,
      e.details,
    );
  }
}

/**
 * 这一单记谁经办：开着「点单密码」时是输密码的那位服务员（密码不对、锁了、没有点单权限在这里拒绝）；
 * 没开时是这台平板登录的账号（请求里带了密码也不看）。
 */
async function orderOperator(deps: Deps, rules: Pick<EmenuRules, 'requirePin'>, raw: unknown, device: Actor, source: string): Promise<Actor> {
  if (!rules.requirePin) return device;
  return resolveWaiter(deps, (raw as { pin?: unknown } | null)?.pin, device, source);
}

const KeyParam = z.object({ key: z.uuid('操作编号格式不正确') });

/** 结果待确认时按操作编号查回（只读）：查到就是已经下单；查不到只代表此刻没有已提交的结果 */
export async function emenuOpLookup(db: Db, rawParams: unknown): Promise<EmenuOpLookup> {
  const { key } = parse(KeyParam, rawParams);
  // 查回不用密码：只说下没下成，不带客人已经点了的（MX5）
  const order = await orderByKey(db, key, { ordered: false });
  if (order) return { found: true, order: { ...order, replayed: true } };
  // 填手牌的单记作挂账（bill_post），只填桌号的单记作桌台点单（table_post，餐厅第 3 批）。平板作废时两类都登记（abandonEmenuOrder）：
  // 两类都登记上了才算作废——只登记上一类时，另一类的原请求还可能生效
  return { found: false, abandoned: (await isFenced(db, key, ['bill_post'])) && (await isFenced(db, key, ['table_post'])) };
}

/**
 * 确认作废一笔结果待确认的下单（要点单密码）：登记作废后，原请求即使迟到也不会生效；原请求其实已经生效时返回它的结果、不作废。
 * 与前台的「确认作废」同一套（操作编号的咨询锁，业务类型 bill_post），经办人是输密码的服务员。
 */
export async function abandonEmenuOrder(deps: Deps, rawParams: unknown, raw: unknown, device: Actor, source: string): Promise<EmenuOpLookup> {
  const { key } = parse(KeyParam, rawParams);
  const waiter = await orderOperator(deps, await loadEmenuRules(deps.sql), raw, device, source);
  // 平板不知道原请求最后记成了哪一类（填手牌的是挂账 bill_post，只填桌号的是桌台点单 table_post，餐厅第 3 批）：两类都登记作废，
  // 原请求不管是哪一类、迟到了都不会生效；第一类登记时原请求已经生效的照常查回
  const first = await abandonFrontdeskOp(deps, key, 'bill_post', { actor: waiter, ip: source });
  const result = first.found ? first : await abandonFrontdeskOp(deps, key, 'table_post', { actor: waiter, ip: source });
  if (!result.found) return { found: false, abandoned: result.abandoned };
  const order = await orderByKey(deps.sql, key, { ordered: false });
  if (!order) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号属于前台的另一笔挂账，不能在平板上作废');
  return { found: true, order: { ...order, replayed: true } };
}
