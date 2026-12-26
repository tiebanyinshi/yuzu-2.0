// 退储值的退回明细（老办法与按每笔充值退共用）：每一行按原收款方式退、扫码与银行卡填退款单号，期初这些没有原收款的选方式；
// 线上充值的那一行可以交给门店系统原路退回；退现金的选钱箱。
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { RefundShiftOptions } from '@shared/checkout';
import { PAYMENT_METHOD_LABELS, PAYMENT_METHODS, type PaymentMethod } from '@shared/labels';
import { onlineRoutable, REFUND_SOURCE_LABELS, refundRefRequired, type RefundPlanLine, type RefundRoute } from '@shared/member-refunds';
import { api } from '../../lib/api';
import { Money } from '../../components/Money';
import { Badge, Field, Input, Select } from '../../components/ui';

/** 每一行的退款方式与退款单号（充值的方式固定是原收款方式；期初、合并转入的员工选）；线上充值的那一行还可以交给门店系统原路退回 */
interface LineDraft {
  method: PaymentMethod;
  ref: string;
  route: RefundRoute;
}
const lineKey = (l: RefundPlanLine) => `${l.source}:${l.id}`;

/** 退回明细的填写：草稿、缺什么、提交时的内容 */
export function useRefundLines(memberId: number, planLines: readonly RefundPlanLine[] | undefined, onlineRoute: boolean) {
  const [drafts, setDrafts] = useState<Record<string, LineDraft>>({});
  const [drawer, setDrawer] = useState<number | null>(null);
  const drawers = useQuery({ queryKey: ['member-refund-drawers'], queryFn: () => api.get<RefundShiftOptions>(`/api/members/${memberId}/refund-drawers`) });
  useEffect(() => {
    if (drawer === null && drawers.data?.suggested) setDrawer(drawers.data.suggested);
  }, [drawers.data, drawer]);
  // 线上充值的那一行：原路退回开着时默认交给门店系统；没开（或刚关掉）的一律员工退、填退款单号
  const autoOk = (l: RefundPlanLine) => onlineRoute && onlineRoutable(l);
  const fresh = (l: RefundPlanLine): LineDraft => ({ method: l.method ?? 'cash', ref: '', route: autoOk(l) ? 'mp_auto' : 'manual' });
  const lines = useMemo(
    () =>
      (planLines ?? []).map((l) => {
        const d = drafts[lineKey(l)] ?? fresh(l);
        return { ...l, auto: autoOk(l), draft: { ...d, route: autoOk(l) ? d.route : ('manual' as const) } };
      }),
    [planLines, onlineRoute, drafts],
  );
  const hasCash = lines.some((l) => l.draft.method === 'cash');
  const missingRef = lines.some((l) => l.draft.route === 'manual' && refundRefRequired(l.draft.method) && l.draft.ref.trim().length < 2);
  return {
    lines,
    hasCash,
    missingRef,
    ready: !missingRef && (!hasCash || drawer !== null),
    drawer,
    setDrawer,
    drawers: drawers.data?.shifts ?? [],
    setDraft: (l: RefundPlanLine, patch: Partial<LineDraft>) => setDrafts((d) => ({ ...d, [lineKey(l)]: { ...(d[lineKey(l)] ?? fresh(l)), ...patch } })),
    /** 提交的明细与钱箱 */
    body: {
      lines: lines.map((l) => ({ source: l.source, id: l.id, method: l.draft.method, amount: l.amount, ref: l.draft.route === 'mp_auto' ? '' : l.draft.ref.trim(), route: l.draft.route })),
      ...(hasCash && drawer !== null ? { refundShiftId: drawer } : {}),
    },
  };
}
type RefundLinesState = ReturnType<typeof useRefundLines>;

