/**
 * 收银台（CashierDeskPage）搬出来的几组处理函数：命令（cmdXxx：就地问一句、再办）、扫码支付（useCashierDeskScan）、
 * 收款方式能不能用与收款时的 ⌥ 键（useCashierDeskPayKeys）。
 * 状态还在 CashierDeskPage 里，从参数传进来；函数每次渲染现做一份，读到的就是那一次渲染的值（和原来写在页面里一样）。
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { DEFAULT_FRONTDESK_RULES, normalizeTagCode, tagBlockedText, uniqueTagMatch, ZONE_LABELS, type BillLine, type BoardTag, type VisitDetail } from '@shared/frontdesk';
import { AUTH_CODE_PATTERN, type PayProvider, type PayTxView } from '@shared/integrations';
import { CHECKOUT_METHOD_LABELS, ticketChangeNeedsGrant, ticketPriceText, type CheckoutDetail, type CheckoutMethod, type CheckoutPreview } from '@shared/checkout';
import { AWAY_LOCK_MAX_HOURS, AWAY_LOCK_MINUTE_OPTIONS, awayUntilText } from '@shared/away-lock';
import { splitDeduction } from '@shared/deduction';
import { MAX_TAG_DEPOSIT, PREPAY_REASON, TAG_DEPOSIT_METHOD_LABELS, TAG_DEPOSIT_METHODS, TAG_DEPOSIT_REASONS, type TagDeposit, type TagDepositMethod } from '@shared/tag-deposit';
import type { MemberSummary } from '@shared/types';
import type { CheckoutCouponOption } from '@shared/coupons';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import { ROUND_OFF_LABELS } from '@shared/frontdesk-billing';
import { api, errorMessage, UncertainError } from '../../lib/api';
import type { useCan, useSession } from '../../lib/session';
import { formatTime, uuid } from '../../lib/utils';
import type { useToast } from '../../components/Toast';
import { payKeys, savePending, type PendingScan } from '../pay/ScanPay';
import type { LineOp } from './CashierLineOps';
import {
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
  type PayStep,
  type StagedReduce,
} from './cashierDeskModel';
import { discountAmountOf } from '@shared/bill-adjust';
import type { ReduceDraft } from './cashierDeskAdjust';
import { moveBlock } from '../frontdesk/MoveLinesDialog';
import { askPrepay, openPrepayReceipt } from './cashierDeskPrepay';
import { useFrontlineAltKeys } from './frontlineAltKeys';
import type { NewCard } from './cashierDeskWallet';
import type { PayRow, usePayRows } from '../frontdesk/payments';
import { seedPresetsFor } from './cashierDeskPay';
import type { useFrontdeskOp } from '../frontdesk/pending';
import type { useBoard, useRefreshFrontdesk, useTicketTypes } from '../frontdesk/queries';

type VisitOp = ReturnType<typeof useFrontdeskOp<VisitDetail>>;

/**
 * 命令栏里的命令（cmdXxx）：大多是「就地问一句」问清楚、再调柚子现成的接口或记到这一单上。
 * 不是 hook：CashierDeskPage 每次渲染把此刻的状态传进来现做一份，要放在这些状态都声明完以后调。
 */
