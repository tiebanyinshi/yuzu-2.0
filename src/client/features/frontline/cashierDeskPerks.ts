/**
 * 优惠、团购券、券只留一个入口（店主 2026-12-17，SY5「照推荐只留一个入口」；docs/CASHIER_REVAMP.md 第 21.7 节）：
 *   · 收银台只走 F3 整单打折、F4 减免（整单免掉也在 F4）、抹零、F11 团购券、「权益」里的会员券与扫的券码；⌥0 更多方式只剩公司承担、其他；
 *   · 收款中按了这几个命令，先退回账单再办（亲手登记的几笔留着，cashierDeskHeld.tsx），办完按 F12 重新带上。原来收款中按 F4 记的减免
 *     不在这次收款里，结账时服务端拦「有一条整单调整没算进这次收款」（ADJUSTMENT_PENDING）；F11 的团购券、权益里的券同样不进这次收款；
 *   · 整单免掉（F4 敲「免单」，或敲的不比能减的少再选一次）：只记在页面上，收款时带成一笔「优惠 / 免单」（团购券抵掉的以外全免），
 *     在结账区按回车请值班经理当场授权。服务端的整单调整不收免单（ADJUSTMENT_TOO_MUCH），授权 5 分钟有效，所以不在按 F4 时先授权；
 *   · 权益里能扫券码、敲券码（无记名券、本店的券；原来在 ⌥0 的券抵扣里）：按这次结的几张核对，账单变了重新核对，核对着时先不带进收款。
 */
import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { CHECKOUT_METHOD_LABELS, type CheckoutPreview } from '@shared/checkout';
import type { CheckoutCouponOption } from '@shared/coupons';
import { sortedVisitIds } from '@shared/grants';
import { formatYuan } from '@shared/money';
import { api } from '../../lib/api';
import type { usePayRows } from '../frontdesk/payments';
import { reduceOf } from './cashierDeskAdjust';
import { stagedHolds } from './cashierDeskGroupBuy';
import { heldRowsOf } from './cashierDeskHeld';
import type { PayNote } from './cashierDeskModel';
import { stagedCharges } from './cashierDeskPay';

/** 收款中按了先退回账单再办的命令：F3 整单打折、F4 减免、抹零、F11 团购券、权益 */
export const PERK_CMDS: ReadonlySet<string> = new Set(['discount', 'reduce', 'round', 'coupon', 'benefit']);

/** 记在这一单上的券：会员的券按券码在结账核对里找；typed = 扫的、敲的券码，另外按这次结的几张核对 */
export type Perk = { key: string; code: string; typed?: boolean };
/** 整单免掉（key 同 teamKey）：只记在页面上，收款时带成一笔要当场授权的优惠 / 免单 */
export type Waive = { key: string; reason: string };

/** F4 里敲的字是不是要整单免掉 */
export const isWaiveWord = (t: string) => /^(免单|全免|整单免掉?)$/.test(t.trim());
/** F4 敲了「免单」时问的那一句下面写的 */
export const WAIVE_LIVE = '整单免掉：收款时带成一笔「优惠 / 免单」，由有授权权限的负责人（默认仅总裁）当场授权';

type CouponCheck = { found: boolean; option?: CheckoutCouponOption };

