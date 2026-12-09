/**
 * CRM 房态流程优化 P02 需求 6（店主 2026-12-08）：重房检查拒绝时（ROOM_IN_USE 有人用着、ROOM_BOOKED 时段有预约），
 * 拒绝原因下面多一个「查看冲突订单」：展开冲突的单号、客人、时段；在用的点「去这间房」选中那间，预约的去预约看板。
 */
import { useState } from 'react';
import { Link } from 'react-router';
import { Button, Notice } from '../../components/ui';
import { formatTime } from '../../lib/utils';
import type { OpState } from '../frontdesk/pending';

/** 服务端 room-center-conflicts.ts 的 RoomConflict */
export interface RoomConflictView {
  kind: 'guest' | 'booking';
  spaceId: number;
  room: string;
  no: string;
  guest: string;
  from: string;
  to: string | null;
}

export const conflictsOf = (state: OpState): RoomConflictView[] => (state.phase === 'error' && Array.isArray(state.details?.conflicts) ? (state.details.conflicts as RoomConflictView[]) : []);

/** 拒绝原因（有冲突单的带「查看冲突订单」）；onRoom：去在用的那间房 */
export function OpErrorNotice({ state, prefix = '', onRoom }: { state: OpState; prefix?: string; onRoom: (spaceId: number) => void }) {
  const [open, setOpen] = useState(false);
  if (state.phase !== 'error') return null;
  const list = conflictsOf(state);
  return (
    <Notice tone="error" title={`${prefix}${state.message}`} className="mt-2" data-testid="room-op-error">
      {list.length > 0 && (
        <div className="mt-1.5 space-y-1.5">
          <Button size="sm" variant="secondary" onClick={() => setOpen(!open)} aria-expanded={open} data-testid="room-conflict-view">
            {open ? '收起冲突订单' : '查看冲突订单'}
          </Button>
          {open && (
            <ul className="space-y-1 text-[13px]" data-testid="room-conflicts">
              {list.map((c) => (
                <li key={`${c.kind}-${c.no}`} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="num font-semibold">{c.no}</span>
                  <span>{c.room}</span>
                  <span>{c.guest}</span>
                  <span className="num text-ink-3">
                    {formatTime(c.from)}–{c.to ? formatTime(c.to) : '未定'}
                  </span>
                  {c.kind === 'guest' ? (
                    <Button size="sm" variant="ghost" onClick={() => onRoom(c.spaceId)} data-testid="room-conflict-go">
                      去这间房
                    </Button>
                  ) : (
                    <Link to="/crm/bookings" className="font-semibold text-pine underline-offset-2 hover:underline" data-testid="room-conflict-booking">
                      去预约看板
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Notice>
  );
}
