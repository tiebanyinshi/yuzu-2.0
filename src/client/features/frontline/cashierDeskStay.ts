/**
 * 收银台改版 ⑤a（店主 2026-12-07 CX10–CX14，docs/CASHIER_REVAMP.md 第 10 节）：买单不离场按手牌。
 *
 * 同组里标成「买单不离场」（原来叫「留下 · 先付到现在」，店主 2026-12-12 改名）的几张，和离场的一起收：每张此刻的全额由服务端按结账同一套算法算（prepay-quote 的 currentDueCents），
 * 结账带 stays（服务端再算一遍，对不上拒绝 STAY_AMOUNT_CHANGED）；要收的 = 离场的应收 + 留下的全额。
 * 已经先付够了的（全额是 0）不带。发票（CX14）：谁付款谁开、离场时开，替别人先付的也算付款人的。
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PAYMENT_METHODS } from '@shared/labels';
import { formatYuan } from '@shared/money';
import { checkoutReceivedOf, isPosRef, type CheckoutDetail } from '@shared/checkout';
import { normalizeTagCode } from '@shared/frontdesk';
import { DEPOSIT_REFUND_REF_REQUIRED, refundsByOrigin, TAG_DEPOSIT_METHOD_LABELS, type PrepayQuote, type TagDeposit } from '@shared/tag-deposit';
import { useLivePoll } from '../../lib/livePoll';
import type { useToast } from '../../components/Toast';
import { fetchPrepayQuotes } from '../frontdesk/queries';
import type { Ask } from './cashierDeskModel';

export interface StayLine {
  visitId: number;
  tagCode: string;
  /** 此刻的全额（还没取到为 null） */
  amount: number | null;
}

export const STAY_QUOTES_KEY = ['frontdesk', 'prepay-quote'] as const;

/** 留下的几张此刻的全额；ready = 都取到了（1 张走原单张 GET 保持兼容，多张走单个批量 POST 避免大团并发风暴） */
export function useStays(stayIds: readonly number[], codeOf: (id: number) => string, enabled: boolean) {
  const q = useQuery<PrepayQuote[]>({
    queryKey: stayIds.length === 1 ? ['frontdesk', 'prepay-quote', stayIds[0]!] : ['frontdesk', 'prepay-quote', 'batch', stayIds.join(',')],
    queryFn: () => fetchPrepayQuotes(stayIds),
    enabled: enabled && stayIds.length > 0,
    staleTime: 0,
  });
  // 和结账核对一样 30 秒重取一次：收款中别处给留下的这几张加了单、退了单，要收的跟着变（防并发 BK18）
  const qc = useQueryClient();
  const poll = async () => {
    if (enabled && stayIds.length > 0) await qc.invalidateQueries({ queryKey: ['frontdesk', 'prepay-quote'] });
  };
  useLivePoll(poll, [qc, enabled, stayIds.join()], { intervalMs: 30_000 });
  const amountById = new Map((q.data ?? []).map((item) => [item.visitId, item.currentDueCents]));
  const lines: StayLine[] = stayIds.map((id) => ({ visitId: id, tagCode: codeOf(id), amount: amountById.get(id) ?? null }));
  const total = lines.reduce((n, l) => n + (l.amount ?? 0), 0);
  return {
    lines,
    total,
    ready: lines.every((l) => l.amount !== null),
    fetching: q.isFetching,
    failed: q.isError,
    /** 结账请求里的 stays：全额是 0 的（已经先付够了）不带 */
    body: lines.flatMap((l) => (l.amount && l.amount > 0 ? [{ visitId: l.visitId, amount: l.amount }] : [])),
  };
}

/**
 * 收款前底部大字、小票的应收（店主 2026-12-12）：离场的应收 + 买单不离场的几张此刻的全额。
 * 原来只算离场的那几张，买单不离场的要按了 F12 才加进去，看着像没收它们的钱。
 * leaving = 离场的张数（0 张时 leaveDue 不用）；还有没算出来的（离场的应收或哪张的全额）为 null
 */
export function dueWithStays(leaveDue: number | null, leaving: number, stays: readonly StayLine[]): number | null {
  if (stays.length === 0) return leaveDue;
  if ((leaving > 0 && leaveDue === null) || stays.some((l) => l.amount === null)) return null;
  return (leaving > 0 ? leaveDue! : 0) + stays.reduce((n, l) => n + (l.amount ?? 0), 0);
}

/**
 * 前台体验 02（店主 2026-12-15）：一走一留这一笔一共收多少、怎么分的——离场结清的、买单不离场的（留场预付，记成那张的预付、离场时抵一次）、同组这次不结的。
 * 收款前、核对、确认按钮和完成页同一套数，免得按钮和完成页只写离场的那一半。只管怎么写：预付归属和抵扣照旧（服务端 peelStays）
 */
