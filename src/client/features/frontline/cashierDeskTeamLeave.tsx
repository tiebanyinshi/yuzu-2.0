// 收银台「本人买单（团队先离场）」（8.3.39，店主 2026-12-03《发卡台与收银台优化 PRD》I09 / Package 5；docs/CASHIER_V8326.md 第 31 节）：
//   · 团队的手牌按「单独结账」或命令「本人买单（团队先离场）」：先问本人先离场还是本人全部自己结清（后者照旧单独结账）；
//   · 离场以后这张手牌门票计到此刻、账单锁住，手牌照旧在团里。页头原来的「团队待结」横幅 12-13 去掉了（CX93）。
//   · 1205-11（店主 2026-12-05）：离场以后不是主手牌的手牌收回（服务端换到「原牌号离」的占位牌上），实体手牌马上能再发。
// 收银台改版 ⑥（店主 2026-12-07 CX20–CX25，docs/CASHIER_REVAMP.md 第 12 节）：
//   · CX20 / CX21 团员离场走结账：团员按 F12 / 回车（「结账」按钮、命令「结账」）就是「团员离场」——页面写清转给主手牌多少、自己付多少；
//     有自付的问怎么收，收钱与离场是同一个操作编号、同一个事务（服务端记成这张牌的「预付当前消费」，最后一起结账时抵扣）；
//     没有自付的直接离场（全部挂主的写「全部挂主，直接离场」），门票停表、放牌，不出 ¥0 的单。另给「团队一起买单」与（没人先走时）「本人全部自己结清」；
//   · CX23 负责人（主手牌）先离场：定金按服务端估的数（全团此刻应收，套餐团再比套餐价 × 人数）收，可以往上改、不能往下改；
//     预授权为辅：命令里另给「登记预授权」，页头「团队预授权」横幅做单（必须填完成参考号）、撤销（cashierDeskTeamPreauth.tsx）；
//   · CX24 负责人走后挂主超过定金 + 预授权：问的那一句里写出来、离场以后再提醒一次（服务端同时通知值班经理，每个团一次）。
// CX89（店主 2026-12-13「我就是团队非主手牌的其他人可以正常买单离场，而且只用付他自己该付的部分」）：只勾了团员按「结账」和普通买单一样——
//   不再先问一句，直接在结账区一笔笔收（只收自己付的），收齐以后办离场（pay）。原来的三选一（团员先走 / 本人全部自己结清 / 团队一起买单）不要了。

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BoardTag, VisitDetail } from '@shared/frontdesk';
import { CHECKOUT_METHOD_LABELS } from '@shared/checkout';
import { exposureText, GROUP_PAY_MODE_LABELS, leaveRouteOf, leaveTicketText, type TeamLeavePlan, type TeamPendingItem, type TeamSplit } from '@shared/group-reception';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import { TAG_DEPOSIT_METHOD_LABELS, TAG_DEPOSIT_SAFE_MAX_CENTS } from '@shared/tag-deposit';
import { PREAUTH_REF_PATTERN, normalizePreauthRef, type TeamPreauth } from '@shared/team-preauth';
import type { WalletAuth } from '@shared/wallet-proof';
import { useToast } from '../../components/Toast';
import { api, errorMessage } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { serverNowMs } from '../../lib/serverClock';
import { displayTimeZone } from '../../lib/utils';
import { useSession } from '../../lib/session';
import { useFrontdeskOp } from '../frontdesk/pending';
import type { PaymentBody } from '../frontdesk/payments';
import { fk, useTeamLeavePlan } from '../frontdesk/queries';
import type { Ask, Mate } from './cashierDeskModel';
import { useStalePayRefresh } from './cashierDeskWallet';
import { withPins } from './deskMember';

type VisitOp = ReturnType<typeof useFrontdeskOp<VisitDetail>>;
/** 办离场的那张：焦点那张（VisitDetail）或按勾选取的那张（CX78） */
type Card = { id: number; tag: { code: string } };
type AskFor = (a: Omit<Ask, 'resolve'>) => Promise<string | null>;
/** 问一句的标题（收银改版第一批：原来都叫「本人买单（团队先离场）」，和按钮、命令对不上）。CX89 起只有主手牌（负责人）还问 */
const titleOf = (s: { master: boolean }) => (s.master ? '负责人先走' : '团员结账');
/** 预付只收现金类（储值扣的结账时退回原卡、不抵）：负责人的定金就是这几种；团员结账另外能挂账、刷会员卡（CX100，leavePaymentsOf），外出收预付另外能刷会员卡（AW19，awayPaymentsOf） */
const LEAVE_METHODS = ['cash', 'wechat', 'alipay', 'bank_card'] as const;
type LeaveMethod = (typeof LEAVE_METHODS)[number];
type LeavePayment = { method: LeaveMethod; amount: number; ref: string; payTxId?: number; hkd?: { tendered: number; ratePpm: number } };
type LeaveAccountPayment = { method: 'on_account'; accountId: number; signer: string; amount: number };
type LeaveCardPayment = Pick<Extract<PaymentBody, { method: 'wallet' }>, 'method' | 'memberId' | 'amount' | 'expectedSplit'>;
type DeskPayment = LeavePayment | LeaveAccountPayment | LeaveCardPayment;

