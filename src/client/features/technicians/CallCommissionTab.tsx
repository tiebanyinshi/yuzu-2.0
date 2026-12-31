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
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Money } from '../../components/Money';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Input, Notice } from '../../components/ui';

const listKey = (from: string, to: string) => ['admin', 'commission-calls', from, to] as const;

function StatusCell({ row }: { row: CommissionCallRow }) {
  const [history, setHistory] = useState<CommissionCallHistory[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadHistory = async () => {
    try {
      setHistory(await api.get<CommissionCallHistory[]>(`/api/admin/technicians/commission/calls/${row.lineId}/history`));
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <div>
      {row.status === 'confirmed' ? (
        <Badge tone="moss">已确认 ¥{((row.confirmed ?? 0) / 100).toFixed(2)}</Badge>
      ) : (
        <Badge tone="ember" data-testid="call-pending">
          待确认
        </Badge>
      )}
      {row.reviewedBy && (
        <div className="mt-1 text-[12px] text-ink-4">
          {row.reviewedBy} · {row.reviewedAt && formatDateTime(row.reviewedAt)}
          {row.reason && ` · ${row.reason}`}
        </div>
      )}
      {row.reviewId && !history && (
        <button type="button" className="mt-1 min-h-8 text-[12px] font-semibold text-lake underline-offset-2 hover:underline" onClick={() => void loadHistory()}>
          历次确认
        </button>
      )}
      {history && (
        <ul className="mt-1 space-y-0.5 text-[12px] text-ink-3">
          {history.map((h) => (
            <li key={h.id}>
              {formatDateTime(h.createdAt)} {h.createdByName} 确认 ¥{(h.confirmed / 100).toFixed(2)}（建议 ¥{(h.suggested / 100).toFixed(2)}）{h.reason && ` · ${h.reason}`}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="mt-1 text-[12px] text-clay">{error}</p>}
    </div>
  );
}

function ConfirmCell({ row, onDone }: { row: CommissionCallRow; onDone: () => void }) {
  const toast = useToast();
  const [amount, setAmount] = useState(((row.confirmed ?? row.suggested) / 100).toFixed(2));
  const [reason, setReason] = useState(row.reason);
  // 同一份内容一个操作编号：超时、断网后原样重提不会多记；改了内容换一个
  const [clientKey, setClientKey] = useState(uuid);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
  return (
    <div>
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
      {cents === null && <p className="mt-1 text-[12px] text-clay">金额不正确</p>}
      {error && <p className="mt-1 text-[12px] text-clay">{error}</p>}
    </div>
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
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['admin', 'commission-calls'] });
    void qc.invalidateQueries({ queryKey: ['technician-admin', 'performance'] });
    void qc.invalidateQueries({ queryKey: ['reports', 'technicians'] });
  };
  const columns: DataColumn<CommissionCallRow>[] = [
    {
      key: 'checkout',
      header: '结账',
      className: 'whitespace-nowrap',
      cell: (r) => (
        <>
          <div>{formatDateTime(r.checkoutAt)}</div>
          <div className="text-[12px] text-ink-4">
            {r.checkoutNo} · 手牌 {r.tagCode}
          </div>
        </>
      ),
    },
    { key: 'tech', header: '技师', className: 'whitespace-nowrap', cell: (r) => `${r.techNo} 号 ${r.technicianName}` },
    { key: 'item', header: '项目', cell: (r) => r.itemName },
    { key: 'formula', header: '计算式', cellClassName: 'text-[12px] text-ink-3', cellTestId: () => 'call-formula', cell: (r) => r.formula },
    { key: 'suggested', header: '建议金额', numeric: true, cell: (r) => <Money cents={r.suggested} /> },
    { key: 'status', header: '状态', cell: (r) => <StatusCell row={r} /> },
    ...(q.data?.canConfirm ? [{ key: 'confirm', header: '确认金额', cell: (r: CommissionCallRow) => <ConfirmCell key={`${r.lineId}:${r.reviewId ?? 0}`} row={r} onDone={refresh} /> }] : []),
  ];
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
        按板块（按分钟或按钟固定）算提成的版本里，扩钟建议金额 = 板块提成（实际分钟 × 单价 或 钟数 × 固定单价）+ 扩钟提成（如后台配置）；报表、提成导出与汤崎 OA
        技师手机端里，还没确认的按建议金额算、另列「其中待确认」，确认了按确认金额算。反结账的按同一金额冲回。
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
      <DataTable
        className="mt-3"
        testId="call-table"
        caption="扩钟提成"
        tableClassName="min-w-[900px]"
        rows={q.isError ? [] : q.data ? rows : undefined}
        failed={q.isError}
        onRetry={() => void q.refetch()}
        retrying={q.isFetching}
        failedTitle="扩钟提成没取回来"
        empty={onlyPending ? '没有待确认的扩钟' : '这段时间没有按板块算的扩钟'}
        rowKey={(r) => `${r.lineId}:${r.reviewId ?? 0}`}
        rowTestId={(r) => `call-row-${r.lineId}`}
        columns={columns}
      />
    </Card>
  );
}
