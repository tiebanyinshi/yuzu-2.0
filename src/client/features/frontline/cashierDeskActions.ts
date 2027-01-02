/**
 * 收银台（CashierDeskPage）搬出来的几组处理函数：命令（cmdXxx：就地问一句、再办）、扫码支付（useCashierDeskScan）、
 * 收款方式能不能用与收款时的 ⌥ 键（useCashierDeskPayKeys）。
 * 状态还在 CashierDeskPage 里，从参数传进来；函数每次渲染现做一份，读到的就是那一次渲染的值（和原来写在页面里一样）。
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { DEFAULT_FRONTDESK_RULES, normalizeTagCode, tagBlockedText, uniqueTagMatch, ZONE_LABELS, type BillLine, type BoardTag, type VisitDetail, type VisitTicketChanged } from '@shared/frontdesk';
import { AUTH_CODE_PATTERN, type PayProvider, type PayTxView } from '@shared/integrations';
import { CHECKOUT_METHOD_LABELS, ticketChangeNeedsGrant, ticketPriceText, type CheckoutDetail, type CheckoutPreview } from '@shared/checkout';
import { AWAY_BATCH_MAX, awayUntilText } from '@shared/away-lock';
import { fundsOf, splitWallet } from '@shared/wallet-lots';
import {
  PREPAY_REASON,
  refundsByOrigin,
  TAG_DEPOSIT_METHOD_LABELS,
  TAG_DEPOSIT_METHODS,
  TAG_DEPOSIT_REASONS,
  TAG_DEPOSIT_SAFE_MAX_CENTS,
  type TagDeposit,
  type TagDepositMethod,
} from '@shared/tag-deposit';
import type { CheckoutCouponOption } from '@shared/coupons';
import type { TeamLeavePlan } from '@shared/group-reception';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import { paidMealsText } from '@shared/dining-meals';
import { ROUND_OFF_LABELS } from '@shared/frontdesk-billing';
import { overnightStaleText } from '@shared/room-overnight';
import { api, errorMessage, UncertainError } from '../../lib/api';
import type { useCan, useSession } from '../../lib/session';
import { formatTime, uuid } from '../../lib/utils';
import { swapMasterHint } from './cashierDeskGoLabel';
import { confirmWaive, isWaiveWord, WAIVE_LIVE, type usePerks } from './cashierDeskPerks';
import type { useToast } from '../../components/Toast';
import { payKeys, savePending, type PendingScan } from '../pay/ScanPay';
import type { LineOp } from './CashierLineOps';
import {
  askAltKey,
  depositBlock,
  giftOriginText,
  lineFixable,
  moveSetOf,
  payAltKey,
  payChannelShift,
  remarkKeyFor,
  removableRemarks,
  type Ask,
  type CountCardPick,
  type DeferredPick,
  type Mate,
  type PayMethods,
  type PayNote,
  type PayStep,
  type StagedReduce,
} from './cashierDeskModel';
import { askWhy } from './cashierDeskReason';
import { discountAmountOf } from '@shared/bill-adjust';
import type { WalletAuth } from '@shared/wallet-proof';
import type { ReduceDraft } from './cashierDeskAdjust';
import { moveBlock } from '../frontdesk/MoveLinesDialog';
import { askPrepay, openPrepayReceipt } from './cashierDeskPrepay';
import { askRefundRef } from './cashierDeskStay';
import { applyAwayUnlock, askAwayPlan, awayPendingOf, awayTargetsOf, type AwayPlan } from './cashierDeskAway';
import { useFrontlineAltKeys } from './frontlineAltKeys';
import { pinInto } from './deskMember';
import { attachedTxIdsOf, type PayRow, type usePayRows } from '../frontdesk/payments';
import { WAIVE_REASON_MAX } from './cashierDeskPay';
import { dueSplitText, reduceAuthLines, reduceLiveText, reducePreviewOf, type DueSplit } from './cashierDeskReduce';
import { frontdeskPendingNow, type useFrontdeskOp } from '../frontdesk/pending';
import { fetchPrepayQuotes, freshPreviewOf, previewCovers, type useBoard, type useCheckoutPreview, type useRefreshFrontdesk, type useTicketTypes } from '../frontdesk/queries';

type VisitOp = ReturnType<typeof useFrontdeskOp<VisitDetail>>;

/**
 * 命令栏里的命令（cmdXxx）：大多是「就地问一句」问清楚、再调柚子现成的接口或记到这一单上。
 * 不是 hook：CashierDeskPage 每次渲染把此刻的状态传进来现做一份，要放在这些状态都声明完以后调。
 */
