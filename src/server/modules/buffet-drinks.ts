// 自助桌的一单拆成两张账（店主 2027-01-02「方案一」，docs/EMENU_BUFFET_DRINKS.md 第 3、4 节）：
//   · 自助菜品：记在这张桌这次开台的账单上，同一笔里折成 0（tables.ts 的 postSessionLinesTx）；
//   · 另收费的酒水：照原价记在客人手牌的账单上（frontdesk/bills.ts 的 postChargesTx），送到这张桌；
//   · 两张账在同一个事务里，要么都成、要么都不成；操作编号只记一次，由调用方记。
// 平板下单（emenu/core.ts）和点单页给自助桌加菜（tables.ts 的 postTableCharges）都走这里。哪道菜另收费按菜现在的点单分类现算，
// 拆法与页面上那两行数是同一个函数（@shared/buffet-drinks）：页面写的合计对不上就整单拒绝。
// 两张账各出一个出品单号：厨房单的单头按出品单号认桌或认手牌，合成一个号会有一半写错。
//
// 加锁（docs/LOCKING.md）：调用方先锁好 桌台 → 开台 → 来访（lockDrinkGuest），这里接着锁两张账单（id 升序、一次锁完）
// → 整单的沽清（项目 id 升序、一次锁完）→ 写明细、出品单。

import { splitBuffetLines } from '@shared/buffet-drinks';
import { normalizeTagCode } from '@shared/frontdesk';
import type { Tx } from '../db';
import type { Deps, OpContext } from '../lib/context';
import { AppError, conflict, unprocessable } from '../lib/errors';
import type { CustomDishInput } from './custom-dishes';
import { lockDishLimits } from './dining';
import { planDishLines } from './dish-lines';
import { assertDishLocations } from './dish-locations';
import { extraChargeItems } from './extra-charge';
import { assertNotAwayLocked } from './frontdesk/away-lock';
import { postChargesTx } from './frontdesk/bills';
import { assertOpen, businessDate, lockVisits } from './frontdesk/common';
import { postSessionLinesTx, type LockedSession, type TableOrderLine } from './tables';

/** 酒水记给谁：锁住的来访与他现在的手牌 */
export interface DrinkGuest {
  visit: Parameters<typeof assertOpen>[0];
  tagCode: string;
}

/**
 * 锁住这位客人（来访 FOR UPDATE），核对还在店、还是页面上那张牌、没有锁牌外出。调用方已经锁好桌台与开台：
 * 先锁来访再锁桌台会和选桌页换手牌、清台反着等（docs/LOCKING.md）
 */
