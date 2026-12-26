/**
 * 排页签（店主 2026-12-12：「我说的排序是支持这个我上面 tab 的排序」）：房态页签（SPA 区、休息大厅、按摩区……）的先后。
 * 页签本来就按后台房型的「排序」排（大类按里面第一个房型）；这里拖动或点上移、下移排好，保存时改那几个房型的「排序」，
 * 全店的电脑一样（PUT /api/admin/room-categories/order，与后台房型同一组岗位：店主、店总）。没这个权限的看不到「排页签」。
 * 房态页整页接管了 Tab、方向键与回车，所以排在弹窗里（弹窗开着时那几个键不归房态页）。设计见 docs/CRM_ROOM_FLOW.md 第 38 节。
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowLeftRight, ArrowUp, GripVertical } from 'lucide-react';
import { DEPARTMENT_NAMES, type RoomDepartment } from '@shared/room-center-rules';
import { api, errorMessage } from '../../lib/api';
import { useCan } from '../../lib/session';
import { cn } from '../../lib/utils';
import { invalidateDomain } from '../../lib/queryDomains';
import { Dialog } from '../../components/Overlay';
import { Button, IconButton, Notice } from '../../components/ui';
import { moveItem, tabOrderIds } from './roomDeskMerge';

type Tab = { key: string; name: string; n: number; members: readonly { id: number | null; name: string }[] };

export function RoomTabOrder({ groups, cats, dept }: { groups: readonly Tab[]; cats: readonly { key: string; id: number | null }[]; dept: RoomDepartment }) {
  const can = useCan();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Tab[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  if (!(can('settings.manage') || can('catalog.manage')) || groups.length < 2) return null;

  const close = () => {
    if (saving) return;
    setDraft(null);
    setError(null);
  };
  const move = (from: number, to: number) => {
    setDraft((d) => (d ? moveItem(d, from, to) : d));
    setError(null);
  };
  const save = async () => {
    if (!draft) return;
    const ids = tabOrderIds(draft, cats);
    if (ids.join() === tabOrderIds(groups, cats).join()) return close();
    setSaving(true);
    setError(null);
    try {
      await api.put('/api/admin/room-categories/order', { ids });
      void invalidateDomain(qc, 'rooms');
      setDraft(null);
    } catch (e) {
      // 先后是整份给的：没收到结果、被拒都可以照这一份再保存一次
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setDraft([...groups])}
        className="tap relative flex h-8 items-center gap-1.5 rounded-full border border-line bg-paper-2 px-3 text-[12.5px] font-semibold text-ink-2 hover:bg-paper-3"
        title="调整页签的先后，全店的电脑一样"
        data-testid="room-tab-order"
      >
        <ArrowLeftRight className="size-3.5" aria-hidden />
        排页签
      </button>
      <Dialog
        open={draft !== null}
        onClose={close}
        dismissible={!saving}
        title={`排页签 · ${DEPARTMENT_NAMES[dept]}`}
        description="拖动一行，或点右边的上移、下移；「全部」总在最前。保存以后全店的电脑都按这个先后（改的是后台房型的「排序」）。"
        footer={
          <>
            <Button onClick={close} disabled={saving}>
              取消
            </Button>
            <Button variant="primary" loading={saving} onClick={() => void save()} data-testid="room-tab-order-save">
              保存先后
            </Button>
          </>
        }
      >
        {error && <Notice tone="error" title={`没有保存：${error}`} className="mb-3" data-testid="room-tab-order-error" />}
        <ol className="space-y-1" data-testid="room-tab-order-list">
          {(draft ?? []).map((g, i, list) => (
            <li
              key={g.key}
              draggable={!saving}
              onDragStart={(e) => {
                setDragging(i);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', g.key);
              }}
              onDragEnd={() => {
                setDragging(null);
                setOver(null);
              }}
              onDragOver={(e) => {
                if (dragging === null || dragging === i) return;
                e.preventDefault();
                setOver(i);
              }}
              onDragLeave={() => setOver((o) => (o === i ? null : o))}
              onDrop={(e) => {
                e.preventDefault();
                if (dragging !== null) move(dragging, i);
                setDragging(null);
                setOver(null);
              }}
              className={cn('flex min-h-12 items-center gap-2 rounded-md border px-2 py-1', over === i ? 'border-pine bg-pine-tint' : 'border-line bg-paper', dragging === i && 'opacity-50')}
              data-testid={`room-tab-order-row-${g.key}`}
            >
              <GripVertical className="size-4 shrink-0 cursor-grab text-ink-3" aria-hidden />
              <span className="num w-6 shrink-0 text-right text-[12px] text-ink-3">{i + 1}</span>
              <span className="min-w-0 flex-1">
                <span className="text-[14px] font-semibold text-ink">{g.name}</span>
                <span className="num ml-1.5 text-[12.5px] text-ink-3">{g.n} 间</span>
                {g.members.length > 0 && <span className="block truncate text-[12px] text-ink-3">含 {g.members.map((m) => m.name).join('、')}</span>}
              </span>
              <IconButton label={`上移「${g.name}」`} disabled={saving || i === 0} onClick={() => move(i, i - 1)} data-testid={`room-tab-order-up-${g.key}`}>
                <ArrowUp className="size-4" aria-hidden />
              </IconButton>
              <IconButton label={`下移「${g.name}」`} disabled={saving || i === list.length - 1} onClick={() => move(i, i + 1)} data-testid={`room-tab-order-down-${g.key}`}>
                <ArrowDown className="size-4" aria-hidden />
              </IconButton>
            </li>
          ))}
        </ol>
      </Dialog>
    </>
  );
}
