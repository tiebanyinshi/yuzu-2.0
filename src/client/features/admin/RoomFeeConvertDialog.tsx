// 价格总览的「从旧设置换算」（店主 2026-12-15，docs/ROOM_BILLING_1215.md 第 8 节、FJ47；第 2 批 2c）：
// 把每个房型的房间现在怎么收（价目表房间价格、按业态的房费、轰趴房的档、客房房型价）换成收费方案，店主一行一行核对、勾选后一次写进去。
// 原样换过来的先勾上；换的时候有改动的列出改了什么、不先勾；换不了的写原因、勾不了；跟现在一样的不用动。
// 写的时候带每个房型看到的版本号（PUT /api/admin/room-fee-plans），有一个刚被改过整批不写，重新换算再勾。
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ROOM_SOURCE_LABELS, type RoomCategoriesAdmin } from '@shared/room-center';
import type { FeeConvertPreview, FeeConvertRow, FeeConvertStatus } from '@shared/room-fee-convert';
import { feePlanText } from '@shared/room-fees';
import { api } from '../../lib/api';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, ConfirmCheck, Notice } from '../../components/ui';
import { useSaving } from './useSaving';
import { marked } from './listOps';

const STATUS: Record<FeeConvertStatus, { label: string; tone: 'moss' | 'yuzu' | 'clay' | 'neutral' }> = {
  ok: { label: '原样换过来', tone: 'moss' },
  diff: { label: '有改动', tone: 'yuzu' },
  none: { label: '换不了', tone: 'clay' },
  same: { label: '跟现在一样', tone: 'neutral' },
};

/** 一开始勾哪几行：原样换过来、还没设过收费的 */
const initiallyPicked = (rows: readonly FeeConvertRow[]) => new Set(rows.filter((r) => r.result.status === 'ok' && !r.current).map((r) => r.categoryId));
const pickable = (r: FeeConvertRow) => r.result.status === 'ok' || r.result.status === 'diff';

