// 收银台「整单调整」与操作记录里的撤销（8.3.30，店主 2026-12-03《发卡台与收银台优化 PRD》I17；docs/CASHIER_V8326.md 第 13 节）：
//   · F3 整单打折、F4 减免、抹零：先请经理当场授权，再记到服务端（挂在这次一起结的几张手牌上），刷新、换电脑都还在；
//     收款时自动带成一笔「优惠」，不再要授权；
//   · 结账前，记的人自己（或有更正权限的人）能撤销，要写原因；
//   · 操作记录分「本次收银 / 全部记录」，能撤的那几条（单项打折、整单调整）右边带「撤销」，不能撤的写明为什么；
//   · 记、撤销都带操作编号，没收到结果的照前台的「结果待确认」处理（页面上的 DeskPending）。

import { useState } from 'react';
import { Undo2 } from 'lucide-react';
import type { CheckoutPreview } from '@shared/checkout';
import type { FrontdeskOpLookup, VisitDetail, VisitHistoryEvent } from '@shared/frontdesk';
import { sortedVisitIds, type DiscountGrantRequest } from '@shared/grants';
import { formatYuan } from '@shared/money';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { useToast } from '../../components/Toast';
import { useSession } from '../../lib/session';
import { cn, formatTime } from '../../lib/utils';
import { useFrontdeskOp } from '../frontdesk/pending';
import { TRAIL_LABELS, type Ask, type StagedReduce } from './cashierDeskModel';

/** 收银台上要记的一条整单调整：rateBp = 整单打折收原价的万分之几（九折 9000），减免、抹零为空 */
export type ReduceDraft = { amount: number; reason: string; rateBp: number | null };

/** 整单打折按应收算出减多少（与服务端同一个算法） */
export const discountAmountOf = (base: number, rateBp: number) => base - Math.round((base * rateBp) / 10000);

export function useBillAdjust(o: {
  v: VisitDetail | null;
  /** 结账预览（这次一起结的几张的手牌号） */
  p: CheckoutPreview | undefined;
  /** 这次一起结的几张 */
  visitIds: number[];
  /** 记的时候的应收（已扣单项打折） */
  base: number | null;
  /** 现在这几张上记着的那一条（撤销用） */
  active: StagedReduce | null;
  askFor: (a: Omit<Ask, 'resolve'>) => Promise<string | null>;
  refreshTeam: (ids: number[]) => void;
}) {
  const toast = useToast();
  const staffName = useSession().staff.displayName;
  const visitId = o.v?.id ?? null;
  const tagCodes = (o.p?.visits ?? []).map((x) => x.tagCode);
  const refresh = () => o.refreshTeam(o.visitIds);
  const pick = (found: Extract<FrontdeskOpLookup, { found: true }>) => ('visit' in found ? found.visit : null);
  const addOp = useFrontdeskOp<VisitDetail>({ type: 'bill_adjustment', visitId, staffName, pick });
  const revokeOp = useFrontdeskOp<VisitDetail>({ type: 'bill_adjustment_revoke', visitId, staffName, pick });
  const [draft, setDraft] = useState<(ReduceDraft & { base: number; visitIds: number[]; tagCodes: string[] }) | null>(null);

  /** 记一条：先出授权框，授权好了再提交 */
  const stage = (d: ReduceDraft) => {
    if (o.base === null || !o.visitIds.length) return toast({ tone: 'info', title: '应收还没算出来，稍等' });
    setDraft({ ...d, base: o.base, visitIds: sortedVisitIds(o.visitIds), tagCodes });
  };
  const submit = async (d: NonNullable<typeof draft>, grantId: string) => {
    setDraft(null);
    const done = await addOp.submit((key) => ({
      url: '/api/frontdesk/bill-adjustments',
      body: { clientKey: key, visitIds: d.visitIds, kind: d.rateBp === null ? 'bill_waiver' : 'bill_discount', rateBp: d.rateBp, base: d.base, amount: d.amount, grantId },
      tagCodes: d.tagCodes,
      visitIds: d.visitIds,
      summary: `整单调整 ${d.reason} ${formatYuan(d.amount)}`,
      amount: d.amount,
    }));
    if (done) {
      refresh();
      toast({ tone: 'success', title: `${d.reason}，减 ${formatYuan(d.amount)} 记下了`, body: '收款时自动带上，不用再授权；要撤在操作记录里点「撤销」' });
    }
  };

  /** 撤销一条（要写原因） */
  const revoke = async (id: number, what: string) => {
    const reason =
      (
        await o.askFor({
          title: '撤销整单调整',
          prompt: `撤销「${what}」，为什么？（会记进操作记录）`,
          placeholder: '撤销原因',
          options: [
            { label: '客人不要了', value: '客人不要了' },
            { label: '记错了', value: '记错了' },
          ],
        })
      )?.trim() ?? '';
    if (!reason) return;
    if (reason.length < 2) return toast({ tone: 'error', title: '原因写清楚一点', body: '至少 2 个字' });
    const done = await revokeOp.submit((key) => ({
      url: `/api/frontdesk/bill-adjustments/${id}/revoke`,
      body: { clientKey: key, reason: reason.slice(0, 60) },
      tagCodes,
      visitIds: o.visitIds,
      summary: `撤销整单调整 ${what}（${reason.slice(0, 60)}）`,
      amount: null,
    }));
    if (done) {
      refresh();
      toast({ tone: 'success', title: '整单调整撤销了' });
    }
  };

  const dialog = draft && (
    <AuthorizeDialog<DiscountGrantRequest>
      open
      request={{ purpose: 'checkout_discount', scope: { visitIds: draft.visitIds, amount: draft.amount, reason: draft.reason } }}
      lines={[`手牌 ${draft.tagCodes.join('、')} · 应收 ${formatYuan(draft.base)}`, `${draft.reason}：减 ${formatYuan(draft.amount)}`]}
      onClose={() => setDraft(null)}
      onGranted={(g) => void submit(draft, g.grantId)}
    />
  );
  return {
    stage,
    revoke,
    /** 给命令与中栏用：给一条就记（先授权），null 就撤销现在这一条 */
    setReduce: (x: ReduceDraft | null) => (x ? stage(x) : o.active && void revoke(o.active.adjustmentId, o.active.reason)),
    dialog,
    pending: [
      { name: '整单调整', op: addOp },
      { name: '撤销整单调整', op: revokeOp },
    ],
  };
}

