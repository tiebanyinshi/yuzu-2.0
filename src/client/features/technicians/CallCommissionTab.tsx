// 技师管理 · 扩钟提成（技师项目与提成 12.08，docs/TECH_COMMISSION_1208.md 第 4.4 节）：按营业日列结账了的、按分钟算的扩钟明细，
// 建议金额 = 实际分钟 × 板块单价，状态「待确认」；有「门店设置」的改金额（与建议不同要写原因）、点「确认」。
// 确认只追加记录，同一条以最后一次为准；看「看提成」权限。确认带操作编号：原样重提拿回原来那一次，期间别人确认过的拒绝。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { CommissionCallHistory, CommissionCallList, CommissionCallRow } from '@shared/clockroom';
import { parseYuan } from '@shared/money';
import { api, errorMessage, isRejected } from '../../lib/api';
import { useSession } from '../../lib/session';
import { formatDateTime, uuid } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Input, Notice, Skeleton } from '../../components/ui';

const listKey = (from: string, to: string) => ['admin', 'commission-calls', from, to] as const;

function ConfirmRow({ row, canConfirm, onDone }: { row: CommissionCallRow; canConfirm: boolean; onDone: () => void }) {
  const toast = useToast();
  const [amount, setAmount] = useState(((row.confirmed ?? row.suggested) / 100).toFixed(2));
  const [reason, setReason] = useState(row.reason);
  // 同一份内容一个操作编号：超时、断网后原样重提不会多记；改了内容换一个
  const [clientKey, setClientKey] = useState(uuid);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<CommissionCallHistory[] | null>(null);
  const cents = parseYuan(amount);
  const needsReason = cents !== null && cents !== row.suggested && !reason.trim();
  const edit = (patch: { amount?: string; reason?: string }) => {
    if (patch.amount !== undefined) setAmount(patch.amount);
    if (patch.reason !== undefined) setReason(patch.reason);
    setClientKey(uuid());
    setError(null);
  };
  const confirm = async () => {
    if (cents === null) return;
    setBusy(true);
    setError(null);
    try {
      await api.post(`/api/admin/technicians/commission/calls/${row.lineId}/confirm`, { clientKey, amount: cents, reason: reason.trim(), previousId: row.reviewId });
      toast({ tone: 'success', title: '扩钟提成已确认', body: `${row.techNo} 号 ${row.technicianName} · ${row.itemName}` });
      setClientKey(uuid());
      onDone();
    } catch (e) {
      // 超时、断网、服务器出错：结果不确定，操作编号留着，原样再点「确认」拿回那一次的结果、不会多记
      setError(isRejected(e) ? errorMessage(e) : `结果待确认：${errorMessage(e)}。不要改金额，原样再点一次「确认」核对`);
    } finally {
      setBusy(false);
    }
  };
  const loadHistory = async () => {
    try {
      setHistory(await api.get<CommissionCallHistory[]>(`/api/admin/technicians/commission/calls/${row.lineId}/history`));
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <tr className="align-top" data-testid={`call-row-${row.lineId}`}>
      <td className="px-3 py-2 whitespace-nowrap">
        <div>{formatDateTime(row.checkoutAt)}</div>
        <div className="text-[11.5px] text-ink-4">
          {row.checkoutNo} · 手牌 {row.tagCode}
        </div>
      </td>
      <td className="px-3 py-2 whitespace-nowrap">
        {row.techNo} 号 {row.technicianName}
      </td>
      <td className="px-3 py-2">{row.itemName}</td>
      <td className="px-3 py-2 text-[12px] text-ink-3" data-testid="call-formula">
        {row.formula}
      </td>
      <td className="num px-3 py-2 text-right">
        <Money cents={row.suggested} />
      </td>
      <td className="px-3 py-2">
        {row.status === 'confirmed' ? (
          <Badge tone="moss">已确认 ¥{((row.confirmed ?? 0) / 100).toFixed(2)}</Badge>
        ) : (
          <Badge tone="ember" data-testid="call-pending">
            待确认
          </Badge>
        )}
        {row.reviewedBy && (
          <div className="mt-1 text-[11.5px] text-ink-4">
            {row.reviewedBy} · {row.reviewedAt && formatDateTime(row.reviewedAt)}
            {row.reason && ` · ${row.reason}`}
          </div>
        )}
        {row.reviewId && (
          <button type="button" className="mt-1 text-[11.5px] font-semibold text-lake underline-offset-2 hover:underline" onClick={() => void loadHistory()}>
            历次确认
          </button>
        )}
        {history && (
          <ul className="mt-1 space-y-0.5 text-[11.5px] text-ink-3">
            {history.map((h) => (
              <li key={h.id}>
                {formatDateTime(h.createdAt)} {h.createdByName} 确认 ¥{(h.confirmed / 100).toFixed(2)}（建议 ¥{(h.suggested / 100).toFixed(2)}）{h.reason && ` · ${h.reason}`}
              </li>
            ))}
          </ul>
        )}
      </td>
      {canConfirm && (
        <td className="px-3 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12.5px] text-ink-3">¥</span>
            <Input
              value={amount}
              inputMode="decimal"
              onChange={(e) => edit({ amount: e.target.value })}
              fullWidth={false}
              className="num h-8 w-24"
              aria-label={`${row.techNo} 号 ${row.itemName} 确认金额`}
              data-testid="call-amount"
            />
            <Input
              value={reason}
              maxLength={100}
              placeholder={needsReason ? '与建议不同，写原因' : '原因（选填）'}
              onChange={(e) => edit({ reason: e.target.value })}
              fullWidth={false}
              className="h-8 w-40"
              aria-label={`${row.techNo} 号 ${row.itemName} 原因`}
              data-testid="call-reason"
            />
            <Button size="sm" variant="primary" loading={busy} disabled={cents === null || needsReason} onClick={() => void confirm()} data-testid="call-confirm">
              确认
            </Button>
          </div>
          {cents === null && <p className="mt-1 text-[11.5px] text-clay">金额不正确</p>}
          {error && <p className="mt-1 text-[11.5px] text-clay">{error}</p>}
        </td>
      )}
    </tr>
  );
}

export function CallCommissionTab() {
  const session = useSession();
  const qc = useQueryClient();
  const [from, setFrom] = useState(session.today);
  const [to, setTo] = useState(session.today);
  const [onlyPending, setOnlyPending] = useState(true);
  const q = useQuery({
    queryKey: listKey(from, to),
    queryFn: () => api.get<CommissionCallList>(`/api/admin/technicians/commission/calls?from=${from}&to=${to}`),
    enabled: !!from && !!to,
  });
  const rows = (q.data?.rows ?? []).filter((r) => !onlyPending || r.status === 'pending');
  return (
    <Card className="p-5" data-testid="call-commission">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-[15px] font-bold">扩钟提成</h2>
        <Input type="date" value={from} max={session.today} onChange={(e) => setFrom(e.target.value)} fullWidth={false} className="h-9 w-[150px]" aria-label="从" />
        <span className="text-ink-4">至</span>
        <Input type="date" value={to} max={session.today} onChange={(e) => setTo(e.target.value)} fullWidth={false} className="h-9 w-[150px]" aria-label="到" />
        <label className="flex items-center gap-1.5 text-[13px] text-ink-2">
          <input type="checkbox" checked={onlyPending} onChange={(e) => setOnlyPending(e.target.checked)} />
          只看待确认
        </label>
      </div>
      <p className="mt-2 text-[12.5px] text-ink-3">
        按分钟算提成的版本里，扩钟按「实际分钟 × 板块单价」算建议金额；报表与提成导出里，还没确认的按建议金额算、另列「其中待确认」，确认了按确认金额算。反结账的按同一金额冲回。
      </p>
      {q.data && (
        <div className="mt-3 flex flex-wrap gap-4 text-[13px]" data-testid="call-totals">
          <span>
            待确认 {q.data.totals.pending} 条 · <Money cents={q.data.totals.pendingAmount} />
          </span>
          <span className="text-ink-3">
            已确认 {q.data.totals.confirmed} 条 · <Money cents={q.data.totals.confirmedAmount} />
          </span>
        </div>
      )}
      {q.data && !q.data.canConfirm && <Notice tone="info" title="只能看：确认扩钟提成要「修改经营规则设置」权限（默认店主）" className="mt-3" />}
      <div className="mt-3">
        {q.isPending ? (
          <Skeleton className="h-40" />
        ) : q.isError ? (
          <LoadFailed title="扩钟提成没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} testId="call-commission-failed" />
        ) : rows.length === 0 ? (
          <EmptyState title={onlyPending ? '没有待确认的扩钟' : '这段时间没有按分钟算的扩钟'} />
        ) : (
          <div className="scroll-thin overflow-x-auto rounded-lg border border-line">
            <table className="w-full min-w-[900px] text-[13px]">
              <thead className="bg-paper-2/70 text-left text-[12px] font-bold text-ink-3">
                <tr>
                  <th className="px-3 py-1.5">结账</th>
                  <th className="px-3 py-1.5">技师</th>
                  <th className="px-3 py-1.5">项目</th>
                  <th className="px-3 py-1.5">计算式</th>
                  <th className="px-3 py-1.5 text-right">建议金额</th>
                  <th className="px-3 py-1.5">状态</th>
                  {q.data!.canConfirm && <th className="px-3 py-1.5">确认金额</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-line/70">
                {rows.map((r) => (
                  <ConfirmRow key={`${r.lineId}:${r.reviewId ?? 0}`} row={r} canConfirm={q.data!.canConfirm} onDone={() => void qc.invalidateQueries({ queryKey: ['admin', 'commission-calls'] })} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Card>
  );
}