export function usePerks(o: { teamKey: string; visitIds: readonly number[]; p: CheckoutPreview | undefined }) {
  const qc = useQueryClient();
  const [perk, setPerk] = useState<Perk | null>(null);
  const [waive, setWaive] = useState<Waive | null>(null);
  const giftOff = !!o.p?.massageGift?.off; // AY7：点了「不用按摩礼遇」时减过礼遇的门票才能用券（同中栏券抵扣）
  const ids = sortedVisitIds([...o.visitIds]);
  const keyOf = (code: string) => ['frontdesk', 'checkout-coupon', ids.join(','), code, o.p?.totalAmount ?? null, giftOff];
  const fetchCode = (code: string) =>
    api.post<CouponCheck>('/api/frontdesk/checkout-coupon', { visitIds: ids, code, ...(giftOff ? { massageGift: false } : {}) }).then((r) => (r.found ? r.option! : null));
  const typed = perk && perk.key === o.teamKey && perk.typed ? perk.code : null;
  const check = useQuery({
    queryKey: keyOf(typed ?? ''),
    queryFn: () => fetchCode(typed!),
    enabled: !!typed && ids.length > 0 && !!o.p,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
  const listed = perk && perk.key === o.teamKey ? o.p?.storeCoupons?.find((c) => c.code === perk.code && c.usable) : undefined;
  const typedOpt = typed ? (check.data ?? null) : null;
  return {
    setPerk,
    setWaive,
    waive,
    /** 换组、放下这一组：券和整单免掉一起清 */
    clear: () => {
      setPerk(null);
      setWaive(null);
    },
    /** 这一单上用着的券：会员的券照结账核对；扫的券码照核对结果，不能用了为 null（账单上写 typedNote） */
    coupon: (listed ?? (typedOpt?.usable ? typedOpt : null)) as CheckoutCouponOption | null,
    /** 扫的券码现在用不上（账单上写原因，旁边能撤销） */
    typedNote: typed && !check.isFetching ? (check.isError ? '没核对上，按「撤销」再扫一次' : !typedOpt ? '没找到这张券' : typedOpt.usable ? null : (typedOpt.reason ?? '不符合使用条件')) : null,
    typedCode: typed,
    /** 扫的券码正在核对：先不开始带进收款（usePayFollow 等它） */
    checking: !!typed && check.isFetching,
    /** 权益里扫的、敲的券码：核对一次（放进缓存，收款时用同一份） */
    checkCode: (code: string) => qc.fetchQuery({ queryKey: keyOf(code), queryFn: () => fetchCode(code) }),
  };
}

type Perks = ReturnType<typeof usePerks>;

/**
 * 收款前小票、结账区的应收（从 CashierDeskPage 搬来，加了整单免掉）：整单减免、整单免掉、券、会员折扣、次卡、团购券，与 seedPresets 同一批。
 * 会员折扣：没用减免、免单、券、次卡时收款会自动带上，所以收款前的应收里先减掉，免得客人看到的数比实际收的多
 */
export function useStagedDue(o: {
  p: CheckoutPreview | undefined;
  due: number | null;
  teamKey: string;
  visitIds: number[];
  countCard: { amount: number; payments: readonly unknown[] } | null;
  perks: Perks;
  /** 亲手登记、要跟着这次收款的钱（cashierDeskHeld 的 keptCents）：整单免掉扣掉它 */
  kept: number;
}) {
  const { p, due, countCard } = o;
  const reduce = reduceOf(p?.billAdjustments, o.visitIds, o.teamKey);
  const activeReduce = reduce && reduce.key === o.teamKey && due !== null && reduce.amount < due ? reduce : null;
  const activeWaive = !activeReduce && o.perks.waive?.key === o.teamKey ? o.perks.waive : null;
  // 2026-12-27：整单免掉（activeWaive）意在免除整单；整单减免/打折（activeReduce）允许保留开启「可与其他优惠同享」的券或会员折扣（不折上折）
  const perkCoupon = activeWaive ? null : o.perks.coupon && (!activeReduce || o.perks.coupon.stackable) ? o.perks.coupon : null;
  const topMd = p?.memberDiscounts?.[0] ?? null;
  const autoDiscount = !activeWaive && !perkCoupon && !countCard && topMd && (!activeReduce || topMd.stackable) ? topMd : null;
  // 登记在账单上的团购券（8.3.34 I19，服务端记着）：通用代金券抵会员折扣、券、次卡抵完剩下的（Codex #169，与结账同一个算法）
  const activeCoupons = useMemo(() => stagedHolds(p, due, (perkCoupon?.amount ?? 0) + (countCard?.amount ?? 0) + (autoDiscount?.amount ?? 0)), [p, due, perkCoupon, countCard, autoDiscount]);
  const held = activeCoupons.reduce((a, c) => a + c.amount, 0);
  // 整单免掉：团购券抵掉的、亲手登记留着的以外全免（收款时带的那一笔同样算，seedPresets）
  const waiveNow = activeWaive && due !== null ? { amount: Math.max(0, due - held - o.kept) } : null;
  // 应收不扣押金（需求方 2026-12-01：收押金不等于结清）；押金在小票上另写「结账时抵」，收款时照旧自动抵
  const offsets = ((activeReduce ?? waiveNow)?.amount ?? 0) + (perkCoupon?.amount ?? 0) + (countCard?.amount ?? 0) + (autoDiscount?.amount ?? 0) + held;
  // 自动抹零（门店需求 1205-18）：按收款开始时会带上的优惠算，与结账同一个算法；收款中照登记的几笔算（usePayRows 的 roundOff）
  const staged = stagedCharges(p, due, { autoDiscount, countCard, reduce: activeReduce ?? waiveNow, perkCoupon, coupons: activeCoupons });
  const dueShown = due === null ? null : Math.max(0, due + staged.serviceFee - offsets - staged.roundOff);
  /** 账单、小票上写的整单免掉那一行（title 代替「整单减免」） */
  const waiveShown = activeWaive && waiveNow ? { amount: waiveNow.amount, reason: activeWaive.reason, title: '整单免掉' } : null;
  /** 收款中盯着变没变的那个数（usePayFollow）：整单免掉的应收跟着亲手登记的几笔变，照没免的看 */
  const dueWatched = activeWaive ? due : dueShown;
  return { activeReduce, activeWaive, waiveShown, perkCoupon, autoDiscount, activeCoupons, offsets, staged, dueShown, dueWatched };
}

/**
 * 收款中按了 F3、F4、抹零、F11、权益：先退回账单（扫码收了钱的照旧不让走），亲手登记的几笔留着（留着时 keep 自己写一句）；
 * 返回能不能接着办
 */
export function leaveForPerk(
  o: {
    paying: boolean;
    locked: boolean;
    /** 扫码在收、在等客人输密码、结果还不确定（useCashierDeskScan 的 scanWaiting；uncertain 是超时以后不确定） */
    scanWaiting: boolean;
    uncertain: boolean;
    rows: Parameters<typeof heldRowsOf>[0];
    leavePay: () => boolean;
    say: (t: { tone: 'info' | 'error'; title: string; body: string }) => void;
  },
  name: string,
): boolean {
  if (!o.paying) return true;
  if (o.locked) return (o.say({ tone: 'error', title: '先查回，不要再改优惠', body: '这一单结账结果待确认：在结账区查回，或在「结果待确认」里重提、确认作废' }), false); // CX47
  // 扫码那一笔还没出结果：同 Esc（payEscOf），不离开收款（Codex #811 P1：原来按 F4 就走了，到账以后再按 F12 这一笔丢了）
  if (o.scanWaiting)
    return (
      o.say({
        tone: 'info',
        title: o.uncertain ? '这一笔结果还不确定' : '正在等支付结果',
        body: o.uncertain ? `先点「查回」，查不到点「撤销这次扫码」，再办「${name}」` : `出结果以后再办「${name}」；客人不付了点「撤销这次扫码」`,
      }),
      false
    );
  const kept = heldRowsOf(o.rows).length > 0;
  if (!o.leavePay()) return false;
  if (!kept) o.say({ tone: 'info', title: `先退回账单办「${name}」`, body: '收款时不再加优惠、团购券和券；办好了按 F12 重新收款，自动带上' });
  return true;
}

/**
 * 收齐了按回车、出核对清单之前：还有一笔没填好（优惠 / 免单、公司承担要授权，原因没写……）就地说清（原来核对清单照出、回车结不了也不出声）。
 * 只差授权的直接打开授权框（柚子的当场授权，这一页允许弹的对话框）；返回 true 表示这一下已经处理了、先不出核对清单
 */
export function payFixOf(pay: Pick<ReturnType<typeof usePayRows>, 'rows' | 'problems' | 'rowCents'> & { setAuthorizing: (id: number) => void }, note: (n: PayNote) => void, show: () => void): boolean {
  const i = pay.problems.findIndex((x) => x !== null);
  if (i < 0) return false;
  const r = pay.rows[i]!;
  const name = CHECKOUT_METHOD_LABELS[r.method];
  const problem = pay.problems[i]!;
  if ((r.method === 'discount' || r.method === 'company') && /当场授权|重新授权/.test(problem)) {
    pay.setAuthorizing(r.id);
    note({
      tone: 'info',
      title: `「${name}」${formatYuan(pay.rowCents[i] ?? 0)} 请有授权权限的负责人当场授权`,
      body: '授权好了再按回车出核对清单',
    });
    return true;
  }
  show();
  note({ tone: 'error', title: `「${name}」这一笔还没填好`, body: `${problem}（在中间收款明细这一笔上改）` });
  return true;
}

/** F4 敲的金额不比能减的少：问一句要不要整单免掉（默认是「敲错了」；敲了「免单」的不问） */
export async function confirmWaive(
  askFor: (a: { title: string; prompt: string; options: { label: string; sub?: string; value: string }[] }) => Promise<string | null>,
  amount: number,
  reducible: number,
): Promise<boolean> {
  const r = await askFor({
    title: '整单减免',
    prompt: `减 ${formatYuan(amount)} 不比能减的 ${formatYuan(reducible)} 少：要整单免掉吗？`,
    options: [
      { label: '敲错了，不免', sub: '再按 F4 重新敲金额', value: 'no' },
      { label: '整单免掉', sub: '收款时带成一笔「优惠 / 免单」，请有授权权限的负责人当场授权', value: 'all' },
    ],
  });
  return r === 'all';
}