export async function lockDrinkGuest(tx: Tx, seat: { visitId: number; tagCode: string }): Promise<DrinkGuest> {
  const visit = (await lockVisits(tx, [seat.visitId])).get(seat.visitId)!;
  assertOpen(visit);
  const [tag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${visit.tagId}`;
  const typed = normalizeTagCode(seat.tagCode);
  if (normalizeTagCode(tag!.code) !== typed) throw conflict('TAG_CHANGED', `这位客人现在用的是手牌 ${tag!.code}，不是 ${typed}：请重新填手牌再下单`, { field: 'tag' });
  await assertNotAwayLocked(tx, visit.id, tag!.code);
  return { visit, tagCode: tag!.code };
}

export interface BuffetSplitInput {
  key: string;
  requestHash: string;
  /** 锁好、核对过开着的自助桌 */
  session: LockedSession;
  tableName: string;
  guest: DrinkGuest;
  lines: TableOrderLine[];
  /** 点单页的临时项目：自助桌记不了（postSessionLinesTx 拒绝） */
  customLines?: CustomDishInput[];
  /** 页面上看到的：全部照价的合计、其中另收费的酒水合计 */
  expectedTotal: number;
  expectedPaid: number | undefined;
  orderNote?: string;
  /** tablet：平板送单（时价、称重的点不了，出品口调用方核对过）；desk：点单页，按出品口核对下单权限 */
  from: 'tablet' | 'desk';
}

export interface BuffetSplitPosted {
  tagCode: string;
  /** 全部照价的合计（分），其中另收费的酒水合计 */
  total: number;
  drinksTotal: number;
  /** 自助菜品、酒水各自的出品单号；没有那一份的为 null */
  orderNo: string | null;
  drinksOrderNo: string | null;
  lines: { name: string; quantity: number; note: string }[];
  /** 自助菜品、酒水各几份（加料跟着主菜，不另算） */
  freeQuantity: number;
  drinksQuantity: number;
  date: string;
  pricedOnSite: Awaited<ReturnType<typeof postSessionLinesTx>>['pricedOnSite'];
  manualLines: Awaited<ReturnType<typeof postSessionLinesTx>>['manualLines'];
}

const mainQuantity = (lines: readonly { quantity: number; addonOf?: number | undefined }[]) => lines.reduce((n, l) => n + (l.addonOf === undefined ? l.quantity : 0), 0);
const totalsChanged = () => conflict('PRICE_CHANGED', '价格或者哪些另收费刚刚有调整，自助菜品、酒水的合计和确认时不一样：请核对后重新确认');
/** 两份各自核对合计：哪一份对不上都说同一句话（只写一半的新合计会看不懂） */
const sameTotals = async <T>(post: Promise<T>): Promise<T> =>
  post.catch((e: unknown) => {
    throw e instanceof AppError && e.code === 'PRICE_CHANGED' ? totalsChanged() : e;
  });

export async function postBuffetSplitTx(tx: Tx, deps: Deps, a: BuffetSplitInput, ctx: OpContext & { at: Date }): Promise<BuffetSplitPosted> {
  const { session: s, guest } = a;
  const itemIds = a.lines.map((l) => l.itemId);
  const { nameOf, isExtra } = await extraChargeItems(tx, itemIds);
  const { free, paid, drinkAddons } = splitBuffetLines(a.lines, isExtra);
  if (drinkAddons.length) {
    const itemId = a.lines[drinkAddons[0]!]!.itemId;
    throw unprocessable('DRINK_ADDON_SEPARATE', `「${nameOf(itemId)}」是另收费的酒水，不能当加料配在自助菜品上：请单独点一份`, { itemId });
  }
  // 页面没写酒水合计的（自助桌的单都要写，没点酒水写 0）：客人没看到要收多少，不能替他记
  if (a.expectedPaid === undefined) throw totalsChanged();

  // ① 两张账单 → ② 整单的沽清：各一次锁完
  await tx`SELECT id FROM bills WHERE id IN ${tx([s.billId, guest.visit.billId])} ORDER BY id FOR UPDATE`;
  const plans = await planDishLines(tx, a.lines, { strict: true, isDish: () => true, nameOf });
  const date = await businessDate(tx, deps, ctx.at);
  await lockDishLimits(
    tx,
    plans.flatMap((p, i) => [itemIds[i]!, ...(p.parts ?? []).map((x) => x.itemId)]),
    date,
  );

  const food =
    free.lines.length || a.customLines?.length
      ? await sameTotals(
          postSessionLinesTx(tx, deps, s, { key: a.key, lines: free.lines, customLines: a.customLines, expectedTotal: a.expectedTotal - a.expectedPaid, orderNote: a.orderNote }, ctx, {
            checkOutlets: a.from === 'desk',
          }),
        )
      : null;
  if (!food && a.expectedTotal !== a.expectedPaid) throw totalsChanged();

  const drinks = paid.lines.length ? await sameTotals(postDrinks(tx, deps, a, paid.lines, ctx)) : null;
  if (!drinks && a.expectedPaid !== 0) throw totalsChanged();

  // 记下这一桌是谁的手牌（收银先开的自助桌原来没有；几位客人同桌的记第一张，各人的账看每一单，MX12）
  const label = `手牌 ${guest.tagCode}`;
  await tx`
    UPDATE table_sessions SET visit_id = coalesce(visit_id, ${guest.visit.id}), guest_label = CASE WHEN guest_label = '' THEN ${label} ELSE guest_label END
     WHERE id = ${s.id} AND (visit_id IS NULL OR guest_label = '')`;
  return {
    tagCode: guest.tagCode,
    total: (food?.total ?? 0) + (drinks?.total ?? 0),
    drinksTotal: drinks?.total ?? 0,
    orderNo: food?.orderNo ?? null,
    drinksOrderNo: drinks?.orderNo ?? null,
    lines: [...(food?.lines ?? []), ...(drinks?.lines ?? [])].map((l) => ({ name: l.name, quantity: l.quantity, note: l.note })),
    freeQuantity: mainQuantity(free.lines),
    drinksQuantity: mainQuantity(paid.lines),
    date,
    pricedOnSite: food?.pricedOnSite ?? [],
    manualLines: food?.manualLines ?? [],
  };
}

/** 酒水那一份：照原价挂到手牌上，送到这张桌；位置照自助位置核对（勾了自助的才能在这里点） */
async function postDrinks(tx: Tx, deps: Deps, a: BuffetSplitInput, lines: TableOrderLine[], ctx: OpContext & { at: Date }) {
  const { session: s, guest, tableName } = a;
  const [table] = await tx<{ area: string }[]>`SELECT area FROM dining_tables WHERE id = ${s.tableId}`;
  await assertDishLocations(
    tx,
    { area: table?.area ?? '', buffet: true },
    lines.map((l) => l.itemId),
  );
  return postChargesTx(
    tx,
    deps,
    guest.visit.id,
    {
      clientKey: a.key,
      lines: lines.map((l) => ({ ...l, technicianId: undefined, callType: undefined })),
      customLines: [],
      expectedTotal: a.expectedPaid!,
      backfill: undefined,
      orderNote: a.orderNote,
    },
    { key: a.key, requestHash: a.requestHash, backfill: null, keyless: true, ...(a.from === 'tablet' ? { deliverTo: tableName } : {}) },
    ctx,
    { dining: { onlyKitchen: true }, toTable: { at: async () => ({ name: tableName, buffetSessionId: s.id }) }, ...(a.from === 'desk' ? { outlets: true } : {}) },
  );
}
