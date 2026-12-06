// 后台「餐饮 → 档口与出品」的备菜清单（8.4.2，docs/KITCHEN_OVERVIEW.md 第 2.4 节）：每样备菜做好以后能放多久；加、改、停用（不删）。
// 「一键加常用的」按常见的填（店主 2026-12-06「按常见的填，我们会改」，PENDING_DECISIONS KW4，待确认）。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Sparkles } from 'lucide-react';
import { MAX_PREP_NAME, MAX_SHELF_MINUTES, MIN_SHELF_MINUTES, PREP_PRESETS, shelfText, type PrepItem } from '@shared/kitchen-waste';
import { api, errorMessage } from '../../lib/api';
import { useCan } from '../../lib/session';
import { cn } from '../../lib/utils';
import { Badge, Button, Card, Field, Input, SectionTitle, Select, Skeleton } from '../../components/ui';

const key = ['admin', 'dining', 'prep'] as const;
type Unit = 'min' | 'hour' | 'day';
const FACTOR: Record<Unit, number> = { min: 1, hour: 60, day: 1440 };
const UNIT_LABEL: Record<Unit, string> = { min: '分钟', hour: '小时', day: '天' };
const split = (minutes: number): { n: number; unit: Unit } =>
  minutes % 1440 === 0 ? { n: minutes / 1440, unit: 'day' } : minutes % 60 === 0 ? { n: minutes / 60, unit: 'hour' } : { n: minutes, unit: 'min' };

/** 能放多久：数 + 单位 */
function ShelfInput({ value, onChange, id }: { value: number; onChange: (minutes: number) => void; id?: string }) {
  const { n, unit } = split(value);
  return (
    <span className="inline-flex items-center gap-1.5">
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={1}
        value={n}
        onChange={(e) => onChange(Math.max(1, Math.floor(Number(e.target.value) || 1)) * FACTOR[unit])}
        className="w-20"
        fullWidth={false}
        aria-label="能放多久"
      />
      <Select value={unit} onChange={(e) => onChange(n * FACTOR[e.target.value as Unit])} fullWidth={false} aria-label="单位">
        {(Object.keys(FACTOR) as Unit[]).map((u) => (
          <option key={u} value={u}>
            {UNIT_LABEL[u]}
          </option>
        ))}
      </Select>
    </span>
  );
}

export function PrepItemsCard() {
  const can = useCan();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: key, queryFn: () => api.get<PrepItem[]>('/api/admin/dining/prep-items') });
  const [name, setName] = useState('');
  const [shelf, setShelf] = useState(120);
  const [drafts, setDrafts] = useState<Record<number, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | 'new' | 'presets' | null>(null);
  const editable = can('catalog.manage');
  if (!q.data) return <Skeleton className="h-32" />;
  const items = q.data;
  const missing = PREP_PRESETS.filter((p) => !items.some((i) => i.active && i.name === p.name));

  const call = async (tag: number | 'new' | 'presets', fn: () => Promise<PrepItem[]>) => {
    setBusy(tag);
    setError(null);
    try {
      qc.setQueryData(key, await fn());
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(null);
    }
  };
  const valid = (m: number) => m >= MIN_SHELF_MINUTES && m <= MAX_SHELF_MINUTES;
  const add = async () => {
    const n = name.trim();
    if (!n) return setError('请填备菜名，例如「切好的西瓜」');
    if (!valid(shelf)) return setError(`能放多久要在 ${MIN_SHELF_MINUTES} 分钟到 7 天之间`);
    if (await call('new', () => api.post<PrepItem[]>('/api/admin/dining/prep-items', { name: n, shelfMinutes: shelf, sortOrder: items.length }))) setName('');
  };
  const update = (p: PrepItem, patch: Partial<Pick<PrepItem, 'shelfMinutes' | 'active'>>) =>
    call(p.id, () => api.put<PrepItem[]>(`/api/admin/dining/prep-items/${p.id}`, { name: p.name, sortOrder: p.sortOrder, shelfMinutes: p.shelfMinutes, active: p.active, ...patch }));

  return (
    <Card className="p-5" data-testid="dining-prep">
      <SectionTitle
        aside={
          editable && missing.length > 0 ? (
            <Button
              size="sm"
              variant="quiet"
              icon={<Sparkles className="size-4" />}
              loading={busy === 'presets'}
              onClick={() => void call('presets', () => api.post<PrepItem[]>('/api/admin/dining/prep-items/presets'))}
              data-testid="dining-prep-presets"
            >
              一键加常用的（{missing.length} 样）
            </Button>
          ) : undefined
        }
      >
        备菜到期
      </SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">
        切好的水果、开封的奶、调好的酱这类做好以后只能放一段时间的。后厨总览上一格一样：做好一批点一下开始倒计时，剩不到四分之一变黄、到点变红；倒掉的自动记一条损耗。常用的时长是按一般情况填的，请按店里的实际改。
      </p>
      {editable && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <Field label="备菜名" htmlFor="prep-name" error={error} className="min-w-[12rem] flex-1">
            <Input id="prep-name" value={name} maxLength={MAX_PREP_NAME} onChange={(e) => setName(e.target.value)} data-testid="dining-prep-name" />
          </Field>
          <Field label="能放多久" htmlFor="prep-shelf">
            <ShelfInput id="prep-shelf" value={shelf} onChange={setShelf} />
          </Field>
          <Button icon={<Plus className="size-4" />} loading={busy === 'new'} onClick={() => void add()} data-testid="dining-prep-add">
            加备菜
          </Button>
        </div>
      )}
      {items.length === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed border-line-strong px-4 py-6 text-center text-[13px] text-ink-3">还没有备菜。点右上角「一键加常用的」，或自己加。</p>
      ) : (
        <ul className="mt-4 divide-y divide-line">
          {items.map((p) => {
            const draft = drafts[p.id];
            const changed = draft !== undefined && draft !== p.shelfMinutes;
            return (
              <li key={p.id} className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5', !p.active && 'opacity-70')} data-testid={`dining-prep-${p.name}`}>
                <span className="min-w-[8rem] flex-1 text-[13.5px] font-semibold">{p.name}</span>
                {!p.active && <Badge tone="clay">已停用</Badge>}
                {editable && p.active ? (
                  <>
                    <ShelfInput value={draft ?? p.shelfMinutes} onChange={(m) => setDrafts((d) => ({ ...d, [p.id]: m }))} />
                    {changed && (
                      <Button
                        size="sm"
                        variant="primary"
                        loading={busy === p.id}
                        disabled={!valid(draft)}
                        onClick={async () => {
                          if (await update(p, { shelfMinutes: draft })) setDrafts(({ [p.id]: _, ...rest }) => rest);
                        }}
                      >
                        保存
                      </Button>
                    )}
                  </>
                ) : (
                  <span className="num text-[13px] text-ink-2">能放 {shelfText(p.shelfMinutes)}</span>
                )}
                {editable && (
                  <Button size="sm" variant="ghost" loading={busy === p.id && !changed} onClick={() => void update(p, { active: !p.active })}>
                    {p.active ? '停用' : '启用'}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