/**
 * CX89：团员结账时结账区登记的几笔换成离场收的钱。收扫码、人民币现金（找零照常）、POS 机 / 第三方支付（记银行卡）、微信、支付宝；
 * CX100 起团员结账也收港元（客人实给的与页面上看到的汇率原样带给服务端核对）、挂账、会员卡（leavePaymentsOf）；团购券先登记在账单上
 * （离场核对已经扣掉，不在这里收）。收不了的返回一句原因。
 * 外出收预付（AW3，店主 2026-12-13「收钱方式跟收银一样就行」）照同一套收、不收港元（AW19），what 写「外出预付」
 */
function prepayPaymentsOf(rows: readonly PaymentBody[], overScan: number, what: { name: string; money: string; hkd?: boolean }): LeavePayment[] | string {
  if (overScan > 0) return `多扫了 ${formatYuan(overScan)}：${what.name}要正好收齐，先把多扫的那笔退回再收`;
  const out: LeavePayment[] = [];
  for (const r of rows) {
    if (!('ref' in r) || !(LEAVE_METHODS as readonly string[]).includes(r.method))
      return `${CHECKOUT_METHOD_LABELS[r.method]}这一版还不能收${what.money}：请收扫码、现金${what.hkd ? '、港元' : '、会员卡'}、POS 机、微信或支付宝`;
    if (r.hkd && !what.hkd) return `港元这一版还不能收${what.money}：请收人民币现金、扫码或 POS 机`;
    if (r.reuseGrantId) return `别的手牌扫的钱不能挪来收${what.money}：请客人重新扫码`;
    if ('depositNo' in r && r.depositNo) return `押着的预付不用再登记：刷新后再收`;
    out.push({ method: r.method as LeaveMethod, amount: r.amount, ref: r.ref, ...(r.payTxId ? { payTxId: r.payTxId } : {}), ...(r.hkd ? { hkd: r.hkd } : {}) });
  }
  return out;
}
/**
 * 团员结账收的几笔：挂账的带协议单位、签单人（CX100，服务端先占额度，团队一起结账时才成应收），会员卡的带是哪位、扣多少本金赠金（CX103，
 * 按张先后算好的，usePayRows 的 cards；这时就从卡里扣），别的照 prepayPaymentsOf；先后不变（几张一起时按先后分到各张）
 */
export const leavePaymentsOf = (rows: readonly PaymentBody[], overScan: number): DeskPayment[] | string =>
  tendersOf(rows, true, (list) => prepayPaymentsOf(list, overScan, { name: '团员结账', money: '团员的钱', hkd: true }));

/** 外出收预付收的几笔（AW3；AW19 起能刷会员卡，只付会员自己那张的，收款区按 payCap 封顶）：会员卡的带是哪位、扣多少，别的照 prepayPaymentsOf；港元、挂账不收 */
export const awayPaymentsOf = (rows: readonly PaymentBody[], overScan: number): DeskPayment[] | string =>
  tendersOf(rows, false, (list) => prepayPaymentsOf(list, overScan, { name: '外出收预付', money: '外出预付' }));

/** 这几笔是怎么收的，写进待确认记录：「扫码 + 会员卡」 */
export const tendersText = (payments: readonly DeskPayment[]): string =>
  [...new Set(payments.map((p) => (p.method === 'on_account' ? '挂账' : p.method === 'wallet' ? '会员卡' : p.payTxId ? '扫码' : p.hkd ? '港元' : TAG_DEPOSIT_METHOD_LABELS[p.method])))].join(' + ');

function tendersOf(rows: readonly PaymentBody[], account: boolean, cashOf: (list: readonly PaymentBody[]) => LeavePayment[] | string): DeskPayment[] | string {
  const all = cashOf([]);
  if (typeof all === 'string') return all;
  const out: DeskPayment[] = [];
  for (const r of rows) {
    if (account && r.method === 'on_account' && !r.depositNo) {
      out.push({ method: 'on_account', accountId: r.accountId, signer: r.signer, amount: r.amount });
      continue;
    }
    if (r.method === 'wallet' && !r.depositNo) {
      out.push({ method: 'wallet', memberId: r.memberId, amount: r.amount, expectedSplit: r.expectedSplit });
      continue;
    }
    const one = (account && r.method === 'on_account') || r.method === 'wallet' ? '押着的预付不用再登记：刷新后再收' : cashOf([r]);
    if (typeof one === 'string') return one;
    out.push(...one);
  }
  return out;
}

/** CX89：团员结账收完以后结账区那一块（下一位 / Esc 清掉） */
export interface LeaveDone {
  codes: string[];
  /** 这次收了多少（不用收钱的是 0） */
  paid: number;
  /** 其中挂账多少（CX100：没有收到钱，占着协议单位的额度，团队一起结账时才成应收） */
  onAccount?: number;
  /** 其中从会员卡扣了多少（CX103） */
  card?: number;
  change: number;
  masterTagCode: string | null;
  /** 转给主手牌的合计 */
  masterAmount: number;
  /** 代付离场（店主 2026-12-16，cashierDeskPayByLeave.tsx）：masterTagCode 是付钱的那张，masterAmount 是记到它上面的 */
  payBy?: true;
}

