// 退掉换来免票的按摩，门票钱怎么扣回（店主 2027-01-02，JD8；docs/CASHIER_GIFTS.md 第 1.2 节）。页面的默认金额、服务端的核对、给人看的话共用这一份。
//   · 照结账时记下的算：哪几项按摩、算了多少、每满多少得一张、免了哪几张票；后来关掉礼遇、改门槛、改票价都不影响；
//   · 看累计（以前生效的退款单加这一次）：分几次退不重复扣，也绕不过去；退完还够门槛的不扣；作废了的退款单当没退过；
//   · 只从按摩的退款里扣，最多扣到 0；以前连门票一起送掉的、升级以前没扣就退掉的，不再追；
//   · 只退钱不退份数的（份数 0）是补偿，按摩还算做过；累计退的钱超过一份的一半，才当这一份退掉了；
//   · 说不准的都往少扣算：几张手牌有同名项目时先当退的是没换免票的那份，不够免的票先算便宜的那张。

import { defaultRefundAmount, type RefundOptions } from './checkout';
import { formatYuan } from './money';
import { correctByVoid } from './refund-hints';

type Item = RefundOptions['items'][number];
type GiftItem = NonNullable<RefundOptions['massageGift']>['items'][number];
/** 退款核对里算这件事要用的两样 */
export type RefundGiftSource = Pick<RefundOptions, 'items' | 'massageGift'>;
interface ItemKey {
  category: string;
  name: string;
}
export interface RefundPick extends ItemKey {
  quantity: number;
  amount: number;
}

const isSame = (a: ItemKey) => (b: ItemKey) => a.category === b.category && a.name === b.name;

/** 这一项从头退 units 份，客人付的是多少（与每次退款的默认金额同一个算法） */
const paidFor = (i: Item, units: number) =>
  defaultRefundAmount({ remainingQuantity: i.quantity, remainingAmount: Math.max(0, i.amount - i.discount - (i.coveredAmount ?? 0)), coveredAmount: i.coveredAmount }, units);

/** 累计退了 quantity 份、amount 钱，算退掉了几份 */
function unitsReturned(i: Item, quantity: number, amount: number): number {
  let n = Math.min(Math.max(0, quantity), i.quantity);
  while (n < i.quantity && amount * 2 > paidFor(i, n) + paidFor(i, n + 1)) n++;
  return n;
}

/** 累计退到某一步：还够免几张、少掉的那几张票多少钱、比扣回门票以后该退的多退了多少（负数 = 还没退到头） */
function stateOf(o: RefundGiftSource, doneOf: (i: Item) => { quantity: number; amount: number }) {
  const g = o.massageGift!;
  const cards = g.cards.map((c) => c.massage);
  let left = cards.reduce((n, m) => n + m, 0);
  let over = 0;
  for (const gi of g.items) {
    const i = o.items.find(isSame(gi));
    if (!i) continue;
    const done = doneOf(i);
    const units = unitsReturned(i, done.quantity, done.amount);
    const worth = paidFor(i, units);
    over += Math.min(done.amount, worth) - worth;
    const value = gi.units > 0 ? Math.floor((gi.value * Math.min(gi.units, Math.max(0, units - gi.spare))) / gi.units) : 0;
    left -= value;
    if (gi.card !== null) cards[gi.card]! -= value;
  }
  // 两种算法都只会多算不会少算够免几张，取小的：按摩合在一起按最低的门槛；每张手牌各按自己的门槛（分不清是谁的那几份当没退）
  const kept = Math.min(
    g.cuts.length,
    Math.floor(Math.max(0, left) / Math.min(...g.cards.map((c) => c.every))),
    cards.reduce((n, m, k) => n + Math.floor(Math.max(0, m) / g.cards[k]!.every), 0),
  );
  const cut = g.cuts.slice(0, g.cuts.length - kept).reduce((n, c) => n + c, 0);
  return { kept, cut, over: over + cut };
}

const giftItemOf = (o: RefundGiftSource, p: ItemKey): GiftItem | undefined => o.massageGift?.items.find(isSame(p));

/** 以前退到哪了、加上这次退到哪 */
function statesOf(o: RefundGiftSource, picked: readonly RefundPick[]) {
  const before = stateOf(o, (i) => ({ quantity: i.refundedQuantity, amount: i.refundedAmount }));
  const after = stateOf(o, (i) => {
    const mine = picked.filter(isSame(i));
    return { quantity: i.refundedQuantity + mine.reduce((n, p) => n + p.quantity, 0), amount: i.refundedAmount + mine.reduce((n, p) => n + p.amount, 0) };
  });
  return { before, after };
}

/** 照这几项、这些金额退，还有多少门票钱没扣回（以前已经多退的不算在这次头上） */
function uncollected(o: RefundGiftSource, picked: readonly RefundPick[]): number {
  const mine = picked.filter((p) => giftItemOf(o, p));
  if (mine.length === 0) return 0;
  const { before, after } = statesOf(o, mine);
  return Math.min(
    mine.reduce((n, p) => n + p.amount, 0),
    Math.max(0, after.over - Math.max(0, before.over)),
  );
}

export interface RefundGift {
  /** 已经从这次的退款里扣回的门票钱 */
  back: number;
  /** 还没扣回的：大于 0 要写「连门票一起送」的原因才能退 */
  kept: number;
  /** 这次的按摩不扣门票时退多少、扣回门票以后最多退多少（0 = 要扣的比退的还多） */
  full: number;
  max: number;
  /** 退完以后还够免几张 */
  ticketsLeft: number;
}