export interface CollectSplit {
  /** 这次新收的钱：离场的应收减掉押金、预付抵的，加上留场预付的 */
  total: number;
  rows: { kind: 'leave' | 'stay' | 'skip'; text: string; amount: number | null }[];
}
export function collectSplitOf(o: {
  leaveCodes: readonly string[];
  /** 离场的几张的应收（押金、预付抵扣以前） */
  leaveDue: number;
  /** 押金、预付抵了多少（只抵离场的，不抵替别人先付的） */
  offset: number;
  stays: readonly { tagCode: string; amount: number | null }[];
  skipCodes: readonly string[];
}): CollectSplit {
  const leaveDue = o.leaveCodes.length > 0 ? o.leaveDue : 0;
  return {
    total: leaveDue - Math.min(o.offset, Math.max(0, leaveDue)) + o.stays.reduce((n, l) => n + (l.amount ?? 0), 0),
    rows: [
      ...(o.leaveCodes.length > 0 ? [{ kind: 'leave' as const, text: `${o.leaveCodes.join('、')} 离场结清`, amount: leaveDue }] : []),
      ...o.stays.map((l) => ({ kind: 'stay' as const, text: `${l.tagCode} 买单不离场 · 留场预付`, amount: l.amount ?? 0 })),
      ...(o.skipCodes.length > 0 ? [{ kind: 'skip' as const, text: `${o.skipCodes.join('、')} 本次不结`, amount: null }] : []),
    ],
  };
}

/** 同组里这次既不离场、也不买单的几张（合并走的、已办团员离场的不算） */
export function skipCodesOf(mates: readonly { visitId: number; tagCode: string; merged?: boolean; teamLeft?: boolean }[], taken: readonly (number | null)[]): string[] {
  return mates.filter((m) => !m.merged && !m.teamLeft && !taken.includes(m.visitId)).map((m) => m.tagCode);
}

/** 结清以后完成页用的那一份（带结账单编号：查回的别的单不会套上这一份）；没有买单不离场的为 null */
export type DoneSplit = CollectSplit & { id: number };
export function doneSplitOf(
  detail: CheckoutDetail,
  offsets: ReadonlyMap<string, number>,
  stays: readonly { tagCode: string; amount: number }[],
  mates: readonly { visitId: number; tagCode: string; merged?: boolean; teamLeft?: boolean }[],
  stayIds: readonly number[],
): DoneSplit | null {
  if (stays.length === 0) return null;
  const split = collectSplitOf({
    leaveCodes: detail.bills.flatMap((b) => (b.tagCode ? [b.tagCode] : [])),
    leaveDue: checkoutReceivedOf(detail.payments),
    offset: [...offsets.values()].reduce((n, a) => n + a, 0),
    stays,
    skipCodes: skipCodesOf(mates, [...detail.bills.map((b) => b.visitId), ...stayIds]),
  });
  return { id: detail.id, ...split };
}

/** 结账区「本次结账 · …」那一行：离场的牌号，买单不离场的另写；一组只有一张、又没有买单不离场的写「应收」 */
export function payScopeLabel(o: { mates: number; leaveCodes: readonly string[]; stayCodes: readonly string[] }): string {
  const leave = o.leaveCodes.length > 0 ? `手牌 ${o.leaveCodes.join('、')}` : '';
  const stay = o.stayCodes.length > 0 ? `买单不离场 ${o.stayCodes.join('、')}` : '';
  if (stay) return `本次结账 · ${[leave, stay].filter(Boolean).join(' · ')}`;
  if (o.mates <= 1) return '应收';
  if (!leave) return '本次结账 · 一张都没选';
  return o.leaveCodes.length < o.mates ? `本次结账 · ${leave}` : '团队应收';
}

/** 结账核对里押着的、别人付的现金预付：多出来的当面退，要写一句退给谁（CX13）。offsets = 收款里各押金抵了多少 */
export function cashReturnsOf(deposits: readonly TagDeposit[] | undefined, offsets: ReadonlyMap<string, number>): { depositNo: string; payerNote: string; surplus: number }[] {
  return (deposits ?? []).flatMap((d) => {
    if (d.status !== 'held' || d.method !== 'cash' || !d.payerNote) return [];
    const surplus = d.amount - (offsets.get(d.depositNo) ?? 0);
    return surplus > 0 ? [{ depositNo: d.depositNo, payerNote: d.payerNote, surplus }] : [];
  });
}

