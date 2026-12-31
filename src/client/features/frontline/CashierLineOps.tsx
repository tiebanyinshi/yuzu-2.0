/**
 * 收银台明细行的「单项操作」（一线前端调整 · 样板，照 demo 的做法）：选中一行按 → 就地展开，
 * 数字键选「赠送 / 打折 / 改价 / 退项 / 恢复原价」，填完回车，Esc 退一步。不弹窗（要经理授权时才出授权框）。
 * 接口与规则用现成的：赠送、打折、改价走单项打折（8.2.1，超过自己那档下限要当场授权），退项走明细作废。
 * 餐饮的菜（店主 2026-12-11 同意按推荐做）也在这里退，照退菜现成的规矩（服务端 authorizeLineVoid）：小额直接退、经理直接退、
 * 本人规定分钟内直接退，别的回 VOID_NEEDS_GRANT，这里弹「退菜」当场授权、带授权再提一次；挂在这道菜上没退的加料一起退（withAddons）。
 * 按「已出菜 / 没出菜」分开的规矩没定，暂不分（docs/PENDING_DECISIONS.md QY3）。
 * 店主 2026-12-15 需求 2：房态中心按时间记的房费那一行不给赠送、打折、改价，换成「免房费（已达过夜标准）」——服务端按这间房客人的按摩合计
 * 与今日过夜标准核对，到了才免（POST /api/frontdesk/room-fees/waive），没到说差多少。
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { DEFAULT_FRONTDESK_RULES, type BillLine, type FrontdeskBoardRules, type VisitDetail } from '@shared/frontdesk';
import {
  approverTiersLabel,
  discountedAmount,
  effectiveDiscountRateText,
  manualPoolSummaryText,
  rateLabel,
  resolveDiscountPolicy,
  tierCapLabel,
  WCP_DISCOUNT_TIER_SHORT_LABELS,
  wcpDiscountTierOf,
  withinTierCap,
  type LineDiscountScope,
  type ManualDiscountPool,
} from '@shared/line-discount';
import type { LineDiscountGrant, LineVoidGrantRequest } from '@shared/grants';
import { formatYuan, parseYuan } from '@shared/money';
import { OVERNIGHT_WAIVE_LABEL } from '@shared/room-overnight';
import { api, ApiError, errorMessage, isRejected } from '../../lib/api';
import { useCan, useReasons, useSession } from '../../lib/session';
import { serverNowMs, useServerNow } from '../../lib/serverClock';
import { cn, formatTime, isTypingTarget } from '../../lib/utils';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { Button, Input, Kbd, Notice } from '../../components/ui';
import { PendingPanel } from '../frontdesk/pending';
import { createDeferredPick, lineFixable, lineOpBlock, type DeferredPick } from './cashierDeskModel';
import { useVisitOp } from './visitOps';
import { autoFocusField } from '../../lib/keysMode';

export type LineOp = 'free' | 'rate' | 'price' | 'void' | 'restore' | 'waive';

/**
 * 消费明细里选中的那一行（↑↓ 选的，lineId）：还在就是它；退掉了就选它下面的一行，下面没有了选上面的一行；
 * 没选过、或不是这张手牌的行（转走了、换了焦点）选第一行。原来退掉一行选中就跳回第一行（店主 2026-12-12「选中乱跳」）
 */
export function curLineOf<L extends Pick<BillLine, 'id' | 'status'>>(lines: readonly L[], lineId: number | null): L | null {
  const active = (l: L) => l.status === 'active';
  const i = lineId === null ? -1 : lines.findIndex((l) => l.id === lineId);
  if (i < 0) return lines.find(active) ?? null;
  if (active(lines[i]!)) return lines[i]!;
  return lines.slice(i + 1).find(active) ?? lines.slice(0, i).reverse().find(active) ?? null;
}

type Box = Pick<Node, 'contains'>;

/**
 * 「单项操作」此刻接不接键盘。页面正在问一句、上面盖着别的框（covers 是此刻开着的框，装着它自己的那个不算）、光标在别的输入框里：
 * 一个键都不接。它自己的子步骤（打几折、改成多少、原因）照旧；勾选框不算在打字（同收银台的全页按键）。
 * 试营业前排查，2026-12-31：点中一项以后按 F8 问「收多少」、转项问「转到哪张」，敲的数字全进了这里，把面赠送了、把价改了
 */
