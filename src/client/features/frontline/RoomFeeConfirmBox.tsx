// 右栏「待确认」（房间价格表 5e-2a，店主 2026-12-16 JG3、JG18，docs/ROOM_PRICE_TABLE.md 第 4.1 节、第 8 节「顺手一起改」）：
// 按摩类房下钟后免费到点、前台还没确认的房列在这里，一键「还在」（从免费结束那一刻起按小时算）或「已走」（退房转待清，不收房费）。
// 系统不自己扣钱，也不自动转待清。只列这一页部门的房；点房号选中那间房。
import { memo } from 'react';
import type { RoomCard as Room } from '@shared/room-center';
import { elapsedText } from '@shared/room-center';
import type { RoomDepartment } from '@shared/room-center-rules';
import { Button } from '../../components/ui';
import { formatTime } from '../../lib/utils';
import { roomName } from './roomDeskModel';

/** 页面选中那一间以后要做的「还在」「已走」（房间动作认的是选中的那间） */
export const feeConfirmActs = (ops: { stayFee: (r: Room) => Promise<void>; checkout: (r: Room) => Promise<void> }, sel: Room) => ({
  stay: () => ops.stayFee(sel),
  gone: () => ops.checkout(sel),
});

export const RoomFeeConfirmBox = memo(function RoomFeeConfirmBox({
  rooms: all,
  dept,
  now,
  onOpen,
  onAct,
}: {
  rooms: Room[];
  dept: RoomDepartment;
  now: number;
  onOpen: (r: Room) => void;
  /** 「还在」「已走」：页面先选中这一间、下一次画页面时再做（房间动作认的是选中的那间，Codex 审查 #767） */
  onAct: (r: Room, act: 'stay' | 'gone') => void;
}) {
  const rooms = all.filter((r) => r.fee?.pending && r.department === dept);
  if (!rooms.length) return null;
  return (
    <section className="rounded-xl border border-clay/50 bg-clay/5 p-3" data-testid="room-fee-confirm">
      <h3 className="text-[13px] font-bold text-clay">待确认 · 下钟后免费到点（{rooms.length} 间）</h3>
      <p className="mt-0.5 text-[12px] text-ink-3">客人还在：从免费结束起按小时算；已走：退房转待清，不收房费</p>
      <ul className="mt-2 flex flex-col gap-1.5">
        {rooms.map((r) => (
          <li key={r.key} className="flex items-center gap-2" data-testid={`room-fee-confirm-${r.code}`}>
            <button type="button" onClick={() => onOpen(r)} className="tap relative flex min-w-0 flex-1 flex-col text-left">
              <span className="truncate text-[13px] font-bold text-ink underline underline-offset-2 hover:text-pine">{roomName(r)}</span>
              {r.fee?.freeUntil && (
                <span className="num truncate text-[12px] text-ink-3">
                  免费到 {formatTime(r.fee.freeUntil)}，过了 {elapsedText(r.fee.freeUntil, now)}
                </span>
              )}
            </button>
            <Button size="sm" variant="primary" onClick={() => onAct(r, 'stay')} data-testid={`room-fee-stay-${r.code}`}>
              还在
            </Button>
            <Button size="sm" variant="secondary" onClick={() => onAct(r, 'gone')} data-testid={`room-fee-left-${r.code}`}>
              已走
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
});