export function cashierDeskCommands({
  qc,
  askFor,
  toast,
  refresh,
  refreshTeam,
  can,
  session,
  board,
  tags,
  inStore,
  mates,
  payIds,
  teamKey,
  preview,
  due,
  dueShown,
  dueNow,
  activeReduce,
  perkCoupon,
  countCard,
  activeUses,
  extra,
  canEdit,
  paying,
  curLine,
  lineCmd,
  remarkTags,
  swapReasons,
  moveReasons,
  ticketTypes,
  backOp,
  awayOp,
  startAwayPay,
  lockAwayOnly,
  swapOp,
  depositOp,
  refundOp,
  moveOp,
  setCardUses,
  perks,
  setReduce,
  setExtra,
  askPin,
  setSwapDlg,
  setTicketDlg,
  setMoveDlg,
  now,
  noteKey,
  remarkRemoveReasons,
  shiftReady,
}: {
  qc: QueryClient;
  askFor: (a: Omit<Ask, 'resolve'>) => Promise<string | null>;
  toast: ReturnType<typeof useToast>;
  refresh: ReturnType<typeof useRefreshFrontdesk>;
  refreshTeam: (ids: number[]) => void;
  can: ReturnType<typeof useCan>;
  session: ReturnType<typeof useSession>;
  board: ReturnType<typeof useBoard>;
  tags: BoardTag[];
  inStore: BoardTag[];
  mates: Mate[];
  /** 这次勾了结的几张（预付当前消费按它们一起算，2026-12-04 收银需求 07） */
  payIds: number[];
  teamKey: string;
  preview: ReturnType<typeof useCheckoutPreview>;
  due: number | null;
  dueShown: number | null;
  /** 屏上应收里的服务费、抹零、已经算进去的优惠（前台体验 07：F4 减免的提示照屏上的数写） */
  dueNow: Pick<DueSplit, 'serviceFee' | 'roundOff' | 'offsets'>;
  activeReduce: StagedReduce | null;
  perkCoupon: CheckoutCouponOption | null;
  countCard: CountCardPick;
  activeUses: Record<number, number>;
  extra: { key: string; tags: Mate[] };
  canEdit: boolean;
  paying: boolean;
  curLine: BillLine | null;
  lineCmd: (start: LineOp) => void;
  remarkTags: readonly string[];
  swapReasons: readonly string[];
  moveReasons: readonly string[];
  ticketTypes: ReturnType<typeof useTicketTypes>;
  backOp: VisitOp;
  awayOp: VisitOp;
  /** 外出改版 AW3：F2 那一问回车——进收款区收这几张的预付，收齐了锁牌（CashierDeskPage） */
  startAwayPay: (plan: AwayPlan) => void;
  /** 外出改版 AW2：不收预付，只锁牌（cashierDeskAway.ts lockOnly） */
  lockAwayOnly: (plan: AwayPlan) => Promise<void>;
  swapOp: VisitOp;
  depositOp: VisitOp;
  refundOp: VisitOp;
  moveOp: VisitOp;
  setCardUses: (x: { key: string; uses: Record<number, number> }) => void;
  /** 权益里的券（会员的、扫的券码）与 F4 整单免掉（SY5，cashierDeskPerks.ts） */
  perks: Pick<ReturnType<typeof usePerks>, 'setPerk' | 'setWaive' | 'waive' | 'checkCode'>;
  /** 记一条整单调整（先授权，8.3.30 记到服务端）；null = 撤销现在这一条 */
  setReduce: (x: ReduceDraft | null) => void;
  setExtra: (x: { key: string; tags: Mate[] }) => void;
  /** 收银台改版 CX61：用储值之前问消费密码（没设的回 undefined，不输、锁着的回 null；deskMember.tsx） */
  askPin: (memberId: number) => Promise<WalletAuth | null | undefined>;
  setSwapDlg: (x: boolean) => void;
  setTicketDlg: (x: boolean) => void;
  /** 转项一次转几项：打开柚子原来的转项框 */
  setMoveDlg: (x: boolean) => void;
  /** 服务器时间（毫秒）：判断明细是不是在自己能改的分钟内挂的 */
  now: number;
  /** 备注上一次没收到结果时用的操作编号（页面的 ref，跨渲染留着；见 remarkKeyFor） */
  noteKey: { current: { sig: string; key: string } | null };
  remarkRemoveReasons: readonly string[];
  /** 当班（useShiftReady）：收、退押金之前先看开没开班 */
  shiftReady: Parameters<typeof depositBlock>[1];
}) {
  const p = preview.data;
  const fail = (e: unknown, title: string) => toast({ tone: 'error', title, body: errorMessage(e) });
  // SY5：记着整单免掉（只在页面上，收款时带成一笔要授权的优惠 / 免单）时，别的整单优惠、券、次卡先撤销它
  const waiveOn = !activeReduce && perks.waive?.key === teamKey;
  const waiveBusy = (then: string) => waiveOn && (toast({ tone: 'info', title: '已经记了整单免掉', body: `先在账单上撤销整单免掉，再${then}` }), true);

  /**
   * F2 外出（店主 2026-12-13 外出改版 AW2–AW7，cashierDeskAway.ts）：锁着的按 F2 就是「客人回来了？」→ 回车解锁（AW7）；
   * 没锁的照 CX78 按勾选（勾上的几张一起，一张都没勾就是开着的这张，AW6）：取各张此刻应收 → 「外出」那一问（一行写时长、放哪、应收）→
   * 回车进收款区收预付（startAwayPay，收齐了锁牌，AW3；会员卡也在那里收，AW19）；「不收预付，只锁牌」直接锁（AW2）。
   * 8.3.28 I05 起默认不限时；限时的最多 4 小时，到点不自动解锁（CX34）；锁的时候写手牌放在哪、锁完打保管条（CX35）；
   * 发卡台的「外出 / 返回」也跳到这一问（CX30）
   */
  const cmdAway = async (x: VisitDetail, current: () => boolean, changed: () => void) => {
    if (x.awayLock) {
      const r = await askFor({
        title: '外出',
        prompt: `手牌 ${x.tag.code} 外出中（${awayUntilText(x.awayLock.lockUntil, formatTime)}${x.awayLock.keepAt ? `，手牌放在${x.awayLock.keepAt}` : ''}），客人回来了？`,
        options: [{ label: '回来了，解锁', sub: '可以接着消费；收过的预付结账时自动算', value: 'unlock' }],
      });
      if (r !== 'unlock') return;
      const done = await backOp.submit((key) => ({
        url: `/api/frontdesk/visits/${x.id}/away-unlock`,
        body: { clientKey: key },
        tagCodes: [x.tag.code],
        summary: `手牌 ${x.tag.code} 解锁（客人回来）`,
        amount: null,
      }));
      if (done) {
        applyAwayUnlock(qc, x.id, x.awayLock.id, done);
        refreshTeam([x.id]);
        toast({ tone: 'success', title: `手牌 ${x.tag.code} 已解锁`, body: '客人可以接着消费；收过的预付结账时自动算' });
      }
      return;
    }
    if (paying) return toast({ tone: 'info', title: '正在收款', body: '先 Esc 退出这一笔，再按 F2 外出' });
    if (depositStop('办外出')) return;
    const targets = awayTargetsOf(x, mates, payIds);
    // Codex 审查 #534 P1：上一笔外出没有结果（含正在发的）就不再收钱，先查回或确认作废
    const unsure = awayOp.locked ? x.tag.code : awayPendingOf(frontdeskPendingNow(), targets);
    if (unsure) return toast({ tone: 'error', title: `手牌 ${unsure} 上一笔外出还没有结果`, body: '先在顶上「结果待确认」里查回或确认作废，再按 F2；不要再收客人的钱' });
    const held = targets.filter((t) => t.visitId !== x.id && board.data?.tags.some((b) => b.visit?.id === t.visitId && (b.visit.awayLocked || b.visit.awayLockUntil)));
    if (held.length) return toast({ tone: 'error', title: `手牌 ${held.map((t) => t.tagCode).join('、')} 已经外出锁着了`, body: '先把它的勾去掉；要解锁就打开那张按 F2' });
    if (targets.length > AWAY_BATCH_MAX) return toast({ tone: 'error', title: `一次最多 ${AWAY_BATCH_MAX} 张`, body: '先锁一部分，剩下的再按 F2' });
    let items: AwayPlan['items'];
    try {
      const qs = await fetchPrepayQuotes(targets.map((t) => t.visitId));
      const dueById = new Map(qs.map((q) => [q.visitId, q.currentDueCents]));
      items = targets.map((t) => ({ ...t, amount: dueById.get(t.visitId) ?? 0 }));
    } catch (e) {
      if (current()) fail(e, '各张此刻的应收没取回来');
      return;
    }
    if (!current()) return changed();
    const r = await askAwayPlan(askFor, { items });
    if (!r) return;
    if (!current()) return changed();
    if (r.how === 'pay') return startAwayPay(r.plan);
    void lockAwayOnly(r.plan);
  };
  /**
   * F8 预付当前消费（8.3.28 I05）：按此刻应收收一笔预付（结账时照押金抵扣），可写谁付的；收完问要不要打确认单。
   * stay = 只有「留下 · 先付到现在」、没有离场的时候按 F12（CX11）：同一套，但要收全额；牌照旧在客人手上，离场结账时押金抵扣，只补后来的消费。
   * ⇧空格、命令栏「/买单不离场」只标记（QY5），不直接进这里（8.3.77 的简化版是当场进这里收）
   */
  /** alsoIds：只有「留下 · 先付到现在」、没有离场的那几张（CX11，F12 一起收）；不带时按勾了一起结的几张（收银需求 07） */
  const cmdPrepay = async (x: VisitDetail, stay = false, alsoIds?: readonly number[]) => {
    const title = stay ? '买单不离场' : '预付当前消费';
    if (depositStop()) return;
    // 2026-12-04 收银需求 07：勾了一起结的几张手牌，预付按它们此刻应收的合计（记在这张手牌上，结账时照押金抵扣）
    const also = mates.filter((m) => m.visitId !== x.id && !m.merged && (alsoIds ? alsoIds.includes(m.visitId) : payIds.includes(m.visitId))).map((m) => ({ id: m.visitId, code: m.tagCode }));
    const pay = await askPrepay({
      x,
      also,
      title,
      askFor,
      toast,
      walletOk: !!x.member && x.member.status === 'active' && can('consume.create'),
      deductionRule: session.rules.deductionRule,
      maxCents: board.data?.rules.tagDepositMaxCents,
      askPayer: true,
      full: stay,
      askPin,
    });
    if (!pay || pay === 'none') return;
    // CX58：几张一起付的按张拆开记（一起提交，要么都记上要么都没记）；只有一张分到钱的照一张收在那张上
    const parts = pay.split;
    const split = parts && parts.length > 1 ? parts : null;
    const on = parts && parts.length === 1 ? { id: parts[0]!.visitId, code: parts[0]!.code } : { id: x.id, code: x.tag.code };
    const how = `${TAG_DEPOSIT_METHOD_LABELS[pay.method]}${pay.payerNote ? ` · ${pay.payerNote}` : ''}`;
    const done = await depositOp.submit((key) =>
      split
        ? {
            url: '/api/frontdesk/deposits/split',
            body: {
              clientKey: key,
              method: pay.method,
              reason: PREPAY_REASON,
              ref: '',
              kind: 'current_bill_prepay',
              payerNote: pay.payerNote,
              items: split.map((p) => ({ visitId: p.visitId, amount: p.amount })),
            },
            tagCodes: split.map((p) => p.code),
            summary: `${title} ${formatYuan(pay.amount)}，按张拆开：${split.map((p) => `${p.code} ${formatYuan(p.amount)}`).join('、')}（${how}）`,
            amount: pay.amount,
          }
        : {
            url: `/api/frontdesk/visits/${on.id}/deposits`,
            body: {
              clientKey: key,
              amount: pay.amount,
              method: pay.method,
              reason: PREPAY_REASON,
              ref: '',
              kind: 'current_bill_prepay',
              payerNote: pay.payerNote,
              ...(pay.expectedSplit ? { expectedSplit: pay.expectedSplit } : {}),
            },
            transient: pinInto(pay.auth),
            tagCodes: [on.code],
            summary: `${title} ${formatYuan(pay.amount)}（${how}）`,
            amount: pay.amount,
          },
    );
    if (!done) return;
    refreshTeam(split ? split.map((p) => p.visitId) : [on.id]);
    if (split) {
      toast({
        tone: 'success',
        title: `${stay ? '买单不离场：' : '预付 '}${formatYuan(pay.amount)} 收下了，按张拆开（${TAG_DEPOSIT_METHOD_LABELS[pay.method]}）`,
        body: `${split.map((p) => `${p.code} ${formatYuan(p.amount)}`).join('、')}；各张结账时各自抵扣，多退少补`,
      });
      return;
    }
    // 刚收的那一笔：这张手牌上最新的一笔预付当前消费
    const dep = [...(done.deposits ?? [])].reverse().find((d) => d.status === 'held' && d.kind === 'current_bill_prepay' && d.amount === pay.amount);
    toast({
      tone: 'success',
      title: `${stay ? '买单不离场：' : '预付 '}${formatYuan(pay.amount)} 收下了（${TAG_DEPOSIT_METHOD_LABELS[pay.method]}）`,
      body: stay ? '牌照旧在客人手上，可以接着消费；离场结账时照押金抵扣，只补后来的' : '结账时照押金抵扣，多退少补',
    });
    if (!dep) return;
    const r = await askFor({ title, prompt: '打一张确认单给客人签字？', options: [{ label: '打确认单', sub: '80mm：明细、这笔预付、客人签字', value: 'print' }] });
    if (r === 'print' && !openPrepayReceipt(on.id, dep.id)) toast({ tone: 'error', title: '打印窗口被浏览器拦下了', body: '请在地址栏右侧允许本站弹出窗口' });
  };
  /** 权益：这几张手牌上的会员此刻能用的折扣、券、次卡，各写能抵多少或为什么不能用；选一张券就记到这一单上 */
  const cmdBenefit = async () => {
    // 正在重取时等它回来：刚发的券要列得出来
    const p = await freshPreviewOf(preview);
    if (!p) return toast({ tone: 'info', title: '权益还没取回来，稍等' });
    const md = p.memberDiscounts?.[0] ?? null;
    const list = p.storeCoupons ?? [];
    const cards = p.countCards ?? [];
    const none = !md && !list.length && !cards.length;
    // SY5：无记名券、本店的券也在这里扫券码、敲券码（原来在 ⌥0 的券抵扣里）；券码是扫的，读卡器打的字照常进框（同团购券码）
    const r = await askFor({
      title: '权益',
      prompt: none
        ? `${p.members.length ? '这位会员现在没有折扣、券和次卡' : '这几张手牌上没有会员（会员按 F1 记上）'}；客人拿着券的扫券码或敲券码，回车核对`
        : '这次能用的都在这里，选一张券就用上（一单一张）；客人拿着别的券扫券码',
      placeholder: '扫券码或敲券码',
      swipe: 'off',
      options: [
        ...(md
          ? [
              {
                label: `会员折扣 · ${md.name}${md.stackable ? '（可同享）' : ''}`,
                sub: `省 ${formatYuan(md.amount)}，收款时自动带上${md.memberName ? `（${md.memberName}）` : ''}`,
                value: 'md',
              },
            ]
          : []),
        ...list.map((c) => ({
          label: `券 · ${c.templateName}${c.gift ? '（签赠）' : ''}${c.stackable ? '（可同享）' : ''}`,
          // 签赠券写上来历（渠道、谁发的、谁授权、事由），同旧版权益里那一行；认客房房费的券在一步退房时写「先到前台退房」（stayHint，同收款明细）
          sub: `${c.usable ? `能抵 ${formatYuan(c.amount)} · ${c.validTo} 到期${c.memberName ? ` · ${c.memberName}` : ''}` : `现在不能用：${c.reason ?? '不符合使用条件'}`}${c.gift ? ` · ${giftOriginText(c.gift)}` : ''}${c.stayHint ? ` · ${c.stayHint}` : ''}`,
          value: `c:${c.code}`,
        })),
        ...cards.map((c) => ({
          label: `次卡 · ${c.name}`,
          sub: c.coverable > 0 ? `剩 ${c.remaining} 次，这次最多抵 ${c.coverable} 次` : `这次用不上：${c.reason ?? '没有能抵的项目'}`,
          value: `k:${c.cardId}`,
        })),
        ...(none ? [] : [{ label: '敲券码', sub: '无记名券、本店的券：选了再扫或敲', value: 'code' }]),
      ],
    });
    if (!r) return;
    const picked = r === 'md' || r === 'code' || list.some((y) => `c:${y.code}` === r) || cards.some((y) => `k:${y.cardId}` === r);
    const code = r === 'code' ? await askFor({ title: '权益', prompt: '扫券码或敲券码，回车核对', placeholder: '券码', swipe: 'off' }) : picked ? null : r;
    if (code !== null) return code ? void takeCode(code) : undefined;
    if (r === 'md') return toast({ tone: 'info', title: '会员折扣不用选', body: '没用券、没减免时，收款会自动带上' });
    if (r.startsWith('k:')) {
      const card = cards.find((y) => `k:${y.cardId}` === r);
      if (!card) return;
      if (card.coverable <= 0) return toast({ tone: 'error', title: '这张次卡这次用不上', body: card.reason ?? '没有能抵的项目' });
      if (waiveBusy('用次卡')) return;
      if (activeReduce || perkCoupon) return toast({ tone: 'error', title: '次卡不能和券、整单减免一起用', body: '先撤销那一项，再用次卡' });
      const n =
        card.coverable === 1
          ? '1'
          : await askFor({
              title: '权益',
              prompt: `${card.name} 剩 ${card.remaining} 次，这次抵几次？最多 ${card.coverable} 次，直接回车 = ${card.coverable}`,
              placeholder: '次数',
              fallback: String(card.coverable),
            });
      if (!n) return;
      const uses = Number(n);
      if (!Number.isInteger(uses) || uses < 1 || uses > card.coverable) return toast({ tone: 'error', title: `只能填 1 到 ${card.coverable}` });
      setCardUses({ key: teamKey, uses: { ...activeUses, [card.cardId]: uses } });
      return toast({ tone: 'success', title: `用上了：${card.name}，抵 ${uses} 次`, body: '用了次卡，这一单就不打会员折扣了' });
    }
    const c = list.find((y) => `c:${y.code}` === r);
    if (!c) return;
    if (!c.usable) return toast({ tone: 'error', title: '这张券现在不能用', body: c.reason ?? '不符合使用条件' });
    if (!couponOk(c.stackable)) return;
    perks.setPerk({ key: teamKey, code: c.code });
    toast({ tone: 'success', title: `用上了：${c.templateName}，抵 ${formatYuan(c.amount)}`, body: md ? '用了券，这一单就不打会员折扣了' : undefined });
  };
  /** 一单一张券，次卡互斥；若开启可与其他优惠同享则允许与整单减免同单使用 */
  const couponOk = (stackable = false) => {
    if (waiveBusy('用券')) return false;
    if (activeReduce && !stackable) {
      return (void toast({ tone: 'error', title: '该券未开启「可与其他优惠同享」', body: '不能和整单减免同用；请先撤销整单减免，或换用可同享的券' }), false);
    }
    if (countCard) return (void toast({ tone: 'error', title: '券和次卡只能用一样', body: '先撤销次卡，再用券' }), false);
    return true;
  };
  /** 权益里扫的、敲的券码（SY5）：按这次结的几张核对（同中栏券抵扣的「输入券码核对」），能用就记到这一单上，收款时带成一笔券抵扣 */
  const takeCode = async (raw: string) => {
    const code = raw.replace(/\s/g, '');
    if (!code || code.length > 40) return toast({ tone: 'error', title: '券码不对', body: '照券上的码扫或敲' });
    if (waiveBusy('用券')) return;
    if (countCard) return toast({ tone: 'error', title: '券和次卡只能用一样', body: '先撤销次卡，再用券' });
    let c: CheckoutCouponOption | null;
    try {
      c = await perks.checkCode(code);
    } catch (e) {
      return fail(e, '券没核对上');
    }
    if (!c) return toast({ tone: 'error', title: `没找到券 ${code}`, body: '核对一下券码；团购平台的券按 F11 登记' });
    if (!c.usable) return toast({ tone: 'error', title: '这张券现在不能用', body: c.reason ?? '不符合使用条件' });
    if (!couponOk(c.stackable)) return;
    perks.setPerk({ key: teamKey, code, typed: true });
    toast({ tone: 'success', title: `用上了：${c.templateName}，抵 ${formatYuan(c.amount)}`, body: p?.memberDiscounts?.length ? '用了券，这一单就不打会员折扣了' : undefined });
  };
  /** 客诉、关照：带标签的备注（标签在数据字典「前台备注的标签」里），记到这位客人上 */
  const cmdTagNote = async (x: VisitDetail, word: string) => {
    const tag = remarkTags.find((t) => t.includes(word));
    if (!tag) return toast({ tone: 'error', title: `数据字典里没有「${word}」这个备注标签`, body: '请店长在后台「数据字典 → 前台备注的标签」里加上' });
    if (!remarkWritable()) return;
    const note = await askFor({ title: tag, prompt: `手牌 ${x.tag.code}：写清楚是什么事，回车记下`, placeholder: word === '客诉' ? '例如 嫌水温低，已道歉' : '例如 腿脚不便，安排近的柜' });
    if (!note) return;
    if (await postRemark(x, 'single', tag, note, `${tag}没记上`)) toast({ tone: 'success', title: `${tag}记下了`, body: '发卡台和收银台打开这位客人都看得到' });
  };
  /** 记备注要「前台操作」或「结账」权限（同旧版备注板） */
  const remarkWritable = () => {
    if (can('frontdesk.operate') || can('frontdesk.checkout')) return true;
    toast({ tone: 'error', title: '这个账号不能记备注' });
    return false;
  };
  /**
   * 记一条备注（接口同发卡台客人卡上的备注）：没收到结果时原样再记一次沿用同一个编号（服务端只记一条，同旧版备注板），记上了才换编号。
   * 返回记上没有
   */
  const postRemark = async (x: VisitDetail, scope: 'single' | 'group', tag: string, raw: string, failTitle: string) => {
    const note = raw.trim().slice(0, 200);
    const k = remarkKeyFor(noteKey.current, `${x.id}|${scope}|${tag}|${note}`, uuid);
    noteKey.current = k;
    try {
      await api.post<VisitDetail>(`/api/frontdesk/visits/${x.id}/remarks`, { clientKey: k.key, scope, ...(tag ? { tag } : {}), note });
      noteKey.current = null;
      refreshTeam([x.id]);
      return true;
    } catch (e) {
      if (e instanceof UncertainError) toast({ tone: 'error', title: `${failTitle}：没收到结果`, body: '内容别改，原样再记一次（同一个编号，不会记两条）' });
      else fail(e, failTitle);
      return false;
    }
  };
  /**
   * 换手牌（接口同发卡台的换牌）：新牌号 → 原因 → 原牌怎么处理（不锁 / 锁 / 锁并收丢牌赔偿）。
   * 新牌要和客人同一个区、空着、能发；换到 VIP 柜而档级不够的要授权，走柚子原来的换牌框。
   */
  const cmdSwap = async (x: VisitDetail) => {
    const raw = await askFor({ title: '换手牌', prompt: `手牌 ${x.tag.code} 换成哪一张？敲新牌号回车，或滴新牌`, placeholder: '新牌号（或滴卡）', swipe: 'tag' });
    if (!raw) return;
    const c = normalizeTagCode(raw);
    const target = tags.find((t) => t.code === c);
    const problem = !target
      ? `没有牌号 ${c}`
      : target.code === x.tag.code
        ? '这就是客人现在的手牌'
        : target.zone !== x.zone
          ? `${c} 是${ZONE_LABELS[target.zone].title}牌，客人是${ZONE_LABELS[x.zone].title}`
          : target.visit
            ? `${c} 已经在店里用着`
            : tagBlockedText(target);
    if (problem || !target) return toast({ tone: 'error', title: '这张牌换不了', body: problem ?? '' });
    if (target.kind === 'vip' && (x.memberGrade?.lockerLevel ?? 0) < (target.vipLevel ?? 0)) {
      toast({ tone: 'info', title: `${c} 是 VIP 柜，这位客人的档级不够`, body: '要值班经理授权，在换牌框里办' });
      return setSwapDlg(true);
    }
    const reason = await askFor({
      title: '换手牌',
      prompt: `${x.tag.code} → ${c}，为什么换？`,
      options: swapReasons.map((r) => ({ label: r, value: r })),
      placeholder: '也可以直接敲原因',
      tooShort: '换牌原因至少写 2 个字',
    });
    if (!reason) return;
    const fee = board.data?.rules.lostTagFeeCents ?? 0;
    const old = await askFor({
      title: '换手牌',
      prompt: `原来那张 ${x.tag.code} 怎么处理？`,
      options: [
        { label: '不锁', sub: '原牌还在、还能发', value: 'keep' },
        { label: '锁起来', sub: '丢了或坏了，不能再发', value: 'lock' },
        ...(fee > 0 ? [{ label: `锁起来，并收丢牌赔偿 ${formatYuan(fee)}`, sub: '赔偿挂到客人账单上', value: 'fee' }] : []),
      ],
    });
    if (!old) return;
    const lockOld = old !== 'keep';
    const charge = old === 'fee';
    const done = await swapOp.submit((key) => ({
      url: `/api/frontdesk/visits/${x.id}/swap`,
      body: { clientKey: key, toTagCode: c, reason, lockOld, lostFee: charge ? fee : null, lost: lockOld && reason === '手牌丢失', vipGrantId: null },
      tagCodes: [x.tag.code, c],
      summary: `换牌 ${x.tag.code} → ${c}（${reason}${charge ? `，丢牌赔偿 ${formatYuan(fee)}` : ''}）`,
      amount: charge ? fee : null,
    }));
    if (done) {
      refreshTeam([x.id]);
      toast({ tone: 'success', title: `已换牌：${x.tag.code} → ${c}`, body: lockOld ? `原牌 ${x.tag.code} 已锁${charge ? `，丢牌赔偿 ${formatYuan(fee)} 挂到账单上` : ''}` : undefined });
    }
  };
  // 会员（F1）与代付（F7）挪到 cashierDeskMember.tsx（收银台改版 ⑦：挂会员只认刷卡、扫码，代付存到服务端）
  /** 收、退押金（外出也收预付）之前：没权限、没开班先说（同旧版押金框；服务端照样核对）。what 是这次要办的 */
  const depositStop = (what?: string) => {
    const b = depositBlock(can('frontdesk.operate'), shiftReady, what);
    if (b) toast({ tone: 'error', ...b });
    return !!b;
  };
  /** 押金（接口同柚子账单里的手牌押金）：金额 → 原因 → 收款方式 → 单号（选填）；结账时自动抵，没用完的照原方式退 */
  const cmdDeposit = async (x: VisitDetail) => {
    if (depositStop()) return;
    const def = board.data?.rules.tagDepositDefaultCents;
    const a = await askFor({
      title: '押金',
      prompt: `手牌 ${x.tag.code} 收多少押金？${def ? `直接回车 = ${formatYuan(def)}` : ''}`,
      placeholder: '例如 100',
      fallback: def ? centsToInput(def) : undefined,
    });
    if (!a) return;
    const amount = parseYuan(a);
    if (amount === null || amount <= 0) return toast({ tone: 'error', title: '金额没看懂', body: '只输数字，例如 100' });
    if (amount > TAG_DEPOSIT_SAFE_MAX_CENTS) return toast({ tone: 'error', title: '金额过大，请核对' });
    const max = board.data?.rules.tagDepositMaxCents ?? null;
    if (max !== null && amount > max) return toast({ tone: 'error', title: `一笔押金 / 预付最多 ${formatYuan(max)}（后台「收银台」设的上限）` });
    const reason = await askFor({
      title: '押金',
      prompt: `收 ${formatYuan(amount)}，为什么收？`,
      options: TAG_DEPOSIT_REASONS.map((r) => ({ label: r, value: r })),
      placeholder: '也可以直接敲原因',
      tooShort: '收押金的原因至少写 2 个字',
    });
    if (!reason) return;
    const walletOk = !!x.member && x.member.status === 'active' && can('consume.create');
    const method = (await askFor({
      title: '押金',
      prompt: `收 ${formatYuan(amount)}，怎么收？`,
      options: TAG_DEPOSIT_METHODS.filter((k) => k !== 'wallet' || walletOk).map((k) => ({ label: TAG_DEPOSIT_METHOD_LABELS[k], value: k })),
    })) as TagDepositMethod | null;
    if (!method || !TAG_DEPOSIT_METHODS.includes(method)) return;
    // 单号 / 收款备注（同旧版押金框的「收款备注」，选填，例如微信单号后几位）：直接回车跳过
    const rawRef = await askFor({ title: '押金', prompt: '单号 / 收款备注（选填，例如微信单号后几位），直接回车跳过', placeholder: '选填', fallback: '' });
    if (rawRef === null) return;
    const ref = rawRef.trim().slice(0, 64);
    let expectedSplit: { principal: number; bonus: number } | undefined;
    let auth: WalletAuth | undefined;
    if (method === 'wallet' && x.member) {
      const sp = splitWallet(amount, fundsOf(x.member), session.rules.deductionRule);
      if (!sp.ok) return toast({ tone: 'error', title: '储值余额不够收这笔押金', body: '换一种方式收' });
      expectedSplit = { principal: sp.principal, bonus: sp.bonus };
      // CX61：储值押金也要输消费密码；亮会员码结账 LM3：开着的先请客人亮码、刷卡
      const p = await askPin(x.member.id);
      if (p === null) return;
      auth = p;
    }
    const done = await depositOp.submit((key) => ({
      url: `/api/frontdesk/visits/${x.id}/deposits`,
      body: { clientKey: key, amount, method, reason, ref, ...(expectedSplit ? { expectedSplit } : {}) },
      transient: pinInto(auth),
      tagCodes: [x.tag.code],
      summary: `收押金 ${formatYuan(amount)}（${TAG_DEPOSIT_METHOD_LABELS[method]}${ref ? ` · ${ref}` : ''}）`,
      amount,
    }));
    if (done) {
      refreshTeam([x.id]);
      toast({ tone: 'success', title: `押金 ${formatYuan(amount)} 收下了（${TAG_DEPOSIT_METHOD_LABELS[method]}）`, body: '结账时自动抵，没用完的照原方式退' });
    }
  };
  /** 退预付 / 退押金：这张手牌上押着的，选一笔照原方式退 */
  const cmdRefundDeposit = async (x: VisitDetail) => {
    const held = (x.deposits ?? []).filter((d) => d.status === 'held');
    const refunded = (x.deposits ?? []).length - held.length;
    if (!held.length) return toast({ tone: 'info', title: `手牌 ${x.tag.code} 上没有押着的预付 / 押金`, body: refunded ? `退过的 ${refunded} 笔在明细下面列着（已退）` : undefined });
    if (depositStop()) return;
    const r = await askFor({
      title: '退预付 / 退押金',
      prompt: '退哪一笔？照原方式退',
      options: held.map((d) => ({ label: `${formatYuan(d.amount)} · ${TAG_DEPOSIT_METHOD_LABELS[d.method]}`, sub: d.depositNo, value: String(d.id) })),
    });
    const d = held.find((y) => String(y.id) === r);
    if (d) await refundDeposit(x, d);
  };
  const refundDeposit = async (x: VisitDetail, d: TagDeposit) => {
    if (depositStop()) return;
    // DL3（店主 2026-12-16）：手工登记的微信、支付宝、银行卡收的，先在 POS 机或商户后台原路退回，再登记退款参考号
    const label = TAG_DEPOSIT_METHOD_LABELS[d.method];
    const refundRef = refundsByOrigin(d) ? await askRefundRef(askFor, toast, `${d.depositNo}（${label}）退 ${formatYuan(d.amount)}`, { depositNo: d.depositNo, amount: d.amount }) : '';
    if (refundRef === null) return;
    const done = await refundOp.submit((key) => ({
      url: `/api/frontdesk/deposits/${d.id}/refund`,
      body: { clientKey: key, ...(refundRef ? { refundRef } : {}) },
      tagCodes: [x.tag.code],
      summary: `退${d.kind && d.kind !== 'deposit' ? '预付' : '押金'} ${d.depositNo} ${formatYuan(d.amount)}（${label}${refundRef ? ` · 原路退回，参考号 ${refundRef}` : ''}）`,
      amount: d.amount,
    }));
    if (done) {
      refreshTeam([x.id]);
      const how = d.method === 'wallet' ? '已退回会员储值' : refundRef ? `已原路退回（${label}，参考号 ${refundRef}）` : `已退（${label}）`;
      toast({ tone: 'success', title: `押金 ${formatYuan(d.amount)} ${how}` });
    }
  };
  /**
   * 备注：记到这位客人或同组（接口同发卡台客人卡上的备注）。
   * XD8（店主 2026-12-20）起「撤下备注」并进这一条：这张牌上有这个账号能撤的备注时先问写还是撤，回车是写一条
   */
  const cmdNote = async (x: VisitDetail) => {
    const removable = can('frontdesk.operate') || can('frontdesk.checkout') ? removableRemarks(x.remarks, session.staff.id, can('frontdesk.correct')).length : 0;
    const what = removable
      ? await askFor({
          title: '备注',
          prompt: `手牌 ${x.tag.code} 上有 ${removable} 条你能撤的备注：写一条新的，还是撤下一条？`,
          options: [
            { label: '写一条', sub: '记给这位客人或同组', value: 'write' },
            { label: '撤下一条', sub: '记错了撤掉；撤下的照旧留着（划掉显示）', value: 'remove' },
          ],
        })
      : 'write';
    if (what === 'remove') return cmdUnnote(x);
    if (what !== 'write') return;
    const scope = x.group
      ? await askFor({
          title: '备注',
          prompt: '记给谁？',
          options: [
            { label: '这一位客人', sub: `手牌 ${x.tag.code}`, value: 'single' },
            { label: '同组的都记上', sub: `同行 ${x.group.groupNo}`, value: 'group' },
          ],
        })
      : 'single';
    if (!scope) return;
    // 标签（数据字典「前台备注的标签」，可不带；同旧版备注板）
    const tag = remarkTags.length
      ? await askFor({ title: '备注', prompt: '带什么标签？直接回车 = 不带', options: [{ label: '不带标签', value: '' }, ...remarkTags.map((t) => ({ label: t, value: t }))], fallback: '' })
      : '';
    if (tag === null) return;
    if (tag && !remarkTags.includes(tag)) return toast({ tone: 'error', title: `没有「${tag}」这个备注标签`, body: '按数字选上面列的；不带标签直接回车' });
    const note = await askFor({ title: tag || '备注', prompt: '写一句备注，回车记下', placeholder: '例如 客人对花生过敏' });
    if (!note?.trim()) return;
    if (await postRemark(x, scope === 'group' ? 'group' : 'single', tag, note, '备注没记上')) toast({ tone: 'success', title: tag ? `${tag}记下了` : '备注记下了' });
  };
  /** 撤下备注（接口同旧版备注板的「撤下」）：自己写的，或有「前台更正」的能撤；撤下的照旧留着，记下谁、几点、原因 */
  const cmdUnnote = async (x: VisitDetail) => {
    const live = x.remarks.filter((r) => !r.removed);
    if (!live.length) return toast({ tone: 'info', title: `手牌 ${x.tag.code} 上没有备注` });
    if (!(can('frontdesk.operate') || can('frontdesk.checkout'))) return toast({ tone: 'error', title: '这个账号不能撤下备注' });
    const mine = removableRemarks(live, session.staff.id, can('frontdesk.correct'));
    if (!mine.length) return toast({ tone: 'error', title: '这几条备注都不是你写的', body: '撤下别人写的要有「前台更正」权限（值班经理及以上）' });
    const picked = await askFor({
      title: '撤下备注',
      prompt: '撤下哪一条？撤下的照旧留着（划掉显示）',
      options: mine.map((r) => ({
        label: `${r.tag ? `${r.tag} · ` : ''}${r.note.slice(0, 24)}`,
        sub: `${r.createdByName} ${formatTime(r.createdAt)}${r.scope === 'group' ? ' · 同组' : ''}`,
        value: String(r.id),
      })),
    });
    const r = mine.find((y) => String(y.id) === picked);
    if (!r) return;
    const reason = await askFor({
      title: '撤下备注',
      prompt: `撤下「${r.note.slice(0, 20)}」，原因是？`,
      options: remarkRemoveReasons.map((y) => ({ label: y, value: y })),
      placeholder: '也可以直接敲原因',
      tooShort: '撤下的原因至少写 2 个字',
    });
    if (!reason?.trim()) return;
    try {
      await api.post<VisitDetail>(`/api/frontdesk/remarks/${r.id}/remove`, { visitId: x.id, reason: reason.trim() });
      refreshTeam([x.id]);
      toast({ tone: 'success', title: '已撤下这条备注' });
    } catch (e) {
      fail(e, '撤下没有成功');
    }
  };
  /** 改票种：涨价或平价直接改；改便宜的要经理授权，走柚子现有的授权框（8.3.50 起开关关着，改便宜的也直接改） */
  const cmdTicket = async (x: VisitDetail) => {
    if (!can('frontdesk.operate')) return toast({ tone: 'error', title: '这个账号不能改票种' });
    const types = (ticketTypes.data ?? []).filter((t) => t.active);
    if (!types.length) return toast({ tone: 'error', title: '票种没有取回来', body: '稍后再试' });
    const picked = await askFor({
      title: '改票种',
      prompt: `手牌 ${x.tag.code} 现在是「${x.ticket?.name ?? '还没选'}」，改成哪一种？`,
      options: types.map((t) => ({ label: t.name, sub: ticketPriceText(t), value: String(t.id) })),
    });
    const type = types.find((t) => String(t.id) === picked);
    if (!type) return;
    if (type.id === x.ticket?.typeId) return toast({ tone: 'info', title: '已经是这个票种了' });
    if (ticketChangeNeedsGrant(type, x.ticket ? { price12h: x.ticket.price12h, price24h: x.ticket.price24h, hours: x.ticket.hours ?? null } : null)) {
      toast({ tone: 'info', title: '改成更便宜的票种要经理授权' });
      return setTicketDlg(true);
    }
    try {
      const r = await api.post<VisitTicketChanged>(`/api/frontdesk/visits/${x.id}/ticket`, { ticketTypeId: type.id, grantId: null });
      refreshTeam([x.id]);
      toast({ tone: 'success', title: `${x.tag.code} 票种改为 ${type.name}`, ...(r.paidMeals ? { body: paidMealsText(r.paidMeals) } : {}) });
    } catch (e) {
      fail(e, '票种没改成');
    }
  };
  /**
   * 转项（接口同柚子的「明细转到别的手牌」）：转选中的这一行（它的加料跟着一起转），或打开柚子原来的转项框一次勾几项。
   * 房费、加料、钟房派的钟不能单独转；不是自己挂的或超过规定分钟的，要有「前台更正」的值班经理转（同旧版，以服务端为准）
   */
  const cmdMove = async (x: VisitDetail) => {
    const line = curLine;
    const active = x.lines.filter((l) => l.status === 'active');
    if (active.filter((l) => !moveBlock(l)).length > 1) {
      const how = line
        ? await askFor({
            title: '转项',
            prompt: '转几项？',
            options: [
              { label: '只转选中的这一项', sub: line.name, value: 'one' },
              { label: '一次转几项', sub: '打开转项框，勾要转的几项', value: 'many' },
            ],
          })
        : 'many';
      if (!how) return;
      if (how === 'many') return setMoveDlg(true);
    }
    if (!line) return toast({ tone: 'info', title: '先用 ↑ ↓ 选中要转的那一项' });
    const block = moveBlock(line);
    if (block) return toast({ tone: 'error', title: `「${line.name}」不能转`, body: block });
    const selfMinutes = board.data?.rules.selfVoidMinutes ?? DEFAULT_FRONTDESK_RULES.selfVoidMinutes;
    if (!lineFixable(line, { staffId: session.staff.id, now, selfMinutes, canCorrect: can('frontdesk.correct') }))
      return toast({ tone: 'error', title: `「${line.name}」你转不了`, body: `超过 ${selfMinutes} 分钟或不是你挂的，请店主或值班经理处理` });
    const set = moveSetOf(line, active);
    const targets = mates.filter((m) => m.visitId !== x.id && !m.merged);
    const to = await askFor({
      title: '转项',
      prompt: `「${line.name}」${set.length > 1 ? `和它的 ${set.length - 1} 项加料` : ''}转到哪张手牌？${targets.length ? '按数字选同组的，或' : ''}直接敲牌号、滴卡`,
      options: targets.map((m) => ({ label: m.tagCode, sub: m.label, value: m.tagCode })),
      placeholder: '敲牌号（或滴卡）',
      swipe: 'tag',
    });
    if (!to) return;
    const target = uniqueTagMatch(inStore, normalizeTagCode(to));
    if (!target?.visit) return toast({ tone: 'error', title: `在店的手牌里没有「${to}」` });
    if (target.visit.id === x.id) return toast({ tone: 'info', title: '就是这张手牌，不用转' });
    const reason = await askFor({
      title: '转项',
      prompt: `转到 ${target.code}，原因是？`,
      options: moveReasons.map((r) => ({ label: r, value: r })),
      placeholder: '也可以直接敲原因',
      tooShort: '转单原因至少写 2 个字',
    });
    if (!reason) return;
    const code = target.code;
    const done = await moveOp.submit((key) => ({
      url: '/api/frontdesk/lines/move',
      body: { clientKey: key, lineIds: set.map((l) => l.id), toTagCode: code, reason },
      tagCodes: [x.tag.code, code],
      summary: `转 ${set.length} 项到手牌 ${code}（${reason}）`,
      amount: set.reduce((a, l) => a + l.amount, 0),
    }));
    if (done) {
      refreshTeam([x.id, target.visit.id]);
      toast({ tone: 'success', title: `「${line.name}」${set.length > 1 ? `等 ${set.length} 项` : ''}已转到 ${code}` });
    }
  };
  /** 并单（demo 没有，需求方 2026-11-30 定了留下）：把同行组以外的在店手牌拉进这次结账 */
  const cmdMerge = async () => {
    const code = await askFor({ title: '加入本单', prompt: '哪张手牌也加入这次一起结？敲牌号回车，或滴卡', placeholder: '敲牌号（或滴卡）', swipe: 'tag' });
    if (!code) return;
    const t = uniqueTagMatch(inStore, normalizeTagCode(code));
    if (!t?.visit) return toast({ tone: 'error', title: `在店的手牌里没有「${code}」` });
    if (mates.some((m) => m.visitId === t.visit!.id)) return toast({ tone: 'info', title: `${t.code} 已经在这次结账里了` });
    const tags = extra.key === teamKey ? extra.tags : [];
    setExtra({
      key: teamKey,
      tags: [
        ...tags,
        { visitId: t.visit.id, tagCode: t.code, label: t.visit.memberName ?? (t.visit.guestLabel || '散客'), amountCents: t.visit.amountCents, lineCount: t.visit.lineCount, merged: true },
      ],
    });
    toast({ tone: 'success', title: `${t.code} 并进这次结账了` });
  };
  // 整单打折、减免的基数（8.3.34，2026-12-27）：扣掉登记着的团购券与已命中的可同享券/会员折扣原价（不折上折）
  const topMd = p?.memberDiscounts?.[0] ?? null;
  const perkCoveredBaseCents = perkCoupon && perkCoupon.stackable ? (perkCoupon.coveredBaseCents ?? 0) : !perkCoupon && !countCard && topMd?.stackable ? topMd.base : 0;
  const baseOf = (d: number) => Math.max(0, (p?.discountBase ?? d) - perkCoveredBaseCents);
  const baseNote = (d: number) => (baseOf(d) < d ? `，扣除不可叠加/已同享项目后能打折、减免的 ${formatYuan(baseOf(d))}` : '');
  /** 打折（F3）：当前项打折就地做；整单打折按几折算成一笔整单减免（柚子没有「整单几折」，规矩同减免：收款时授权） */
  const cmdDiscount = async () => {
    const line = canEdit && !paying ? curLine : null;
    const which = line
      ? await askFor({
          title: '打折',
          prompt: '给谁打折？',
          options: [
            { label: '当前这一项', sub: line.name, value: 'line' },
            { label: '整单', sub: due !== null ? `应收 ${formatYuan(due)}` : '', value: 'all' },
          ],
        })
      : 'all';
    if (!which) return;
    if (which === 'line') return lineCmd('rate');
    if (due === null || dueShown === null) return toast({ tone: 'info', title: '应收还没算出来，稍等' });
    if (activeReduce) return toast({ tone: 'info', title: '已经有整单减免了', body: '先撤销那一笔，再打折' }); // 先说清再问（原来问完几折、原因才说）
    if (waiveBusy('打折')) return;
    if (countCard) return toast({ tone: 'error', title: '整单打折不能和次卡一起用', body: '先撤销次卡' });
    if (perkCoupon && !perkCoupon.stackable) {
      return toast({ tone: 'error', title: '当前选中的券未开启「可与其他优惠同享」', body: '先撤销那张券，再整单打折' });
    }
    const base = baseOf(due);
    if (base <= 0) return toast({ tone: 'error', title: '本单没有可人工打折的余额' });
    const a = await askFor({ title: '整单打折', prompt: `打几折？现在应收 ${formatYuan(due)}${baseNote(due)}`, placeholder: '85 = 八五折，9 = 九折' });
    if (!a) return;
    const n = Number(a);
    const rate = Number.isFinite(n) && n > 0 ? (n >= 10 ? n : n * 10) : NaN;
    if (!(rate > 0 && rate < 100)) return toast({ tone: 'error', title: '折扣没看懂', body: '输 85 是八五折，输 9 是九折' });
    const rateBp = Math.round(rate * 100);
    const amount = discountAmountOf(base, rateBp);
    if (amount <= 0) return toast({ tone: 'error', title: '这个折扣省不了钱' });
    const reason = await askFor({
      title: '整单打折',
      prompt: `整单 ${rate / 10} 折，省 ${formatYuan(amount)}，原因是？`,
      options: ['老客', '服务补偿', '客诉补偿', '活动'].map((r) => ({ label: r, value: r })),
      placeholder: '也可以直接敲原因',
      tooShort: '打折原因至少写 2 个字',
    });
    if (!reason) return;
    const nowSplit: DueSplit = { base: due, ...dueNow, due: dueShown };
    const after = reducePreviewOf(p, due, amount, countCard, { perkCoupon, autoDiscount: topMd });
    const tagCodes = (p?.visits ?? []).map((x) => x.tagCode);
    setReduce({
      amount,
      reason: `整单 ${rate / 10} 折 · ${reason}`,
      rateBp,
      ...(after
        ? {
            lines: reduceAuthLines({
              tagCodes,
              reason: `整单 ${rate / 10} 折 · ${reason}`,
              amount,
              now: nowSplit,
              after,
              policy: board.data?.rules.discountPolicy,
              pool: p?.manualDiscountPool,
              perkCoveredBaseCents,
            }),
          }
        : {}),
    });
  };
  /** 抹零：抹掉十元以下的零头（¥593.35 → ¥590，同 docs/FRONTLINE_CASHIER_API.md 第 6 项）（柚子的规矩：店员不能自行抹零，抹零也算优惠，收款时授权） */
  const cmdRound = () => {
    if (dueShown === null) return toast({ tone: 'info', title: '应收还没算出来，稍等' });
    // 门店需求 1205-18：后台开了自动抹零的，应收已经自动抹掉了零头（结账时记成优惠、不用授权）；这里再抹到十元算整单减免、要授权
    const auto = p?.roundOff && p.roundOff.mode !== 'none' ? ROUND_OFF_LABELS[p.roundOff.mode] : null;
    const autoBody = '后台「前台规则」开了自动抹零，应收已经抹掉了零头，结账时自动记成优惠，不用授权';
    if (activeReduce) return toast({ tone: 'info', title: '已经有整单减免了', body: '先撤销那一笔，再抹零' });
    if (waiveBusy('抹零')) return;
    if (countCard) return toast({ tone: 'error', title: '抹零不能和次卡一起用', body: auto ? autoBody : '柚子里抹零算优惠，和次卡只能用一样' });
    if (perkCoupon && !perkCoupon.stackable) {
      return toast({ tone: 'error', title: '当前选中的券未开启「可与其他优惠同享」', body: auto ? autoBody : '先撤销那张券，再抹零' });
    }
    const amount = dueShown % 1000;
    if (amount <= 0) return toast(auto ? { tone: 'info', title: `已自动抹零（${auto}），没有零头可以再抹`, body: autoBody } : { tone: 'info', title: '没有零头可以抹' });
    const nowSplit: DueSplit | null = due !== null ? { base: due, ...dueNow, due: dueShown } : null;
    const after = due !== null ? reducePreviewOf(p, due, amount, countCard, { perkCoupon, autoDiscount: topMd }) : null;
    const tagCodes = (p?.visits ?? []).map((x) => x.tagCode);
    setReduce({
      amount,
      reason: '抹零',
      rateBp: null,
      ...(nowSplit && after
        ? {
            lines: reduceAuthLines({
              tagCodes,
              reason: '抹零',
              amount,
              now: nowSplit,
              after,
              policy: board.data?.rules.discountPolicy,
              pool: p?.manualDiscountPool,
              perkCoveredBaseCents,
            }),
          }
        : {}),
    });
    if (auto) toast({ tone: 'info', title: `已自动抹零（${auto}），这次再抹到十元`, body: '再抹的这一笔算整单减免，收款时要请有授权权限的部门负责人、总经办成员或总裁授权' });
  };
  /** 移除手牌：把当前这张移出同行组，它的消费单独留在这张牌上 */
  const cmdRemove = async (x: VisitDetail) => {
    if (!x.group) return toast({ tone: 'info', title: `手牌 ${x.tag.code} 没有同行`, body: '只有同行里的手牌才能移出' });
    const r = await askFor({
      title: '移出同行',
      prompt: `把 ${x.tag.code} 移出同行 ${x.group.groupNo}？`,
      options: [{ label: '移出', sub: '它的消费单独留在这张手牌上，以后单独结', value: 'leave' }],
    });
    if (r !== 'leave') return;
    try {
      await api.post<VisitDetail>(`/api/frontdesk/visits/${x.id}/group`, { action: 'leave' });
      refreshTeam([x.id]);
      toast({ tone: 'success', title: `${x.tag.code} 已移出同行` });
    } catch (e) {
      fail(e, '没移出去');
    }
  };
  /** 结清后：有牌没收回来的，登记「未交回」（这张牌锁住、进发卡台「手牌待处理」） */
  const cmdUnreturned = async (detail: CheckoutDetail) => {
    const codes = detail.bills.map((b) => b.tagCode).filter((c): c is string => !!c);
    if (!codes.length) return;
    const code =
      codes.length === 1 ? codes[0]! : await askFor({ title: '手牌没收回', prompt: '哪一张没收回来？按数字选，或滴那张牌', options: codes.map((c) => ({ label: c, value: c })), swipe: 'option' });
    const tag = tags.find((t) => t.code === code);
    if (!code || !tag) return;
    try {
      await api.post(`/api/frontdesk/tags/${tag.id}/lock`, { reason: `结账单 ${detail.checkoutNo} 结完没有交回手牌`, kind: 'unreturned' });
      refresh([]);
      toast({ tone: 'success', title: `手牌 ${code} 已登记未交回`, body: '这张牌先锁住，收回来以后在发卡台「手牌待处理」里找回' });
    } catch (e) {
      fail(e, '没登记上');
    }
  };
  /** 整单减免：先记在这一单上，收款时变成一笔「优惠 / 免单」，照柚子的规矩要当场授权 */
  const cmdReduce = async () => {
    if (due === null || dueShown === null) return toast({ tone: 'info', title: '应收还没算出来，稍等' });
    if (activeReduce) return toast({ tone: 'info', title: '已经有整单减免了', body: '先撤销那一笔，再减免' });
    if (waiveBusy('减免')) return;
    // 前台体验 07 + 2026-12-27 WCP 四层级统一池：提示照屏上应收与本单累计优惠写，授权框写明统一总额池与 WCP 可授权层级
    const now: DueSplit = { base: due, ...dueNow, due: dueShown };
    const preview = (amount: number) => reducePreviewOf(p, due, amount, countCard, { perkCoupon, autoDiscount: topMd });
    const a = await askFor({
      title: '整单减免',
      prompt: `减多少钱？${dueSplitText(now, '现在应收')}${baseNote(due)}；整单免掉敲「免单」`,
      placeholder: '例如 50，或「免单」',
      live: (t) =>
        isWaiveWord(t)
          ? WAIVE_LIVE
          : reduceLiveText(t, {
              now,
              reducible: baseOf(due),
              preview,
              parse: parseYuan,
              pool: p?.manualDiscountPool,
              perkCoveredBaseCents,
              policy: board.data?.rules.discountPolicy,
            }),
    });
    if (!a) return;
    // SY5：整单免掉（敲「免单」，或敲的不比能减的少、再确认一次）收款时带成一笔优惠 / 免单、当场授权（原来要到收款时从更多方式加）
    if (isWaiveWord(a)) return void cmdWaive(null, due);
    const amount = parseYuan(a);
    if (amount === null || amount <= 0) return toast({ tone: 'error', title: '金额没看懂', body: '只输数字，例如 50；整单免掉敲「免单」' });
    if (amount >= baseOf(due)) return void cmdWaive(amount, due);
    const after = preview(amount);
    const reason = await askFor({
      title: '整单减免',
      prompt: `减 ${formatYuan(amount)}${after ? `，应收 ${formatYuan(dueShown)} → ${formatYuan(after.due)}` : ''}，原因是？`,
      options: ['服务补偿', '老客', '客诉补偿', '活动'].map((r) => ({ label: r, value: r })),
      placeholder: '也可以直接敲原因',
      tooShort: '减免原因至少写 2 个字',
    });
    if (!reason) return;
    if (perkCoupon && !perkCoupon.stackable) perks.setPerk(null);
    const tagCodes = (p?.visits ?? []).map((x) => x.tagCode);
    setReduce({
      amount,
      reason,
      rateBp: null,
      ...(after
        ? {
            lines: reduceAuthLines({
              tagCodes,
              reason,
              amount,
              now,
              after,
              policy: board.data?.rules.discountPolicy,
              pool: p?.manualDiscountPool,
              perkCoveredBaseCents,
            }),
          }
        : {}),
    });
  };
  /**
   * 整单免掉（SY5）：只记在页面上，收款时带成一笔「优惠 / 免单」（团购券抵掉的以外全免），在结账区按回车请有授权权限的负责人当场授权。
   * 服务端的整单调整不收免单（ADJUSTMENT_TOO_MUCH），授权只有 5 分钟，所以不在这里先授权。typed：敲的金额（敲「免单」的为 null，不再确认）
   */
  const cmdWaive = async (typed: number | null, d: number) => {
    if (countCard) return toast({ tone: 'error', title: '整单免掉不能和次卡一起用', body: '先撤销次卡，再整单免掉' });
    if (activeReduce) return toast({ tone: 'info', title: '已经有整单减免了', body: '先撤销那一笔，再整单免掉' });
    if (typed !== null && !(await confirmWaive(askFor, typed, baseOf(d)))) return;
    const reason = await askWhy(askFor, toast, {
      title: '整单免掉',
      prompt: `${(p?.discountBase ?? d) < d ? '团购券抵掉的以外全免' : `应收 ${formatYuan(d)} 全免`}，原因是？收款时请有授权权限的负责人当场授权`,
      placeholder: '也可以直接敲原因',
      picks: ['服务补偿', '客诉补偿', '老客', '活动'],
    });
    if (!reason) return;
    if (perkCoupon) perks.setPerk(null);
    perks.setWaive({ key: teamKey, reason: reason.slice(0, WAIVE_REASON_MAX) });
    toast({ tone: 'success', title: '整单免掉记下了，还没授权', body: '按 F12 收款时带成一笔「优惠 / 免单」，回车请有授权权限的负责人当场授权；不免了在账单上撤销' });
  };

  return {
    cmdAway,
    cmdPrepay,
    cmdBenefit,
    cmdTagNote,
    cmdSwap,
    cmdDeposit,
    cmdRefundDeposit,
    refundDeposit,
    cmdNote,
    cmdTicket,
    cmdMove,
    cmdMerge,
    cmdDiscount,
    cmdRound,
    cmdRemove,
    cmdUnreturned,
    cmdReduce,
  };
}

