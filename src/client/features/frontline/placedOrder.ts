// 点单、吧台共用。先认回包里和操作编号对应的出品单，其次核对点菜单和实发明细，不按新旧猜取餐号。
// 等叫、加急、打包随下单一起发，按原编号查回或重提成功也不用补标。
import { formatYuan } from '@shared/money';
import type { DiningGuest, DiningReceipt, DiningReceiptOrder, PendingDish, TableSessionDetail } from '@shared/dining';
import type { FrontdeskOpLookup } from '@shared/frontdesk';
import type { RoomOrderResult } from '@shared/room-orders';
import type { FrontdeskPendingOp } from '../frontdesk/pending';

export type OrderFlag = 'hold' | 'urgent' | 'takeaway';
export const ORDER_FLAGS: readonly OrderFlag[] = ['hold', 'urgent', 'takeaway'];
const NAMES: Record<OrderFlag, string> = { hold: '等叫', urgent: '加急', takeaway: '打包' };

/** 发出去的一行（新版点单、吧台的购物车行都有这几样）；临时项目没有菜品，dishId 为 null */
export type SentLine = { dishId: number | null; quantity: number; addonOf?: string } & Partial<Record<OrderFlag, boolean>>;

export type OrderResult = DiningGuest | TableSessionDetail | RoomOrderResult | true;
export type Submission = { key: string; before: ReadonlySet<string> | null; sent: readonly SentLine[] };

/** 查回的桌台明细有操作编号，手牌和房态只确认生效。 */
export const orderFound = (r: Extract<FrontdeskOpLookup, { found: true }>): OrderResult => (r.type === 'table_post' ? r.session : true);

/** 刷新后从原请求恢复实发菜品和标记。加料的 addonOf 是从 0 开始的主菜行号。 */
export function recoveredOrder(op: Pick<FrontdeskPendingOp, 'key' | 'body' | 'url'>, submitted: Submission | null): Submission {
  if (submitted?.key === op.key) return submitted;
  const body = op.body as { clientKey?: string; lines?: unknown; customLines?: unknown } | null;
  const sent: SentLine[] = [];
  if (body?.clientKey === op.key && op.url?.endsWith('/orders') && Array.isArray(body.lines)) {
    for (const l of body.lines) {
      if (!Number.isInteger(l?.itemId) || !Number.isInteger(l.quantity)) return { key: op.key, before: null, sent: [] };
      sent.push({ dishId: l.itemId, quantity: l.quantity, ...(l.addonOf != null ? { addonOf: String(l.addonOf) } : {}), ...sentFlags(l) });
    }
    // 临时项目（F6）排在菜的后面；份数是 1 的没带
    if (Array.isArray(body.customLines)) for (const l of body.customLines) sent.push({ dishId: null, quantity: l?.quantity ?? 1, ...sentFlags(l ?? {}) });
  }
  return { key: op.key, before: null, sent };
}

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
 * 没有下单前的快照时，即使只看到一张也要核对明细。
 */
export async function ownOrder(
  receipt: DiningReceipt,
  before: ReadonlySet<string> | null,
  pending: () => Promise<readonly PendingDish[]>,
  sent: readonly SentLine[],
): Promise<{ order: DiningReceiptOrder; mains: () => Promise<PendingDish[]> } | { why: 'none' | 'ambiguous' }> {
  const fresh = receipt.orders.filter((o) => o.orderNo && !before?.has(o.orderNo));
  let cache: readonly PendingDish[] | null = null;
  const all = async () => (cache ??= await pending());
  const mainsOf = async (o: DiningReceiptOrder) => {
    const lines = new Set(o.lines.map((l) => l.billLineId));
    return (await all()).filter((p) => lines.has(p.billLineId) && !p.addonOf).sort((a, b) => a.id - b.id);
  };
  if (before && fresh.length === 1) return { order: fresh[0]!, mains: () => mainsOf(fresh[0]!) };
  if (!fresh.length) return { why: 'none' };
  const want = signature(sent.filter((l) => !l.addonOf).map((l) => ({ itemId: l.dishId, quantity: l.quantity })));
  if (!want) return { why: 'ambiguous' };
  const hits: DiningReceiptOrder[] = [];
  const known = new Set((await all()).map((l) => l.billLineId));
  for (const o of fresh) {
    if (o.lines.length !== sent.length) continue;
    // 已上菜等情况会让待上明细缺行，不能把剩下的同款误当成唯一匹配。
    if (o.lines.some((l) => !known.has(l.billLineId))) return { why: 'ambiguous' };
    if (signature(await mainsOf(o)) === want) hits.push(o);
  }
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
 * 这一单有水吧赠的、免费的水果：写明实际记了多少钱，客人问价照它答（din5-2，试营业前排查 2026-12-31：康美部从房间点两瓶水赠一瓶，
 * 只写「已下单」，房里又写两瓶的钱）。都照价收的不写；餐厅的菜没有赠的，不看
 */
export function freeText(order: Pick<DiningReceiptOrder, 'lines'> | null): string {
  const live = (order?.lines ?? []).filter((l) => l.state !== 'voided');
  if (!live.some((l) => (l.outlet === 'water' || l.outlet === 'fruit') && (l.unitPrice === 0 || l.amount < l.unitPrice * l.quantity))) return '';
  const paid = live.reduce((n, l) => n + l.amount, 0);
  return paid ? `记账 ${formatYuan(paid)}，赠的、免费的没算钱` : '赠的、免费的，不收钱';
}

// 房态按回包里的出品单号，桌台只取本次操作编号的明细。明确的关联缺失时不再按菜品猜。
function resultOrderNo(result: OrderResult | undefined, key: string | undefined) {
  if (!result || result === true) return undefined;
  if ('order' in result) return result.order.orderNo;
  if ('lines' in result) {
    if (!key) return null;
    const nos = new Set(result.lines.filter((l) => l.postKey === key).map((l) => l.kitchen?.orderNo));
    return nos.size === 1 ? ([...nos][0] ?? null) : null;
  }
  return undefined;
}

/** 下单或查回成功，只报认出来的这一单。 */
export async function afterPlaced(opts: {
  result?: OrderResult;
  key?: string;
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
  try {
    const receipt = await opts.receipt();
    const no = resultOrderNo(opts.result, opts.key);
    if (no !== undefined) {
      const order = no && receipt.orders.find((o) => o.orderNo === no);
      return order ? { order, marks } : lost('没找到对应的出品单');
    }
    // 手牌下单的回复已有待上明细。并发单可能比回复晚，缺行才再取一次。
    const pending = async () => {
      const r = opts.result;
      if (r && r !== true && 'pending' in r) {
        const ids = new Set(r.pending.map((p) => p.billLineId));
        if (receipt.orders.every((o) => !o.orderNo || opts.before?.has(o.orderNo) || o.lines.every((l) => ids.has(l.billLineId)))) return r.pending;
      }
      return opts.pending();
    };
    const own = await ownOrder(receipt, opts.before, pending, opts.sent);
    if ('why' in own) return lost(own.why === 'none' ? '下单后没在点菜单里找到这一单' : opts.before ? '同时还有别的单下给这位客人，分不出哪一单是这一次的' : '明细无法唯一对应');
    return { order: own.order, marks };
  } catch {
    return lost('没取到完整明细');
  }
}