export function lineOpTakesKeys(strip: Box | null, target: EventTarget | null, covers: Iterable<Box>, asking: boolean): boolean {
  if (!strip || asking) return false;
  for (const box of covers) if (!box.contains(strip as Node)) return false;
  const typing = isTypingTarget(target) && (target as HTMLInputElement).type !== 'checkbox';
  return !typing || strip.contains(target as Node);
}

const OP_LABELS: Record<LineOp, string> = { free: '赠送', rate: '打折', price: '改价', void: '退项', restore: '恢复原价', waive: '免房费' };

/** 按了回车办不成时写的那一句（cash4-2，试营业前排查 2026-12-31）：原来原因只写 1 个字、几折写成 80，回车没反应、按钮灰着，不说为什么 */
export function lineOpWhyNot(kind: LineOp | null, finalAmount: number | null, reason: string): string | null {
  if (kind === 'rate' && finalAmount === null) return '打几折写 8 或 8.5 这样的数：8 是八折，8.5 是八五折';
  if (kind === 'price' && finalAmount === null) return '先写改成多少钱，只写数字，例如 100 或 99.5';
  if ((kind === 'free' || kind === 'void') && reason.trim().length < 2) return `${OP_LABELS[kind]}原因至少写 2 个字，接着敲就行`;
  return null;
}

