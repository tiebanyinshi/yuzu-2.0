/**
 * 「房间 → 客房」页最底下：停用着、还挂着空间的客房房间（JG63，店主 2026-12-25「其他都按照你的来」）。
 * 上面的清单照旧只列在用的（店主 2026-12-19：停用的房间不再显示，需要时新建）。可停用着的还占着空间，在价格表、空间台账停这个房号、
 * 改业态都会被拦，提示指到这一页却找不到那间。所以收成一行：没有就不出现，有才写几间，点开逐间取消挂接。
 * 不给「启用」：再要用就把房号写回价格表、再建客房房间，服务端按原来那间恢复（room-codes.ts）。
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Room, RoomsAdmin } from '@shared/rooms';
import { api, errorMessage } from '../../lib/api';
import { roomsAdminKey } from '../../lib/rooms';
import { ReasonDialog } from '../../components/ReasonDialog';
import { useToast } from '../../components/Toast';
import { Button, Notice } from '../../components/ui';
import { useInvalidateSpaces } from '../spaces/queries';

/** 取消挂接交的内容：别的格子原样带回；stopped 让服务端只对停用着的做——这一页开着时别人把它启用了的，不能跟着停掉 */
export const unlinkBody = (r: Room, linkReason: string) => ({
  stopped: true as const,
  roomNo: r.roomNo,
  floor: r.floor,
  roomTypeId: r.roomTypeId,
  sortOrder: r.sortOrder,
  active: false,
  spaceId: null,
  linkReason,
});

export function StoppedHotelRooms({ rooms, editable }: { rooms: readonly Room[]; editable: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const invalidate = useInvalidateSpaces();
  const [target, setTarget] = useState<Room | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = rooms.filter((r) => !r.active && r.spaceId !== null);
  if (list.length === 0) return null;

  const unlink = async (room: Room, reason: string) => {
    setBusy(true);
    setError(null);
    try {
      qc.setQueryData(roomsAdminKey, await api.put<RoomsAdmin>(`/api/admin/rooms/rooms/${room.id}`, unlinkBody(room, reason)));
      toast({ tone: 'success', title: `已取消挂接「${room.roomNo}」` });
      setTarget(null);
      void invalidate();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="mt-3 rounded-lg border border-line" data-testid="rooms-stopped-linked">
      <summary className="tap relative cursor-pointer px-3 py-2.5 text-[13px] font-semibold text-ink-2" data-testid="rooms-stopped-linked-toggle">
        停用着、还挂着空间的 {list.length} 间
      </summary>
      <div className="border-t border-line px-3 py-3">
        <p className="text-[12.5px] text-ink-3">要在价格表或空间台账停用这些房号、改成别的业态，先在这里取消挂接。以后再用，把房号写回价格表、再建客房房间，按原来那间恢复。</p>
        <ul className="mt-2 divide-y divide-line/70">
          {list.map((r) => (
            <li key={r.id} className="flex items-center gap-3 py-2" data-testid={`rooms-stopped-${r.roomNo}`}>
              <span className="num min-w-[72px] text-[14.5px] font-bold">{r.roomNo}</span>
              <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-3">空间 {r.spaceCode}</span>
              {editable && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setError(null);
                    setTarget(r);
                  }}
                  data-testid={`rooms-stopped-unlink-${r.roomNo}`}
                >
                  取消挂接
                </Button>
              )}
            </li>
          ))}
        </ul>
      </div>
      <ReasonDialog
        open={!!target}
        title={`取消挂接「${target?.roomNo ?? ''}」`}
        description="只断开它和空间的挂接：这间照旧停用，历史入住单照常显示房号。"
        reasons={['客房房间已停用']}
        confirmLabel="确认取消挂接"
        busy={busy}
        extra={error && <Notice tone="error" title={error} className="mt-3" />}
        testId="rooms-stopped-unlink"
        onClose={() => {
          if (!busy) setTarget(null);
        }}
        onConfirm={(reason) => target && void unlink(target, reason)}
      />
    </details>
  );
}
