// 按留好的发货（店主 2026-12-25「部门下申购单，然后仓库下单即可」，docs/DEPT_ASSETS.md 第 7 节）：
// 库存「物料发配记录」最上面，按申购一张一张列出已经留好的，点一下开一张部门领料单、马上生效，部门签收。
// 要少发、分几次发的在下面的明细里单独发。走「结果待确认」（request_dispatch）。

import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Truck } from 'lucide-react';
import type { DispatchBoard, DispatchRow } from '@shared/dispatch';
import { formatQty } from '@shared/quantity';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp, useErpRecorded } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { formatDateTime, uuid } from '../../lib/utils';
import { useToast } from '../../components/Toast';
import { Button, Card, Notice } from '../../components/ui';
import { HoldAdjustDialog, TakeHeldDialog, takenHolds } from './holds';

const shipUrl = (requestId: number) => `/api/inventory/dispatch/requests/${requestId}/ship`;
/** 留好的换成申请行的单位（留货按整包装，除得尽） */
const heldInUnit = (r: DispatchRow) => (r.unitMode === 'purchase' && r.factorMilli ? Math.floor((r.heldMilli! * 1000) / r.factorMilli) : r.heldMilli!);

export function ShipPanel() {
  const q = useQuery({ queryKey: ['inv', 'dispatch', 'ship'], queryFn: () => api.get<DispatchBoard>('/api/inventory/dispatch?tab=open') });
  const ready = (q.data?.rows ?? []).filter((r) => r.status === 'ready' && (r.heldMilli ?? 0) > 0 && r.unitMode !== null);
  const groups = new Map<number, DispatchRow[]>();
  for (const r of ready) groups.set(r.requestId, [...(groups.get(r.requestId) ?? []), r]);
  if (groups.size === 0) return null;
  return (
    <Card className="space-y-3 p-4" data-testid="ship-panel">
      <div>
        <h2 className="text-[15px] font-bold">留好了，等着发（{groups.size} 张）</h2>
        <p className="text-[12.5px] text-ink-3">货已经按提交先后留给他们了，备好点「发货」就开领料单。</p>
      </div>
      <ul className="divide-y divide-line">
        {[...groups.values()].map((rows) => (
          <ShipRow key={rows[0]!.requestId} rows={rows} />
        ))}
      </ul>
    </Card>
  );
}

function ShipRow({ rows }: { rows: DispatchRow[] }) {
  const first = rows[0]!;
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const unsettled = useErpRecorded(['request_dispatch']).some((op) => op.url === shipUrl(first.requestId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [taking, setTaking] = useState<ReturnType<typeof takenHolds>>(null);
  const [adjust, setAdjust] = useState<DispatchRow | null>(null);
  const send = async (takeHeldReason?: string) => {
    setBusy(true);
    setError(null);
    const key = uuid();
    try {
      const r = await sendErpOp<{ doc: { docNo: string } }>({
        key,
        type: 'request_dispatch',
        url: shipUrl(first.requestId),
        body: { clientKey: key, lines: rows.map((l) => ({ lineId: l.lineId, qtyMilli: heldInUnit(l) })), ...(takeHeldReason ? { takeHeldReason } : {}) },
        summary: `发货 ${first.docNo} 给${first.departmentName}`,
        staffName: session.staff.displayName,
        staffId: session.staff.id,
      });
      toast({ tone: 'success', title: `已发给${first.departmentName}`, body: `领料单 ${r.doc.docNo}，等部门签收` });
      setTaking(null);
    } catch (e) {
      const holds = takenHolds(e);
      if (holds) setTaking(holds);
      else if (e instanceof UncertainError) toast({ tone: 'info', title: '结果待确认', body: '网络中断，请在页面顶部查回结果、按原内容重新提交或确认作废。' });
      else setError(errorMessage(e));
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ['inv'] });
    }
  };
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0" data-testid={`ship-${first.requestId}`}>
      <div className="min-w-0 flex-1 basis-60 space-y-1">
        <p className="text-[14px]">
          <b>{first.departmentName}</b>{' '}
          <Link to={`/erp/requests?request=${first.requestId}`} className="num text-[12.5px] font-semibold text-pine hover:underline">
            {first.docNo}
          </Link>
          <span className="text-[12.5px] text-ink-3">
            {' '}
            · {first.requesterName} · {formatDateTime(first.submittedAt)}
          </span>
        </p>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
          {rows.map((l) => (
            <li key={l.lineId}>
              {l.name}{' '}
              <span className="num font-semibold">
                {formatQty(heldInUnit(l))} {l.unit}
              </span>
              {heldInUnit(l) < l.pendingMilli && <span className="text-ink-3">（还差 {formatQty(l.pendingMilli - heldInUnit(l))}）</span>}{' '}
              <button type="button" className="min-h-8 px-1 text-[12.5px] font-semibold text-lake hover:underline" onClick={() => setAdjust(l)} data-testid={`ship-adjust-${l.lineId}`}>
                调整
              </button>
            </li>
          ))}
        </ul>
        {unsettled && <p className="text-[12.5px] text-clay">上一次发货还没确认结果：先在页面顶部查回、重新提交或确认作废。</p>}
        {error && <Notice tone="error" title={error} />}
      </div>
      <Button variant="primary" icon={<Truck className="size-4" />} loading={busy} disabled={unsettled} onClick={() => void send()} data-testid={`ship-send-${first.requestId}`}>
        发货
      </Button>
      {taking && <TakeHeldDialog holds={taking} busy={busy} onClose={() => setTaking(null)} onConfirm={(reason) => void send(reason)} />}
      {adjust && adjust.materialId !== null && <HoldAdjustDialog materialId={adjust.materialId} lineId={adjust.lineId} onClose={() => setAdjust(null)} />}
    </li>
  );
}
