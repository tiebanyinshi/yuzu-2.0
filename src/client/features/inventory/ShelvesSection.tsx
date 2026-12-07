// 货架档案（2026-12-07 库存入库优化，docs/INBOUND.md 第 2 节，IB3）：「库存 → 档案 → 货架」。
// 每个货架属于一个仓；入库时每行选仓库 + 货架。只新增、改说明、停用 / 启用（不删除：历史收货行还挂着）。
// 升级时物料档案里填过的「库位」已经作为总仓的货架导入。

import { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { SHELF_CODE_MAX, SHELF_NAME_MAX, type Shelf } from '@shared/inbound';
import { CENTRAL_WAREHOUSE_ID } from '@shared/inventory';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Badge, Button, Input, Select, Skeleton } from '../../components/ui';
import { useInvalidateInventory, useShelves, useWarehouses } from './queries';

export function ShelvesSection({ editable }: { editable: boolean }) {
  const shelves = useShelves(true);
  const warehouses = useWarehouses();
  const toast = useToast();
  const invalidate = useInvalidateInventory();
  const [warehouseId, setWarehouseId] = useState(CENTRAL_WAREHOUSE_ID);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const rows = useMemo(() => (shelves.data ?? []).filter((s) => s.warehouseId === warehouseId), [shelves.data, warehouseId]);

  const run = async (fn: () => Promise<unknown>, done?: () => void) => {
    setBusy(true);
    try {
      await fn();
      // 先清空输入再刷新列表：刷新期间接着录下一个货架，不会被清掉
      done?.();
      await invalidate();
    } catch (e) {
      toast({ tone: 'error', title: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  const update = (s: Shelf, p: Partial<Pick<Shelf, 'name' | 'active'>>) => run(() => api.put(`/api/inventory/shelves/${s.id}`, { code: s.code, name: s.name, active: s.active, ...p }));

  return (
    <div className="max-w-2xl">
      <p className="mb-3 text-[12.5px] text-ink-3">
        入库时每样物品要选放在哪个仓库、哪个货架（这个仓有货架档案时必选）。货架只停用不删除，入过库的单据照样查得到。升级时物料档案里填过的「库位」已经导入成总仓的货架。
      </p>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select value={warehouseId} onChange={(e) => setWarehouseId(Number(e.target.value))} fullWidth={false} className="h-9 text-[13px]" aria-label="仓库" data-testid="shelf-warehouse">
          {warehouses.data?.map((w) => (
            <option key={w.id} value={w.id}>
              {w.kind === 'central' ? `总仓 · ${w.name}` : w.name}
            </option>
          ))}
        </Select>
        <span className="text-[12.5px] text-ink-3">{rows.filter((s) => s.active).length} 个在用</span>
      </div>
      {shelves.isPending ? (
        <Skeleton className="h-32" />
      ) : shelves.isError && !shelves.data ? (
        <LoadFailed title="货架档案没取回来" onRetry={() => void shelves.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          art="leaf"
          title="这个仓还没有货架"
          description={editable ? '在下面添加，例如 J-1、冷库-2。' : '请维护档案的同事添加。'}
          className="rounded-lg border border-dashed border-line-strong py-8"
        />
      ) : (
        <ul className="divide-y divide-line/70 rounded-lg border border-line bg-card shadow-card" data-testid="shelf-list">
          {rows.map((s) => (
            <li key={s.id} className={cn('flex items-center gap-3 px-4 py-2.5', !s.active && 'opacity-55')}>
              <span className="num w-24 shrink-0 text-[14px] font-bold">{s.code}</span>
              {editable ? (
                <Input
                  defaultValue={s.name}
                  maxLength={SHELF_NAME_MAX}
                  placeholder="说明（选填）"
                  aria-label={`${s.code}的说明`}
                  className="h-9 flex-1 text-[13px]"
                  disabled={busy}
                  onBlur={(e) => {
                    if (e.target.value.trim() !== s.name) void update(s, { name: e.target.value.trim() });
                  }}
                />
              ) : (
                <span className="flex-1 text-[13px] text-ink-2">{s.name || '—'}</span>
              )}
              {!s.active && <Badge>已停用</Badge>}
              {editable && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void update(s, { active: !s.active })}>
                  {s.active ? '停用' : '启用'}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {editable && (
        <form
          className="mt-3 flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!code.trim()) return;
            void run(
              () => api.post('/api/inventory/shelves', { warehouseId, code: code.trim(), name: name.trim() }),
              () => {
                setCode('');
                setName('');
              },
            );
          }}
        >
          <Input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            maxLength={SHELF_CODE_MAX}
            placeholder="货架编码，如 J-1"
            aria-label="新货架编码"
            className="h-10 w-40"
            data-testid="shelf-code"
          />
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={SHELF_NAME_MAX} placeholder="说明（选填）" aria-label="新货架说明" className="h-10 min-w-0 flex-1" />
          <Button type="submit" variant="secondary" loading={busy} icon={<Plus className="size-4" />} data-testid="shelf-add">
            添加货架
          </Button>
        </form>
      )}
    </div>
  );
}