export function RefundLineList({ state, onlineRoute, title, disabled }: { state: RefundLinesState; onlineRoute: boolean; title: string; disabled?: boolean }) {
  const { lines, setDraft } = state;
  return (
    <div className="rounded-md ring-1 ring-line" data-testid="member-refund-lines">
      <p className="border-b border-line px-3 py-2 text-[12.5px] font-semibold text-ink-3">{title}</p>
      <ul className="divide-y divide-line/70">
        {lines.map((l, i) => (
          <li key={lineKey(l)} className="grid gap-2 px-3 py-2.5 text-[13px] sm:grid-cols-[1fr_auto]" data-testid={`member-refund-line-${i}`}>
            <div className="min-w-0">
              <p className="font-semibold text-ink">
                {REFUND_SOURCE_LABELS[l.source]} {l.source !== 'carry' && <span className="num">{l.docNo}</span>}
                <span className="ml-1 font-normal text-ink-3">{l.date}</span>
                {l.channel === 'mp' && (
                  <Badge tone="lake" className="ml-1">
                    小程序
                  </Badge>
                )}
              </p>
              <p className="text-[12.5px] text-ink-3">
                退 <Money cents={l.amount} />
                {l.method ? ` · 原收款方式 ${PAYMENT_METHOD_LABELS[l.method]}` : ' · 没有原收款方式，请选退款方式'}
              </p>
              {onlineRoutable(l) && (
                <p className="text-[12px] text-ink-3" data-testid={`member-refund-route-hint-${i}`}>
                  {l.draft.route === 'mp_auto'
                    ? '门店系统会自动原路退回到顾客的微信，不用去商户平台'
                    : onlineRoute
                      ? '已在小程序的微信支付商户平台退过：填那边的退款单号，门店系统不会再退'
                      : '线上充值：请在小程序的微信支付商户平台原路退回后填退款单号'}
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {l.method === null && (
                <Select
                  aria-label="退款方式"
                  value={l.draft.method}
                  disabled={disabled}
                  onChange={(e) => setDraft(l, { method: e.target.value as PaymentMethod })}
                  data-testid={`member-refund-method-${i}`}
                >
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {PAYMENT_METHOD_LABELS[m]}
                    </option>
                  ))}
                </Select>
              )}
              {l.auto && (
                <Select aria-label="怎么退" value={l.draft.route} disabled={disabled} onChange={(e) => setDraft(l, { route: e.target.value as RefundRoute })} data-testid={`member-refund-route-${i}`}>
                  <option value="mp_auto">门店系统原路退回</option>
                  <option value="manual">已在商户平台退过</option>
                </Select>
              )}
              {l.draft.route === 'manual' && refundRefRequired(l.draft.method) && (
                <Input
                  aria-label={l.draft.method === 'other' ? '怎么退的' : '退款单号'}
                  placeholder={l.draft.method === 'other' ? '写明怎么退的' : '商户后台的退款单号'}
                  value={l.draft.ref}
                  maxLength={64}
                  disabled={disabled}
                  onChange={(e) => setDraft(l, { ref: e.target.value })}
                  data-testid={`member-refund-ref-${i}`}
                />
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 退现金从哪个钱箱退；没有现金不显示 */
export function RefundDrawerField({ state, disabled }: { state: RefundLinesState; disabled?: boolean }) {
  if (!state.hasCash) return null;
  return (
    <Field label="现金从哪个钱箱退" htmlFor="member-refund-drawer" hint="所选钱箱当班的班次：退的现金从它的应有现金里减">
      <Select
        id="member-refund-drawer"
        value={state.drawer ?? ''}
        disabled={disabled}
        onChange={(e) => state.setDrawer(e.target.value ? Number(e.target.value) : null)}
        data-testid="member-refund-drawer"
      >
        <option value="">请选择钱箱</option>
        {state.drawers.map((s) => (
          <option key={s.id} value={s.id}>
            {s.drawerName ?? s.staffName} · {s.shiftNo}
            {s.mine ? '（我的）' : ''}
          </option>
        ))}
      </Select>
    </Field>
  );
}