export function cashierDeskCommands({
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
  p,
  due,
  dueShown,
  activeReduce,
  perkCoupon,
  countCard,
  activeUses,
  extra,
  payByMap,
  codeOf,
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
  swapOp,
  depositOp,
  refundOp,
  moveOp,
  setCardUses,
  setPerk,
  setReduce,
  setExtra,
  setPayBy,
  setSwapDlg,
  setTicketDlg,
  setMoveDlg,
  setNewCard,
  now,
  noteKey,
  remarkRemoveReasons,
  shiftReady,
}: {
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
  p: CheckoutPreview | undefined;
  due: number | null;
  dueShown: number | null;
  activeReduce: StagedReduce | null;
  perkCoupon: CheckoutCouponOption | null;
  countCard: CountCardPick;
  activeUses: Record<number, number>;
  extra: { key: string; tags: Mate[] };
  payByMap: Record<number, number>;
  codeOf: (id: number) => string;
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
  swapOp: VisitOp;
  depositOp: VisitOp;
  refundOp: VisitOp;
  moveOp: VisitOp;
  setCardUses: (x: { key: string; uses: Record<number, number> }) => void;
  setPerk: (x: null | { key: string; code: string }) => void;
  /** 记一条整单调整（先授权，8.3.30 记到服务端）；null = 撤销现在这一条 */
  setReduce: (x: ReduceDraft | null) => void;
  setExtra: (x: { key: string; tags: Mate[] }) => void;
  setPayBy: (x: { key: string; map: Record<number, number> }) => void;
  setSwapDlg: (x: boolean) => void;
  setTicketDlg: (x: boolean) => void;
  /** 转项一次转几项：打开柚子原来的转项框 */
  setMoveDlg: (x: boolean) => void;
  /** 结账页现场办卡（8.3.37 I13）：打开会员工作台同一个建档框，建好记到这张手牌上、接着打开充值 */
  setNewCard: (x: NewCard | null) => void;
  /** 服务器时间（毫秒）：判断明细是不是在自己能改的分钟内挂的 */
  now: number;
  /** 备注上一次没收到结果时用的操作编号（页面的 ref，跨渲染留着；见 remarkKeyFor） */
  noteKey: { current: { sig: string; key: string } | null };
  remarkRemoveReasons: readonly string[];
  /** 当班（useShiftReady）：收、退押金之前先看开没开班 */
  shiftReady: { required: boolean; loading: boolean; ready: boolean };
}) {
  const fail = (e: unknown, title: string) => toast({ tone: 'error', title, body: errorMessage(e) });

  /**
   * 锁牌外出（接口同柚子收银台的锁牌外出）：锁多久（默认不限时）→ 收不收押金（回车 = 只锁牌）→ 收的问金额、怎么收；已经锁着的，再按一次就是解锁。
   * 8.3.28 I05：默认不限时，只能人工解锁或结账时解锁（8.3.45 起不做逾期提醒）；限时的最多 4 小时、到点自动解锁。
   * 店主 2026-12-04 FL2（收18）：押金可收可不收、和锁牌不绑在一起，有应收也能只锁牌不收钱
   */
  const cmdAway = async (x: VisitDetail) => {
    if (x.awayLock) {
      const r = await askFor({
        title: '锁牌外出',
        prompt: `手牌 ${x.tag.code} 锁牌外出（${awayUntilText(x.awayLock.lockUntil, formatTime)}），客人回来了？`,
        options: [{ label: '解锁', sub: '可以接着消费；预付的钱留着结账时抵', value: 'unlock' }],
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
        refreshTeam([x.id]);
        toast({ tone: 'success', title: `手牌 ${x.tag.code} 已解锁` });
      }
      return;
    }
    if (depositStop()) return;
    const label = (m: number | null) => (m === null ? '不限时' : m % 60 === 0 ? `${m / 60} 小时` : m > 60 ? `${Math.floor(m / 60)} 小时半` : `${m} 分钟`);
    const mins = await askFor({
      title: '锁牌外出',
      prompt: `手牌 ${x.tag.code} 锁多久？不限时的只能人工解锁或结账时解锁；限时的最多 ${AWAY_LOCK_MAX_HOURS} 小时，到点自动解锁`,
      options: [
        { label: '不限时外出', sub: '押金可收可不收；门票照常从入场计费，回来或结账时解锁', value: 'unlimited' },
        ...[...AWAY_LOCK_MINUTE_OPTIONS].reverse().map((m) => ({ label: label(m), value: String(m) })),
      ],
    });
    if (!mins) return;
    const minutes = mins === 'unlimited' ? null : Number(mins);
    if (minutes !== null && !AWAY_LOCK_MINUTE_OPTIONS.some((m) => m === minutes)) return;
    const pay = await askPrepay({
      x,
      title: '锁牌外出',
      askFor,
      toast,
      walletOk: !!x.member && x.member.status === 'active' && can('consume.create'),
      deductionRule: session.rules.deductionRule,
      maxCents: board.data?.rules.tagDepositMaxCents,
      allowNone: true,
    });
    if (!pay) return;
    const deposit = pay === 'none' ? null : { amount: pay.amount, method: pay.method, ref: '', kind: 'current_bill_prepay', ...(pay.expectedSplit ? { expectedSplit: pay.expectedSplit } : {}) };
    const paid = pay === 'none' ? '没收押金' : `预付 ${formatYuan(pay.amount)}（${TAG_DEPOSIT_METHOD_LABELS[pay.method]}）`;
    const done = await awayOp.submit((key) => ({
      url: `/api/frontdesk/visits/${x.id}/away-lock`,
      body: { clientKey: key, minutes, deposit },
      tagCodes: [x.tag.code],
      summary: `锁牌外出 ${label(minutes)}，${paid}`,
      amount: pay === 'none' ? null : pay.amount,
    }));
    if (done) {
      refreshTeam([x.id]);
      toast({ tone: 'success', title: `手牌 ${x.tag.code} 已锁牌外出（${label(minutes)}）`, body: `${paid}；锁着期间这张牌不能再挂账` });
    }
  };
  /**
   * F8 预付当前消费（8.3.28 I05）：按此刻应收收一笔预付（结账时照押金抵扣），可写谁付的；收完问要不要打确认单。
   * stay = ⇧空格 买单不离场（店主 2026-12-05 定简化版）：同一套，但要收全额；牌照旧在客人手上，离场结账时押金抵扣，只补后来的消费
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
    if (!p) return toast({ tone: 'info', title: '权益还没取回来，稍等' });
    const md = p.memberDiscounts?.[0] ?? null;
    const list = p.storeCoupons ?? [];
    const cards = p.countCards ?? [];
    if (!md && !list.length && !cards.length)
      return toast({ tone: 'info', title: '这几张手牌上没有能用的权益', body: p.members.length ? '这位会员现在没有折扣、券和次卡' : '先按 F1 把会员记到手牌上' });
    const r = await askFor({
      title: '权益',
      prompt: '这次能用的都在这里；选一张券就用上（一单一张）',
      options: [
        ...(md ? [{ label: `会员折扣 · ${md.name}`, sub: `省 ${formatYuan(md.amount)}，收款时自动带上${md.memberName ? `（${md.memberName}）` : ''}`, value: 'md' }] : []),
        ...list.map((c) => ({
          label: `券 · ${c.templateName}${c.gift ? '（签赠）' : ''}`,
          // 签赠券写上来历（渠道、谁发的、谁授权、事由），同旧版权益里那一行
          sub: `${c.usable ? `能抵 ${formatYuan(c.amount)} · ${c.validTo} 到期${c.memberName ? ` · ${c.memberName}` : ''}` : `现在不能用：${c.reason ?? '不符合使用条件'}`}${c.gift ? ` · ${giftOriginText(c.gift)}` : ''}`,
          value: `c:${c.code}`,
        })),
        ...cards.map((c) => ({
          label: `次卡 · ${c.name}`,
          sub: c.coverable > 0 ? `剩 ${c.remaining} 次，这次最多抵 ${c.coverable} 次` : `这次用不上：${c.reason ?? '没有能抵的项目'}`,
          value: `k:${c.cardId}`,
        })),
      ],
    });
    if (!r) return;
    if (r === 'md') return toast({ tone: 'info', title: '会员折扣不用选', body: '没用券、没减免时，收款会自动带上' });
    if (r.startsWith('k:')) {
      const card = cards.find((y) => `k:${y.cardId}` === r);
      if (!card) return;
      if (card.coverable <= 0) return toast({ tone: 'error', title: '这张次卡这次用不上', body: card.reason ?? '没有能抵的项目' });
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
    if (activeReduce) return toast({ tone: 'error', title: '券和整单减免只能用一样', body: '先撤销整单减免，再用券' });
    if (countCard) return toast({ tone: 'error', title: '券和次卡只能用一样', body: '先撤销次卡，再用券' });
    setPerk({ key: teamKey, code: c.code });
    toast({ tone: 'success', title: `用上了：${c.templateName}，抵 ${formatYuan(c.amount)}`, body: md ? '用了券，这一单就不打会员折扣了' : undefined });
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
    const reason = await askFor({ title: '换手牌', prompt: `${x.tag.code} → ${c}，为什么换？`, options: swapReasons.map((r) => ({ label: r, value: r })), placeholder: '也可以直接敲原因' });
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
  /** 会员（F1）：敲手机号、卡号或姓名查到会员，记到当前这张手牌上；储值、会员折扣、券跟着重新算 */
  const cmdMember = async (x: VisitDetail) => {
    const term = await askFor({ title: '会员', prompt: `给手牌 ${x.tag.code} 记会员：敲手机号、卡号或姓名，回车查`, placeholder: '手机号 / 卡号 / 姓名', swipe: 'off' });
    if (!term) return;
    let list: MemberSummary[];
    try {
      list = await api.get<MemberSummary[]>(`/api/members?q=${encodeURIComponent(term)}&limit=8`);
    } catch (e) {
      return fail(e, '会员没查到');
    }
    if (!list.length) {
      // 8.3.37 I13：查不到的就地办卡（同会员工作台的建档框，建好记到这张手牌上、接着充值），不再让客人去会员工作台
      if (!can('member.write')) return toast({ tone: 'error', title: `没有找到「${term}」`, body: '换手机号或卡号再查；办卡请找有建档权限的同事' });
      // 1206-09：没查到就是新客——直接进办卡框（敲的手机号、姓名带进去），不再多问一句；不是新客关掉办卡框再按 F1 查
      toast({ tone: 'info', title: `没有找到「${term}」，按新客办卡`, body: '建档后记到这张手牌上，接着充值；不是新客就关掉办卡框再查' });
      return setNewCard({ visitId: x.id, code: x.tag.code, term });
    }
    let m = list[0]!;
    if (list.length > 1) {
      const canCreate = can('member.write');
      const picked = await askFor({
        title: '会员',
        prompt: `找到 ${list.length} 位，选哪一位？`,
        options: [
          ...list.map((y) => ({ label: y.name, sub: `${y.memberNo}${y.phone ? ` · 尾号 ${y.phone.slice(-4)}` : ''}${y.status === 'frozen' ? ' · 已冻结' : ''}`, value: String(y.id) })),
          ...(canCreate ? [{ label: '都不是，新客办卡', sub: '建档后记到这张手牌上，接着充值', value: 'new' }] : []),
        ],
      });
      if (picked === 'new' && canCreate) return setNewCard({ visitId: x.id, code: x.tag.code, term });
      const hit = list.find((y) => String(y.id) === picked);
      if (!hit) return;
      m = hit;
    }
    if (x.member?.id === m.id) return toast({ tone: 'info', title: `手牌 ${x.tag.code} 上已经是「${m.name}」` });
    try {
      await api.post(`/api/frontdesk/visits/${x.id}/member`, { memberId: m.id });
      refreshTeam([x.id]);
      toast({ tone: 'success', title: `会员「${m.name}」已记到手牌 ${x.tag.code}`, body: '储值、会员折扣、券按会员重新算' });
    } catch (e) {
      fail(e, '记会员没有成功');
    }
  };
  /** 收、退押金之前：没权限、没开班先说（同旧版押金框；服务端照样核对） */
  const depositStop = () => {
    const b = depositBlock(can('frontdesk.operate'), shiftReady);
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
    if (amount > MAX_TAG_DEPOSIT) return toast({ tone: 'error', title: `一笔押金最多 ${formatYuan(MAX_TAG_DEPOSIT)}` });
    const reason = await askFor({ title: '押金', prompt: `收 ${formatYuan(amount)}，为什么收？`, options: TAG_DEPOSIT_REASONS.map((r) => ({ label: r, value: r })), placeholder: '也可以直接敲原因' });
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
    if (method === 'wallet' && x.member) {
      const sp = splitDeduction(amount, { principal: x.member.principalBalance, bonus: x.member.bonusBalance }, session.rules.deductionRule);
      if (!sp.ok) return toast({ tone: 'error', title: '储值余额不够收这笔押金', body: '换一种方式收' });
      expectedSplit = { principal: sp.principal, bonus: sp.bonus };
    }
    const done = await depositOp.submit((key) => ({
      url: `/api/frontdesk/visits/${x.id}/deposits`,
      body: { clientKey: key, amount, method, reason, ref, ...(expectedSplit ? { expectedSplit } : {}) },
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
    const done = await refundOp.submit((key) => ({
      url: `/api/frontdesk/deposits/${d.id}/refund`,
      body: { clientKey: key },
      tagCodes: [x.tag.code],
      summary: `退${d.kind && d.kind !== 'deposit' ? '预付' : '押金'} ${d.depositNo} ${formatYuan(d.amount)}（${TAG_DEPOSIT_METHOD_LABELS[d.method]}）`,
      amount: d.amount,
    }));
    if (done) {
      refreshTeam([x.id]);
      toast({ tone: 'success', title: d.method === 'wallet' ? `押金 ${formatYuan(d.amount)} 已退回会员储值` : `押金 ${formatYuan(d.amount)} 已退（${TAG_DEPOSIT_METHOD_LABELS[d.method]}）` });
    }
  };
  /** 备注：记到这位客人或同组（接口同发卡台客人卡上的备注） */
  const cmdNote = async (x: VisitDetail) => {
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
      await api.post<VisitDetail>(`/api/frontdesk/visits/${x.id}/ticket`, { ticketTypeId: type.id, grantId: null });
      refreshTeam([x.id]);
      toast({ tone: 'success', title: `${x.tag.code} 票种改为 ${type.name}` });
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
    const reason = await askFor({ title: '转项', prompt: `转到 ${target.code}，原因是？`, options: moveReasons.map((r) => ({ label: r, value: r })), placeholder: '也可以直接敲原因' });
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
  /**
   * 代付（照 demo）：手牌 A 由手牌 B 买单——A 的账跟着 B 走，结 B 时 A 自动一起结，可以撤销。
   * 结账前只记在这一页里（换一台机器、刷新就没了，别的机器上 A 也能单独结）；结账时写进结账单的备注「代付：A 由 B 买单」，
   * 小票、结账记录里看得到（2026-12-05 收银台排查，payByNote）。结账前就存住要加服务端字段，见 docs/CASHIER_RESCUE.md 第 5 节
   */
  const cmdProxy = async (x: VisitDetail) => {
    if (Object.values(payByMap).includes(x.id)) return toast({ tone: 'info', title: `有别的手牌由 ${x.tag.code} 代付`, body: `${x.tag.code} 自己不能再让别人代付` });
    const others = mates.filter((m) => m.visitId !== x.id && !payByMap[m.visitId]);
    const cur = payByMap[x.id];
    if (!others.length && !cur) return toast({ tone: 'info', title: '这次结账里只有这一张手牌', body: '同行或加入本单的手牌才能代付' });
    const r = await askFor({
      title: '代付',
      prompt: `手牌 ${x.tag.code} 由哪张手牌买单？按数字选，或滴那张牌`,
      swipe: 'option',
      options: [...others.map((m) => ({ label: m.tagCode, sub: m.label, value: String(m.visitId) })), ...(cur ? [{ label: '撤销代付', sub: `${x.tag.code} 自己结`, value: 'none' }] : [])],
    });
    if (!r) return;
    const map = { ...payByMap };
    if (r === 'none') delete map[x.id];
    else {
      const payer = others.find((m) => String(m.visitId) === r);
      if (!payer) return toast({ tone: 'error', title: '没有这张手牌', body: '按数字键选上面列出来的' });
      map[x.id] = payer.visitId;
    }
    setPayBy({ key: teamKey, map });
    toast({ tone: 'success', title: r === 'none' ? `${x.tag.code} 改回自己结` : `手牌 ${x.tag.code} 由 ${codeOf(map[x.id]!)} 代付`, body: r === 'none' ? undefined : '结那张牌时这张自动一起结' });
  };
  // 整单打折、减免的基数（8.3.34，Codex #169）：扣掉登记着的团购券抵掉的（结账核对的 discountBase，记整单调整时也按它），不是应收
  const baseOf = (d: number) => p?.discountBase ?? d;
  const baseNote = (d: number) => (baseOf(d) < d ? `，团购券抵掉以后能打折、减免的 ${formatYuan(baseOf(d))}` : '');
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
    if (due === null) return toast({ tone: 'info', title: '应收还没算出来，稍等' });
    if (perkCoupon || countCard) return toast({ tone: 'error', title: '整单打折不能和券、次卡一起用', body: '先撤销那一项' });
    const base = baseOf(due);
    const a = await askFor({ title: '整单打折', prompt: `打几折？现在应收 ${formatYuan(due)}${baseNote(due)}`, placeholder: '85 = 八五折，9 = 九折' });
    if (!a) return;
    const n = Number(a);
    const rate = Number.isFinite(n) && n > 0 ? (n >= 10 ? n : n * 10) : NaN;
    if (!(rate > 0 && rate < 100)) return toast({ tone: 'error', title: '折扣没看懂', body: '输 85 是八五折，输 9 是九折' });
    if (activeReduce) return toast({ tone: 'info', title: '已经有整单减免了', body: '先撤销那一笔，再打折' });
    const rateBp = Math.round(rate * 100);
    const amount = discountAmountOf(base, rateBp);
    if (amount <= 0) return toast({ tone: 'error', title: '这个折扣省不了钱' });
    const reason = await askFor({
      title: '整单打折',
      prompt: `整单 ${rate / 10} 折，省 ${formatYuan(amount)}，原因是？`,
      options: ['老客', '服务补偿', '客诉补偿', '活动'].map((r) => ({ label: r, value: r })),
      placeholder: '也可以直接敲原因',
    });
    if (!reason) return;
    setReduce({ amount, reason: `整单 ${rate / 10} 折 · ${reason}`, rateBp });
  };
  /** 抹零：抹掉十元以下的零头（¥593.35 → ¥590，同 docs/FRONTLINE_CASHIER_API.md 第 6 项）（柚子的规矩：店员不能自行抹零，抹零也算优惠，收款时授权） */
  const cmdRound = () => {
    if (dueShown === null) return toast({ tone: 'info', title: '应收还没算出来，稍等' });
    // 门店需求 1205-18：后台开了自动抹零的，应收已经自动抹掉了零头（结账时记成优惠、不用授权）；这里再抹到十元算整单减免、要授权
    const auto = p?.roundOff && p.roundOff.mode !== 'none' ? ROUND_OFF_LABELS[p.roundOff.mode] : null;
    const autoBody = '后台「前台规则」开了自动抹零，应收已经抹掉了零头，结账时自动记成优惠，不用授权';
    if (activeReduce) return toast({ tone: 'info', title: '已经有整单减免了', body: '先撤销那一笔，再抹零' });
    if (perkCoupon || countCard) return toast({ tone: 'error', title: '抹零不能和券、次卡一起用', body: auto ? autoBody : '柚子里抹零算优惠，和券、次卡只能用一样' });
    const amount = dueShown % 1000;
    if (amount <= 0) return toast(auto ? { tone: 'info', title: `已自动抹零（${auto}），没有零头可以再抹`, body: autoBody } : { tone: 'info', title: '没有零头可以抹' });
    setReduce({ amount, reason: '抹零', rateBp: null });
    if (auto) toast({ tone: 'info', title: `已自动抹零（${auto}），这次再抹到十元`, body: '再抹的这一笔算整单减免，收款时要值班经理、店总或店主授权' });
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
  /** 结清后：有牌没收回来的，登记「未交回」（这张牌锁住、进异常手牌清单） */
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
      toast({ tone: 'success', title: `手牌 ${code} 已登记未交回`, body: '这张牌先锁住，收回来以后在发卡台的异常手牌里解锁' });
    } catch (e) {
      fail(e, '没登记上');
    }
  };
  /** 整单减免：先记在这一单上，收款时变成一笔「优惠 / 免单」，照柚子的规矩要当场授权 */
  const cmdReduce = async () => {
    if (due === null) return toast({ tone: 'info', title: '应收还没算出来，稍等' });
    const a = await askFor({ title: '整单减免', prompt: `减多少钱？现在应收 ${formatYuan(due)}${baseNote(due)}`, placeholder: '例如 50' });
    if (!a) return;
    const amount = parseYuan(a);
    if (amount === null || amount <= 0) return toast({ tone: 'error', title: '金额没看懂', body: '只输数字，例如 50' });
    if (amount >= baseOf(due)) return toast({ tone: 'error', title: '减免不能比应收还多', body: baseOf(due) < due ? '团购券抵掉的不再减免' : '要整单免掉，收款时选优惠 / 免单' });
    const reason = await askFor({
      title: '整单减免',
      prompt: `减 ${formatYuan(amount)}，原因是？`,
      options: ['服务补偿', '老客', '客诉补偿', '活动'].map((r) => ({ label: r, value: r })),
      placeholder: '也可以直接敲原因',
    });
    if (!reason) return;
    if (perkCoupon) setPerk(null);
    if (activeReduce) return toast({ tone: 'info', title: '已经有整单减免了', body: '先撤销那一笔，再减免' });
    setReduce({ amount, reason, rateBp: null });
  };

  return {
    cmdAway,
    cmdPrepay,
    cmdBenefit,
    cmdTagNote,
    cmdSwap,
    cmdMember,
    cmdDeposit,
    cmdRefundDeposit,
    refundDeposit,
    cmdNote,
    cmdUnnote,
    cmdTicket,
    cmdMove,
    cmdMerge,
    cmdProxy,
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
export function deskLeavePay({ paying, pay, toast, setPaying }: { paying: boolean; pay: ReturnType<typeof usePayRows>; toast: ReturnType<typeof useToast>; setPaying: (x: boolean) => void }) {
  return () => {
    if (paying && pay.rows.some((r) => !!r.payTx)) {
      toast({ tone: 'error', title: '已扫码收了客人的钱，不能丢下这一单', body: '结完账；或点「改这几笔」，在扫码那一笔上用鼠标点「退回这笔」原路退给客人' });
      return false;
    }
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
      scanSettle(await api.post<PayTxView>('/api/pay/terminal', { clientKey: pending.key, provider, purpose: 'checkout', amountCents, authCode: code, ...scope }, { timeoutMs: 30_000 }));
    } catch (e) {
      if (e instanceof UncertainError) setScan({ busy: false, error: null, tx: null, uncertain: pending, pollUntil: 0 });
      else {
        savePending(null);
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
 * ② 收款时 ⌥1–⌥9 选第几种收款方式（收款明细展开着时照明细按钮上写的加第几种）、⌥0 / ⌥N 只提示，都不跳页
 *    （frontlineAltKeys.ts 排在全局快捷键前面拦）；不在收款时照全局的规矩。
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
    if (r.toast) toast(r.toast);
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
      toast({ tone: 'info', title: `确认用「${now.label}」收：再按一次回车`, body: '扫码通道刚变成没开，收款方式是自动换的；不是这种就 ⌥数字 或 ↑↓ 换一种' });
      return true;
    }
    if (payM === null && methods.loading) {
      toast({ tone: 'info', title: '正在查扫码通道开没开，这一笔先没收', body: '稍等就好；急的话先 ⌥数字 或 ↑↓ 自己选一种再回车' });
      return true;
    }
    // 敲了金额的是收银员自己定的，不再问；只拦空着回车（= 整单按默认方式收齐）
    if (payM === null && methods.scanOff && !offOk.current && !text.trim()) {
      offOk.current = true;
      toast({ tone: 'info', title: `确认用「${now.label}」收：再按一次回车`, body: `${methods.scanOff}。不是这种就 ⌥数字 或 ↑↓ 换一种` });
      return true;
    }
    if (now.id !== 'scan' && AUTH_CODE_PATTERN.test(text.trim().replace(/\s/g, ''))) {
      setPayText('');
      toast({ tone: 'error', title: `这像是付款码，「${now.label}」没有收`, body: methods.scanOff ?? '要扫码收先选「扫码支付」再回车' });
      return true;
    }
    return false;
  };

  useFrontlineAltKeys((k) => {
    if (!paying) return false;
    askPick.current?.cancel();
    // 收款明细（旧版 PaymentsSection）展开着：照它按钮上写的 ⌥数字 加第几种；它自己挂的 ⌥ 监听排在后面收不到，这里替它点
    const btns = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="pay-extra"] button[data-paykey]')];
    const rows = btns.length ? btns.map((b) => ({ label: (b.textContent ?? '').replace(/⌥\d$/, '').trim(), disabled: b.disabled })) : null;
    const r = payAltKey(k, { methods, payStep, busy, locked, asking: ask?.title ?? null, rows });
    if ('pick' in r) setPayM(r.pick);
    else if ('row' in r) {
      const b = btns[r.row]!;
      const root = b.parentElement?.parentElement;
      b.click();
      // 新加的那一笔在列表最后：光标放到它的金额框（同 PaymentsSection）
      requestAnimationFrame(() => root?.querySelector<HTMLInputElement>('ul > li:last-child input')?.focus());
    } else toast({ tone: 'info', title: r.text, body: r.body });
    return true;
  });
  return { payHold };
}

/**
 * 2026-12-04 收银需求 09：收款中账单改了（赠送、恢复原价、退项、打折……应收变了），不再「收齐就结清」（原来还记着，改完把整笔收了、
 * 自动结了账）：停在收款里，已登记的几笔留着（扫码已经扣了的钱、收下的现金都在，Codex 审查：不能清掉重收），展开明细让收银员核对，
 * 多收的照找零 / 改金额，少的接着收。扫码那一笔还在等结果、正在提交的先不动
 */
export function usePayDueGuard(o: { paying: boolean; due: number | null; fetching: boolean; hold: boolean; rows: number; toast: ReturnType<typeof useToast>; stop: () => void }) {
  const dueAtPay = useRef<number | null>(null);
  // 结账区常显「应收变了 ¥a → ¥b」（CX59 G2：原来只有一闪而过的提示）；退出收款就不写了
  const [changed, setChanged] = useState<{ was: number; now: number } | null>(null);
  useEffect(() => {
    if (!o.paying) {
      dueAtPay.current = null;
      setChanged(null);
      return;
    }
    if (o.due === null || o.fetching) return;
    if (dueAtPay.current === null) {
      dueAtPay.current = o.due;
      return;
    }
    if (o.due === dueAtPay.current || o.hold) return;
    const was = dueAtPay.current;
    dueAtPay.current = null;
    o.stop();
    setChanged({ was, now: o.due });
    o.toast({ tone: 'info', title: `应收变了：${formatYuan(was)} → ${formatYuan(o.due)}`, body: o.rows ? '已登记的几笔留着，核对一下再收：多了改金额，少了接着收' : '照新的应收收' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o.paying, o.due, o.fetching]);
  return changed;
}

/** 打开着的手牌不能直接收款的原因（写清为什么、先去做什么）；能收为 null */
export function checkoutBlock(o: { p: CheckoutPreview | undefined; picked: number; needsTicket: boolean; backfillBlocked: boolean; canCheckout: boolean }): string | null {
  if (o.picked === 0) return '左边一张手牌都没勾，这次不买单';
  if (o.needsTicket)
    return `有手牌还没选票种（${(o.p?.visits ?? [])
      .filter((x) => x.needsTicket)
      .map((x) => x.tagCode)
      .join('、')}）：切到那张手牌，敲 /改票种 选上`;
  if ((o.p?.rooms ?? []).length > 0) return '还住着客房：先在明细上面的提醒里点「退房」，退完再结账';
  if ((o.p?.usages ?? []).some((u) => u.priced)) return '有计费的房间还没结束使用：先在明细上面的提醒里点「结束使用并挂房费」';
  if (o.backfillBlocked) return '正在补录纸质单，先填好实际离店时间';
  if (!o.canCheckout) return '这个账号没有结账权限';
  return null;
}

/** 收款开始时自动带上的几笔：整单减免（优惠 / 免单，要授权）、记下的团购券、预付的渠道订单、现金类押金抵扣（后两样和柚子结账弹窗里的做法一样）、自动抹零 */
export function useSeedPresets(
  paying: boolean,
  p: Parameters<typeof seedPresetsFor>[0] | undefined,
  due: number | null,
  s: Parameters<typeof seedPresetsFor>[2],
  pay: { rows: readonly unknown[]; addPreset: (method: CheckoutMethod, amount: number, patch: Partial<PayRow>) => void },
) {
  const seeded = useRef(false);
  useEffect(() => {
    if (!paying) {
      seeded.current = false;
      return;
    }
    if (seeded.current || !p || due === null || pay.rows.length > 0) return;
    seeded.current = true;
    for (const [method, amount, patch] of seedPresetsFor(p, due, s)) pay.addPreset(method, amount, patch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paying, p, due, s.reduce, s.coupons, s.perkCoupon, pay.rows.length]);
}
