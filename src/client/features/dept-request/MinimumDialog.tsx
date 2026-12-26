// 部门最低数量（店主 2026-12-25，docs/DEPT_ASSETS.md 第 7.2 节）：低于多少、补到多少、只提醒还是自动开申购单。
// 申购页和部门资产的单样详情共用：给部门和物料就行，自己取数。保存走「结果待确认」（dept_minimum）。

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MINIMUM_FILL_DAYS, MINIMUM_LOW_DAYS, MINIMUM_MODE_LABELS, suggestedMinimum, type DeptRequestItem, type DeptRequestOptions, type MinimumMode } from '@shared/dept-request';
import { formatQty, parseQty } from '@shared/quantity';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../components/Toast';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { Button, Field, Input, Notice, Segmented, Skeleton } from '../../components/ui';
import { useDeptSubmit } from '../dept-items/useDeptSubmit';
import { useInvalidateDeptItems } from '../dept-items/queries';

const MODES = (['notify', 'auto'] as const).map((value) => ({ value, label: MINIMUM_MODE_LABELS[value] }));

export function MinimumDialog({ departmentId, materialId, onClose }: { departmentId: number; materialId: number; onClose: () => void }) {
  const q = useQuery({
    queryKey: ['inv', 'dept-request', departmentId, materialId],
    queryFn: () => api.get<DeptRequestOptions>(`/api/erp/dept-request/options?dept=${departmentId}&material=${materialId}`),
  });
  const item = q.data?.items[0];
  if (item && q.data) return <MinimumForm key={item.minimum?.version ?? 0} item={item} options={q.data} onClose={onClose} />;
  return (
    <Dialog open onClose={onClose} title="最低数量" width="max-w-md">
      {q.data ? (
        <Notice tone="info" title="这样东西已经停用，不能设" />
      ) : q.error ? (
        <LoadFailed title="没有取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />
      ) : (
        <Skeleton className="h-40 w-full" />
      )}
    </Dialog>
  );
}

function MinimumForm({ item, options, onClose }: { item: DeptRequestItem; options: DeptRequestOptions; onClose: () => void }) {
  const { submit, busy, error } = useDeptSubmit('dept_minimum');
  const toast = useToast();
  const invalidate = useInvalidateDeptItems();
  const tip = suggestedMinimum(item);
  const start = item.minimum ?? tip;
  const [low, setLow] = useState(start ? formatQty(start.lowMilli).replaceAll(',', '') : '');
  const [fill, setFill] = useState(start ? formatQty(start.fillMilli).replaceAll(',', '') : '');
  const [mode, setMode] = useState<MinimumMode>(item.minimum?.mode ?? 'notify');
  const [days, setDays] = useState(item.freeDays === null ? '' : String(item.freeDays));
  const [daysError, setDaysError] = useState<string | null>(null);
  const lowMilli = parseQty(low, item.decimals);
  const fillMilli = parseQty(fill, item.decimals);
  const wrong = !lowMilli || !fillMilli ? '两个数量都要填' : fillMilli <= lowMilli ? '「补到多少」要比「低于多少」多' : null;
  const send = async (minimum: { lowMilli: number; fillMilli: number; mode: MinimumMode } | null) => {
    const ok = await submit({
      url: '/api/erp/dept-request/minimums',
      method: 'PUT',
      body: { departmentId: options.department.id, materialId: item.materialId, version: item.minimum?.version ?? 0, minimum },
      summary: `${options.department.name} · ${item.name}`,
      done: minimum ? '最低数量设好了' : '不再设最低数量',
    });
    if (ok) onClose();
  };
  const daysText = days.trim();
  const daysOk = daysText === '' || (/^\d+$/.test(daysText) && Number(daysText) >= 1 && Number(daysText) <= 365);
  const saveDays = async () => {
    setDaysError(null);
    try {
      await api.put(`/api/inventory/materials/${item.materialId}/request-free-days`, { days: daysText === '' ? null : Number(daysText) });
      toast({ tone: 'success', title: '免审批天数改好了' });
      await invalidate();
    } catch (e) {
      setDaysError(errorMessage(e));
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`最低数量：${item.name}`}
      description={options.department.name}
      width="max-w-md"
      footer={
        options.canSetMinimum ? (
          <>
            {item.minimum && (
              <Button variant="ghost" disabled={busy} onClick={() => void send(null)} data-testid="minimum-clear">
                不设了
              </Button>
            )}
            <Button variant="primary" loading={busy} disabled={!!wrong} onClick={() => void send({ lowMilli: lowMilli!, fillMilli: fillMilli!, mode })} data-testid="minimum-save">
              保存
            </Button>
          </>
        ) : undefined
      }
    >
      <div className="space-y-4 text-[13.5px]">
        <p className="text-ink-2">
          现有 {formatQty(item.onHandMilli)}
          {item.onTheWayMilli > 0 && `，在路上 ${formatQty(item.onTheWayMilli)}`} {item.inventoryUnit}
          {item.dailyMilli ? `，平均一天用 ${formatQty(item.dailyMilli)} ${item.inventoryUnit}` : '，最近没有用量'}
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Field label={`低于多少（${item.inventoryUnit}）`} htmlFor="minimum-low">
            <Input id="minimum-low" inputMode="decimal" value={low} disabled={!options.canSetMinimum} onChange={(e) => setLow(e.target.value)} data-testid="minimum-low" />
          </Field>
          <Field label={`补到多少（${item.inventoryUnit}）`} htmlFor="minimum-fill">
            <Input id="minimum-fill" inputMode="decimal" value={fill} disabled={!options.canSetMinimum} onChange={(e) => setFill(e.target.value)} data-testid="minimum-fill" />
          </Field>
        </div>
        {tip && (
          <p className="text-[12.5px] text-ink-3">
            按最近用量建议：低于 {formatQty(tip.lowMilli)}（够用 {MINIMUM_LOW_DAYS} 天）就补到 {formatQty(tip.fillMilli)}（够用 {MINIMUM_FILL_DAYS} 天）。
          </p>
        )}
        {options.canSetMinimum ? (
          <>
            <Segmented options={MODES} value={mode} onChange={setMode} ariaLabel="低了怎么办" />
            <p className="text-[12.5px] text-ink-3">
              {mode === 'auto' ? '每天早上算一次，低了自动开申购单，一个部门一天最多一张；太多的照样要总经办批。' : '每天早上算一次，低了发消息提醒主管，点开就能申购。'}
            </p>
            {wrong && (low || fill) && <p className="text-[12.5px] text-clay">{wrong}</p>}
          </>
        ) : (
          <p className="text-[12.5px] text-ink-3">最低数量由部门主管、库管或店主设。</p>
        )}
        {error && <Notice tone="error" title={error} />}
        {options.canSetFreeDays && (
          <div className="space-y-1.5 border-t border-line pt-4">
            <Field label="多少天的用量以内不用审批" htmlFor="free-days" hint="不填就照采购规则，所有部门都一样">
              <div className="flex gap-2">
                <Input id="free-days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} placeholder="照采购规则" data-testid="free-days" />
                <Button variant="secondary" disabled={!daysOk || daysText === (item.freeDays === null ? '' : String(item.freeDays))} onClick={() => void saveDays()} data-testid="free-days-save">
                  保存天数
                </Button>
              </div>
            </Field>
            {!daysOk && <p className="text-[12.5px] text-clay">填 1 到 365 的整数</p>}
            {daysError && <Notice tone="error" title={daysError} />}
          </div>
        )}
      </div>
    </Dialog>
  );
}
