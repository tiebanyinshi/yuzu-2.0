// 收银台「预付当前消费」（8.3.28，店主 2026-12-03《发卡台与收银台优化 PRD》I05、D1；docs/CASHIER_V8326.md 第 9 节）：
//   · F8 预付当前消费：客人外出、A 离场帮 B 先付——防逃单，按这张手牌此刻的应收收一笔预付（记成手牌押金，种类「预付当前消费」，
//     结账时照押金抵扣）。建议金额由服务端按结账核对的口径算（GET /api/frontdesk/visits/:id/prepay-quote），默认全额，可以改；
//     不再有 ¥100 的押金底线；可以写谁付的（例如「由 A8075 代付」）；收完能打 80mm 的确认单让客人签字；
//   · 锁牌外出也用这一套问金额：默认不限时；押金可收可不收（店主 2026-12-04 FL2，收18：有应收也能只锁牌不收钱，结账时照常收）。
//   · 几张手牌一起付（收银台改版 CX58，店主 2026-12-07）：按张拆成各自的预付，按各张此刻的应收分（都没有应收的平分），
//     一起记（POST /api/frontdesk/deposits/split）；几张一起的不能用储值。

import type { VisitDetail } from '@shared/frontdesk';
import type { DeductionRule } from '@shared/deduction';
import { fundsOf, splitWallet } from '@shared/wallet-lots';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import type { PayTxView } from '@shared/integrations';
import { splitPrepay, TAG_DEPOSIT_METHOD_LABELS, TAG_DEPOSIT_METHODS, TAG_DEPOSIT_SAFE_MAX_CENTS, type PrepayQuote, type TagDeposit, type TagDepositMethod } from '@shared/tag-deposit';
import type { WalletAuth } from '@shared/wallet-proof';
import { api, errorMessage } from '../../lib/api';
import { formatTime } from '../../lib/utils';
import type { useToast } from '../../components/Toast';
import { fetchPrepayQuote, fetchPrepayQuotes } from '../frontdesk/queries';
import { payConflictsOf, takenText } from '../pay/payConflict';
import type { Ask } from './cashierDeskModel';

/** 问好的一笔预付：金额、方式、谁付的；储值扣的带员工确认时看到的扣款构成 */
interface PrepayAnswer {
  amount: number;
  method: TagDepositMethod;
  payerNote: string;
  expectedSplit?: { principal: number; bonus: number };
  /** CX58：几张一起付的按张拆开（只有一张分到钱时只有它一项） */
  split?: { visitId: number; code: string; amount: number }[];
  /** CX61、亮会员码结账：储值收的，客人输的消费密码、亮码换的凭证编号（只随这一次请求发出，不存进待确认记录） */
  auth?: WalletAuth;
}

/**
 * 建议金额怎么来的（CX06 按结账同一套算法）：已挂 − 单项打折 + 门票 + 房费 − 团购券 / 整单调整 / 会员折扣 + 服务费（折后）− 抹零
 * − 已预付 = 此刻应收（金额是 0 的那几项不写）
 */
function prepayBreakdown(q: PrepayQuote): string {
  const parts = [
    `已挂 ${formatYuan(q.billTotalCents)}`,
    q.lineDiscountCents > 0 ? `− 单项打折 ${formatYuan(q.lineDiscountCents)}` : '',
    q.ticketCents > 0 ? `+ 门票 ${formatYuan(q.ticketCents)}` : '',
    q.roomFeeCents > 0 ? `+ 房费 ${formatYuan(q.roomFeeCents)}` : '',
    q.groupBuyCents > 0 ? `− 团购券 ${formatYuan(q.groupBuyCents)}` : '',
    q.adjustmentCents > 0 ? `− 整单调整 ${formatYuan(q.adjustmentCents)}` : '',
    q.memberDiscountCents > 0 ? `− 会员折扣 ${formatYuan(q.memberDiscountCents)}` : '',
    q.serviceFeeCents > 0 ? `+ 服务费 ${formatYuan(q.serviceFeeCents)}（基数 ${formatYuan(q.serviceFeeBaseCents)}）` : '',
    q.roundOffCents > 0 ? `− 抹零 ${formatYuan(q.roundOffCents)}` : '',
    q.heldPrepayCents > 0 ? `− 已预付 / 押金 ${formatYuan(q.heldPrepayCents)}` : '',
  ].filter(Boolean);
  return `${parts.join(' ')} = 此刻应收 ${formatYuan(q.currentDueCents)}`;
}

