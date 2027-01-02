/**
 * 点单页与自助桌的酒水（店主 2027-01-02 MX6–MX8、MX10、MX14，docs/EMENU_BUFFET_DRINKS.md 第 6 节）：
 *   · 点给自助桌：菜折成 0；餐厅的酒水照原价另收费，记在客人手牌上。下单前问记到哪张手牌，页面写的两行数就是入账的数
 *     （拆法与平板、门店系统同一个：src/shared/buffet-drinks.ts）；
 *   · 按手牌点酒水：不用先选桌，可以写送到哪张自助桌（出品单写桌名），不写就是客人自己来取。
 */
import { useEffect, useState } from 'react';
import { buffetTotals, splitBuffetLines, type BuffetTotals } from '@shared/buffet-drinks';
import { isBuffetExtraChargeSlot, type DiningGuest, type DiningSlot, type MenuDish, type TablesBoard } from '@shared/dining';
import { onFloor } from '@shared/menu-tiers';
import { formatYuan } from '@shared/money';
import { cn } from '../../lib/utils';
import { Kbd } from '../../components/ui';
import type { useToast } from '../../components/Toast';
import { useTableSession } from '../dining/queries';
import type { useAsk } from './deskKit';
import { DRINK_TAG_ASK } from './orderDeskCard';
import type { CartLine, Target } from './orderDeskCart';
import { isTableDish, tableNamed } from './orderDeskSeat';

/** 自助桌上另收费的菜（餐厅的酒水） */
export const isExtraDish = (d: DiningSlot | null | undefined): boolean => !!d && isBuffetExtraChargeSlot(d);

const APART = '是酒水，自助桌上请单独点';
/** 加料自己是酒水、主菜是自助菜品：自助桌上不能这样配（MX10），门店系统也不收 */
export const addonApart = (main: DiningSlot, addon: DiningSlot | null | undefined): string | null => (!isExtraDish(main) && isExtraDish(addon) ? APART : null);

type BuffetLine = Pick<CartLine, 'key' | 'dishId' | 'quantity' | 'addonOf'> & { dish: Pick<MenuDish, 'name' | 'outlet' | 'group' | 'zoneIds'> | null };
interface BuffetCart {
  totals: BuffetTotals;
  /** 折成 0 的那几行（加料跟着主菜） */
  free: ReadonlySet<string>;
  /** 配在自助菜品上的酒水加料，叫什么；没有为 null */
  apart: string | null;
}
/** 点给自助桌的这一单拆开来是多少；amountOf 是一行照价的金额 */
export function buffetCartOf<L extends BuffetLine>(lines: readonly L[], amountOf: (l: L) => number): BuffetCart {
  const extra = new Set(lines.filter((l) => isExtraDish(l.dish)).map((l) => l.dishId));
  const rows = lines.map((l) => ({
    itemId: l.dishId,
    quantity: l.quantity,
    amount: amountOf(l),
    addonOf: l.addonOf === undefined ? undefined : lines.findIndex((x) => x.key === l.addonOf),
  }));
  const isExtra = (id: number) => extra.has(id);
  const { free, drinkAddons } = splitBuffetLines(rows, isExtra);
  return { totals: buffetTotals(rows, isExtra), free: new Set(free.from.map((i) => lines[i]!.key)), apart: drinkAddons.length ? (lines[drinkAddons[0]!]!.dish?.name ?? '酒水') : null };
}

/** 下单键上写的两笔钱：「自助 ¥0 · 酒水 ¥54.00 记手牌 A8060」，和入账一样；还不知道手牌的不写号，按下去再问 */
export const buffetText = (t: BuffetTotals, tag: string): string =>
  [t.freeQuantity || !t.paidQuantity ? '自助 ¥0' : '', t.paidQuantity ? `酒水 ${formatYuan(t.paidTotal)} 记手牌${tag && ` ${tag}`}` : ''].filter(Boolean).join(' · ');