/**
 * 离开收款（Esc、换手牌、勾选同组、去补单）会清掉这次的收款明细。CX53：已扫码到账的一笔不能就这么丢下，
 * 要么结完账，要么在收款明细里点「退回这笔」原路退给客人，才能离开。返回能不能离开。
 */
export function deskLeavePay({
  paying,
  pay,
  toast,
  setPaying,
  keep,
}: {
  paying: boolean;
  pay: ReturnType<typeof usePayRows>;
  toast: ReturnType<typeof useToast>;
  setPaying: (x: boolean) => void;
  /** 前台体验 01：离开收款时亲手登记的几笔留着（cashierDeskHeld.tsx），回来按 F12 带回 */
  keep?: (rows: readonly PayRow[]) => void;
}) {
  return () => {
    if (paying && pay.rows.some((r) => !!r.payTx)) {
      toast({ tone: 'error', title: '已扫码收了客人的钱，不能丢下这一单', body: '结完账；或点「改这几笔」，在扫码那一笔上用鼠标点「退回这笔」原路退给客人' });
      return false;
    }
    if (paying) keep?.(pay.rows);
    setPaying(false);
    return true;
  };
}

/**
 * 扫码支付（接柚子现成的扫码收款接口）：正在扣、等客人输密码、结果不确定各一种状态；到账以后记成一笔锁定的收款。
 * 通道开没开（scanOn）、等扫码那一步（payStep）还在 CashierDeskPage 里。
 */
