// 后台「餐饮 → 餐饮设置」的分区（菜单配置第 2 批，店主 2026-12-10 MC10、MC12，docs/MENU_CONFIG.md 第 3.6 节）：
// 加分区、改名、上下排、停用、删除，每个分区一个「自助餐」开关（原来在平板点餐卡里勾自助餐区，迁移 924 搬过来）。
// 桌台页上面那排分区卡片、建桌时的分区下拉、传菜单的区域打印机都按这里的顺序与名字。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Plus } from 'lucide-react';
import { MAX_DINING_ZONES, MAX_TABLE_AREA, type DiningZone, type DiningZonesAdmin } from '@shared/dining';
import { api, errorMessage } from '../../lib/api';
import { composing } from '../../lib/keymap';
import { useCan } from '../../lib/session';
import { cn } from '../../lib/utils';
import { Badge, Button, Card, Field, IconButton, Input, Notice, SectionTitle, Segmented, Skeleton } from '../../components/ui';
import { Dialog } from '../../components/Overlay';

export const zonesKey = ['admin', 'dining', 'zones'] as const;
export const useDiningZones = (enabled = true) => useQuery({ queryKey: zonesKey, queryFn: () => api.get<DiningZonesAdmin>('/api/admin/dining/zones'), enabled });

export function ZonesCard() {
  const can = useCan();
  const qc = useQueryClient();
  const q = useDiningZones();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<DiningZone | null>(null);
  const editable = can('catalog.manage') || can('dining.settings');
  if (!q.data) return <Skeleton className="h-40" />;
  const { zones, unlisted, buffetLive } = q.data;

  const run = async (tag: string, call: () => Promise<DiningZonesAdmin>) => {
    setBusy(tag);
    setError(null);
    try {
      qc.setQueryData(zonesKey, await call());
      // 桌台页的分区顺序、传菜单的区域、平板的自助桌都跟着变
      void qc.invalidateQueries({ queryKey: ['dining'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'dining'], predicate: (x) => x.queryKey[2] !== 'zones' });
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(null);
    }
  };
  const add = (n = name.trim()) => {
    if (!n) return setError('请填分区名，例如「大厅」「2 楼」');
    void run(`add:${n}`, () => api.post<DiningZonesAdmin>('/api/admin/dining/zones', { name: n, active: true, buffet: false })).then((ok) => ok && n === name.trim() && setName(''));
  };
  const move = (i: number, d: -1 | 1) => {
    const ids = zones.map((z) => z.id);
    [ids[i], ids[i + d]] = [ids[i + d]!, ids[i]!];
    void run(`move:${zones[i]!.id}`, () => api.put<DiningZonesAdmin>('/api/admin/dining/zones/order', { ids }));
  };
  const buffetOn = zones.filter((z) => z.buffet && z.active);

  return (
    <Card className="p-5" data-testid="dining-zones">
      <SectionTitle>分区</SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">
        桌台按分区分组：桌台页上面那排分区卡片、建桌时选的分区、传菜单的区域打印机都按这里的名字和顺序。改名时这个区的桌台、区域打印机一起改；停用的分区里的桌不能开台；区里还有桌的分区不能删。 开了
        <b>自助餐</b>的分区，开台就是自助桌：平板上只填桌号、手牌可以不填，餐厅的菜照价记、自动折成 0（水吧、果吧的照价收，记到手牌上），吃完在桌台页点「清台」。
      </p>
      {buffetOn.length > 0 && !buffetLive && (
        <Notice tone="warning" className="mt-3" title="自助餐现在不生效">
          上面「规则」里的餐饮功能或桌台点单没开：开了以后，{buffetOn.map((z) => `「${z.name}」`).join('')}的桌开台才是自助桌。
        </Notice>
      )}
      {editable && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <Field label={`分区名（最多 ${MAX_TABLE_AREA} 字，一家店最多 ${MAX_DINING_ZONES} 个）`} htmlFor="zone-name" error={error} className="min-w-[12rem] flex-1">
            <Input
              id="zone-name"
              value={name}
              maxLength={MAX_TABLE_AREA}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !composing(e)) {
                  e.preventDefault();
                  add();
                }
              }}
              enterKeyHint="done"
              data-testid="dining-zone-name"
            />
          </Field>
          <Button icon={<Plus className="size-4" />} loading={busy === `add:${name.trim()}`} disabled={zones.length >= MAX_DINING_ZONES} onClick={() => add()} data-testid="dining-zone-add">
            加分区
          </Button>
        </div>
      )}
      {!editable && error && <p className="mt-2 text-[13px] text-clay">{error}</p>}
      {unlisted.length > 0 && (
        <Notice tone="info" className="mt-3" title="有桌台用的分区不在列表里">
          {unlisted.map((a) => `「${a}」`).join('')}：这些桌照常能开台，但桌台页排在最后。
          {editable && (
            <span className="mt-2 flex flex-wrap gap-2">
              {unlisted.map((a) => (
                <Button key={a} size="sm" variant="secondary" loading={busy === `add:${a}`} onClick={() => add(a)}>
                  把「{a}」加进列表
                </Button>
              ))}
            </span>
          )}
        </Notice>
      )}
      {zones.length === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed border-line-strong px-4 py-6 text-center text-[13px] text-ink-3">还没有分区。桌台照常能建，都算「不分区」。</p>
      ) : (
        <ul className="mt-4 divide-y divide-line/70 rounded-lg border border-line">
          {zones.map((z, i) => (
            <li key={z.id} className={cn('flex items-center gap-2 px-3 py-2', !z.active && 'bg-paper-2/50')} data-testid={`dining-zone-${z.name}`}>
              {editable && (
                <span className="-ml-1 flex shrink-0">
                  <IconButton label={`「${z.name}」往前排`} disabled={i === 0 || busy !== null} onClick={() => move(i, -1)}>
                    <ArrowUp className="size-4" />
                  </IconButton>
                  <IconButton label={`「${z.name}」往后排`} disabled={i === zones.length - 1 || busy !== null} onClick={() => move(i, 1)}>
                    <ArrowDown className="size-4" />
                  </IconButton>
                </span>
              )}
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5">
                <span className={cn('text-[14.5px] font-bold', !z.active && 'text-ink-3')}>{z.name}</span>
                {z.buffet && <Badge tone="pine">自助餐</Badge>}
                {!z.active && <Badge tone="clay">已停用</Badge>}
                <span className="text-[12.5px] whitespace-nowrap text-ink-3">
                  {z.tableCount ? `${z.tableCount} 张桌` : '还没有桌'}
                  {z.openCount ? ` · ${z.openCount} 桌在用` : ''}
                </span>
              </span>
              {editable && (
                <Button size="sm" variant="ghost" className="shrink-0" onClick={() => setEditing(z)} data-testid={`dining-zone-edit-${z.name}`}>
                  编辑
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <ZoneDialog target={editing} onClose={() => setEditing(null)} />
    </Card>
  );
}

function ZoneDialog({ target, onClose }: { target: DiningZone | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [buffet, setBuffet] = useState(false);
  const [active, setActive] = useState(true);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<DiningZone | null>(null);
  if (target !== opened) {
    setOpened(target);
    setName(target?.name ?? '');
    setBuffet(target?.buffet ?? false);
    setActive(target?.active ?? true);
    setConfirmDelete(false);
    setError(null);
  }
  if (!target) return null;
  const n = name.trim();
  const renamed = n !== target.name;
  const changed = renamed || buffet !== target.buffet || active !== target.active;

  const call = async (what: 'save' | 'delete') => {
    setBusy(what);
    setError(null);
    try {
      const next =
        what === 'save'
          ? await api.put<DiningZonesAdmin>(`/api/admin/dining/zones/${target.id}`, { name: n, buffet, active })
          : await api.post<DiningZonesAdmin>(`/api/admin/dining/zones/${target.id}/delete`, {});
      qc.setQueryData(zonesKey, next);
      void qc.invalidateQueries({ queryKey: ['dining'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'dining'], predicate: (x) => x.queryKey[2] !== 'zones' });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={`分区「${target.name}」`}
      footer={
        <>
          {target.tableCount === 0 &&
            (confirmDelete ? (
              <Button variant="danger" className="mr-auto" loading={busy === 'delete'} disabled={busy === 'save'} onClick={() => void call('delete')} data-testid="dining-zone-delete-confirm">
                确认删掉
              </Button>
            ) : (
              <Button variant="ghost" className="mr-auto text-clay" disabled={busy !== null} onClick={() => setConfirmDelete(true)} data-testid="dining-zone-delete">
                删掉这个分区
              </Button>
            ))}
          <Button variant="ghost" onClick={onClose} disabled={busy !== null}>
            取消
          </Button>
          <Button variant="primary" loading={busy === 'save'} disabled={!n || !changed || busy === 'delete'} onClick={() => void call('save')} data-testid="dining-zone-save">
            保存
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field
          label="名称"
          htmlFor="zone-edit-name"
          hint={renamed && target.tableCount ? `这个区的 ${target.tableCount} 张桌、配的区域打印机一起改名；已经打出来的厨房单照旧显示原名` : `最多 ${MAX_TABLE_AREA} 字`}
        >
          <Input id="zone-edit-name" value={name} maxLength={MAX_TABLE_AREA} onChange={(e) => setName(e.target.value)} data-autofocus data-testid="dining-zone-edit-name" />
        </Field>
        <Field label="自助餐">
          <Segmented
            ariaLabel="自助餐"
            value={buffet ? 'on' : 'off'}
            onChange={(v) => setBuffet(v === 'on')}
            options={[
              { value: 'off', label: '收费台' },
              { value: 'on', label: '自助餐' },
            ]}
          />
          <p className="mt-1.5 text-[12.5px] text-ink-3" data-testid="dining-zone-buffet-hint">
            {buffet === target.buffet
              ? buffet
                ? '这个区的桌开台就是自助桌。'
                : '这个区的桌照价收费结账。'
              : buffet
                ? '保存以后新开的台是自助桌；现在开着的台照旧按收费台算到结账。'
                : `保存以后新开的台按收费台算${target.openCount ? `；现在开着的 ${target.openCount} 桌自助桌照旧到清台` : ''}。`}
          </p>
        </Field>
        <Field label="状态">
          <Segmented
            ariaLabel="状态"
            value={active ? 'on' : 'off'}
            onChange={(v) => setActive(v === 'on')}
            options={[
              { value: 'on', label: '启用' },
              { value: 'off', label: '停用' },
            ]}
          />
          {!active && <p className="mt-1.5 text-[12.5px] text-ink-3">停用以后这个区的桌不能开台、不能换台过来{target.openCount ? `；现在开着的 ${target.openCount} 桌照旧到结束` : ''}。</p>}
        </Field>
        {target.tableCount > 0 && <p className="text-[12.5px] text-ink-3">区里还有 {target.tableCount} 张桌（停用的也算），不能删；不想用可以停用，或者先在「桌台」里把桌挪到别的分区。</p>}
        {confirmDelete && <p className="text-[13px] text-clay">删掉以后分区列表里就没有「{target.name}」了，配的区域打印机一起去掉。再点「确认删掉」。</p>}
        {error && <p className="text-[13px] text-clay">{error}</p>}
      </div>
    </Dialog>
  );
}
