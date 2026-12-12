// 采购商城「我的采购需求」详情里的核库结果（店主 2026-12-12 ES38，docs/ERP_SUPPLY_1209.md 第 20 节）：
//   · 挂着物品的行写总仓现在有多少、核库怎么处理的（领用、平替、转采购）；
//   · 核库的人（采购，ES39）提议了平替的，提单人、部门主管或店主在这里直接答复「就用平替」或「不用，照原来买」，不用再去 ERP 的需求单；
//     接口照旧 POST /api/erp/requests/:id/lines/:lineId/substitute（与 ERP 需求单的答复同一条，操作编号 request_stock，走「结果待确认」）。

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Warehouse, X } from 'lucide-react';
import { formatQty } from '@shared/quantity';
import type { MallRequest, MallRequestLine } from '@shared/mall';
import type { SubstituteAnswerResult } from '@shared/requests';
import { errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { cn, uuid } from '../../lib/utils';
import { useToast } from '../../components/Toast';
import { Badge, Button, Notice } from '../../components/ui';

/** 平替答复的地址：商城页面顶上的「结果待确认」按它认这一类 */
export const SUBSTITUTE_URL_RE = /^\/api\/erp\/requests\/\d+\/lines\/\d+\/substitute$/;

const SUB_STATE: Record<NonNullable<NonNullable<MallRequestLine['stock']>['substitute']>['state'], { label: string; tone: 'pine' | 'yuzu' | 'neutral' }> = {
  pending: { label: '平替待你们确认', tone: 'yuzu' },
  accepted: { label: '用平替', tone: 'pine' },
  declined: { label: '不用平替，照原来买', tone: 'neutral' },
  expired: { label: '平替没答复，照原来买', tone: 'neutral' },
  failed: { label: '平替没领成，照原来买', tone: 'neutral' },
};

/** 一行的核库情况；没挂物品（自主申请）的、还没到核库的不写 */
export function MallLineStock({ r, l }: { r: MallRequest; l: MallRequestLine }) {
  const s = l.stock;
  const c = l.centralStock;
  // 还没核：待审核里（等主管确认、待核库）写总仓现有，部门心里有数
  const showCentral = !!c && !s && r.status === 'submitted';
  if (!s && !showCentral) return null;
  return (
    <div className="space-y-1.5 text-[12.5px]" data-testid={`shop-line-stock-${l.lineNo}`}>
      {showCentral && c && (
        <p className="flex flex-wrap items-center gap-x-1.5 text-ink-3">
          <Warehouse className="size-3.5 shrink-0" aria-hidden />
          仓库现有
          <span className={cn('num font-semibold', c.stockMilli > 0 ? 'text-pine' : 'text-ink-3')}>
            {formatQty(Math.max(0, c.stockMilli))} {c.inventoryUnit}
          </span>
          {c.stockMilli <= 0 && r.stockCheck === 'pending' && <span>· 采购核库时看有没有能平替的</span>}
        </p>
      )}
      {s && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          {s.decision === 'issue' && (
            <>
              <Badge tone="pine">{s.issuedQtyMilli >= l.qtyMilli ? '仓库有货，整行领用' : '仓库有货，部分领用'}</Badge>
              <span className="num text-ink-2">
                已领 {formatQty(s.issuedQtyMilli)} {l.unit}
                {s.issuedQtyMilli < l.qtyMilli && `，剩下 ${formatQty(l.qtyMilli - s.issuedQtyMilli)} ${l.unit} 转采购`}
              </span>
            </>
          )}
          {s.decision === 'substitute' && s.substitute && (
            <>
              <Badge tone={SUB_STATE[s.substitute.state].tone}>{SUB_STATE[s.substitute.state].label}</Badge>
              <span className="text-ink-2">
                推荐平替「{s.substitute.materialName}」×{' '}
                <span className="num">
                  {formatQty(s.substitute.qtyMilli)} {s.substitute.unit}
                </span>
              </span>
            </>
          )}
          {s.decision === 'purchase' && <Badge tone="neutral">仓库没有，转采购</Badge>}
          {s.issueDoc && <span className="num font-semibold text-ink-2">领料单 {s.issueDoc.docNo}</span>}
          {s.issueDoc?.voided && <span className="font-semibold text-clay">领料单已冲销，这一行没有领用</span>}
          <span className="text-ink-3">· {s.decidedByName}</span>
        </p>
      )}
      <SubstituteAnswer r={r} l={l} />
    </div>
  );
}

/** 部门答复平替：同意就从总仓领用平替品；不用就照原来买（总仓不够了这一行改成转采购，CK15） */
function SubstituteAnswer({ r, l }: { r: MallRequest; l: MallRequestLine }) {
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<'yes' | 'no' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sub = l.stock?.decision === 'substitute' ? l.stock.substitute : null;
  if (!r.can.answerSubstitute || !sub || sub.state !== 'pending') return null;
  const answer = async (accept: boolean) => {
    setBusy(accept ? 'yes' : 'no');
    setError(null);
    const key = uuid();
    try {
      const res = await sendErpOp<SubstituteAnswerResult>({
        key,
        type: 'request_stock',
        url: `/api/erp/requests/${r.id}/lines/${l.id}/substitute`,
        body: { clientKey: key, accept },
        summary: `采购商城 · ${r.docNo} 第 ${l.lineNo} 行 · ${accept ? '用平替' : '不用平替'}`,
        staffName: session.staff.displayName,
        staffId: session.staff.id,
      });
      if (res.outcome === 'failed') toast({ tone: 'error', title: '平替没领成', body: res.message ?? '总仓不够了，这一行改成转采购' });
      else toast({ tone: 'success', title: res.outcome === 'accepted' ? '已用平替，领料单已生效' : '不用平替，这一行照原来买' });
    } catch (e) {
      if (e instanceof UncertainError) toast({ tone: 'info', title: '结果待确认', body: '在页面顶部查回、原样重提或确认作废' });
      else setError(errorMessage(e));
    } finally {
      await qc.invalidateQueries({ queryKey: ['shop'] });
      setBusy(null);
    }
  };
  return (
    <div className="space-y-1.5 rounded-md border border-yuzu/40 bg-yuzu-tint/40 px-3 py-2" data-testid={`shop-substitute-${l.lineNo}`}>
      <p className="text-ink-2">
        「{l.name}」仓库没有或不够，{l.stock?.decidedByName || '采购'} 推荐用「<span className="font-semibold">{sub.materialName}</span>」×{' '}
        <span className="num font-semibold">
          {formatQty(sub.qtyMilli)} {sub.unit}
        </span>{' '}
        平替：同意就从总仓领给你们；不用就照原来买。
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          icon={<X className="size-4" />}
          loading={busy === 'no'}
          disabled={busy !== null}
          onClick={() => void answer(false)}
          data-testid={`shop-substitute-no-${l.lineNo}`}
        >
          不用，照原来买
        </Button>
        <Button size="sm" icon={<Check className="size-4" />} loading={busy === 'yes'} disabled={busy !== null} onClick={() => void answer(true)} data-testid={`shop-substitute-yes-${l.lineNo}`}>
          就用平替
        </Button>
      </div>
      {error && <Notice tone="error" title={error} />}
    </div>
  );
}