export function LineOpStrip({
  visit,
  line,
  rules,
  start,
  picker,
  asking = false,
  onClose,
  onDone,
}: {
  visit: VisitDetail;
  line: BillLine;
  rules: FrontdeskBoardRules | undefined;
  /** 直接进哪一项（按 Del 进来的是退项） */
  start?: LineOp | null;
  /**
   * 数字键「等一下再选」用哪一个（页面给它自己的那个）：读卡器这一串被 deskCard 拦下、认出来时，页面要能把这里等着的也作废
   * ——拦下的字和读卡器的回车都到不了这里（见下面按键监听的说明）。不给就自己建一个
   */
  picker?: DeferredPick;
  /** 页面正在就地问一句、或开着「全部功能」：这一条收起来，问完不再自己弹出来 */
  asking?: boolean;
  onClose: () => void;
  onDone: (v: VisitDetail, message: string) => void;
}) {
  const session = useSession();
  const can = useCan();
  const now = useServerNow(visit.serverTime);
  const voidReasons = useReasons('voidReasons');
  // 赠送、打折常写的原因（只是快选，能自己敲）：后台「快捷原因」里设，和门票打折共用一组
  const discountReasons = useReasons('discountReasons');
  const [kind, setKind] = useState<LineOp | null>(start ?? null);
  const [text, setText] = useState('');
  const [reason, setReason] = useState('');
  /** 按过回车、没办成：写明还差什么（lineOpWhyNot；填好了自己收起） */
  const [tried, setTried] = useState(false);
  const [grant, setGrant] = useState<LineDiscountGrant | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [voidError, setVoidError] = useState('');
  /** 餐饮的菜超过小额又不是自己能退的：服务端回 VOID_NEEDS_GRANT 后弹「退菜」当场授权 */
  const [voidAuth, setVoidAuth] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const numRef = useRef<HTMLInputElement>(null);
  const reasonRef = useRef<HTMLInputElement>(null);
  /** 数字键选操作 / 原因先等一下再选：读卡器打卡号时前几个字会先到这里（cashierDeskModel 的 PICK_DELAY_MS） */
  const later = useRef<DeferredPick | null>(null);
  later.current ??= picker ?? createDeferredPick();
  useEffect(() => () => later.current?.cancel(), []);
  const op = useVisitOp('line_discount', visit.id, session.staff.displayName);

  const dining = line.source === 'dining';
  /** 挂在这道菜上、还没退的加料：退菜时一起退（同点单页「加料一起退」默认勾上） */
  const addons = dining ? visit.lines.filter((l) => l.status === 'active' && l.addonOf === line.id) : [];
  const addonText = addons.length ? `连同加料${addons.map((a) => `「${a.name}」`).join('')}` : '';
  // 需求 2：房费那一行只能免房费（达标的）、退项、恢复原价
  const roomFee = line.roomFee ?? null;
  const ops: LineOp[] = [...(roomFee ? (line.discount ? [] : (['waive'] as const)) : (['free', 'rate', 'price'] as const)), 'void', ...(line.discount ? (['restore'] as const) : [])];
  // 退项前的权限提示（同旧版账单行上灰着的「作废」）：不是自己挂的、超过规定分钟的要「前台更正」；赠送、打折、改价要结账权限
  const selfMinutes = rules?.selfVoidMinutes ?? DEFAULT_FRONTDESK_RULES.selfVoidMinutes;
  const fixable = lineFixable(line, { staffId: session.staff.id, now, selfMinutes, canCorrect: can('frontdesk.correct') });
  const blockOf = (k: LineOp) => lineOpBlock(k, { dining, fixable, canDiscount: can('frontdesk.checkout'), selfMinutes });
  const blocked = kind ? blockOf(kind) : null;
  const list = line.amount;
  // 免房费按这张登记单在这张账单上还没免的房费合计核对（先记的与退房补上的多出时间可能是两行，一起免）
  const waiveAmount = roomFee ? visit.lines.filter((l) => l.status === 'active' && !l.discount && l.roomFee?.registrationId === roomFee.registrationId).reduce((n, l) => n + l.amount, 0) : 0;
  const policy = resolveDiscountPolicy(rules);
  const tier = wcpDiscountTierOf(session.staff);
  const billDisc = visit.bill.discountCents ?? 0;
  const pool: ManualDiscountPool = visit.manualDiscountPool ?? {
    baseCents: Math.max(0, visit.bill.amountCents + (visit.ticket?.amount ?? 0)),
    usedCents: billDisc,
    lineUsedCents: billDisc,
    ticketUsedCents: 0,
    adjustmentUsedCents: 0,
    hasManualDiscount: billDisc > 0,
  };
  const existingLineDisc = line.discount && !line.discount.rule ? line.discount.listAmount - line.discount.finalAmount : 0;
  const otherUsedCents = Math.max(0, pool.usedCents - existingLineDisc);
  // 打折按「几折」输：8 = 八折，8.5 = 八五折
  const zhe = Number(text);
  const rate = kind === 'free' ? 0 : kind === 'rate' && text.trim() !== '' && Number.isFinite(zhe) && zhe >= 0 && zhe < 10 && Number.isInteger(zhe * 10) ? Math.round(zhe * 10) : null;
  const finalAmount = kind === 'free' || kind === 'rate' ? (rate === null ? null : discountedAmount(list, rate)) : kind === 'price' ? parseYuan(text) : null;
  const discounting = kind === 'free' || kind === 'rate' || kind === 'price';
  const nextTotalCents = finalAmount !== null ? otherUsedCents + Math.max(0, list - finalAmount) : pool.usedCents;
  const problem =
    !discounting || finalAmount === null
      ? null
      : pool.baseCents <= 0
        ? '本单没有可人工优惠的原价消费，不能打折或赠送'
        : finalAmount >= list
          ? `折后价要比原价 ${formatYuan(list)} 低`
          : line.discount && line.discount.finalAmount === finalAmount
            ? '已经是这个价了'
            : nextTotalCents > pool.baseCents
              ? `本单累计人工优惠 ${formatYuan(nextTotalCents)} 超过了可人工优惠原价总额 ${formatYuan(pool.baseCents)}`
              : null;
  const needsGrant = discounting && finalAmount !== null && !problem && !withinTierCap(tier, policy, pool.baseCents, nextTotalCents);
  const grantOk = !needsGrant || (!!grant && grant.scope.lineId === line.id && grant.scope.finalAmount === finalAmount && new Date(grant.expiresAt).getTime() > serverNowMs());
  const reasonOk = reason.trim().length >= 2;
  const whyNot = lineOpWhyNot(kind, finalAmount, reason);
  const busy = op.busy || voiding;
  const ready =
    !busy &&
    !op.locked &&
    !blocked &&
    (kind === 'restore' || kind === 'waive' ? true : kind === 'void' ? reasonOk : discounting ? finalAmount !== null && !problem && (kind !== 'free' || reasonOk) : false);
  const scope: LineDiscountScope | null = discounting && finalAmount !== null ? { lineId: line.id, name: line.name, listAmount: list, finalAmount, reason: reason.trim() } : null;
  const reasons = kind === 'void' ? voidReasons : discountReasons;

  // 正在提交的不收：成了自己收，没成的要看得见为什么（这时键盘照样归那一问）
  useLayoutEffect(() => {
    if (asking && !busy) onClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asking]);

  const pick = (k: LineOp) => {
    if (op.locked) return;
    op.clearError();
    setVoidError('');
    setKind(k);
    setText('');
    setReason('');
    setTried(false);
    setGrant(null);
  };
  useEffect(() => {
    if (kind === 'rate' || kind === 'price') autoFocusField(numRef.current);
    else if (kind === 'free' || kind === 'void') autoFocusField(reasonRef.current);
  }, [kind]);

  /**
   * 退项（明细作废）。没有操作编号：断网、超时时这一行可能已经退了，照点单页的说法请再按一次回车核对
   * （同一行只能退一次，已经退了的回 ALREADY_VOIDED，照退成了处理，不会重复冲减）
   */
  const sendVoid = async (grantId?: string) => {
    setVoiding(true);
    setVoidError('');
    const what = `「${line.name} × ${line.quantity}」${addonText}`;
    try {
      const v = await api.post<VisitDetail>(`/api/frontdesk/lines/${line.id}/void`, {
        reason: reason.trim(),
        ...(addons.length ? { withAddons: true } : {}),
        ...(grantId ? { grantId } : {}),
      });
      onDone(v, `已退${what}`);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'ALREADY_VOIDED') return onDone(visit, `${what}已经退掉了：${e.message}`);
      if (e instanceof ApiError && e.code === 'VOID_NEEDS_GRANT' && dining && !grantId) return setVoidAuth(true);
      // 服务端明确没处理的（4xx）照它说的写；断网、超时、5xx 可能已经退了（R14）：照点单页请再按一次核对，同一行只能退一次
      setVoidError(isRejected(e) ? e.message : `${errorMessage(e)}，这次退项可能已经生效：再按一次回车核对（已经退掉的直接完成，不会重复冲减）`);
    } finally {
      setVoiding(false);
    }
  };

  const submit = async () => {
    if (!ready || !kind) return setTried(true);
    if (needsGrant && !grantOk) {
      setAuthOpen(true);
      return;
    }
    if (kind === 'void') return sendVoid();
    if (kind === 'waive' && roomFee) {
      const v = await op.submit((key) => ({
        url: '/api/frontdesk/room-fees/waive',
        body: { clientKey: key, visitIds: [visit.id], registrationId: roomFee.registrationId, expectedAmount: waiveAmount },
        tagCodes: [visit.tag.code],
        summary: `「${line.name}」${OVERNIGHT_WAIVE_LABEL}`,
        amount: waiveAmount,
      }));
      if (v) onDone(v, `「${line.name}」已免（达到今日过夜标准）`);
      return;
    }
    if (kind === 'restore') {
      const v = await op.submit((key) => ({
        url: `/api/frontdesk/lines/${line.id}/discount/revoke`,
        body: { clientKey: key, reason: reasonOk ? reason.trim() : '恢复原价' },
        tagCodes: [visit.tag.code],
        summary: `「${line.name}」恢复原价 ${formatYuan(list)}`,
        amount: null,
      }));
      if (v) onDone(v, `「${line.name}」已恢复原价`);
      return;
    }
    const v = await op.submit((key) => ({
      url: `/api/frontdesk/lines/${line.id}/discount`,
      body: { clientKey: key, ...(kind === 'price' ? { finalAmount } : { rate: rate! }), reason: reason.trim(), ...(needsGrant && grant ? { grantId: grant.grantId } : {}) },
      tagCodes: [visit.tag.code],
      summary: `「${line.name}」${kind === 'free' ? '赠送' : kind === 'rate' ? rateLabel(rate!) : '改价'}到 ${formatYuan(finalAmount!)}`,
      amount: list - finalAmount!,
    }));
    if (v) onDone(v, kind === 'free' ? `「${line.name}」已赠送` : `「${line.name}」现在收 ${formatYuan(finalAmount!)}`);
  };

  // 这一条展开时按键归它：数字选操作 / 选原因，回车确认，Esc 退一步。
  // 挂在 document 的捕获阶段（不是 window）：页面的认刷卡（deskCard.ts）在 window 的捕获阶段先收，
  // 认出是读卡器在打时它拦下的字和读卡器的回车就到不了这里，不会把这一步确认掉。
  // 也因为到不了这里，读卡器先漏进来的数字排上的「等一下再选」这里作废不了：由页面作废（window 捕获阶段见到别的键、
  // 读卡器的回车 restore 时都调 picker.cancel）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || authOpen || voidAuth) return;
      // 不接的时候连「等一下再选」也不动：页面那一问用的是同一个，回车要留给它
      if (!lineOpTakesKeys(box.current, e.target, document.querySelectorAll('[role="dialog"], [data-add-desk]'), asking)) return;
      const deferred = later.current!;
      // 数字键等着选的时候：回车马上选（这一下回车不再确认），别的键作废（多半是读卡器在打卡号）
      if (e.key === 'Enter' && deferred.flush()) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      deferred.cancel();
      const t = e.target as HTMLElement | null;
      const inNum = t === numRef.current;
      const inReason = t === reasonRef.current;
      if (e.key === 'Escape' || (e.key === 'ArrowLeft' && !inNum && !inReason)) {
        e.preventDefault();
        e.stopPropagation();
        if (busy) return;
        if (kind && !start) pick0();
        else onClose();
        return;
      }
      if (!kind) {
        const k = /^[1-9]$/.test(e.key) ? ops[Number(e.key) - 1] : undefined;
        if (k) {
          e.preventDefault();
          e.stopPropagation();
          deferred.schedule(() => pick(k));
        }
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        void submit();
      } else if (/^[1-9]$/.test(e.key) && !inNum && (!inReason || reason === '') && reasons[Number(e.key) - 1]) {
        e.preventDefault();
        e.stopPropagation();
        const r = reasons[Number(e.key) - 1]!;
        deferred.schedule(() => setReason(r));
      }
    };
    const pick0 = () => {
      op.clearError();
      setKind(null);
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  });

  return (
    <div ref={box} className="border-b border-line bg-paper-2 px-5 py-3" data-line-op={busy ? 'busy' : ''} data-testid="line-op">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[12.5px] font-bold text-ink-2">单项操作 · {line.name}</span>
        {ops.map((k, i) => (
          <button
            key={k}
            type="button"
            onClick={() => pick(k)}
            disabled={!!blockOf(k)}
            title={blockOf(k) ?? undefined}
            aria-pressed={kind === k}
            className={cn(
              'flex h-9 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold',
              kind === k ? 'border-pine bg-pine text-paper' : 'border-line bg-card text-ink-2 hover:border-line-strong',
              'disabled:opacity-40 disabled:hover:border-line',
            )}
            data-testid={`line-op-${k}`}
          >
            <Kbd>{i + 1}</Kbd> {OP_LABELS[k]}
          </button>
        ))}
        <span className="ml-auto text-[12px] text-ink-3">
          <Kbd>Esc</Kbd> 退一步
        </span>
      </div>

      {kind && (
        <div className="mt-3 space-y-2">
          {blocked ? (
            <Notice tone="warning" title={blocked} data-testid="line-op-blocked" />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {(kind === 'rate' || kind === 'price') && (
                  <label className="flex items-center gap-2 text-[13px] font-semibold whitespace-nowrap">
                    {kind === 'rate' ? '打几折' : '改成多少钱'}
                    <Input
                      ref={numRef}
                      value={text}
                      onChange={(e) => {
                        op.clearError();
                        setText(e.target.value);
                      }}
                      inputMode="decimal"
                      placeholder={kind === 'rate' ? '8 = 八折，8.5 = 八五折' : '折后价（元）'}
                      className="w-[190px]"
                      disabled={op.locked}
                      data-testid="line-op-number"
                    />
                  </label>
                )}
                {kind !== 'restore' && kind !== 'waive' && (
                  <label className="flex min-w-[220px] flex-1 items-center gap-2 text-[13px] font-semibold whitespace-nowrap">
                    原因
                    <Input
                      ref={reasonRef}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      maxLength={64}
                      placeholder={kind === 'void' || kind === 'free' ? '必填，按数字键快选' : '选填'}
                      disabled={op.locked}
                      data-testid="line-op-reason"
                    />
                  </label>
                )}
                <Button variant={kind === 'void' ? 'accent' : 'primary'} onClick={() => void submit()} disabled={!ready} data-testid="line-op-confirm">
                  {busy ? '正在处理…' : needsGrant && !grantOk ? '请授权人授权' : `确认${OP_LABELS[kind]}`} <Kbd>Enter</Kbd>
                </Button>
              </div>
              {kind !== 'restore' && kind !== 'waive' && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {reasons.slice(0, 9).map((r, i) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setReason(r)}
                      className={cn('h-8 rounded-full border px-2.5 text-[12.5px]', reason === r ? 'border-pine bg-pine-tint font-semibold text-pine' : 'border-line bg-card text-ink-2')}
                    >
                      <span className="num text-ink-3">{i + 1}</span> {r}
                    </button>
                  ))}
                </div>
              )}
              <p className="text-[12.5px] text-ink-3">
                {kind === 'void' &&
                  (dining
                    ? `退菜：出品单改成已退，扣过的沽清加回${addonText ? `，${addonText}一起退` : ''}。原价 ${formatYuan(list)}。小额直接退；超过小额上限、又不是你 ${selfMinutes} 分钟内点的，回车后请值班经理当场授权。`
                    : `退掉以后不算进应收，明细留着并写上原因和经办人。原价 ${formatYuan(list)}。`)}
                {kind === 'restore' && `恢复成原价 ${formatYuan(list)}，回车确认。`}
                {kind === 'waive' &&
                  `房费 ${formatYuan(waiveAmount)}${waiveAmount !== list ? '（这间房还没免的几行一起）' : ''}：系统把这间房客人的按摩加起来，到了今日过夜标准就免掉（记上按摩多少、标准多少、经办人），没到会说差多少、照收。回车确认。`}
                {discounting &&
                  (finalAmount !== null && !problem
                    ? `原价 ${formatYuan(list)} → 收 ${formatYuan(finalAmount)}，本项优惠 ${formatYuan(list - finalAmount)}。${manualPoolSummaryText({ tier, policy, baseCents: pool.baseCents, usedCents: otherUsedCents, nextTotalCents })}`
                    : `原价 ${formatYuan(list)}。你是${WCP_DISCOUNT_TIER_SHORT_LABELS[tier]}（${tierCapLabel(policy[tier])}）；${manualPoolSummaryText({ tier, policy, baseCents: pool.baseCents, usedCents: pool.usedCents, nextTotalCents: pool.usedCents })}`)}
              </p>
              {problem ? <Notice tone="error" title={problem} /> : tried && whyNot && <Notice tone="error" title={whyNot} data-testid="line-op-why" />}
              {needsGrant && (
                <Notice
                  tone={grantOk ? 'success' : 'warning'}
                  icon={<ShieldCheck className="size-4" />}
                  title={
                    grantOk && grant
                      ? `已由${grant.approverName}当场授权，${formatTime(grant.expiresAt)} 前有效，再按回车确认`
                      : `超过${WCP_DISCOUNT_TIER_SHORT_LABELS[tier]}限额（${tierCapLabel(policy[tier])}），${approverTiersLabel(policy, pool.baseCents, nextTotalCents)}，回车请当场授权`
                  }
                />
              )}
            </>
          )}
          <PendingPanel op={op} onResolved={(v) => onDone(v, '已处理')} />
          {op.state.phase === 'error' && <Notice tone="error" title={op.state.message} />}
          {voidError && <Notice tone="error" title={voidError} />}
        </div>
      )}

      {scope && (
        <AuthorizeDialog
          open={authOpen}
          request={{ purpose: 'line_discount', scope }}
          lines={[
            `手牌 ${visit.tag.code} · ${line.name} × ${line.quantity}`,
            `原价 ${formatYuan(list)} → 收 ${formatYuan(scope.finalAmount)}（本项优惠 ${formatYuan(list - scope.finalAmount)}）`,
            `统一总额池：可优惠原价总额 ${formatYuan(pool.baseCents)} · 加上本次合计 ${formatYuan(nextTotalCents)}（${effectiveDiscountRateText(pool.baseCents, nextTotalCents)}）`,
            approverTiersLabel(policy, pool.baseCents, nextTotalCents),
            `原因：${scope.reason || '没写'}`,
          ]}
          onClose={() => setAuthOpen(false)}
          onGranted={(g) => {
            setGrant(g);
            setAuthOpen(false);
            op.clearError();
          }}
        />
      )}
      {dining && (
        <AuthorizeDialog<LineVoidGrantRequest>
          open={voidAuth}
          request={{ purpose: 'line_void', scope: { lineId: line.id, amount: list, name: line.name, reason: reason.trim() } }}
          lines={[`手牌 ${visit.tag.code} · ${line.name} × ${line.quantity}`, `金额 ${formatYuan(list)}${addonText ? `（${addonText}一起退）` : ''}`, `原因：${reason.trim()}`]}
          onClose={() => setVoidAuth(false)}
          onGranted={(g) => {
            setVoidAuth(false);
            void sendVoid(g.grantId);
          }}
        />
      )}
    </div>
  );
}