/** 一单拆成两张账以后：酒水记到谁、多少钱，有没有记到桌上的菜 */
export interface DrinkSplit {
  visitId: number;
  tagCode: string;
  paidTotal: number;
  hasFree: boolean;
}
/** 从发出去的内容认出来（刷新以后查回的那一笔，页面上已经没有菜篮了）；不是拆单的为 null */
export function drinkSplitOf(body: unknown, dishOf: (id: number) => DiningSlot | null): DrinkSplit | null {
  const b = body as { visitId?: number; tagCode?: string; expectedPaid?: number; lines?: { itemId: number; addonOf?: number }[] } | null;
  if (!b?.visitId || !b.tagCode || b.expectedPaid === undefined) return null;
  return { visitId: b.visitId, tagCode: b.tagCode, paidTotal: b.expectedPaid, hasFree: (b.lines ?? []).some((l) => l.addonOf === undefined && !isExtraDish(dishOf(l.itemId))) };
}
/** 下好了写哪一句：和入账的两张账一样 */
export const drinkSplitText = (s: DrinkSplit, table: string): string => `${s.hasFree ? `自助菜品记到桌 ${table}（¥0），` : ''}酒水 ${formatYuan(s.paidTotal)} 记到手牌 ${s.tagCode}（送桌 ${table}）`;
/** 去哪张点菜单上认这一单的出品单：整单都是酒水的在客人手牌上，别的在桌上 */
export const splitReceiptTarget = (t: Target, s: DrinkSplit | null): Target => (s && !s.hasFree ? { kind: 'guest', g: { visitId: s.visitId, tagCode: s.tagCode } as DiningGuest } : t);

type BoardTable = TablesBoard['tables'][number];
type DeliverTo = { id: number; name: string; area: string };
/** 问酒水送到哪张自助桌：空着回车 = 不送（客人自己来取），按 Esc 照原来的（undefined） */
export async function askDeliverTable(o: {
  kit: Pick<ReturnType<typeof useAsk>, 'askFor'>;
  toast: ReturnType<typeof useToast>;
  tables: readonly BoardTable[];
  buffetAreas: readonly string[];
  tagCode: string;
}): Promise<DeliverTo | null | undefined> {
  for (;;) {
    const raw = await o.kit.askFor({
      title: '酒水送到哪桌',
      prompt: `记在手牌 ${o.tagCode} 上，出品单写桌号。敲自助桌的桌号回车；空着回车 = 客人自己来取`,
      placeholder: '桌号，例如 A05',
      fallback: '',
    });
    if (raw === null) return undefined;
    if (!raw.trim()) return null;
    const t = tableNamed(raw, o.tables);
    if (!t) o.toast({ tone: 'error', title: `没有桌「${raw.trim()}」`, body: '核对一下桌号再敲一次' });
    else if (!o.buffetAreas.includes(t.area)) o.toast({ tone: 'error', title: `桌 ${t.name} 不在自助餐区`, body: '酒水只能这样送到自助桌；收费区的桌请敲桌号，点给那张桌' });
    else if (!t.active || t.state === 'maintenance') o.toast({ tone: 'error', title: `桌 ${t.name} ${t.active ? '在维修' : '停用了'}`, body: '换一张桌再敲一次' });
    else return { id: t.id, name: t.name, area: t.area };
  }
}