export function useCashierDeskScan({
  qc,
  toast,
  pay,
  payRemain,
  autoSubmit,
  setPayStep,
  setPayText,
  visitIds,
}: {
  qc: QueryClient;
  toast: ReturnType<typeof useToast>;
  pay: ReturnType<typeof usePayRows>;
  payRemain: number;
  autoSubmit: RefObject<boolean>;
  setPayStep: (x: PayStep | null) => void;
  setPayText: (x: string) => void;
  /** CX54：这次结的手牌（来访）；扫码时记下，没入账的钱只回这几张 */
  visitIds: readonly number[];
}) {
  const [scan, setScan] = useState<{ busy: boolean; error: string | null; tx: PayTxView | null; uncertain: PendingScan | null; pollUntil: number }>({
    busy: false,
    error: null,
    tx: null,
    uncertain: null,
    pollUntil: 0,
  });
  /** 扫码到账：把这一笔记成一条锁定的收款（金额、方式、支付方单号都按到账的来），正好收齐就直接结清 */
  const scanPaid = (tx: PayTxView) => {
    savePending(null);
    void qc.invalidateQueries({ queryKey: payKeys.open });
    setScan({ busy: false, error: null, tx: null, uncertain: null, pollUntil: 0 });
    pay.addPreset(tx.provider, tx.amountCents, { payTx: tx, ref: tx.providerTradeNo ?? '' });
    autoSubmit.current = tx.amountCents >= payRemain;
    setPayStep(null);
    setPayText('');
    toast({ tone: 'success', title: `${CHECKOUT_METHOD_LABELS[tx.provider]}到账 ${formatYuan(tx.amountCents)}` });
  };
  const scanSettle = (tx: PayTxView) => {
    if (tx.status === 'paid') return scanPaid(tx);
    if (tx.status === 'paying') return setScan({ busy: false, error: null, tx, uncertain: null, pollUntil: Date.now() + 60_000 });
    savePending(null);
    setScan({ busy: false, error: `没收到钱：${tx.failReason ?? '支付方没有扣款'}。请客人换一种方式，或重新扫码`, tx: null, uncertain: null, pollUntil: 0 });
  };
  /** 扫到付款码：先把操作编号存在本机再发（存不了就不发），和柚子扫码收款弹窗同一套做法，刷新以后还能查回 */
  const scanCharge = async (code: string, amountCents: number) => {
    if (scan.busy || scan.tx || scan.uncertain) return;
    if (!AUTH_CODE_PATTERN.test(code)) return setScan((x) => ({ ...x, error: '付款码不对（16–24 位数字），请重新扫' }));
    const provider: PayProvider | null = /^1[0-5]/.test(code) ? 'wechat' : /^(2[5-9]|30)/.test(code) ? 'alipay' : null;
    if (!provider) return setScan((x) => ({ ...x, error: '没认出是微信还是支付宝的付款码（微信 10–15 开头，支付宝 25–30 开头），请重新扫' }));
    const pending: PendingScan = { key: uuid(), provider, purpose: 'checkout', amountCents, at: new Date().toISOString() };
    if (!savePending(pending)) return setScan((x) => ({ ...x, error: '这台机器存不了操作编号（浏览器存储被关了），这笔不能扫码收；按 Esc 换别的方式' }));
    setPayText('');
    setScan({ busy: true, error: null, tx: null, uncertain: null, pollUntil: 0 });
    try {
      const scope = visitIds.length ? { visitIds: [...visitIds] } : {};
      scanSettle(
        await api.post<PayTxView>(
          '/api/pay/terminal',
          { clientKey: pending.key, provider, purpose: 'checkout', amountCents, authCode: code, attachedTxIds: attachedTxIdsOf(pay.rows), ...scope },
          { timeoutMs: 30_000 },
        ),
      );
    } catch (e) {
      if (e instanceof UncertainError) setScan({ busy: false, error: null, tx: null, uncertain: pending, pollUntil: 0 });
      else {
        savePending(null);
        void qc.invalidateQueries({ queryKey: payKeys.open }); // 被别处的收款拦下的，马上列出来（PayConflictNotice）
        setScan({ busy: false, error: errorMessage(e), tx: null, uncertain: null, pollUntil: 0 });
      }
    }
  };
  /** 结果不确定：按编号查回；查不到可以确认作废（作废以后它就算晚到也不生效） */
  const scanLookup = async () => {
    const u = scan.uncertain;
    if (!u || scan.busy) return;
    setScan((x) => ({ ...x, busy: true, error: null }));
    try {
      scanSettle(await api.get<PayTxView>(`/api/pay/terminal/by-key/${u.key}`));
    } catch (e) {
      setScan({ busy: false, error: `${errorMessage(e)}。不能断定没扣客人的钱：可以再查一次，或撤销这次扫码`, tx: null, uncertain: u, pollUntil: 0 });
    }
  };
  /**
   * CX57「撤销这次扫码」：结果不确定、客人还在输密码时，先撤销才能换收款方式。
   * 知道是哪一笔的（在等客人输密码）去支付方撤单；只知道操作编号的先确认作废（作废以后晚到也不生效），
   * 作废时发现服务器已经有这一笔的，照它的状态：还在支付中的再去撤单，已经到账的照到账记下。
   */
  const scanCancel = async () => {
    const id = scan.tx?.id ?? null;
    const u = scan.uncertain;
    if (scan.busy || (id === null && !u)) return;
    setScan((x) => ({ ...x, busy: true, error: null }));
    try {
      let tx: PayTxView | null;
      if (id !== null) tx = await api.post<PayTxView>(`/api/pay/terminal/${id}/cancel`, {});
      else {
        const r = await api.post<{ abandoned: boolean; tx: PayTxView | null }>(`/api/pay/terminal/by-key/${u!.key}/abandon`, {});
        tx = r.tx?.status === 'paying' ? await api.post<PayTxView>(`/api/pay/terminal/${r.tx.id}/cancel`, {}) : r.tx;
      }
      if (tx?.status === 'paid' || tx?.status === 'paying') return scanSettle(tx);
      savePending(null);
      setScan({ busy: false, error: '已撤销这次扫码：没收客人的钱，可以换别的方式或重新扫码', tx: null, uncertain: null, pollUntil: 0 });
    } catch (e) {
      setScan((x) => ({ ...x, busy: false, error: `${errorMessage(e)}。还没撤销成：可以再试一次，或先查结果` }));
    }
  };
  // 客人要输密码的：每 3 秒查一次，最多 60 秒
  useEffect(() => {
    const tx = scan.tx;
    if (!tx || tx.status !== 'paying' || Date.now() > scan.pollUntil) return;
    const t = window.setTimeout(async () => {
      try {
        scanSettle(await api.get<PayTxView>(`/api/pay/terminal/${tx.id}`));
      } catch {
        setScan((x) => ({ ...x, tx: x.tx ? { ...x.tx } : null }));
      }
    }, 3_000);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scan.tx, scan.pollUntil]);
  const scanWaiting = scan.busy || !!scan.tx || !!scan.uncertain;

  return { scan, setScan, scanWaiting, scanCharge, scanLookup, scanCancel };
}
export type CashierDeskScan = ReturnType<typeof useCashierDeskScan>;