/** DL3（店主 2026-12-16）：结账核对里押着的、手工登记的微信、支付宝、银行卡收的，多出来的在 POS 机或商户后台原路退回（与服务端同一条 refundsByOrigin） */
export function originReturnsOf(deposits: readonly TagDeposit[] | undefined, offsets: ReadonlyMap<string, number>): { depositNo: string; method: TagDeposit['method']; surplus: number }[] {
  return (deposits ?? []).flatMap((d) => {
    if (d.status !== 'held' || !refundsByOrigin(d)) return [];
    const surplus = d.amount - (offsets.get(d.depositNo) ?? 0);
    return surplus > 0 ? [{ depositNo: d.depositNo, method: d.method, surplus }] : [];
  });
}

type AskFor = (a: Omit<Ask, 'resolve'>) => Promise<string | null>;

/**
 * DL3：填过的退款参考号按押金编号记在本机（Codex 审查 5ca0996）。收银员照提示先在 POS 机上退了、再填参考号，
 * 之后几笔里有一笔取消了（或「退给谁」、授权、密码取消了），这一次没发出去、押金还押着；再结时要是从头问、不提已经退过，
 * 就可能在 POS 上再退一次。记 3 天，本机存不了时退回页面内存；本机存储谁都能改，读出来照样按参考号格式核对，只当回车的默认值
 */
const KEPT_KEY = 'yuzu.cashier.originRefunds';
const KEPT_MS = 3 * 86_400_000;
type KeptRefs = Record<string, { ref: string; amount: number; at: number }>;
const keptInPage: KeptRefs = {};
function keptRefs(): KeptRefs {
  let saved: KeptRefs = {};
  try {
    saved = (JSON.parse(globalThis.localStorage?.getItem(KEPT_KEY) ?? '{}') as KeptRefs | null) ?? {};
  } catch {
    saved = {};
  }
  const now = Date.now();
  return Object.fromEntries(Object.entries({ ...saved, ...keptInPage }).filter(([, k]) => k && isPosRef(String(k.ref)) && Number.isSafeInteger(k.amount) && now - Number(k.at) < KEPT_MS));
}
function keepRef(depositNo: string, ref: string, amount: number) {
  keptInPage[depositNo] = { ref, amount, at: Date.now() };
  try {
    globalThis.localStorage?.setItem(KEPT_KEY, JSON.stringify(keptRefs()));
  } catch {
    // 本机存不了：页面内存里那一份照样管用到关掉页面
  }
}

/**
 * DL3：原路退回的退款参考号——问一句，按收款参考号的格式核对（4–32 位字母或数字，全角、小写、空格收拾好）。
 * 带上押金编号与这次退的金额的：填好就记在本机；这一笔填过的再问时写明已经填过、按多少退的，空着回车沿用。
 * 关掉了返回 null；填得不对提示一句、返回 null（这次先不退）
 */
export async function askRefundRef(askFor: AskFor, toast: ReturnType<typeof useToast>, what: string, keep?: { depositNo: string; amount: number }): Promise<string | null> {
  const kept = keep ? keptRefs()[keep.depositNo] : undefined;
  const t = await askFor({
    title: '原路退回',
    prompt: kept
      ? `${what}：这一笔填过参考号 ${kept.ref}（按 ${formatYuan(kept.amount)} 退的）。已经在 POS 机或商户后台退过的不要再退，空着回车沿用；没退成的照常退，填新的参考号`
      : `${what}：在 POS 机或商户后台原路退回，填退款小票上的参考号或退款单号`,
    placeholder: kept ? `空着回车沿用 ${kept.ref}` : '4–32 位字母或数字',
    swipe: 'off', // 手敲的参考号：敲得快的一长串别当成刷卡吞掉（同 POS 预授权参考号那一问）
    ...(kept ? { fallback: kept.ref } : {}),
  });
  if (t === null) return null;
  const ref = normalizeTagCode(t);
  if (!isPosRef(ref)) {
    toast({ tone: 'info', title: '退款参考号不对，先不退', body: DEPOSIT_REFUND_REF_REQUIRED });
    return null;
  }
  if (keep) keepRef(keep.depositNo, ref, keep.amount);
  return ref;
}

/**
 * 结账前问清多出的押金 / 预付怎么退（从 CashierDeskPage 的结账搬出来）：
 *   · DL3：手工登记的微信、支付宝、银行卡收的，原路退回，一笔一个退款参考号；
 *   · CX13：别人付的现金多出来当面退，写一句退给了谁。
 * 返回要并进结账请求的几项（没有多出的为空对象）；问了没填或填得不对返回 null（这次先不结）
 */