/** 买单不离场要收全额：少于此刻应收回提示（多收可以，结账时多退） */
export function stayShortOf(amount: number, due: number): string | null {
  return amount < due ? `买单不离场要收全额 ${formatYuan(due)}，还差 ${formatYuan(due - amount)}` : null;
}

/** 收完打确认单（80mm，客人签字）；弹窗被浏览器拦下回 false */
export function openPrepayReceipt(visitId: number, depositId: number): boolean {
  return !!window.open(`/print/prepay/${visitId}/${depositId}?auto=1`, '_blank', 'popup,width=420,height=760');
}

/**
 * 问一笔预付当前消费：先取建议金额 → 金额（回车 = 此刻应收）→ 谁付的（选填）→ 怎么收。
 * 回 null = 取消或没问成（已经说了为什么）；回 'none' = 选了只锁牌不收钱（allowNone 时才有；FL2 起有应收也能选）
 */
export async function askPrepay(o: {
  x: VisitDetail;
  /** 这次一起结的另外几张手牌（2026-12-04 收银需求 07：预付按勾了结的全部手牌此刻应收的合计，记在 x 这张上） */
  also?: { id: number; code: string }[];
  title: string;
  askFor: (a: Omit<Ask, 'resolve'>) => Promise<string | null>;
  toast: ReturnType<typeof useToast>;
  /** 能不能用这位会员的储值收（有会员、正常、有消费权限） */
  walletOk: boolean;
  deductionRule: DeductionRule;
  /** 门店设的一笔上限（后台「收银台」；null = 不限金额） */
  maxCents: number | null | undefined;
  /** 锁牌外出：可以只锁牌不收钱（店主 2026-12-04 FL2：押金可收可不收） */
  allowNone?: boolean;
  /** 问谁付的（F8 问；锁牌外出不问，少按一次回车） */
  askPayer?: boolean;
  /** 买单不离场（店主 2026-12-05 定简化版）：要收此刻应收的全额，少收不行；此刻没有要收的就不问 */
  full?: boolean;
  /** 收银台改版 CX61：储值收之前问消费密码（没设的回 undefined；不输、锁着的回 null） */
  askPin?: (memberId: number) => Promise<WalletAuth | null | undefined>;
}): Promise<PrepayAnswer | 'none' | null> {
  const { x, title, askFor, toast } = o;
  const also = o.also ?? [];
  // 防并发 BK4：别处还在收、或收了没入账的，先说清楚再问金额（收了客人的钱才被拒就晚了）；取不回来的照旧往下走，服务端会拦
  const taken = await api.get<PayTxView[]>('/api/pay/terminal/open').then(
    (txs) => payConflictsOf(txs, { visitIds: [x.id, ...also.map((m) => m.id)] }, { attached: [], current: null }),
    () => [],
  );
  if (taken.length) {
    toast({ tone: 'error', title: '先别收：已经有别的收款', body: takenText(taken) });
    return null;
  }
  let q: PrepayQuote;
  try {
    // 几张一起预付：服务端按这几张一起结账算一次（会员折扣一张结账单只用一种、抹零与整单调整按整单，Codex #306），
    // 再减去这几张押着的全部预付（记在一张上的预付要抵到别的手牌，不然再按 F8 会把同一笔消费又收一遍）；大团自动走 POST
    q = await fetchPrepayQuote(
      x.id,
      also.map((m) => m.id),
    );
  } catch (e) {
    toast({ tone: 'error', title: '此刻应收没取回来', body: errorMessage(e) });
    return null;
  }
  const due = q.currentDueCents;
  // CX58：几张一起付的，按各张自己此刻的应收拆；多张走单个批量 POST 避免大团并发风暴；取不回来就不收（不能记错到哪张）
  let shares: { visitId: number; code: string; weight: number }[] = [];
  if (also.length) {
    try {
      const qs = await fetchPrepayQuotes([x.id, ...also.map((m) => m.id)]);
      const dueById = new Map(qs.map((item) => [item.visitId, item.currentDueCents]));
      shares = [{ id: x.id, code: x.tag.code }, ...also].map((m) => ({ visitId: m.id, code: m.code, weight: dueById.get(m.id) ?? 0 }));
    } catch (e) {
      toast({ tone: 'error', title: '各张手牌此刻的应收没取回来，拆不了', body: errorMessage(e) });
      return null;
    }
  }
  const breakdown = also.length ? `这次结账 ${also.length + 1} 张手牌（${[x.tag.code, ...also.map((m) => m.code)].join('、')}）：${prepayBreakdown(q)}` : `手牌 ${x.tag.code}：${prepayBreakdown(q)}`;
  if (o.full && due <= 0) {
    toast({ tone: 'info', title: '此刻没有要收的', body: `${breakdown}；之后再消费，再按 ⇧空格收，或离场时结账` });
    return null;
  }
  // 锁牌外出押金可收可不收、和锁牌不绑在一起（店主 2026-12-04 FL2，收18）：有应收也能只锁牌；收押金不等于结清，离场照旧走结账
  if (o.allowNone) {
    const r = await askFor({
      title,
      prompt: due > 0 ? `${breakdown}。押金可收可不收，结账时照常收` : `${breakdown}，不用先收钱`,
      options: [
        { label: '只锁牌，不收钱', sub: '客人回来照常消费；没结的、之后新增的都在结账时收', value: 'none' },
        { label: due > 0 ? '先收一笔预付' : '另收一笔预付', sub: '结账时照押金抵扣', value: 'collect' },
      ],
    });
    if (r === 'none') return 'none';
    if (r !== 'collect') return null;
  }
  const a = await askFor({
    title,
    prompt: `${breakdown}。${o.full ? '买单不离场收全额，牌照旧在客人手上，离场时只补后来的；' : ''}收多少？${due > 0 ? `直接回车 = ${formatYuan(due)}` : ''}${also.length ? '（按张拆成各自的预付，按各张此刻的应收分）' : ''}`,
    placeholder: '预付金额',
    fallback: due > 0 ? centsToInput(due) : undefined,
  });
  if (!a) return null;
  const amount = parseYuan(a);
  if (amount === null || amount <= 0) {
    toast({ tone: 'error', title: '金额没看懂', body: '只输数字，例如 500' });
    return null;
  }
  const short = o.full ? stayShortOf(amount, due) : null;
  if (short) {
    toast({ tone: 'error', title: short, body: '少收一部分请按 F8 预付当前消费' });
    return null;
  }
  if (amount > TAG_DEPOSIT_SAFE_MAX_CENTS) {
    toast({ tone: 'error', title: '金额过大，请核对' });
    return null;
  }
  if (o.maxCents != null && amount > o.maxCents) {
    toast({ tone: 'error', title: `一笔押金 / 预付最多 ${formatYuan(o.maxCents)}（后台「收银台」设的上限）` });
    return null;
  }
  let payerNote = '';
  if (o.askPayer) {
    const r = await askFor({ title, prompt: '谁付的？（选填，例如「由 A8075 代付」），直接回车跳过', placeholder: '选填', fallback: '' });
    if (r === null) return null;
    payerNote = r.trim().slice(0, 64);
  }
  const split = also.length ? splitPrepay(amount, shares) : undefined;
  const splitText = split ? `：${split.map((p) => `${p.code} ${formatYuan(p.amount)}`).join('、')}` : '';
  const method = (await askFor({
    title,
    prompt: `预付 ${formatYuan(amount)}${splitText}，怎么收？`,
    // 几张一起付的不能用储值（储值只扣这张手牌上会员自己的）
    options: TAG_DEPOSIT_METHODS.filter((k) => k !== 'wallet' || (o.walletOk && !split)).map((k) => ({ label: TAG_DEPOSIT_METHOD_LABELS[k], value: k })),
  })) as TagDepositMethod | null;
  if (!method || !TAG_DEPOSIT_METHODS.includes(method)) return null;
  if (split) return { amount, method, payerNote, split };
  if (method === 'wallet' && x.member) {
    const sp = splitWallet(amount, fundsOf(x.member), o.deductionRule);
    if (!sp.ok) {
      toast({ tone: 'error', title: '储值余额不够预付这么多', body: '换一种方式收' });
      return null;
    }
    const auth = o.askPin ? await o.askPin(x.member.id) : undefined;
    if (auth === null) return null;
    return { amount, method, payerNote, expectedSplit: { principal: sp.principal, bonus: sp.bonus }, ...(auth ? { auth } : {}) };
  }
  return { amount, method, payerNote };
}

