// 提交前写清这次要不要审批、总仓有没有货（店主 2026-12-25 DA7，docs/DEPT_ASSETS.md 第 7 节）。
// 只读测算，填好数量停一下再查；提交时服务端在锁里按同一份代码重算，以那时为准。

import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { formatQty } from '@shared/quantity';
import type { RequestRoutePreview } from '@shared/request-route';
import { api } from '../../lib/api';
import { Field, Input, Notice } from '../../components/ui';

export interface RouteLineInput {
  materialId: number | null;
  qtyMilli: number;
  unit: string;
  name?: string;
}

export function useRoutePreview(lines: RouteLineInput[], departmentId: number | null) {
  const text = JSON.stringify({ departmentId, lines });
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const t = setTimeout(() => setSettled(text), 400);
    return () => clearTimeout(t);
  }, [text]);
  const body = JSON.parse(settled) as { departmentId: number | null; lines: RouteLineInput[] };
  const q = useQuery({
    queryKey: ['inv', 'route-preview', settled],
    queryFn: () => api.post<RequestRoutePreview>('/api/erp/requests/route-preview', body),
    enabled: body.lines.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
  return lines.length ? (q.data ?? null) : null;
}

/** 一句话说清要不要审批；超量的列出来并要写原因 */
export function RouteNotice({ preview, reason, onReason, disabled }: { preview: RequestRoutePreview | null; reason: string; onReason: (v: string) => void; disabled?: boolean }) {
  if (!preview || preview.route === 'standard') return null;
  if (preview.route === 'auto') {
    return (
      <p className="text-[13px] font-semibold text-pine" data-testid="route-auto">
        这次不用审批，提交后仓库直接发货，没货的转采购。
      </p>
    );
  }
  const over = preview.items.filter((i) => i.over);
  return (
    <div className="space-y-3" data-testid="route-over">
      <Notice tone="warning" title="要的比较多，要总经办批">
        <ul className="space-y-0.5">
          {over.map((i) => (
            <li key={i.materialId}>
              {i.name}：现有 {formatQty(i.onHandMilli)}
              {i.onTheWayMilli > 0 && `、在路上 ${formatQty(i.onTheWayMilli)}`}、这次要 {formatQty(i.wantMilli)} {i.inventoryUnit}，够用 {i.coverDays} 天（{i.freeDays} 天以内不用审批）
            </li>
          ))}
        </ul>
      </Notice>
      <Field label="为什么要这么多" htmlFor="over-reason">
        <Input id="over-reason" value={reason} maxLength={200} disabled={disabled} onChange={(e) => onReason(e.target.value)} placeholder="例如：国庆备货" data-testid="over-reason" />
      </Field>
    </div>
  );
}
