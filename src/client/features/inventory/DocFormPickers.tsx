import { useInvDocs, useUsual } from './queries';
import { useState } from 'react';
import type { InvDocSummary, Material } from '@shared/inventory';
import { Button, Field, Input, Select } from '../../components/ui';
import { formatQty } from '@shared/quantity';
import { ListPlus } from 'lucide-react';
import { Qty } from './parts';
import { cn } from '../../lib/utils';

// ───────────────────────── 辅助选择 ─────────────────────────

export function SourcePicker({
  type,
  value,
  onChange,
  disabled,
  className,
}: {
  type: 'issue' | 'receipt';
  value: number | null;
  onChange: (id: number | null) => void;
  disabled?: boolean;
  className?: string;
}) {
  const docs = useInvDocs({ type, status: 'confirmed' });
  const [q, setQ] = useState('');
  const list = (docs.data ?? []).filter((d: InvDocSummary) => !d.priceFix && (!q || `${d.docNo} ${d.partyName ?? ''} ${d.summary}`.includes(q.trim())));
  return (
    <Field label={type === 'issue' ? '原领料单' : '原收货单'} className={className} hint={value ? undefined : '只列出已生效的单据'}>
      <div className="flex gap-2">
        <Input
          fullWidth={false}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="单号 / 部门 / 物料"
          aria-label="搜索原单"
          disabled={disabled}
          className="h-10 w-40 shrink-0 text-[13px]"
        />
        <Select value={value ?? ''} onChange={(e) => onChange(Number(e.target.value) || null)} disabled={disabled} aria-label="选择原单" className="min-w-0 flex-1">
          <option value="">{docs.isPending ? '加载中…' : `选择（${list.length}）`}</option>
          {list.map((d) => (
            <option key={d.id} value={d.id}>
              {d.docNo} · {d.docDate.slice(5)} · {d.partyName ?? ''} · {d.summary}
            </option>
          ))}
        </Select>
      </div>
    </Field>
  );
}

export function UsualChips({
  departmentId,
  materials,
  taken,
  onAdd,
  disabled,
}: {
  departmentId: number | null;
  materials: Map<number, Material>;
  taken: Set<number>;
  onAdd: (m: Material, qty: number) => void;
  disabled?: boolean;
}) {
  const usual = useUsual(departmentId);
  const items = (usual.data ?? []).map((u) => ({ ...u, m: materials.get(u.materialId) })).filter((u) => u.m && !taken.has(u.materialId));
  if (!departmentId || items.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <span className="text-[12px] font-semibold text-ink-3">常用</span>
      {items.slice(0, 6).map((u) => (
        <button
          key={u.materialId}
          type="button"
          disabled={disabled}
          onClick={() => onAdd(u.m!, u.lastQtyMilli)}
          title={`上次领料 ${formatQty(u.lastQtyMilli)} ${u.m!.inventoryUnit}，点击按上次数量加入`}
          className="tap relative flex h-7 items-center gap-1 rounded-full border border-line-strong bg-card px-2.5 text-[12.5px] font-semibold text-ink-2 hover:border-pine hover:text-pine"
        >
          <ListPlus className="size-3.5" />
          {u.m!.name}
          <Qty milli={u.lastQtyMilli} unit={u.m!.inventoryUnit} className="text-ink-3" />
        </button>
      ))}
    </div>
  );
}

/** 盘点库位（2026-12-09 需求 8）：「全部」或点选几个库位（多选）；空字符串是没填库位的物料 */
export function CountLocationPicker({
  options,
  value,
  disabled,
  onChange,
  outside,
  onDropOutside,
}: {
  options: string[];
  value: string[];
  disabled: boolean;
  onChange: (next: string[]) => void;
  outside: number;
  onDropOutside: () => void;
}) {
  const chip = (on: boolean) =>
    cn('tap relative h-8 rounded-full border px-3 text-[13px] font-semibold transition-colors', on ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-card text-ink-2 hover:border-ink-3');
  const toggle = (loc: string) => onChange(value.includes(loc) ? value.filter((v) => v !== loc) : [...value, loc].sort());
  return (
    <div className="space-y-2" data-testid="count-locations">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="盘点库位">
        <button type="button" aria-pressed={value.length === 0} disabled={disabled} onClick={() => onChange([])} className={chip(value.length === 0)} data-testid="count-location-all">
          全部库位
        </button>
        {options.map((loc) => (
          <button
            key={loc || '__none__'}
            type="button"
            aria-pressed={value.includes(loc)}
            disabled={disabled}
            onClick={() => toggle(loc)}
            className={chip(value.includes(loc))}
            data-testid={`count-location-${loc || 'none'}`}
          >
            {loc || '没填库位'}
          </button>
        ))}
      </div>
      {outside > 0 && (
        <p className="flex flex-wrap items-center gap-2 text-[12.5px] font-semibold text-clay">
          已经加进来的有 {outside} 行不在选的库位里
          <Button size="sm" variant="secondary" disabled={disabled} onClick={onDropOutside} data-testid="count-location-drop">
            去掉这 {outside} 行
          </Button>
        </p>
      )}
    </div>
  );
}

export function CountFillMenu({ materials, taken, onAdd }: { materials: Material[]; taken: Set<number>; onAdd: (list: Material[]) => void }) {
  const tracked = materials.filter((m) => m.tracked && m.active && !taken.has(m.id));
  const categories = [...new Set(tracked.map((m) => m.category || '未分类'))];
  if (tracked.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-[12px] font-semibold text-ink-3">带出物料</span>
      <button type="button" onClick={() => onAdd(tracked)} className="tap relative h-7 rounded-full bg-pine px-3 text-[12.5px] font-bold text-paper hover:bg-pine-hover">
        全部 {tracked.length}
      </button>
      {categories.map((c) => (
        <button
          key={c}
          type="button"
          onClick={() => onAdd(tracked.filter((m) => (m.category || '未分类') === c))}
          className="tap relative h-7 rounded-full border border-line-strong bg-card px-2.5 text-[12.5px] font-semibold text-ink-2 hover:border-pine hover:text-pine"
        >
          {c}
        </button>
      ))}
    </div>
  );
}