/** 服务端这几张手牌上的整单调整 → 收银台的「整单减免」（覆盖的正好是这几张的那一条；别的组合的不算，结账时服务端会拦） */
export function reduceOf(adjustments: CheckoutAdjustments, visitIds: number[], key: string): StagedReduce | null {
  const ids = sortedVisitIds(visitIds);
  const a = (adjustments ?? []).find((x) => x.visitIds.length === ids.length && x.visitIds.every((id, i) => id === ids[i]));
  return a ? { key, amount: a.amount, reason: a.reason, adjustmentId: a.id, approverName: a.approverName } : null;
}
type CheckoutAdjustments = CheckoutPreview['billAdjustments'];

/** 「本次收银」：最近一次反结账以后、跟收款有关的那几样 */
const CASHIER_KINDS: readonly VisitHistoryEvent['kind'][] = ['discount', 'adjust', 'deposit', 'lock', 'void', 'ticket', 'refund', 'request', 'close'];

/** 中栏「操作记录」：本次收银 / 全部记录，能撤的带「撤销」 */
export function CashierTrail({
  v,
  trail,
  me,
  canCorrect,
  onUndo,
}: {
  v: VisitDetail;
  /** 最新的在前 */
  trail: VisitHistoryEvent[];
  me: number;
  canCorrect: boolean;
  onUndo: (u: NonNullable<VisitHistoryEvent['undo']>, text: string) => void;
}) {
  const [all, setAll] = useState(false);
  const lastReopen = trail.find((h) => h.kind === 'reopen')?.at ?? '';
  const shown = all ? trail : trail.filter((h) => CASHIER_KINDS.includes(h.kind) && h.at >= lastReopen);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="bill-trail">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-5 py-2.5 text-[12.5px] text-ink-3">
        <span className="font-semibold text-ink-2">
          手牌 <span className="num">{v.tag.code}</span> 的操作记录，最新的在上面
        </span>
        <span className="flex overflow-hidden rounded-sm border border-line" role="tablist">
          {(
            [
              [false, '本次收银'],
              [true, '全部记录'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={label}
              type="button"
              role="tab"
              aria-selected={all === value}
              className={cn('px-2 py-0.5 text-[12.5px]', all === value ? 'bg-ink text-paper' : 'hover:bg-paper-2')}
              onClick={() => setAll(value)}
              data-testid={value ? 'trail-all' : 'trail-cashier'}
            >
              {label}
            </button>
          ))}
        </span>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {shown.map((h, i) => {
          const u = h.undo;
          const mine = u ? u.operatorId === me || canCorrect : false;
          return (
            <li key={i} className="flex items-baseline gap-3 border-b border-line px-5 py-2.5 text-[13.5px]" data-testid="trail-row">
              <span className="num w-[48px] shrink-0 text-[12.5px] text-ink-3">{formatTime(h.at)}</span>
              <span className="min-w-0 flex-1">
                <span className="font-semibold">{TRAIL_LABELS[h.kind] ?? '操作'}</span> · {h.text}
              </span>
              <span className="shrink-0 text-[12px] text-ink-3">{h.operatorName}</span>
              {u &&
                (u.revocable && mine ? (
                  <button
                    type="button"
                    className="flex shrink-0 items-center gap-1 rounded-sm border border-line px-1.5 text-[12px] hover:bg-paper-2"
                    onClick={() => onUndo(u, h.text)}
                    data-testid={`trail-undo-${u.target}-${u.id}`}
                  >
                    <Undo2 className="size-3" /> 撤销
                  </button>
                ) : (
                  <span className="shrink-0 text-[12px] text-ink-3" title={u.revocable ? '只有记这一笔的人或值班经理以上能撤' : u.why}>
                    {u.revocable ? '别人记的' : u.why}
                  </span>
                ))}
            </li>
          );
        })}
        {shown.length === 0 && (
          <li className="px-5 py-10 text-center text-[13px] text-ink-3">
            {all ? '这一单还没有操作。加单、退项、打折每一步都会记在这里。' : '这次收银还没有打折、减免、押金这些操作；看全部点「全部记录」。'}
          </li>
        )}
      </ul>
      <p className="shrink-0 border-t border-line px-5 py-2 text-[12px] text-ink-3">
        结账前，自己记的打折、整单调整点「撤销」就撤（不用经理）；收了钱的押金、预付要退走退押金；结了账的走反结账或退款单。<span className="ml-2">Esc 回到明细</span>
      </p>
    </div>
  );
}
