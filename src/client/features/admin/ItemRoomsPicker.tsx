// 收银项目「能在哪些房间做」（1206-05，店主 2026-12-06）：只给要技师的项目配；按房型分组列本店的技师房、休息大厅床位，
// 一类可以整类勾，也可以只勾里面的几间（与技师「能做的项目」同一种勾法）。都不勾 = 不限房（升级前一样）。
// 勾选的状态是一组房间；保存时一类全勾的记整类（这一类以后新加的房间也算）、其余逐个记。

import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { pickedRooms, roomsFromPicked, type ItemRoomOptions, type ItemRooms } from '@shared/room-waits';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/utils';

export const useItemRoomOptions = (enabled: boolean) =>
  useQuery({ queryKey: ['items', 'room-options'], queryFn: () => api.get<ItemRoomOptions>('/api/items/room-options'), enabled, staleTime: 60_000 });

export function ItemRoomsPicker({ groups, value, onChange }: { groups: ItemRoomOptions['groups']; value: ItemRooms; onChange: (next: ItemRooms) => void }) {
  const picked = pickedRooms(value, groups);
  const toggle = (ids: number[], on: boolean) => {
    const next = new Set(picked);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    onChange(roomsFromPicked(next, groups));
  };
  if (groups.length === 0) {
    return (
      <p className="rounded-lg border border-line-strong px-3 py-3 text-[12.5px] text-ink-3" data-testid="item-rooms">
        空间台账里还没有技师房、休息大厅床位：建好以后再来配
      </p>
    );
  }
  return (
    <div className="max-h-[300px] divide-y divide-line overflow-y-auto overscroll-contain rounded-lg border border-line-strong" data-testid="item-rooms">
      {groups.map((g) => {
        const ids = g.rooms.map((r) => r.id);
        const on = ids.filter((id) => picked.has(id)).length;
        const whole = on === ids.length;
        return (
          <section key={g.categoryId ?? 'other'} className="px-3 py-2" data-testid={`item-rooms-group-${g.name}`}>
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-semibold text-ink">{g.name}</span>
              <span className={cn('num text-[12px]', on ? 'font-semibold text-pine' : 'text-ink-3')}>
                {whole && g.categoryId !== null ? '整类都能做' : on ? `勾了 ${on} / ${ids.length}` : `${ids.length} 间`}
              </span>
              <button
                type="button"
                className="tap relative ml-auto rounded px-1 text-[12.5px] font-semibold text-pine hover:underline"
                onClick={() => toggle(ids, !whole)}
                data-testid={`item-rooms-whole-${g.name}`}
              >
                {whole ? '取消整类' : '整类都能做'}
              </button>
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {g.rooms.map((r) => {
                const checked = picked.has(r.id);
                return (
                  <button
                    key={r.id}
                    type="button"
                    aria-pressed={checked}
                    onClick={() => toggle([r.id], !checked)}
                    data-testid={`item-room-${r.id}`}
                    className={cn(
                      'flex min-h-11 items-center gap-1 rounded-lg border px-2.5 text-left text-[12.5px] font-semibold transition-colors',
                      checked ? 'border-pine bg-pine-tint text-pine' : 'border-line-strong text-ink-2 hover:border-ink-4',
                    )}
                  >
                    {checked && <Check className="size-3.5 shrink-0" aria-hidden />}
                    <span className="num">{r.code}</span>
                    {r.name && <span className="font-normal text-ink-3">{r.name}</span>}
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** 取不到选项时的说明（不影响保存别的：可用房间照原样留着） */
export const roomOptionsError = (e: unknown) => `取不到房间列表：${errorMessage(e)}；这次保存不改可用房间`;