/**
 * 已预付的显示（收银台改版 CX08 / P4）：押着的押金、预付合计与最后一笔的时间，左栏每张手牌、顶栏都写；
 * 全是押金写「押金」，有预付当前消费、团队主牌预付的写「已预付」。visitId 不传就是这几张一起
 */
/** 结账时抵的那几笔叫什么（收银改版第一批：团员先走收的是预付，小票原来一律写「押金」）：都是押金写押金，都是预付写预付，两样都有写「押金、预付」 */
export function depositWord(ds: readonly TagDeposit[]): string {
  const pre = ds.some((d) => (d.kind ?? 'deposit') !== 'deposit');
  const dep = ds.some((d) => (d.kind ?? 'deposit') === 'deposit');
  return pre && dep ? '押金、预付' : pre ? '预付' : '押金';
}

/** 押着的一笔结账时怎么办：储值扣的退回原卡，团员离场时刷卡付的（CX103）不退、直接转；挂的账（CX100）写挂到哪个单位、最后转成应收；别的自动抵 */
export const heldNote = (d: Pick<TagDeposit, 'method' | 'accountName' | 'memberName' | 'carried'>): string =>
  d.method === 'wallet'
    ? d.carried
      ? `已从会员「${d.memberName ?? ''}」的卡扣，团队一起结账时抵，余额不再动`
      : '结账时退回会员储值'
    : d.method === 'on_account'
      ? `挂到 ${d.accountName ?? '协议单位'}，团队一起结账时转成应收`
      : '结账时自动抵';