/** 这次退款与按摩礼遇的关系：没有礼遇、没退到换来免票的按摩、退完还够门槛的为 null */
export function refundGiftOf(o: RefundGiftSource, picked: readonly RefundPick[]): RefundGift | null {
  const mine = picked.filter((p) => giftItemOf(o, p));
  if (mine.length === 0) return null;
  const { before, after } = statesOf(o, mine);
  const whole = mine.map((p) => {
    const i = o.items.find(isSame(p))!;
    if (p.quantity > 0) return { ...p, amount: Math.max(p.amount, defaultRefundAmount(i, p.quantity)) };
    const units = unitsReturned(i, i.refundedQuantity, i.refundedAmount + p.amount);
    return { ...p, amount: Math.max(p.amount, Math.min(i.remainingAmount, paidFor(i, units) - i.refundedAmount)) };
  });
  const sum = (list: readonly RefundPick[]) => list.reduce((n, p) => n + p.amount, 0);
  const due = uncollected(o, whole);
  const kept = uncollected(o, mine);
  const max = sum(whole) - due;
  // 一分没填的（页面默认扣到 0 的除外）、只补偿一点没动到门槛的，不用说
  if (due === 0 || (kept === 0 && (sum(mine) === 0 ? max > 0 : after.cut === before.cut))) return null;
  return { back: due - kept, kept, full: sum(whole), max, ticketsLeft: after.kept };
}

/**
 * 退款区每一项默认退多少：照份数算（份数 0 是剩下的全部），再把按摩礼遇要扣回的门票钱扣掉。amount 为空的是没改过的，改过的照填的不动，
 * 新加的一项只担它自己多出来的那部分。先从钱多的一项里扣，一项不够扣的按金额摊
 */
export function refundDefaults(o: RefundGiftSource, picked: readonly (ItemKey & { quantity: number; amount: number | null })[]): number[] {
  const out = picked.map((p) => {
    if (p.amount !== null) return p.amount;
    const i = o.items.find(isSame(p));
    if (!i) return 0;
    return p.quantity > 0 ? defaultRefundAmount(i, p.quantity) : i.remainingAmount;
  });
  const auto = picked.flatMap((p, k) => (p.amount === null && giftItemOf(o, p) ? [k] : [])).sort((a, b) => out[b]! - out[a]! || a - b);
  if (auto.length === 0) return out;
  const typed = picked.flatMap((p) => (p.amount === null ? [] : [{ ...p, amount: p.amount }]));
  const due = uncollected(
    o,
    picked.map((p, k) => ({ ...p, amount: out[k]! })),
  );
  const sum = auto.reduce((n, k) => n + out[k]!, 0);
  let left = Math.min(sum, Math.max(0, due - uncollected(o, typed)));
  if (left < out[auto[0]!]!) {
    out[auto[0]!]! -= left;
    return out;
  }
  const total = left;
  for (const [n, k] of auto.entries()) {
    const take = Math.min(left, n === auto.length - 1 ? left : Math.ceil((total * out[k]!) / sum));
    out[k]! -= take;
    left -= take;
  }
  return out;
}

/**
 * 给人看的那一句；不用说的为 null。for：退款区（页面与服务端拒绝时）、批准退款申请的人；reason 是申请人写的「连门票一起送」的原因
 */
export function refundGiftNotice(o: RefundGiftSource, picked: readonly RefundPick[], view: { approving?: boolean; reason?: string | null } = {}): string | null {
  const r = refundGiftOf(o, picked);
  if (!r) return null;
  const g = o.massageGift!;
  const total = formatYuan(g.cuts.reduce((n, c) => n + c, 0));
  const head = `这单因按摩满 ${formatYuan(Math.min(...g.cards.map((c) => c.every)))} 免了 ${g.cuts.length > 1 ? `${g.cuts.length} 张门票共 ${total}` : `${total} 门票`}，退掉按摩后${r.ticketsLeft > 0 ? `只够免 ${r.ticketsLeft} 张` : '就不够了'}`;
  const redo = `${correctByVoid(o.items)}改单重结`;
  const most = formatYuan(r.max);
  if (view.approving) {
    if (r.kept === 0) return `${head}。这张申请已经扣回门票 ${formatYuan(r.back)}；要连门票一起送，就驳回，让申请人把按摩的金额改回 ${formatYuan(r.full)} 并写原因`;
    const no = r.max > 0 ? `驳回，让申请人把按摩的金额改成 ${most} 再提交` : `驳回，${redo}`;
    return view.reason
      ? `${head}。申请人要连门票 ${formatYuan(r.kept)} 一起送，没有扣回，原因：${view.reason}；不同意就${no}`
      : `${head}。这张申请没有扣回门票 ${formatYuan(r.kept)}，也没写原因：同意连门票一起送，先写上原因再批准；不同意就${no}`;
  }
  if (r.max <= 0) {
    return `${head}，要扣回的门票比这次退的按摩还多，扣完没有可退的。要连门票一起送，把金额改回 ${formatYuan(r.full)} 并写原因；要收回门票请${redo}${picked.some((p) => p.quantity > 0) ? '；按摩做过了、只补偿一点的，把份数改成 0' : ''}`;
  }
  return r.kept === 0
    ? `${head}，已经扣回门票 ${formatYuan(r.back)}；要连门票一起送，把金额改回 ${formatYuan(r.full)} 并写原因`
    : `${head}，还有 ${formatYuan(r.kept)} 门票没扣回。不送就把按摩的金额改成 ${most}；要连门票一起送，写上原因再退`;
}
