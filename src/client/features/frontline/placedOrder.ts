// 下单以后认出「这一次」下的是哪一张出品单（Codex 审查 e758adc，新版点单、吧台共用）：下单的回复不带出品单号，
// 取餐号原来取点菜单最后一单——两台终端同时给同一位客人或同一桌下单时会报错。现在下单前记下已有的出品单号，
// 下单后只在多出来的那几张里认：只多一张就是它；多了几张的按主菜（不算加料）的菜品与份数跟这次发出去的一模一样的那一张；
// 认不出（对不上，或不止一张对得上）就不报取餐号，请店员核对。
// 8.3.45（点单接口清单第 3 项、吧台第 8 项）：等叫 / 加急 / 打包随下单一起发（每一行的 hold、urgent、takeaway），
// 不再下单以后对上出品单补标；「结果待确认」重提的也带着，查回成功的照样标上了。
import type { DiningReceipt, DiningReceiptOrder, PendingDish } from '@shared/dining';

export type OrderFlag = 'hold' | 'urgent' | 'takeaway';
export const ORDER_FLAGS: readonly OrderFlag[] = ['hold', 'urgent', 'takeaway'];
const NAMES: Record<OrderFlag, string> = { hold: '等叫', urgent: '加急', takeaway: '打包' };

/** 发出去的一行（新版点单、吧台的购物车行都有这几样） */
export type SentLine = { dishId: number; quantity: number; addonOf?: string } & Partial<Record<OrderFlag, boolean>>;

/** 一行下单时带的标记：只带标了的（没标的不带，与升级前的请求一样）；加料不带，服务端让它跟着主菜 */
export const sentFlags = (l: SentLine): Partial<Record<OrderFlag, true>> => (l.addonOf ? {} : Object.fromEntries(ORDER_FLAGS.filter((f) => l[f]).map((f) => [f, true] as const)));

/** 下单前记下这位客人（这一桌）已有的出品单号 */
export const orderNosOf = (r: DiningReceipt): Set<string> => new Set(r.orders.flatMap((o) => (o.orderNo ? [o.orderNo] : [])));

const signature = (xs: readonly { itemId: number | null; quantity: number }[]) =>
  xs
    .map((x) => `${x.itemId ?? '-'}×${x.quantity}`)
    .sort()
    .join(',');

/**
 * 多出来的出品单里哪一张是这一次的，连同它还没上的主菜（按出品单编号排，就是下单时的先后）；认不出交回原因：
 * none = 一张都没多出来，ambiguous = 多出来几张、按组成对不上或不止一张对得上。
 * pending 只在多出来不止一张时才要（按组成认），用函数传进来，用不着就不取
 */
export async function ownOrder(
  receipt: DiningReceipt,
  before: ReadonlySet<string>,
  pending: () => Promise<readonly PendingDish[]>,
  sent: readonly SentLine[],
): Promise<{ order: DiningReceiptOrder; mains: () => Promise<PendingDish[]> } | { why: 'none' | 'ambiguous' }> {
  const fresh = receipt.orders.filter((o) => o.orderNo && !before.has(o.orderNo));
  let cache: readonly PendingDish[] | null = null;
  const all = async () => (cache ??= await pending());
  const mainsOf = async (o: DiningReceiptOrder) => {
    const lines = new Set(o.lines.map((l) => l.billLineId));
    return (await all()).filter((p) => lines.has(p.billLineId) && !p.addonOf).sort((a, b) => a.id - b.id);
  };
  if (fresh.length === 1) return { order: fresh[0]!, mains: () => mainsOf(fresh[0]!) };
  if (!fresh.length) return { why: 'none' };
  const want = signature(sent.filter((l) => !l.addonOf).map((l) => ({ itemId: l.dishId, quantity: l.quantity })));
  const hits: DiningReceiptOrder[] = [];
  for (const o of fresh) if (signature(await mainsOf(o)) === want) hits.push(o);
  return hits.length === 1 ? { order: hits[0]!, mains: () => mainsOf(hits[0]!) } : { why: 'ambiguous' };
}

/** 这一单下单时一起标了什么（「等叫 1 杯、加急 3 杯，下单时一起标上了」）；没标的为空 */
export function marksText(sent: readonly SentLine[], unit: string): string {
  const parts = ORDER_FLAGS.flatMap((f) => {
    const n = sent.filter((l) => !l.addonOf && l[f]).reduce((sum, l) => sum + l.quantity, 0);
    return n ? [`${NAMES[f]} ${n} ${unit}`] : [];
  });
  return parts.length ? `${parts.join('、')}，下单时一起标上了` : '';
}

/**
 * 下单成了以后：认出这一单（取餐号用），交回这一单与给店员看的一句（标了什么）。
 * - 下单前没取到点菜单（before 为空）：认不了，取餐号照原来报点菜单最后一单（一台终端时就是这一单）
 * - 下单后点菜单没取到、没找到多出来的那张、分不出是哪一张：不报取餐号，说一句请店员核对
 */
export async function afterPlaced(opts: {
  before: ReadonlySet<string> | null;
  receipt: () => Promise<DiningReceipt>;
  pending: () => Promise<readonly PendingDish[]>;
  sent: readonly SentLine[];
  /** 「杯」或「道」 */
  unit: string;
  /** 取餐号没认出来时请店员去哪看，例如「请在制作屏上核对」 */
  check: string;
}): Promise<{ order: DiningReceiptOrder | null; marks: string }> {
  const marks = marksText(opts.sent, opts.unit);
  const lost = (why: string) => ({ order: null, marks: [`这一单没认出来（${why}），取餐号${opts.check}`, marks].filter(Boolean).join('；') });
  if (!opts.before) {
    let last: DiningReceiptOrder | null = null;
    try {
      last = (await opts.receipt()).orders.at(-1) ?? null;
    } catch {
      return lost('下单前、下单后都没取到点菜单');
    }
    return { order: last, marks };
  }
  let own: Awaited<ReturnType<typeof ownOrder>>;
  try {
    own = await ownOrder(await opts.receipt(), opts.before, opts.pending, opts.sent);
  } catch {
    return lost('下单后没取到点菜单');
  }
  if ('why' in own) return lost(own.why === 'none' ? '下单后没在点菜单里找到这一单' : '同时还有别的单下给这位客人，分不出哪一单是这一次的');
  return { order: own.order, marks };
}
