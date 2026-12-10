// 后台「餐饮 → 餐饮设置」的「分类在哪能点」（菜单配置第 3a 批，店主 2026-12-10 MC11、MC12，docs/MENU_CONFIG.md 第 3.8 节）：
// 行是点单分类（餐厅 · 餐饮、水吧 · 糖水、果吧……），列是分区；收费分区每格「能 / 不能」，自助分区「免费 / 不能点」。
// 没设过的格子按默认（收费分区都能点；自助分区餐厅的菜免费、水吧果吧不能点），和升级前一样；改过的格子标「改过」。
// 「收钱，记手牌」（自助桌上点要另收钱的菜）下一步做好记手牌以后才能选。只核对桌台点单与平板填了桌号的单，只刷手牌的单不看分区。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { accessLabel, effectiveAccess, SELECTABLE_ACCESS, type CategoryAccess, type CategoryRulesAdmin, type CategoryRulesInput } from '@shared/menu-rules';
import { api, errorMessage } from '../../lib/api';
import { useCan } from '../../lib/session';
import { cn, formatDateTime } from '../../lib/utils';
import { Badge, Button, Card, Notice, SectionTitle, Select, Skeleton } from '../../components/ui';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { useToast } from '../../components/Toast';

export const categoryRulesKey = ['admin', 'dining', 'categories'] as const;

type Draft = Record<string, Record<string, CategoryAccess>>;
type Slot = CategoryRulesAdmin['slots'][number];

export function CategoryRulesCard() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: categoryRulesKey, queryFn: () => api.get<CategoryRulesAdmin>('/api/admin/dining/categories') });
  const [draft, setDraft] = useState<Draft>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editable = can('catalog.manage') || can('dining.settings');
  if (!q.data) return <Skeleton className="h-40" />;
  const { zones, slots, rules } = q.data;

  /** 一格现在显示的值：改了没保存的 → 设过的 → 默认 */
  const valueOf = (zoneId: number, slot: (typeof slots)[number], buffet: boolean): CategoryAccess => draft[zoneId]?.[slot.key] ?? effectiveAccess(rules[zoneId]?.[slot.key], slot, buffet);
  const changedZones = zones.filter((z) => Object.entries(draft[z.id] ?? {}).some(([k, v]) => v !== effectiveAccess(rules[z.id]?.[k], slots.find((s) => s.key === k)!, z.buffet)));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      // 改过的分区整列提交（这一列的每一格都记成设过的）
      const body: CategoryRulesInput = { zones: changedZones.map((z) => ({ zoneId: z.id, cells: Object.fromEntries(slots.map((s) => [s.key, valueOf(z.id, s, z.buffet)])) })) };
      qc.setQueryData(categoryRulesKey, await api.put<CategoryRulesAdmin>('/api/admin/dining/categories', body));
      setDraft({});
      void qc.invalidateQueries({ queryKey: ['dining'] });
      toast({ tone: 'success', title: '分类在哪能点已保存' });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-5" data-testid="dining-category-rules">
      <SectionTitle>分类在哪能点</SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">
        每个点单分类在每个分区能不能点。收费分区选「能 / 不能」；开了自助餐的分区选「免费 / 不能点」（免费的照价记、自动折成 0）。没改过的按默认：收费分区都能点，自助分区餐厅的菜免费、水吧果吧不能点。
        只核对选了桌台点的单和平板填了桌号的单；只刷手牌、不知道坐在哪的单不看分区。
      </p>
      {zones.length === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed border-line-strong px-4 py-6 text-center text-[13px] text-ink-3">还没有分区：先在上面「分区」里加分区，再设各分区能点哪些分类。</p>
      ) : (
        <DataTable
          className="mt-4"
          testId="category-rules-table"
          rows={slots}
          rowKey={(s) => s.key}
          columns={[
            {
              key: 'slot',
              header: '点单分类',
              sticky: 'left',
              className: 'whitespace-nowrap',
              cell: (s) => <span className="text-[13.5px] font-semibold">{s.label}</span>,
            },
            ...zones.map(
              (z): DataColumn<Slot> => ({
                key: `zone-${z.id}`,
                className: 'whitespace-nowrap',
                header: (
                  <span className="inline-flex items-center gap-1.5">
                    <span className={cn('text-[13px] text-ink-2', !z.active && 'text-ink-3')}>{z.name}</span>
                    {z.buffet && <Badge tone="pine">自助餐</Badge>}
                    {!z.active && <Badge tone="clay">已停用</Badge>}
                  </span>
                ),
                cell: (s) => {
                  const v = valueOf(z.id, s, z.buffet);
                  const set = draft[z.id]?.[s.key] !== undefined || rules[z.id]?.[s.key] !== undefined;
                  return (
                    <span className="flex items-center gap-1.5">
                      <Select
                        fullWidth={false}
                        value={v}
                        disabled={!editable || busy}
                        onChange={(e) => setDraft((d) => ({ ...d, [z.id]: { ...d[z.id], [s.key]: e.target.value as CategoryAccess } }))}
                        className={cn('h-9 w-[6.5rem] text-[13px]', v === 'off' && 'text-clay')}
                        aria-label={`${s.label}在「${z.name}」`}
                        data-testid={`category-rule-${z.name}-${s.key}`}
                      >
                        {(SELECTABLE_ACCESS.includes(v) ? SELECTABLE_ACCESS : [...SELECTABLE_ACCESS, v]).map((a) => (
                          <option key={a} value={a}>
                            {accessLabel(a, z.buffet)}
                          </option>
                        ))}
                      </Select>
                      {!set && <span className="text-[12px] text-ink-3">默认</span>}
                    </span>
                  );
                },
              }),
            ),
          ]}
        />
      )}
      {editable && zones.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          {q.data.updatedAt && (
            <span className="mr-auto text-[12px] text-ink-3">
              最近 {formatDateTime(q.data.updatedAt)}
              {q.data.updatedBy ? ` · ${q.data.updatedBy}` : ''} 改过
            </span>
          )}
          {changedZones.length > 0 && (
            <Button variant="ghost" disabled={busy} onClick={() => setDraft({})}>
              不改了
            </Button>
          )}
          <Button variant="primary" loading={busy} disabled={changedZones.length === 0} onClick={() => void save()} data-testid="category-rules-save">
            保存分类在哪能点
          </Button>
        </div>
      )}
      {error && <Notice tone="error" title={error} className="mt-3" />}
    </Card>
  );
}
