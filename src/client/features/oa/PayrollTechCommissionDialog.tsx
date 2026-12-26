// OA 工资表草稿批次「一键拉取选定月份已结账技师提成」（店主 2026-12-22 技师 0→1 断点 4）：
//   · 先预览该月已结账技师提成明细、标出未绑 OA 账号或不在本月发薪名单的技师、警示待确认扩钟金额；
//   · 选定目标金额列后一键写入草稿工资表（对在职但尚未在表中的员工自动补行），系统仍不算工资，由人事核对实发列。

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Coins } from 'lucide-react';
import { formatYuan } from '@shared/money';
import { formatPayslipValue, monthLabel, type PayrollTechCommissionMatched, type PayrollTechCommissionPreview, type PayrollTechCommissionPullResult } from '@shared/oa-payroll';
import { api, errorMessage } from '../../lib/api';
import { useSubmit } from '../../lib/useSubmit';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Field, Notice, Options, Select, Skeleton } from '../../components/ui';

export function PayrollTechCommissionDialog({ batchId, month, title, onClose, onPulled }: { batchId: number; month: string; title: string; onClose: () => void; onPulled: () => void }) {
  const toast = useToast();
  const q = useQuery({
    queryKey: ['oa', 'payroll', 'batch', batchId, 'tech-commission-preview'],
    queryFn: () => api.get<PayrollTechCommissionPreview>(`/api/oa/payroll/batches/${batchId}/tech-commission/preview`),
  });
  const [pickedFieldKey, setPickedFieldKey] = useState<string | null>(null);
  const [overwriteNonEmpty, setOverwriteNonEmpty] = useState(true);
  const { busy, submit: run } = useSubmit((e) => toast({ tone: 'error', title: '拉取没有办成', body: errorMessage(e) }));

  const preview = q.data;
  const fieldKey = pickedFieldKey ?? preview?.recommendedFieldKey ?? preview?.moneyFields[0]?.key ?? '';
  const selectedField = preview?.moneyFields.find((f) => f.key === fieldKey) ?? null;

  const submit = async () => {
    if (!fieldKey || !preview) return;
    await run(async () => {
      const res = await api.post<PayrollTechCommissionPullResult>(`/api/oa/payroll/batches/${batchId}/tech-commission/pull`, {
        fieldKey,
        overwriteNonEmpty,
      });
      const addedText = res.addedSlipCount > 0 ? `，其中自动补行 ${res.addedSlipCount} 人` : '';
      const skipText = res.skippedCount > 0 ? `，跳过已有金额 ${res.skippedCount} 人` : '';
      toast({
        tone: 'success',
        title: `已写入「${res.fieldLabel}」共 ${res.updatedCount} 人`,
        body: `合计 ${formatYuan(res.totalCents)}${addedText}${skipText}。系统不算工资，请继续核对应发、实发列。`,
      });
      onPulled();
      onClose();
    });
  };

  const columns: DataColumn<PayrollTechCommissionMatched>[] = [
    { key: 'empNo', header: 'OA 工号', cell: (m) => m.empNo ?? '—', className: 'whitespace-nowrap' },
    {
      key: 'name',
      header: '员工',
      cell: (m) => (
        <span className="whitespace-nowrap">
          <span className="font-semibold text-ink">{m.staffName}</span>
          <span className="ml-1.5 text-[12px] text-ink-3">{m.departmentName}</span>
        </span>
      ),
    },
    { key: 'techNos', header: '技师牌号', cell: (m) => m.techNos.join('、'), className: 'whitespace-nowrap' },
    { key: 'clocks', header: '钟数', numeric: true, cell: (m) => m.clocks },
    {
      key: 'commission',
      header: '本月已结账提成',
      numeric: true,
      cell: (m) => (
        <div>
          <span className="font-bold text-pine">{formatYuan(m.commissionCents)}</span>
          {m.clocks === 0 && m.commissionCents === 0 && <div className="text-[12px] text-ink-3">当月结账已全部冲回归零</div>}
          {m.pendingCallCents !== 0 && <div className="text-[12px] text-ember">含待确认扩钟 {formatYuan(m.pendingCallCents)}</div>}
        </div>
      ),
    },
    {
      key: 'existing',
      header: '当前列原值',
      numeric: true,
      cell: (m) => (selectedField ? formatPayslipValue(selectedField, m.existingValues[selectedField.key] ?? null) : '—'),
    },
    {
      key: 'flag',
      header: '写入方式',
      cell: (m) => {
        const curVal = selectedField ? (m.existingValues[selectedField.key] ?? null) : null;
        if (!m.inBatch) return <Badge tone="lake">将自动补行</Badge>;
        if (curVal !== null && !overwriteNonEmpty) return <Badge tone="neutral">保留原值跳过</Badge>;
        if (curVal !== null) return <Badge tone="yuzu">覆盖原值</Badge>;
        return <Badge tone="pine">直接写入</Badge>;
      },
    },
  ];

  return (
    <Dialog
      open
      onClose={onClose}
      width="max-w-4xl"
      title={
        <span className="inline-flex items-center gap-2">
          <Coins className="size-5 text-pine" aria-hidden />
          拉取技师提成 · {monthLabel(month)}
        </span>
      }
      description={`从技师提成系统汇总「${title}」对应月份（含反结账冲回）的已结账提成，写入草稿工资表指定金额列`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={!preview || !fieldKey || preview.matched.length === 0} onClick={() => void submit()} data-testid="payroll-pull-submit">
            确认写入草稿表（{preview?.matched.length ?? 0} 人）
          </Button>
        </>
      }
    >
      {q.isPending ? (
        <Skeleton className="h-64" />
      ) : q.isError || !preview ? (
        <LoadFailed title="技师提成预览没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-4 rounded-lg border border-line bg-paper/50 p-3.5">
            <Field label="写入到工资表哪一列（金额列）" className="min-w-[220px] flex-1">
              {preview.moneyFields.length === 0 ? (
                <p className="text-[13px] font-semibold text-clay">当前工资表模板里没有「金额」类型的字段，无法写入。</p>
              ) : (
                <Select value={fieldKey} onChange={(e) => setPickedFieldKey(e.target.value)} data-testid="payroll-pull-field">
                  <Options of={preview.moneyFields} value={(f) => f.key} label={(f) => `${f.label}${f.net ? '（实发列）' : ''}`} />
                </Select>
              )}
            </Field>
            <label className="flex h-10 cursor-pointer items-center gap-2 text-[13px] font-medium text-ink">
              <input
                type="checkbox"
                className="size-4 accent-[var(--color-pine)]"
                checked={overwriteNonEmpty}
                onChange={(e) => setOverwriteNonEmpty(e.target.checked)}
                data-testid="payroll-pull-overwrite"
              />
              覆盖该列已有金额（不勾则仅填入空白单元格）
            </label>
          </div>

          <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 text-[13px] text-ink-2" data-testid="payroll-pull-summary">
            <span>
              统计时段：
              <b className="text-ink">
                {preview.from} 至 {preview.to}
              </b>
            </span>
            <span>
              可写入员工：<b className="num text-[16px] text-ink">{preview.matched.length}</b> 人
            </span>
            <span>
              可写入提成合计：<b className="num text-[16px] text-pine">{formatYuan(preview.matchedTotalCents)}</b>
            </span>
          </div>

          {preview.pendingCallCount > 0 && (
            <Notice tone="warning" title={`存在 ${preview.pendingCallCount} 笔待确认扩钟提成（合计 ${formatYuan(preview.pendingCallTotalCents)}）`} data-testid="payroll-pull-pending-call">
              当前预览与写入暂按系统建议金额计入；建议发薪前先在「技师提成 → 扩钟复核」确认最终金额后再重新拉取一次。
            </Notice>
          )}

          {preview.unlinked.length > 0 && (
            <Notice tone="warning" title={`有 ${preview.unlinked.length} 位技师有已结账提成（合计 ${formatYuan(preview.unlinkedTotalCents)}）未能自动匹配`} data-testid="payroll-pull-unlinked">
              <p className="mb-1.5">以下技师本次不会自动写入工资表，请绑定 OA 员工账号或人工核对补录：</p>
              <ul className="space-y-1 text-[12.5px]">
                {preview.unlinked.map((u) => (
                  <li key={u.technicianId}>
                    <b>
                      {u.techNo} 号 {u.techName}
                    </b>
                    （{u.storeName} · {u.clocks} 钟 · {formatYuan(u.commissionCents)}）：{u.reason}
                  </li>
                ))}
              </ul>
            </Notice>
          )}

          <DataTable
            columns={columns}
            rows={preview.matched}
            rowKey={(m) => m.staffId}
            rowTestId={(m) => `payroll-pull-row-${m.staffId}`}
            empty="该月没有匹配到可写入的已结账技师提成"
            emptyDescription="请核对本月是否已有已结账技师钟单，以及技师是否已在名册中绑定在职 OA 员工账号"
            testId="payroll-pull-table"
          />
        </div>
      )}
    </Dialog>
  );
}