export function FeeConvertDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (d: RoomCategoriesAdmin) => void }) {
  const toast = useToast();
  const q = useQuery({ queryKey: ['admin', 'room-fee-plans', 'convert'], queryFn: () => api.get<FeeConvertPreview>('/api/admin/room-fee-plans/convert'), staleTime: 0, gcTime: 0 });
  const [picked, setPicked] = useState<Set<number> | null>(null);
  const [checked, setChecked] = useState(false);
  const { busy, error, setError, run } = useSaving();
  const rows = q.data?.rows;
  const chosen = useMemo(() => picked ?? (rows ? initiallyPicked(rows) : new Set<number>()), [picked, rows]);
  const chosenRows = (rows ?? []).filter((r) => chosen.has(r.categoryId) && pickable(r));
  const overwrite = chosenRows.filter((r) => r.current || r.result.status === 'diff');
  const toggle = (id: number, on: boolean) => {
    setPicked(marked(chosen, [id], on));
    setChecked(false);
  };
  const save = async () => {
    if (!chosenRows.length || (overwrite.length > 0 && !checked)) return;
    await run(async () => {
      const items = chosenRows.map((r) => ({ categoryId: r.categoryId, ...(r.version === null ? {} : { version: r.version }), ...r.result.plan! }));
      onSaved(await api.put<RoomCategoriesAdmin>('/api/admin/room-fee-plans', { note: '旧设置换算', items }));
      toast({ tone: 'success', title: `${items.length} 个房型的收费已写进去` });
      onClose();
    });
  };
  const reload = () => {
    setPicked(null);
    setChecked(false);
    setError(null);
    void q.refetch();
  };
  const columns: DataColumn<FeeConvertRow>[] = [
    {
      key: 'pick',
      header: <span className="sr-only">选</span>,
      cell: (r) => (
        <label className="-m-2 inline-flex p-2">
          <input
            type="checkbox"
            className="size-4 accent-pine"
            aria-label={`写进「${r.name}」`}
            checked={pickable(r) && chosen.has(r.categoryId)}
            disabled={!pickable(r)}
            onChange={(e) => toggle(r.categoryId, e.target.checked)}
            data-testid={`fee-convert-pick-${r.name}`}
          />
        </label>
      ),
    },
    {
      key: 'name',
      header: '房型',
      cell: (r) => (
        <span className="flex flex-col gap-1">
          <span className="font-semibold text-ink">{r.name}</span>
          <span className="text-[12px] text-ink-3">{ROOM_SOURCE_LABELS[r.source]}</span>
        </span>
      ),
    },
    {
      key: 'old',
      header: '现在怎么收',
      cell: (r) =>
        r.result.olds.length
          ? r.result.olds.map((t) => (
              <span key={t} className="block">
                {t}
              </span>
            ))
          : '—',
      cellClassName: 'max-w-[300px] whitespace-normal text-[13px] text-ink-2',
    },
    {
      key: 'plan',
      header: '换成',
      cell: (r) => (
        <span className="flex flex-col gap-1">
          <Badge tone={STATUS[r.result.status].tone} data-testid={`fee-convert-status-${r.name}`}>
            {STATUS[r.result.status].label}
          </Badge>
          {r.result.plan && <span className="text-ink">{feePlanText(r.result.plan)}</span>}
          {r.current && r.result.status !== 'same' && <span className="text-[12px] text-ink-3">现在设的：{feePlanText(r.current)}</span>}
        </span>
      ),
      cellClassName: 'max-w-[260px] whitespace-normal',
      cellTestId: (r) => `fee-convert-plan-${r.name}`,
    },
    {
      key: 'notes',
      header: '说明',
      cell: (r) =>
        r.result.notes.map((t) => (
          <span key={t} className="block">
            {t}
          </span>
        )),
      cellClassName: (r) => `max-w-[320px] whitespace-normal text-[13px] ${r.result.status === 'none' ? 'text-clay' : 'text-ink-2'}`,
      cellTestId: (r) => `fee-convert-notes-${r.name}`,
    },
  ];
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      width="max-w-5xl"
      title="从旧设置换算"
      description="把每个房型的房间现在怎么收房费换成收费方案。只换价格；开房时怎么问、为做按摩开的房不计费这几样照房型现在的。写进去以后结账仍照旧，门店打开「新房费计价」才按新的收。"
      footer={
        <>
          <span className="mr-auto self-center text-[13px] text-ink-2" data-testid="fee-convert-count">
            选了 {chosenRows.length} 个房型
          </span>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" size="lg" disabled={!chosenRows.length || (overwrite.length > 0 && !checked)} loading={busy} onClick={() => void save()} data-testid="fee-convert-save">
            写进 {chosenRows.length} 个房型
          </Button>
        </>
      }
    >
      <fieldset disabled={busy} className="space-y-3" data-testid="fee-convert-dialog">
        {error && (
          <Notice
            tone="error"
            data-testid="fee-convert-error"
            action={
              <Button size="sm" variant="secondary" onClick={reload} data-testid="fee-convert-reload">
                重新换算
              </Button>
            }
          >
            {error}
          </Notice>
        )}
        <Notice tone="info">
          新的算法与旧的有几处不一样（第 4 节）：做按摩开的房默认不收房费；下钟以后不自动收，前台点「开始计费」；按整小时，整点后几分钟内不加收；轰趴房开房选档、超时往上升一档。
          {q.data && !q.data.catalogOn && ' 房态中心「按导入的房间价格」关着，价目表里的房间价格、轰趴房的档现在不算数，这里也不按它们换。'}
        </Notice>
        {q.data?.notes.map((t) => (
          <Notice key={t} tone="warning">
            {t}
          </Notice>
        ))}
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(r) => r.categoryId}
          rowTestId={(r) => `fee-convert-row-${r.name}`}
          empty="还没有在用的房型"
          failed={q.isError}
          onRetry={() => void q.refetch()}
          retrying={q.isFetching}
          caption="旧设置换算"
          testId="fee-convert-table"
          tableClassName="min-w-[900px]"
        />
        {overwrite.length > 0 && (
          <ConfirmCheck checked={checked} onChange={setChecked} tone="clay">
            选的里面有 {overwrite.length} 个房型已经设过收费或换的时候有改动（{overwrite.map((r) => r.name).join('、')}），我一行一行看过了
          </ConfirmCheck>
        )}
      </fieldset>
    </Dialog>
  );
}