export function useBuffetOrder(o: {
  kit: ReturnType<typeof useAsk>;
  toast: ReturnType<typeof useToast>;
  target: Target | null;
  /** 点给自助桌 */
  buffet: boolean;
  lines: readonly (BuffetLine & CartLine)[];
  amountOf: (l: CartLine & { dish: MenuDish | null }) => number;
  board: TablesBoard | undefined;
  /** 店里的分区：酒水没勾那张自助桌的位置的，送不过去 */
  zones: readonly { id: number; name: string }[];
  /** 按手牌点、不送房间、也没送去平板开着的台：这时才问送到哪张自助桌 */
  byTag: boolean;
  /** 只按手牌找客人（找不到自己提示） */
  find: (code: string) => Promise<Target | null>;
}) {
  const { kit, toast, target, lines, board } = o;
  const cart = o.buffet ? buffetCartOf(lines, o.amountOf as (l: BuffetLine) => number) : null;
  const paidQuantity = cart?.totals.paidQuantity ?? 0;
  // 这一单刚才点给的手牌，或者上次答的（被拒绝了再下一次）：换到自助桌以后先填好它；菜篮清空就不算了
  const [asked, setAsked] = useState('');
  const guestTag = target?.kind === 'guest' ? target.g.tagCode : '';
  const empty = lines.length === 0;
  useEffect(() => {
    if (empty) setAsked('');
    else if (guestTag) setAsked(guestTag);
  }, [empty, guestTag]);
  const detail = useTableSession(target?.kind === 'table' && paidQuantity ? target.sessionId : null).data;
  const known = [...new Set((detail?.tagDrinks ?? []).filter((d) => d.status === 'active').map((d) => d.tagCode))];
  // 桌上记了几张手牌的不替他选：记错人要到前台作废重下
  const payer = asked || (known.length === 1 ? known[0]! : '');

  const askTag = async (): Promise<DrinkSplit | null> => {
    if (!cart) return null;
    const { paidTotal, freeQuantity } = cart.totals;
    for (let initial: string | undefined = payer; ; initial = undefined) {
      const raw = await kit.askFor({
        title: DRINK_TAG_ASK,
        prompt: `酒水另收费，请刷或输入客人手牌，记到手牌上（${paidQuantity} 份 ${formatYuan(paidTotal)}）${initial ? `。是 ${initial} 就直接回车` : known.length ? `。这桌点过酒水的：${known.join('、')}` : ''}`,
        placeholder: '手牌号',
        ...(initial ? { initial } : {}),
      });
      if (!raw?.trim()) return null;
      const t = await o.find(raw);
      if (t?.kind !== 'guest') continue;
      setAsked(t.g.tagCode);
      return { visitId: t.g.visitId, tagCode: t.g.tagCode, paidTotal, hasFree: freeQuantity > 0 };
    }
  };

  const [to, setTo] = useState<(DeliverTo & { visitId: number }) | null>(null);
  const buffetAreas = board?.buffetAreas ?? [];
  const canDeliver = o.byTag && target?.kind === 'guest' && buffetAreas.length > 0 && lines.some((l) => !l.addonOf && isExtraDish(l.dish)) && !lines.some((l) => isTableDish(l.dish));
  const deliver = canDeliver && to?.visitId === target.g.visitId ? to : null;
  const zoneId = o.zones.find((z) => z.name === deliver?.area)?.id ?? null;
  const offFloor = deliver ? lines.find((l) => l.dish && isExtraDish(l.dish) && !onFloor(l.dish, zoneId)) : undefined;
  const askDeliver = async () => {
    if (!canDeliver) return toast({ tone: 'info', title: '现在不用写送到哪张自助桌', body: '按手牌点餐厅的酒水时才用；单里有餐厅的菜要点给桌' });
    const next = await askDeliverTable({ kit, toast, tables: board?.tables ?? [], buffetAreas, tagCode: target.g.tagCode });
    if (next !== undefined) setTo(next && { ...next, visitId: target.g.visitId });
  };

  return {
    free: cart?.free,
    /** 下单键上写的两笔钱；不是自助桌的为空 */
    text: cart ? buffetText(cart.totals, payer) : '',
    /** 这一单要先问记到哪张手牌 */
    needsTag: paidQuantity > 0,
    askTag,
    /** 客人要付的：自助桌只有酒水；不是自助桌的为 null，照原来的算 */
    due: cart ? cart.totals.paidTotal : null,
    /** 下了会被拒的先写出来：配在自助菜品上的酒水（换到自助桌之前配的）；没勾那个位置的酒水 */
    problem: cart?.apart
      ? `「${cart.apart}」${APART}：去掉配它的那道菜重新点`
      : offFloor
        ? `「${offFloor.dish!.name}」没有勾「${deliver!.area}」，送不到桌 ${deliver!.name}：改成客人自己来取，或去掉它`
        : null,
    canDeliver,
    deliver,
    askDeliver,
  };
}

/** 按手牌点酒水：送到哪张自助桌（可以不写） */
export function DeliverLine({ to, onAsk }: { to: { name: string } | null; onAsk: () => void }) {
  return (
    <button
      type="button"
      onClick={onAsk}
      aria-pressed={!!to}
      className={cn('tap relative mt-1.5 min-h-8 rounded-full border px-3 py-1 text-left text-[12.5px] font-semibold', to ? 'border-pine bg-pine text-paper' : 'border-line bg-paper-2 text-ink-2')}
      data-testid="order-deliver"
    >
      {to ? `酒水送到桌 ${to.name}（记手牌，出品单写桌号）· 点一下改` : '酒水送到哪张自助桌？点一下（现在是客人自己来取）'} <Kbd>F10</Kbd>
    </button>
  );
}
