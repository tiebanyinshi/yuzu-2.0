// 后台「餐饮 → 档口与出品」的自助餐托盘（8.3.89，docs/KITCHEN_OVERVIEW.md 第 2.2 节）：加托盘、停用 / 重新启用（不删，历史照常显示）。
// 托盘在后厨总览上一格一个，楼面点「低了」、后厨点「补满了」。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { MAX_TRAY_NAME, type BuffetTray } from '@shared/kitchen-overview';
import { api, errorMessage } from '../../lib/api';
import { composing } from '../../lib/keymap';
import { useCan } from '../../lib/session';
import { cn } from '../../lib/utils';
import { Badge, Button, Card, Field, Input, SectionTitle, Skeleton } from '../../components/ui';

const key = ['admin', 'dining', 'trays'] as const;

export function BuffetTraysCard() {
  const can = useCan();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: key, queryFn: () => api.get<BuffetTray[]>('/api/admin/dining/trays') });
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | 'new' | null>(null);
  const editable = can('catalog.manage') || can('dining.settings');
  if (!q.data) return <Skeleton className="h-32" />;

  const save = async (target: 'new' | BuffetTray, body: { name: string; sortOrder: number; active: boolean }) => {
    setBusy(target === 'new' ? 'new' : target.id);
    setError(null);
    try {
      const next = target === 'new' ? await api.post<BuffetTray[]>('/api/admin/dining/trays', body) : await api.put<BuffetTray[]>(`/api/admin/dining/trays/${target.id}`, body);
      qc.setQueryData(key, next);
      if (target === 'new') setName('');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const add = () => {
    const n = name.trim();
    if (!n) return setError('请填托盘名，例如「红烧肉」「水果」');
    void save('new', { name: n, sortOrder: q.data.length, active: true });
  };

  return (
    <Card className="p-5" data-testid="dining-trays">
      <SectionTitle>自助餐托盘</SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">自助餐台上的每个托盘一条。后厨总览上一格一个：楼面看到快空了点「低了」，后厨补好了点「补满了」。不用的停用（不删，记录照常留着）。</p>
      {editable && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <Field label="托盘名" htmlFor="tray-name" error={error} className="min-w-[12rem] flex-1">
            <Input
              id="tray-name"
              value={name}
              maxLength={MAX_TRAY_NAME}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !composing(e)) {
                  e.preventDefault();
                  add();
                }
              }}
              enterKeyHint="done"
              data-testid="dining-tray-name"
            />
          </Field>
          <Button icon={<Plus className="size-4" />} loading={busy === 'new'} onClick={add} data-testid="dining-tray-add">
            加托盘
          </Button>
        </div>
      )}
      {q.data.length === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed border-line-strong px-4 py-6 text-center text-[13px] text-ink-3">还没有托盘。不用自助餐的店不用加。</p>
      ) : (
        <ul className="mt-4 flex flex-wrap gap-2">
          {q.data.map((t) => (
            <li key={t.id} className={cn('flex items-center gap-2 rounded-full border border-line py-1 pr-1 pl-3', !t.active && 'bg-paper-2/60 opacity-70')} data-testid={`dining-tray-${t.name}`}>
              <span className="text-[13.5px] font-semibold">{t.name}</span>
              {!t.active && <Badge tone="clay">已停用</Badge>}
              {editable && (
                <Button size="sm" variant="ghost" loading={busy === t.id} onClick={() => void save(t, { name: t.name, sortOrder: t.sortOrder, active: !t.active })}>
                  {t.active ? '停用' : '启用'}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
