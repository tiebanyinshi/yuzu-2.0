// MC1：全品类价目表新建按摩项目保存后，顺手勾选能做的技师（店主 2026-12-31 拍板）。
// 仅对具备 technician.manage 权限的账号弹出；同分类技师置顶排前面，独立小事务写入 technicians.skill_item_ids。

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Search } from 'lucide-react';
import { gradeCantDo, gradeLabel, TECH_TIER_LABELS, type TechnicianAdmin } from '@shared/technicians';
import type { PriceTier } from '@shared/catalog';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Input, Notice, Skeleton } from '../../components/ui';
import { DialogActions } from './formParts';

export interface QuickAssignTarget {
  itemId: number;
  itemName: string;
  roomGroupId: number | null;
  section: string;
  tiers: PriceTier[];
}

export function QuickAssignTechDialog({ target, onClose }: { target: QuickAssignTarget | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastId, setLastId] = useState<number | null>(null);

  if ((target?.itemId ?? null) !== lastId) {
    setLastId(target?.itemId ?? null);
    setPicked(new Set());
    setQ('');
    setError(null);
  }

  const techAdmin = useQuery({
    queryKey: ['admin', 'technicians'],
    queryFn: () => api.get<TechnicianAdmin>('/api/admin/technicians'),
    enabled: !!target,
  });

  const sorted = useMemo(() => {
    if (!target || !techAdmin.data) return [];
    const tierByGrade = techAdmin.data.rules.tierByGrade;
    const term = q.trim().toLowerCase();
    return techAdmin.data.technicians
      .filter((t) => t.active && t.listed)
      .map((t) => {
        const sameGroup = target.roomGroupId !== null && t.skillItems.some((s) => s.roomGroupId === target.roomGroupId);
        const cant = target.tiers.length > 0 && gradeCantDo(t.grade, target.tiers, tierByGrade);
        const already = t.allItems || t.skillItems.some((s) => s.id === target.itemId);
        return { t, sameGroup, cant, already };
      })
      .filter(({ t }) => !term || [t.techNo, t.name, t.nickname, t.kind].some((s) => s.toLowerCase().includes(term)))
      .sort((a, b) => Number(b.sameGroup) - Number(a.sameGroup) || a.t.sortOrder - b.t.sortOrder || a.t.id - b.t.id);
  }, [target, techAdmin.data, q]);

  if (!target) return null;

  const sameGroupSelectable = sorted.filter((x) => x.sameGroup && !x.cant && !x.already).map((x) => x.t.id);
  const toggle = (id: number) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const save = async () => {
    if (picked.size === 0) return onClose();
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ updated: number; total: number }>('/api/admin/technicians/assign-item', {
        itemId: target.itemId,
        technicianIds: [...picked],
      });
      void qc.invalidateQueries({ queryKey: ['admin', 'technicians'] });
      void qc.invalidateQueries({ queryKey: ['technician-admin'] });
      void qc.invalidateQueries({ queryKey: ['clockroom'] });
      toast({ tone: 'success', title: `已为 ${res.updated} 位技师开通「${target.itemName}」` });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      width="max-w-xl"
      title={`顺手勾选能做「${target.itemName}」的技师`}
      description={`新上架项目默认不会自动开通给技师（已设为「全店全能」的除外）。下面把同分类「${target.section}」技师排在最前面，勾选后马上能派钟。`}
      footer={
        <DialogActions
          busy={busy}
          onCancel={onClose}
          onConfirm={() => void save()}
          cancelLabel="暂不配置"
          label={picked.size > 0 ? `开通给这 ${picked.size} 位技师` : '完成'}
          testId="quick-assign-tech-save"
        />
      }
    >
      <div className="space-y-3" data-testid="quick-assign-tech-dialog">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜工号、名字、花名" className="h-9 pl-8" data-testid="quick-assign-tech-search" />
          </div>
          {sameGroupSelectable.length > 0 && (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setPicked((prev) => new Set([...prev, ...sameGroupSelectable]))} data-testid="quick-assign-same-group">
              全选同分类技师（{sameGroupSelectable.length}）
            </Button>
          )}
        </div>
        {error && <Notice tone="error" title={error} />}
        {techAdmin.isPending ? (
          <Skeleton className="h-40" />
        ) : techAdmin.isError ? (
          <Notice tone="error" title={errorMessage(techAdmin.error)} />
        ) : sorted.length === 0 ? (
          <p className="rounded-lg border border-line px-3 py-4 text-center text-[13px] text-ink-3">没有符合条件的在职挂牌技师。</p>
        ) : (
          <div className="max-h-80 divide-y divide-line/70 overflow-y-auto rounded-lg border border-line" data-testid="quick-assign-tech-list">
            {sorted.map(({ t, sameGroup, cant, already }) => {
              const checked = picked.has(t.id);
              return (
                <button
                  key={t.id}
                  type="button"
                  disabled={cant || already || busy}
                  onClick={() => toggle(t.id)}
                  data-testid={`quick-assign-tech-${t.techNo}`}
                  className={cn(
                    'flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-left text-[13.5px] transition-colors hover:bg-paper/60 disabled:cursor-not-allowed disabled:opacity-55',
                    checked && 'bg-pine-tint/60',
                  )}
                >
                  <span className={cn('flex size-5 shrink-0 items-center justify-center rounded border', checked || already ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-card')}>
                    {(checked || already) && <Check className="size-3.5" aria-hidden />}
                  </span>
                  <span className="num font-bold text-ink">{t.techNo} 号</span>
                  <span className="font-semibold text-ink">{t.name}</span>
                  {t.nickname && <span className="text-[12.5px] text-ink-3">（{t.nickname}）</span>}
                  <Badge tone="neutral">{gradeLabel(t.grade)}</Badge>
                  {sameGroup && <Badge tone="pine">同分类</Badge>}
                  {already && <span className="ml-auto text-[12px] text-ink-3">{t.allItems ? '全店全能已含' : '已开通'}</span>}
                  {!already && cant && <span className="ml-auto text-[12px] text-clay">无{TECH_TIER_LABELS[t.grade]}档价</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </Dialog>
  );
}
