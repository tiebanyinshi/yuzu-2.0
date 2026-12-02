// 下单以后认出「这一次」下的是哪一张出品单（Codex 审查 e758adc，新版点单、吧台共用）：下单的回复不带出品单号，
// 原来按「下单前没有、下单后多出来的出品单」挑第一条同一道菜、同样份数的补等叫 / 加急 / 打包，取餐号取点菜单最后一单——
// 两台终端同时给同一位客人或同一桌下单时，会把标记写到另一单上、报错取餐号。现在下单前记下已有的出品单号，
// 下单后只在多出来的那几张里认：只多一张就是它；多了几张的按主菜（不算加料）的菜品与份数跟这次发出去的一模一样的那一张；
// 认不出（对不上，或不止一张对得上）就不标、不报取餐号，请店员核对，不去改别的单。
import type { DiningReceipt, DiningReceiptOrder, PendingDish } from '@shared/dining';
import { api, errorMessage } from '../../lib/api';

export type OrderFlag = 'hold' | 'urgent' | 'takeaway';
export const ORDER_FLAGS: readonly OrderFlag[] = ['hold', 'urgent', 'takeaway'];
const NAMES: Record<OrderFlag, string> = { hold: '等叫', urgent: '加急', takeaway: '打包' };

/** 发出去的一行（新版点单、吧台的购物车行都有这几样） */
export type SentLine = { dishId: number; quantity: number; addonOf?: string } & Partial<Record<OrderFlag, boolean>>;

/** 下单前记下这位客人（这一桌）已有的出品单号 */
export const orderNosOf = (r: DiningReceipt): Set<string> => new Set(r.orders.flatMap((o) => (o.orderNo ? [o.orderNo] : [])));

const signature = (xs: readonly { itemId: number | null; quantity: number }[]) =>
  xs
    .map((x) => `${x.itemId ?? '-'}×${x.quantity}`)
    .sort()
    .join(',');

/**
 * 多出来的出品单里哪一张是这一次的，连同它还没上的主菜（按出品单编号排，就是下单时的先后）；认不出交回 null。
 * pending 只在多出来不止一张时才要（按组成认），用函数传进来，用不着就不取
 */
export async function ownOrder(
  receipt: DiningReceipt,
  before: ReadonlySet<string>,
  pending: () => Promise<readonly PendingDish[]>,
  sent: readonly SentLine[],
): Promise<{ order: DiningReceiptOrder; mains: () => Promise<PendingDish[]> } | null> {
  const fresh = receipt.orders.filter((o) => o.orderNo && !before.has(o.orderNo));
  let cache: readonly PendingDish[] | null = null;
  const all = async () => (cache ??= await pending());
  const mainsOf = async (o: DiningReceiptOrder) => {
    const lines = new Set(o.lines.map((l) => l.billLineId));
    return (await all()).filter((p) => lines.has(p.billLineId) && !p.addonOf).sort((a, b) => a.id - b.id);
  };
  if (fresh.length === 1) return { order: fresh[0]!, mains: () => mainsOf(fresh[0]!) };
  if (!fresh.length) return null;
  const want = signature(sent.filter((l) => !l.addonOf).map((l) => ({ itemId: l.dishId, quantity: l.quantity })));
  const hits: DiningReceiptOrder[] = [];
  for (const o of fresh) if (signature(await mainsOf(o)) === want) hits.push(o);
  return hits.length === 1 ? { order: hits[0]!, mains: () => mainsOf(hits[0]!) } : null;
}

/** 在认出来的这一单的主菜里，按「同一道菜、同样份数」逐行对上标过的行：交回每种标记要标的出品单编号，与没对上的行 */
export function flagTargets(mains: readonly PendingDish[], sent: readonly SentLine[]): { ids: Record<OrderFlag, number[]>; lost: SentLine[] } {
  const used = new Set<number>();
  const ids: Record<OrderFlag, number[]> = { hold: [], urgent: [], takeaway: [] };
  const lost: SentLine[] = [];
  for (const l of sent.filter((x) => !x.addonOf)) {
    const p = mains.find((x) => !used.has(x.id) && x.itemId === l.dishId && x.quantity === l.quantity);
    if (p) used.add(p.id);
    if (!ORDER_FLAGS.some((f) => l[f])) continue;
    if (!p) lost.push(l);
    else for (const f of ORDER_FLAGS) if (l[f]) ids[f].push(p.id);
  }
  return { ids, lost };
}

/**
 * 下单成了以后：认出这一单（取餐号用），补标等叫 / 加急 / 打包，交回这一单与给店员看的一句。
 * before 为空（下单前没取到点菜单）、点菜单没取到、认不出的：不标、不报取餐号，说清楚请店员核对
 */
export async function afterPlaced(opts: {
  before: ReadonlySet<string> | null;
  receipt: () => Promise<DiningReceipt>;
  pending: () => Promise<readonly PendingDish[]>;
  sent: readonly SentLine[];
  nameOf: (dishId: number) => string;
  /** 「杯」或「道」 */
  unit: string;
  /** 没标上时请店员怎么补，例如「请按 F8 到点菜单里补标」 */
  fix: string;
}): Promise<{ order: DiningReceiptOrder | null; marks: string }> {
  const marked = opts.sent.some((l) => !l.addonOf && ORDER_FLAGS.some((f) => l[f]));
  const miss = (why: string) => ({ order: null, marks: marked ? `等叫 / 加急 / 打包没标上（${why}），${opts.fix}` : '' });
  if (!opts.before) return miss('下单前没取到点菜单');
  let own: Awaited<ReturnType<typeof ownOrder>>;
  try {
    own = await ownOrder(await opts.receipt(), opts.before, opts.pending, opts.sent);
  } catch {
    return miss('没取到出品单');
  }
  if (!own) return miss('同时还有别的单下给这位客人，分不出哪一单是这一次的');
  if (!marked) return { order: own.order, marks: '' };
  let plan: ReturnType<typeof flagTargets>;
  try {
    plan = flagTargets(await own.mains(), opts.sent);
  } catch {
    return { order: own.order, marks: `等叫 / 加急 / 打包没标上（没取到出品单），${opts.fix}` };
  }
  const said: string[] = [];
  for (const f of ORDER_FLAGS) {
    if (!plan.ids[f].length) continue;
    try {
      await api.post('/api/dining/items/flags', { ids: plan.ids[f], [f]: true });
      said.push(`${NAMES[f]} ${plan.ids[f].length} ${opts.unit}已标上`);
    } catch (e) {
      said.push(`${NAMES[f]}没标上：${errorMessage(e)}，${opts.fix}`);
    }
  }
  if (plan.lost.length) said.push(`「${plan.lost.map((l) => opts.nameOf(l.dishId)).join('、')}」没对上出品单，标记没标上，${opts.fix}`);
  return { order: own.order, marks: said.join('；') };
}