/** 收好了大字前面那一句：全是挂账的写「已挂账」、全从会员卡扣的写「已从会员卡扣」，一部分的写其中多少（CX100），找零照写 */
export function leavePaidText(d: Pick<LeaveDone, 'paid' | 'onAccount' | 'card' | 'change'>): string {
  const [onAccount, card] = [d.onAccount ?? 0, d.card ?? 0];
  if (d.paid === 0) return '不用收钱';
  if (onAccount === d.paid) return '已挂账 · 团队一起结账时转成应收';
  if (card === d.paid) return '已从会员卡扣 · 团队一起结账时不再扣';
  const some = [...(card > 0 ? [`会员卡 ${formatYuan(card)}`] : []), ...(onAccount > 0 ? [`挂账 ${formatYuan(onAccount)}`] : [])].join('、');
  return `已收款${some ? `（其中${some}）` : ''}${d.change > 0 ? ` · 找零 ${formatYuan(d.change)}` : ''}`;
}

/** CX24：负责人已先走、挂主超过定金 + 预授权时的一句（没超为空） */
const overText = (s: TeamSplit) => (s.exposure && s.exposure.over > 0 ? `。注意：负责人已先离场，${exposureText(s.exposure)}${s.exposure.notified ? '（已通知值班经理）' : ''}，只提醒、不拦` : '');

/** 分账说给收银员听的一段（问的时候显示） */
function teamSplitText(s: TeamSplit): string {
  const head = `团队「${s.teamName}」（${s.bookingNo}）· ${GROUP_PAY_MODE_LABELS[s.payMode]}`;
  if (s.master) {
    // 还没选票种的成员（排查 #11）：门票不在全团应收里，照 CQ15 由最后结账的人补，先提醒一句
    const noTicket = s.noTicketTags?.length ? `；手牌 ${s.noTicketTags.join('、')} 还没选票种，门票不在全团应收里（最后一起结账时补）` : '';
    const e = s.estimate;
    const est = e
      ? `定金估 ${formatYuan(e.amount)}（全团此刻应收 ${formatYuan(e.teamDue)}${e.perPerson ? `，${s.dealPrice != null ? '成交价' : '套餐'} ${formatYuan(e.perPerson)} × ${e.headcount} 人` : ''}）`
      : `全团此刻应收 ${formatYuan(s.teamDue ?? 0)}`;
    const need = s.needPrepay > 0 ? `，至少再收定金 ${formatYuan(s.needPrepay)}（可以多收、不能少收）` : '';
    return `${head}。负责人（主手牌）先走：${est}，已预付 ${formatYuan(s.teamPrepaid ?? 0)}${need}${noTicket}；人走了不能回来、门票停在此刻，多退少补等最后一起结账${overText(s)}`;
  }
  const prepaid = `${s.prepaid > 0 ? `（已预付 ${formatYuan(s.prepaid)}）` : ''}${leaveMemberText({ memberDiscountAmount: s.memberDiscount?.amount })}${leaveCouponText(s)}`;
  const need = s.needPrepay > 0 ? `，现在收 ${formatYuan(s.needPrepay)}` : '';
  const deal = s.dealPrice != null ? `（含团队套餐 1 份 ${formatYuan(s.dealPrice)}）` : '';
  return `${head}。手牌 ${s.tagCode}：本人应付 ${formatYuan(s.selfAmount)}，转给主手牌 ${s.masterTagCode ?? ''} ${formatYuan(s.masterAmount)}${deal}${prepaid}${need}${overText(s)}`;
}

/** CX20 / CX21：团员离场那一项的字 */
const leaveLabel = (s: TeamSplit) => (s.needPrepay > 0 ? `收 ${formatYuan(s.needPrepay)} 后离场` : s.payMode === 'all_master' ? '全部挂主，直接离场' : '没有自付，直接离场');

/**
 * CX82：结账区与小票按团员离场显示用的核对。服务端也说走离场的才算（勾了主手牌、跨团、勾的是最后几位…为 null，照常结账显示）；
 * 还在取的是 loading（不先闪一下单独结清的数）。取失败了（断网、服务器出错）也当 loading：没拿到服务端的答复前不退回普通结账，
 * 不然只勾了团员会按整张单收、把挂主的也收了（Codex 审查 #490）；再按 F12 重取
 */
export function leaveViewOf(plan: TeamLeavePlan | null | undefined, loading: boolean, failed = false): TeamLeavePlan | 'loading' | null {
  if (plan && leaveRouteOf(plan) === 'leave') return plan;
  return plan === undefined && (loading || failed) ? 'loading' : null;
}