/**
 * 收款方式能不能用、收款时的 ⌥ 键（需求方 2026-12-01「修」，上线走查计划的两条 P1）：
 * ① 扫码通道没开时「扫码支付」不能选：已经选着、正在「等待扫码」时通道变成没开的，退回默认（能用的第一种），
 *    正在等的那一笔还没发出去的作废这一步（已经发出去、结果不确定或等客人输密码的照旧先查回，不丢）；
 *    收款中实际用的从扫码支付换成了别的（默认选着的也算），之后第一次回车只提示、不收（payHold）；通道没开的店没自己选过方式、空着回车（整单按默认收齐）也先确认一次；
 * ② 收款时 ⌥1–⌥9 选第几种收款方式（只认底部那一排，收款明细展开着也一样：店主 2026-12-17，SY2）、⌥0 打开「更多方式」、⌥N 只提示，都不跳页
 *    （frontlineAltKeys.ts 排在全局快捷键前面拦）；不在收款时照全局的规矩，正问着一句时也不跳页（2026-12-31）。
 * 「再按一次回车」这几句（payHold）写在结账区按钮正上方（note），不弹到屏幕顶上（SY1）
 */
export function useCashierDeskPayKeys({
  paying,
  methods,
  payM,
  setPayM,
  payStep,
  setPayStep,
  setPayText,
  scanOn,
  scanWaiting,
  busy,
  locked,
  ask,
  askPick,
  toast,
  note,
  reviewing,
  onMore,
}: {
  paying: boolean;
  methods: PayMethods;
  payM: number | null;
  setPayM: (i: number | null) => void;
  payStep: PayStep | null;
  setPayStep: (x: PayStep | null) => void;
  setPayText: (x: string) => void;
  scanOn: boolean;
  scanWaiting: boolean;
  busy: boolean;
  locked: boolean;
  ask: Ask | null;
  askPick: RefObject<DeferredPick | null>;
  toast: ReturnType<typeof useToast>;
  /** 结账区按钮上方那一句（PayNote） */
  note: (n: PayNote) => void;
  /** 收齐了正在核对：⌥ 数字不换方式 */
  reviewing: boolean;
  /** ⌥0：更多方式（团购券、券抵扣、优惠、公司承担、其他） */
  onMore: () => void;
}) {
  const now = methods.list[methods.resolve(payM)]!;
  /**
   * 收款中通道变成没开、实际用的方式（不管是默认的还是自己选的）从扫码支付换成了别的：这之后第一次回车只提示、不收、不自动结账，
   * 免得「F12、回车、扫码」的习惯把整单记成现金结掉（审稿 2026-12-01）。收银员自己换一种（payM 不再是 null）就不用再确认
   */
  const [confirm, setConfirm] = useState(false);
  const prev = useRef({ id: now.id, scanOff: methods.scanOff });
  useEffect(() => {
    const was = prev.current;
    if (was.scanOff === methods.scanOff) return;
    const r = payChannelShift({ wasId: was.id, now, paying, scanOn, stepScan: payStep?.kind === 'scan', scanWaiting, scanOff: methods.scanOff });
    if (payM !== null && (!methods.list[payM] || methods.offOf(methods.list[payM]))) setPayM(null);
    if (r.dropStep) {
      setPayStep(null);
      setPayText('');
    }
    if (r.confirm !== undefined) setConfirm(r.confirm);
    if (r.toast) {
      if (paying) note(r.toast);
      else toast(r.toast);
    }
    // 只跟着通道状态走；was 是上一次画的时候实际用的那一种（下面那个 effect 每次画完记一下）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [methods.scanOff]);
  useEffect(() => {
    prev.current = { id: now.id, scanOff: methods.scanOff };
  });
  /**
   * 扫码通道没开的店：收银员没自己选过收款方式（默认的人民币现金），这一次收款第一次回车只提示、不收。
   * 原来「F12、回车」进的是等待扫码，现在默认是现金，一样的按法会一下把整单记成现金结掉（审稿 2026-12-01 nice 4，前端线定：先确认）
   */
  const offOk = useRef(false);
  useEffect(() => {
    if (!paying) {
      setConfirm(false);
      offOk.current = false;
    }
  }, [paying]);

  /** 收款时回车（不在等扫码 / 等 POS 那一步时）先过这一道：返回 true = 只提示了一句，这一笔不收 */
  const payHold = (text: string): boolean => {
    if (confirm && payM === null) {
      setConfirm(false);
      offOk.current = true;
      note({ tone: 'confirm', title: `确认用「${now.label}」收：再按一次回车`, body: '扫码通道刚变成没开，收款方式是自动换的；不是这种就 ⌥数字 或 ↑↓ 换一种' });
      return true;
    }
    if (payM === null && methods.loading) {
      note({ tone: 'info', title: '正在查扫码通道开没开，这一笔先没收', body: '稍等就好；急的话先 ⌥数字 或 ↑↓ 自己选一种再回车' });
      return true;
    }
    // 敲了金额的是收银员自己定的，不再问；只拦空着回车（= 整单按默认方式收齐）
    if (payM === null && methods.scanOff && !offOk.current && !text.trim()) {
      offOk.current = true;
      note({ tone: 'confirm', title: `确认用「${now.label}」收：再按一次回车`, body: `${methods.scanOff}。不是这种就 ⌥数字 或 ↑↓ 换一种` });
      return true;
    }
    if (now.id !== 'scan' && AUTH_CODE_PATTERN.test(text.trim().replace(/\s/g, ''))) {
      setPayText('');
      note({ tone: 'error', title: `这像是付款码，「${now.label}」没有收`, body: methods.scanOff ?? '要扫码收先选「扫码支付」再回车' });
      return true;
    }
    return false;
  };

  useFrontlineAltKeys((k) => {
    if (!paying) {
      // 没在收款、正问着一句（F8 怎么收、转到哪张……）：不跳页，手里的单留着（askAltKey）
      const stay = askAltKey(ask);
      if (stay) toast({ tone: 'info', ...stay });
      return stay !== null;
    }
    askPick.current?.cancel();
    const r = payAltKey(k, { methods, payStep, busy, locked, asking: ask?.title ?? null, reviewing });
    if ('pick' in r) setPayM(r.pick);
    else if ('more' in r) onMore();
    else note({ tone: 'info', title: r.text, body: r.body });
    return true;
  });
  return { payHold };
}

/** 打开着的手牌不能直接收款的原因（写清为什么、先去做什么）；能收为 null */
export function checkoutBlock(o: {
  p: CheckoutPreview | undefined;
  picked: number;
  needsTicket: boolean;
  backfillBlocked: boolean;
  canCheckout: boolean;
  /** 5e-4a（JG45）：有客房操作的权限（收银台一步「退房并结账」要它）；不带按没有算 */
  roomOk?: boolean;
  /** CX79：勾了主手牌、团里还没勾的在店团员（主手牌要最后结） */
  unticked?: readonly string[];
}): string | null {
  if (o.picked === 0) return '左边一张手牌都没勾，这次不买单';
  if (o.unticked?.length) return `团里还在店的 ${o.unticked.join('、')} 没勾：勾上由主手牌一起付，或先让他们走（只付自己的）；${swapMasterHint()}`;
  if (o.needsTicket)
    return `有手牌还没选票种（${(o.p?.visits ?? [])
      .filter((x) => x.needsTicket)
      .map((x) => x.tagCode)
      .join('、')}）：切到那张手牌，敲 /改票种 选上`;
  // 5e-4a（JG45）：门店打开「新房费计价」、没押金、有客房权限的结账时一起退房（要补的房费已算进应收）；别的照旧先退房
  if ((o.p?.rooms ?? []).some((r) => r.due == null || !o.roomOk)) return '还住着客房：先在明细上面的提醒里点「退房」，退完再结账';
  // 5e-4a：按价格表开的轰趴房（门店打开「新房费计价」、有客房权限）结账时一起结束，房费已算进应收；别的照旧先结束
  if ((o.p?.usages ?? []).some((u) => u.priced && (u.due == null || !o.roomOk))) return '有计费的房间还没结束使用：先在明细上面的提醒里点「结束使用并挂房费」';
  // 团队套餐（店主 2026-12-11 TD8、TD10）：主手牌不在这次里、套餐内的打过折或登了团购券，结账核对给了原因
  const deal = (o.p?.groupDeals ?? []).flatMap((g) => g.blockers)[0];
  if (deal) return deal;
  // 免过的房费按摩又不够了：结账会被拒，收钱之前就拦住
  if (o.p?.overnightStale?.length) return overnightStaleText(o.p.overnightStale);
  if (o.backfillBlocked) return '正在补录纸质单，先填好实际离店时间';
  if (!o.canCheckout) return '这个账号没有结账权限';
  return null;
}

/** CX82：走团员离场时只拦离场核对给的原因（套餐的 TD8 等结账的拦截不适用）；取着时不拦（F12 时再取一次）；否则照 checkoutBlock */
export function deskBlockOf(open: boolean, leave: TeamLeavePlan | 'loading' | null, o: Parameters<typeof checkoutBlock>[0]): string | null {
  if (!open || leave === 'loading') return null;
  if (leave) return leave.blockers[0] ?? (o.canCheckout ? null : '这个账号没有结账权限');
  return checkoutBlock(o);
}

/**
 * 收款开始时带出抵扣用哪一份核对：只认已经取回来的、来访正好是这次勾选的几张的那一份；换键时顶着的（placeholder）不认。
 * #537 P1（2026-12-14 验收）：切牌后新核对还没回来就按 F12，按上一单的核对带出了上一单的押金抵扣。
 */
export function seedPreviewOf<T extends Pick<CheckoutPreview, 'visits'>>(q: { data?: T; isPlaceholderData: boolean }, payIds: readonly number[]): T | undefined {
  return q.data && !q.isPlaceholderData && previewCovers(q.data, payIds) ? q.data : undefined;
}

/**
 * 5e-4a：结账请求里一步「退房并结账」（JG45）、「结束并结账」的部分——核对给了 due 的客房、轰趴房各带上看到的金额（服务端按此刻重算、对不上拒绝），
 * 与待确认记录里的说明前缀
 */
export function oneStepCheckouts(p: CheckoutPreview): {
  body: { roomCheckouts?: { stayId: number; expectedDue: number }[]; usageCheckouts?: { usageId: number; expectedFee: number }[] };
  summary: string;
} {
  const roomCheckouts = (p.rooms ?? []).flatMap((r) => (r.due != null ? [{ stayId: r.stayId, expectedDue: r.due }] : []));
  const usages = (p.usages ?? []).filter((u) => u.priced && u.due != null);
  const usageCheckouts = usages.map((u) => ({ usageId: u.usageId, expectedFee: u.due! }));
  return {
    body: { ...(roomCheckouts.length ? { roomCheckouts } : {}), ...(usageCheckouts.length ? { usageCheckouts } : {}) },
    summary: `${roomCheckouts.length ? `退房 ${roomCheckouts.length} 间并` : ''}${usages.length ? `结束 ${usages.map((u) => u.spaceCode).join('、')} 并` : ''}`,
  };
}