export function prepaidNote(deposits: readonly TagDeposit[] | undefined, visitId?: number): string | null {
  const held = (deposits ?? []).filter((d) => d.status === 'held' && (visitId === undefined || d.visitId === visitId));
  if (!held.length) return null;
  const amount = held.reduce((a, d) => a + d.amount, 0);
  const last = held.reduce((a, d) => (d.createdAt > a ? d.createdAt : a), held[0]!.createdAt);
  const word = held.every((d) => (d.kind ?? 'deposit') === 'deposit') ? '押金' : '已预付';
  return `${word} ${formatYuan(amount)} · ${formatTime(last)}`;
}

/**
 * 结账区大字下面那一行（CX08；店主 2026-12-14 CX96 大字改成这次要收的）：写清怎么算的——应收 − 押着的 = 本次补 / 本次退；
 * 正好抵完写「不用补」。word 是押着的是押金还是预付（depositWord）
 */
export function settleDeltaNote(dueShown: number, offset: number, word = '已预付'): string {
  const d = dueShown - offset;
  const head = `应收 ${formatYuan(dueShown)} − ${word} ${formatYuan(offset)}`;
  return d > 0 ? `${head} = 本次补 ${formatYuan(d)}` : d < 0 ? `${head} = 本次退 ${formatYuan(-d)}` : `${head}，正好抵完，不用补`;
}

/**
 * CX96（店主 2026-12-14 验收「结账前的大字也显示抵扣前金额」）：结账区大字写这次还要收的——应收（离场的几张）减掉押着的押金、预付
 * （多出来的当面退，不算负数），再加上买单不离场的那几张；all 是 dueWithStays 的数（离场的应收 + 买单不离场的），leave 是离场的应收
 */
export function collectNowOf(all: number, leave: number | null, offset: number): number {
  return all - Math.min(offset, Math.max(0, leave ?? 0));
}