/** CX92：团员结账和「买单不离场」不在一次里办——开收款之前就拦（大按钮灰着写原因），不等扫了码才拦（Codex 审查 #490） */
export function leaveStayBlock(plan: TeamLeavePlan | null, stays: number): string | null {
  return plan && stays > 0 ? '团员结账和「买单不离场」分开办：先把买单不离场的那几张改成「这次不管」' : null;
}

/**
 * CX78、CX82：只勾了团员（团里还有别人在店）时这几张此刻的离场核对：结账区、小票与收款据此写本人应付、转给主手牌（CX89 收款只收本人应付），
 * 结账拦着的原因也照它。每 30 秒、回到页面时重取（useLivePoll）
 */
export function useLeaveView(payIds: readonly number[], on: boolean): TeamLeavePlan | 'loading' | null {
  const qc = useQueryClient();
  const key = payIds.join(',');
  const plan = useTeamLeavePlan(payIds, on);
  useLivePoll(() => (on ? qc.invalidateQueries({ queryKey: fk.teamLeavePlan(payIds) }) : Promise.resolve()), [qc, on, key], { intervalMs: 30_000 });
  return on ? leaveViewOf(plan.data, plan.isPending && plan.fetchStatus !== 'idle', plan.isError) : null;
}

/** CX89：团员结账收款时的应收只算本人这次要付的（还差的自付），不算会员折扣、券、抹零、服务费、买单不离场（这几样都在核对里算好了，或下一步再加） */
export function leavePayRows(plan: TeamLeavePlan | null) {
  // CX95：收的是抹零以后的（collect），抹掉多少服务端已按门店的规则算好；这里不再另抹。CX103：每张各收多少，会员卡按张先后扣
  return plan
    ? {
        total: plan.collect ?? plan.needPrepay,
        cards: plan.pays.map((n, i) => n - (plan.roundOffs?.[i] ?? 0)),
        coupons: null,
        memberDiscount: null,
        countCard: null,
        roundOff: null,
        serviceFee: null,
        extra: 0,
        waived: 0,
      }
    : {};
}

/** CX95：团员结账这次真收的钱（抹零以后）；升级前的服务端没有 collect，照 needPrepay */
export const leaveCollectOf = (plan: TeamLeavePlan): number => plan.collect ?? plan.needPrepay;

/** CX104：会员折扣省了多少，写「，会员折扣省 ¥x」（接在「自己付的 ¥y」后面，券前面：先折再抵）；没有为空串 */
export const leaveMemberText = (x: Pick<TeamLeavePlan, 'memberDiscountAmount'>): string => ((x.memberDiscountAmount ?? 0) > 0 ? `，会员折扣省 ${formatYuan(x.memberDiscountAmount!)}` : '');

/** CX100：团购券抵了他自己付的多少，写「，团购券抵 ¥x」（接在「自己付的 ¥y」后面，抹零前面）；没有为空串 */
export const leaveCouponText = (x: Pick<TeamLeavePlan, 'groupBuyAmount'>): string => ((x.groupBuyAmount ?? 0) > 0 ? `，团购券抵 ${formatYuan(x.groupBuyAmount!)}` : '');

/** CX95：抹了零的写「，抹零 ¥x」（接在「自己付的 ¥y」后面）；没抹为空串 */
export const leaveRoundOffText = (plan: TeamLeavePlan): string => ((plan.roundOff ?? 0) > 0 ? `，抹零 ${formatYuan(plan.roundOff!)}` : '');

/** 结账区那一行：本人应付、转给主手牌多少（几张的写合计） */
export function leaveDueNote(plan: TeamLeavePlan): string {
  const s0 = plan.splits[0];
  const prepaid = plan.splits.reduce((n, s) => n + s.prepaid, 0);
  return `本人应付 ${formatYuan(plan.selfAmount)}${prepaid > 0 ? `（已预付 ${formatYuan(prepaid)}）` : ''}${leaveMemberText(plan)}${leaveCouponText(plan)}${leaveRoundOffText(plan)} · 转给主手牌 ${s0?.masterTagCode ?? ''} ${formatYuan(plan.masterAmount)}`;
}