export async function askDepositReturns(
  deposits: readonly TagDeposit[] | undefined,
  offsets: ReadonlyMap<string, number>,
  askFor: AskFor,
  toast: ReturnType<typeof useToast>,
): Promise<{ depositRefundRefs?: { depositNo: string; ref: string }[]; depositReturnNote?: string } | null> {
  const refs: { depositNo: string; ref: string }[] = [];
  for (const r of originReturnsOf(deposits, offsets)) {
    const ref = await askRefundRef(askFor, toast, `预付 ${r.depositNo}（${TAG_DEPOSIT_METHOD_LABELS[r.method]}）多 ${formatYuan(r.surplus)}`, { depositNo: r.depositNo, amount: r.surplus });
    if (ref === null) return null;
    refs.push({ depositNo: r.depositNo, ref });
  }
  const returns = cashReturnsOf(deposits, offsets);
  if (!returns.length) return refs.length ? { depositRefundRefs: refs } : {};
  const t = await askFor({
    title: '多出的预付退给谁',
    prompt: `${returns.map((r) => `${r.depositNo}（${r.payerNote}）多 ${formatYuan(r.surplus)}`).join('；')}：当面退现金，写一句退给了谁`,
    placeholder: '例如：退给 A8075 本人',
    tooShort: '写一句退给了谁，至少 2 个字',
  });
  if (!t || t.trim().length < 2) {
    toast({ tone: 'info', title: '没写退给谁，先不结', body: '多出的预付是别人付的，要写一句退给了谁（至少 2 个字）' });
    return null;
  }
  return { ...(refs.length ? { depositRefundRefs: refs } : {}), depositReturnNote: t.trim().slice(0, 64) };
}

/**
 * 发票怎么开（CX14）：离场的这张结账单能开的 = 实收（不含替别人先付的）+ 替留下的先付的；
 * 别人替这几张先付过的，那部分由付款人开票。返回给结清汇总与小票的几行
 */
export function invoiceLines(o: { paid: number; stays: readonly { tagCode: string; amount: number }[]; paidByOthers: readonly { payerNote: string; amount: number }[] }): string[] {
  const out: string[] = [];
  const stay = o.stays.reduce((n, s) => n + s.amount, 0);
  out.push(`可开发票 ${formatYuan(o.paid + stay)}${stay > 0 ? `（含 ${o.stays.map((s) => s.tagCode).join('、')} 买单不离场的 ${formatYuan(stay)}）` : ''}，离场时开`);
  for (const x of o.paidByOthers) out.push(`${x.payerNote.replace(/^由 /, '').replace(/ 结账时先付$/, '')} 已先付 ${formatYuan(x.amount)}，这部分由付款人开票`);
  return out;
}

/**
 * 结清以后这张结账单的发票几行，与服务端能开的同一个口径（sales-invoice-sources.ts：只算现金类收款，谁付款谁开）：储值在充值时开（CW13）、挂账按对方回款开，
 * 不算进来，另写一行说清去哪开（试营业前排查：原来把储值也算进「可开发票」，照着申请会被拒）；别人替这几张先付、这次抵掉的
 * （按押金编号对上抵扣行）由付款人开
 */
export function checkoutInvoice(detail: CheckoutDetail, stays: readonly { tagCode: string; amount: number }[], deposits: readonly TagDeposit[] | undefined): string[] {
  const sum = (method: string) => detail.payments.reduce((n, p) => (p.method === method ? n + p.amount : n), 0);
  const paid = PAYMENT_METHODS.reduce((n, m) => n + sum(m), 0);
  const [byCard, onAccount] = [sum('wallet'), sum('on_account')];
  const elsewhere = [...(byCard > 0 ? [`会员储值付的 ${formatYuan(byCard)} 不在这里开：充值时开`] : []), ...(onAccount > 0 ? [`挂账的 ${formatYuan(onAccount)} 不在这里开：对方回款时开`] : [])];
  const paidByOthers = (deposits ?? []).flatMap((d) => {
    if (!d.paidByOther || !d.payerNote) return [];
    const used = Math.min(
      d.amount,
      detail.payments.reduce((n, p) => (p.ref?.includes(d.depositNo) ? n + p.amount : n), 0),
    );
    return used > 0 ? [{ payerNote: d.payerNote, amount: used }] : [];
  });
  const others = paidByOthers.reduce((n, d) => n + d.amount, 0);
  const lines = invoiceLines({ paid: Math.max(0, paid - others), stays, paidByOthers });
  // 没有现金类收款、也没有买单不离场的（全用储值付、全挂账、整单免掉、券全抵）：不写「可开发票 ¥0.00」
  return [...(paid - others <= 0 && !stays.length ? lines.slice(1) : lines), ...elsewhere];
}