export function useTeamLeave(o: { v: VisitDetail | null; askFor: AskFor; refreshTeam: (ids: number[]) => void; depositOp: VisitOp; maxCents: number | null | undefined }) {
  const toast = useToast();
  const qc = useQueryClient();
  const staffName = useSession().staff.displayName;
  const leaveOp = useFrontdeskOp<VisitDetail>({ type: 'team_leave', visitId: o.v?.id ?? null, staffName, pick: (found) => ('visit' in found ? found.visit : null) });
  // CX23：预授权的登记、做单、撤销（对象是团的主手牌，回的也是它；横幅上点的不一定是这时打开的那张，所以不按手牌认）
  const preauthOp = useFrontdeskOp<VisitDetail>({ type: 'team_preauth', visitId: null, staffName, pick: (found) => ('visit' in found ? found.visit : null) });
  useEffect(() => {
    if (leaveOp.state.phase === 'error') toast({ tone: 'error', title: '没离场成', body: leaveOp.state.message });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaveOp.state]);
  useStalePayRefresh(leaveOp.state); // CX103：刷会员卡被拒（余额、额度、构成变了）马上重取，同结账
  useEffect(() => {
    if (preauthOp.state.phase === 'error') toast({ tone: 'error', title: '预授权没办成', body: preauthOp.state.message });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preauthOp.state]);
  const splitOf = async (x: Pick<Card, 'id'>): Promise<TeamSplit | null | undefined> => {
    try {
      return (await api.get<{ split: TeamSplit | null }>(`/api/frontdesk/visits/${x.id}/team-split`)).split;
    } catch (e) {
      toast({ tone: 'error', title: '团队的分账没取回来', body: errorMessage(e) });
      return undefined;
    }
  };
  /** CX23：登记一笔预授权（定金为主、预授权为辅）：金额、POS 参考号、有效期、担保人 */
  const registerPreauth = async (x: VisitDetail, s: TeamSplit) => {
    const title = '登记预授权';
    const a = await o.askFor({ title, prompt: `团队「${s.teamName}」：POS 上冻结了多少？（预授权不是收进来的钱，钱在最后一起结账时按刷卡记）`, placeholder: '预授权金额' });
    if (!a) return;
    const amount = parseYuan(a);
    if (amount === null || amount <= 0 || amount > TAG_DEPOSIT_SAFE_MAX_CENTS) return toast({ tone: 'error', title: '金额没看懂', body: '只输数字，例如 5000' });
    const ref = await o.askFor({ title, prompt: `预授权 ${formatYuan(amount)}：POS 小票上的参考号`, placeholder: '4–32 位字母或数字', swipe: 'off' });
    if (!ref) return;
    const posRef = normalizePreauthRef(ref);
    if (!PREAUTH_REF_PATTERN.test(posRef)) return toast({ tone: 'error', title: '参考号不对', body: 'POS 小票上的参考号：4–32 位字母或数字' });
    const days = await o.askFor({
      title,
      prompt: '有效期（照 POS 小票；到期前 1 天收银台提醒做单或撤销）',
      options: [1, 3, 7, 30].map((d) => ({ label: `${d} 天`, value: String(d) })),
    });
    if (!days) return;
    const who = await o.askFor({ title, prompt: '担保人（持卡人或对接人；担保手续线下办，这里只记名字）', placeholder: '担保人' });
    if (!who?.trim()) return;
    const expiresAt = new Date(serverNowMs() + Number(days) * 86_400_000).toISOString();
    const done = await preauthOp.submit((key) => ({
      url: `/api/frontdesk/visits/${x.id}/team-preauths`,
      body: { clientKey: key, amount, posRef, expiresAt, guarantor: who.trim() },
      tagCodes: [x.tag.code],
      summary: `团队「${s.teamName}」预授权 ${formatYuan(amount)}（POS ${posRef}）`,
      amount,
    }));
    if (!done) return;
    void qc.invalidateQueries({ queryKey: ['team-preauths'] });
    toast({ tone: 'success', title: `预授权 ${formatYuan(amount)} 登记好了`, body: '做单（完成）时要填完成参考号；到期前 1 天收银台提醒' });
  };

  /** CX23：横幅上的做单（必须填完成参考号）、撤销（写原因） */
  const preauthAct = async (p: TeamPreauth, action: 'complete' | 'void') => {
    const title = action === 'complete' ? '预授权做单' : '撤销预授权';
    if (action === 'complete') {
      const a = await o.askFor({
        title,
        prompt: `团队「${p.teamName}」预授权 ${formatYuan(p.amount)}（POS ${p.posRef}）：做单多少？直接回车 = ${formatYuan(p.amount)}`,
        placeholder: '做单金额',
        fallback: centsToInput(p.amount),
      });
      if (!a) return;
      const amount = parseYuan(a);
      if (amount === null || amount <= 0 || amount > p.amount) return toast({ tone: 'error', title: `做单金额在 ¥0.01–${formatYuan(p.amount)} 之间`, body: '不能超过预授权金额' });
      const ref = await o.askFor({ title, prompt: `做单 ${formatYuan(amount)}：POS 小票上的完成参考号（必填）`, placeholder: '4–32 位字母或数字', swipe: 'off' });
      if (!ref) return;
      const completedRef = normalizePreauthRef(ref);
      if (!PREAUTH_REF_PATTERN.test(completedRef)) return toast({ tone: 'error', title: '完成参考号不对', body: 'POS 小票上的参考号：4–32 位字母或数字' });
      const done = await preauthOp.submit((key) => ({
        url: `/api/frontdesk/team-preauths/${p.id}/complete`,
        body: { clientKey: key, completedRef, amount },
        tagCodes: [p.masterTagCode],
        summary: `团队「${p.teamName}」预授权做单 ${formatYuan(amount)}（完成参考号 ${completedRef}）`,
        amount,
      }));
      if (!done) return;
      toast({ tone: 'success', title: `预授权做单 ${formatYuan(amount)}`, body: '钱在团队最后一起结账时按刷卡记（参考号照填）' });
    } else {
      const reason = await o.askFor({
        title,
        prompt: `团队「${p.teamName}」预授权 ${formatYuan(p.amount)}（POS ${p.posRef}）：POS 上撤了以后在这里登记，写原因`,
        placeholder: '撤销原因（至少 2 个字）',
        tooShort: '撤销原因至少写 2 个字',
      });
      if (!reason || reason.trim().length < 2) return;
      const done = await preauthOp.submit((key) => ({
        url: `/api/frontdesk/team-preauths/${p.id}/void`,
        body: { clientKey: key, reason: reason.trim() },
        tagCodes: [p.masterTagCode],
        summary: `撤销团队「${p.teamName}」预授权 ${formatYuan(p.amount)}`,
        amount: null,
      }));
      if (!done) return;
      toast({ tone: 'success', title: '预授权撤销了', body: `团队「${p.teamName}」${formatYuan(p.amount)}` });
    }
    void qc.invalidateQueries({ queryKey: ['team-preauths'] });
  };

  /**
   * 主手牌（负责人）先走、登记预授权（CX23）：问一句选哪样。团员不问（CX89）：tick 只勾上这一张，按「结账」照普通买单收；不是团队的照常结账
   */
  const start = async (x: VisitDetail, tick: () => void) => {
    const s = await splitOf(x);
    if (s === undefined) return;
    if (!s) return toast({ tone: 'info', title: `${x.tag.code} 不在团队里`, body: '照常结账：按回车' });
    // 团里有人先离场了：只能整团一起结（服务端 TEAM_SETTLE_TOGETHER，Codex 安全审查 0fc9eca），不给「自己结清」
    if (s.leftAt) return toast({ tone: 'info', title: `${x.tag.code} 已经离场了`, body: '等团队一起结账：打开团里还在的手牌，同组一起勾上结' });
    if (s.master) {
      const r = await o.askFor({
        title: titleOf(s),
        prompt: teamSplitText(s),
        options: [
          { label: '负责人先离场', sub: s.needPrepay > 0 ? `先收定金（至少 ${formatYuan(s.needPrepay)}），人走了不能回来` : '定金够了，直接离场；人走了不能回来', value: 'leave' },
          { label: '登记预授权', sub: '定金为主、预授权为辅：记金额、POS 参考号、有效期、担保人', value: 'preauth' },
        ],
      });
      if (r === 'preauth') return registerPreauth(x, s);
      if (r === 'leave') return finish(x, s, s.needPrepay === 0);
      return;
    }
    tick();
    toast({ tone: 'info', title: `只勾了 ${x.tag.code}`, body: '按回车结账：只收他自己付的，挂主的转给主手牌' });
  };

  /**
   * 离场的后半段（CX20 / CX23）：要收的钱问清楚（成员按此刻自付还差的、负责人定金至少估的数）→ 收钱与离场一个操作编号、一个事务
   * （结果待确认照前台的做法）；不用收钱的 confirm 时再问一句。页面看到的转给主手牌、自己付的金额带给服务端核对
   */
  const finish = async (x: Card, s: TeamSplit, confirm: boolean) => {
    if (s.blockers.length) return toast({ tone: 'error', title: '现在不能离场', body: s.blockers[0] });
    let payments: { method: LeaveMethod; amount: number; ref: string }[] | undefined;
    if (s.needPrepay > 0) {
      let amount = s.needPrepay;
      if (s.master) {
        // CX23：定金可以往上改、不能往下改
        const a = await o.askFor({
          title: titleOf(s),
          prompt: `${teamSplitText(s)}。定金收多少？直接回车 = ${formatYuan(s.needPrepay)}`,
          placeholder: '定金金额',
          fallback: centsToInput(s.needPrepay),
        });
        if (!a) return;
        const v = parseYuan(a);
        const cap = o.maxCents ?? null;
        if (v === null || v < s.needPrepay || v > TAG_DEPOSIT_SAFE_MAX_CENTS || (cap !== null && v > cap)) {
          return toast({
            tone: 'error',
            title:
              v !== null && v > TAG_DEPOSIT_SAFE_MAX_CENTS
                ? '金额过大，请核对'
                : v !== null && cap !== null && v > cap
                  ? `一笔押金 / 预付最多 ${formatYuan(cap)}（后台「收银台」设的上限）`
                  : `定金不能少于 ${formatYuan(s.needPrepay)}`,
            body: '可以多收、不能少收；只输数字，例如 5000',
          });
        }
        amount = v;
      }
      const method = (await o.askFor({
        title: titleOf(s),
        prompt: `${s.master ? '负责人的定金' : `手牌 ${s.tagCode} 自己付的`} ${formatYuan(amount)}，怎么收？（只收现金类：储值扣的结账时退回原卡、不抵）`,
        options: LEAVE_METHODS.map((k) => ({ label: TAG_DEPOSIT_METHOD_LABELS[k], value: k })),
      })) as LeaveMethod | null;
      if (!method || !LEAVE_METHODS.includes(method)) return;
      payments = [{ method, amount, ref: '' }];
    } else if (confirm) {
      const after = s.master ? '人走了不能回来，手牌留在团里等最后一起结账' : '手牌收回、可以再发给别的客人，挂主的记在团里跟主手牌一起结';
      const ok = await o.askFor({
        title: titleOf(s),
        prompt: `${teamSplitText(s)}。离场以后${leaveTicketText([s], displayTimeZone())}、账单锁住，${after}`,
        options: [{ label: s.master ? '负责人离场' : leaveLabel(s), value: 'go' }],
      });
      if (ok !== 'go') return;
    }
    const team = s.teamName;
    const paid = payments?.reduce((n, p) => n + p.amount, 0) ?? 0;
    const done = await leaveOp.submit((key) => ({
      url: `/api/frontdesk/visits/${x.id}/team-leave`,
      body: { clientKey: key, ...(payments ? { payments } : {}), expectedMaster: s.masterAmount, expectedSelf: s.selfAmount },
      tagCodes: [x.tag.code],
      // CX78：按勾选办的那张不一定是焦点那张，两张上都认这一笔
      visitIds: [...new Set([x.id, ...(o.v ? [o.v.id] : [])])],
      summary: `团队「${team}」手牌 ${x.tag.code} ${s.master ? '负责人先离场' : '团员离场'}${paid ? `，收 ${formatYuan(paid)}` : ''}`,
      amount: paid || null,
    }));
    if (!done) return;
    o.refreshTeam([x.id]);
    void qc.invalidateQueries({ queryKey: ['team-leaves'] });
    toast({
      tone: 'success',
      title: `手牌 ${x.tag.code} 已离场${paid ? `，收了 ${formatYuan(paid)}` : ''}`,
      body: s.master ? '团员照旧能挂主；团里其他人走的时候一起结账' : `手牌 ${x.tag.code} 已收回，可以发给下一位客人；转给主手牌 ${s.masterTagCode ?? ''} ${formatYuan(s.masterAmount)}，最后一起结`,
    });
    // CX24：负责人已先走的团，挂主超过定金 + 预授权再提醒一次（服务端同时通知值班经理，每个团一次）
    const after = await splitOf(x);
    if (after?.exposure && after.exposure.over > 0) toast({ tone: 'error', title: '团队挂主超过定金', body: `${exposureText(after.exposure)}；已通知值班经理，只提醒、不拦` });
  };

  const [done, setDone] = useState<LeaveDone | null>(null);

  /**
   * CX89（店主 2026-12-13「团队非主手牌的其他人可以正常买单离场，而且只用付他自己该付的部分」，收款方式「和普通买单完全一样」）：
   * 只勾了团员的结账照普通买单在结账区一笔笔收（只收自己付的），收齐以后用一个操作编号办离场——一张、几张都是同一个请求、同一个事务
   * （CX80：服务端按张拆成各自的预付、一起停表收牌）。页面看到的每张转给主手牌、自己付的带给服务端核对，对不上整笔拒绝。收好了返回 true
   */
  const pay = async (
    plan: TeamLeavePlan,
    rows: readonly PaymentBody[],
    c: { change: number; overScan: number; stays: number; askPins: (payments: readonly unknown[]) => Promise<Map<number, WalletAuth> | null> },
  ): Promise<boolean> => {
    const [lead, ...rest] = plan.splits;
    if (!lead) return false;
    if (leaveOp.busy) return false; // 正在提交：连按回车不再发一次
    if (leaveOp.locked) return (toast({ tone: 'error', title: '上一笔还没有结果', body: '先在顶上「结果待确认」里查回，不要再收钱' }), false);
    if (plan.blockers.length) return (toast({ tone: 'error', title: '现在不能结', body: plan.blockers[0] }), false);
    if (c.stays > 0) return (toast({ tone: 'error', title: '团员结账和「买单不离场」分开办', body: '先把买单不离场的那几张改成「这次不管」' }), false);
    const payments = leavePaymentsOf(rows, c.overScan);
    if (typeof payments === 'string') return (toast({ tone: 'error', title: '这样收不了', body: payments }), false);
    // CX103：刷会员卡的先请客人输消费密码（设了才问）；密码只随这一次发出，不存进待确认记录
    const pins = await c.askPins(payments);
    if (!pins) return (toast({ tone: 'info', title: '储值没核对好，先不结', body: '换别的收款方式，或请客人亮会员码、输消费密码再结' }), false);
    const codes = plan.splits.map((s) => s.tagCode);
    const ids = plan.splits.map((s) => s.visitId);
    const paid = payments.reduce((n, p) => n + p.amount, 0);
    const how = tendersText(payments);
    const sumOf = (method: string) => payments.reduce((n, p) => (p.method === method ? n + p.amount : n), 0);
    const res = await leaveOp.submit((key) => ({
      url: `/api/frontdesk/visits/${lead.visitId}/team-leave`,
      body: {
        clientKey: key,
        ...(payments.length ? { payments } : {}),
        expectedMaster: lead.masterAmount,
        expectedSelf: lead.selfAmount,
        ...(rest.length ? { with: rest.map((s) => ({ visitId: s.visitId, expectedMaster: s.masterAmount, expectedSelf: s.selfAmount })) } : {}),
      },
      tagCodes: codes,
      // CX78：按勾选办的不一定是焦点那张，几张上都认这一笔
      visitIds: [...new Set([...ids, ...(o.v ? [o.v.id] : [])])],
      summary: `团队「${lead.teamName}」手牌 ${codes.join('、')} 结账离场${paid ? `，收 ${formatYuan(paid)}（${how}）` : '，不用收钱'}`,
      amount: paid || null,
      transient: withPins(pins),
    }));
    if (!res) return false;
    setDone({ codes, paid, onAccount: sumOf('on_account'), card: sumOf('wallet'), change: c.change, masterTagCode: lead.masterTagCode, masterAmount: plan.masterAmount });
    o.refreshTeam(ids);
    void qc.invalidateQueries({ queryKey: ['team-leaves'] });
    // CX24：负责人已先走的团，挂主超过定金 + 预授权再提醒一次（服务端同时通知值班经理，每个团一次）
    void splitOf({ id: lead.visitId }).then((after) => {
      if (after?.exposure && after.exposure.over > 0) toast({ tone: 'error', title: '团队挂主超过定金', body: `${exposureText(after.exposure)}；已通知值班经理，只提醒、不拦` });
    });
    return true;
  };

  /** 分账还在取、或取失败了（断网、服务器出错）时按结账：再取一次、提示稍等——不退回按整张单收（Codex 审查 #490） */
  const wait = (payIds: readonly number[]) => {
    void qc.invalidateQueries({ queryKey: fk.teamLeavePlan(payIds) });
    toast({ tone: 'info', title: '正在算团员自己付多少', body: '稍等一下再按；一直不出就看看网络' });
  };
  return {
    start,
    pay,
    wait,
    /** CX89：团员结账刚收完（结账区显示收了多少、牌收回了）；下一位、Esc 清掉 */
    done,
    clearDone: () => setDone(null),
    preauthAct,
    pending: [
      { name: '团队成员离场', op: leaveOp },
      { name: '团队预授权', op: preauthOp },
    ],
  };
}

/**
 * 结账中滴了别组的一张牌、要加进这次结账时（收银台排查 2026-12-05）：那张牌所在的团已经有人先离场的话，
 * 服务端要求这个团在店的几张一起结（TEAM_SETTLE_TOGETHER），只加一张结账时才被拒。这里先判断：
 * 是这种团就把这个团在店的几张一起加进来；不是就照旧只加这一张。leftGroupIds 是有人先离场、还没一起结账的团（useLeftTeamGroups）
 */
export function tagsToAdd<T extends { visit: { groupId: number | null } | null }>(tag: T, inStore: readonly T[], leftGroupIds: ReadonlySet<number>): T[] {
  const g = tag.visit?.groupId ?? null;
  if (g === null || !leftGroupIds.has(g)) return [tag];
  const team = inStore.filter((t) => t.visit?.groupId === g);
  return team.includes(tag) ? team : [tag, ...team];
}

/**
 * 有人先离场、还没一起结账的团（GET /api/frontdesk/team-leaves）的同行组编号。
 * 页头原来的「团队待结」横幅 12-13 按店主去掉了（CX93：一天十几个团在店太占地方），这份数据只留给结账中加牌（addPlan）用；
 * 别的收银机办了离场，这里每 30 秒、回到页面时重取
 */
export function useLeftTeamGroups(): ReadonlySet<number> {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['team-leaves'], queryFn: () => api.get<{ teams: TeamPendingItem[] }>('/api/frontdesk/team-leaves') });
  useLivePoll(() => qc.invalidateQueries({ queryKey: ['team-leaves'] }), [qc], { intervalMs: 30_000 });
  return new Set((list.data?.teams ?? []).map((t) => t.groupId));
}

/** 结账中滴进来别组的牌：加进这次结账的几行（tagsToAdd 定加哪几张，已在这次结账里的不重复加）与提示 */
export function addPlan(
  tag: BoardTag,
  inStore: readonly BoardTag[],
  leftGroupIds: ReadonlySet<number>,
  mates: readonly { visitId: number }[],
): { rows: Mate[]; notice: { tone: 'success'; title: string; body: string } } {
  const add = tagsToAdd(tag, inStore, leftGroupIds).filter((x) => x.visit && !mates.some((m) => m.visitId === x.visit!.id));
  const rows = add.map((x) => ({
    visitId: x.visit!.id,
    tagCode: x.code,
    label: x.visit!.memberName ?? (x.visit!.guestLabel || '散客'),
    amountCents: x.visit!.amountCents,
    lineCount: x.visit!.lineCount,
    merged: true,
  }));
  const body = add.length > 1 ? '这个团已经有人先离场，在店的几张要一起结' : '只这一单一起结，不改同行分组；不要了在左栏取消勾选，或按两次 Esc 放下整组';
  return { rows, notice: { tone: 'success', title: `手牌 ${add.map((x) => x.code).join('、')} 加入这次结账`, body } };
}
