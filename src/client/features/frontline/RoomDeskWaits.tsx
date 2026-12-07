// 房态中心「排队等房」（1206-05，店主 2026-12-06；RE05）：页面上方一条，按排队先后列还排着的客人。
// 房间空出来时服务端按排队先后把房间留给项目对得上的那位：留了房的排在前面、标出是哪间，点「安排」就带上客人、项目和这间房接着派钟；
// 「取消」把这一位从队里拿掉（留着的房间接着留给下一位）。客人结账离店的服务端自己拿掉。
// 排的人多时这一条最多占 7rem、里面滚动，不把房间卡片挤没（手机竖屏上筛选已经占了大半屏）。

import type { RoomCard } from '@shared/room-center';
import { waitText, type RoomWaitView } from '@shared/room-waits';
import { roomName } from './roomDeskModel';

const link = 'tap relative font-bold underline underline-offset-2 hover:text-pine disabled:opacity-50';

export function WaitsBar({
  waits,
  rooms,
  now,
  busyId,
  onArrange,
  onCancel,
  readOnly,
}: {
  waits: readonly RoomWaitView[];
  rooms: readonly RoomCard[];
  now: number;
  busyId: number | null;
  onArrange: (w: RoomWaitView, room: RoomCard) => void;
  onCancel: (w: RoomWaitView) => void;
  /** 只看房态的岗位（只管打扫的后勤）：只看，不安排、不取消 */
  readOnly: boolean;
}) {
  if (!waits.length) return null;
  const roomOf = (w: RoomWaitView) => (w.heldSpaceId === null ? null : (rooms.find((r) => r.spaceId === w.heldSpaceId) ?? null));
  const held = waits.filter((w) => roomOf(w));
  const rest = waits.filter((w) => !roomOf(w));
  return (
    <div className="max-h-28 shrink-0 space-y-1 overflow-y-auto overscroll-contain border-b border-line bg-lake/8 px-4 py-1.5 text-[12.5px]" data-testid="room-waits">
      {held.map((w) => {
        const room = roomOf(w)!;
        return (
          <p key={w.id} className="font-semibold text-pine" data-testid="room-wait-held">
            {roomName(room)} 空出来了，留给排队第 {w.position} 位的手牌 {w.tagCode}
            {w.guest ? `（${w.guest}）` : ''} · {w.itemName}
            {!readOnly && (
              <>
                {' '}
                <button type="button" className={link} disabled={busyId === w.id} onClick={() => onArrange(w, room)} data-testid="room-wait-arrange">
                  安排
                </button>{' '}
                <button type="button" className={`${link} text-ink-3`} disabled={busyId === w.id} onClick={() => onCancel(w)}>
                  取消排队
                </button>
              </>
            )}
          </p>
        );
      })}
      {rest.length > 0 && (
        <p className="text-ink-2" data-testid="room-wait-list">
          <span className="font-semibold text-ink">排队等房 {rest.length} 位：</span>
          {rest.map((w, i) => (
            <span key={w.id} className="num">
              {i > 0 && '；'}
              {w.position}. {waitText(w, now)}
              {!readOnly && (
                <>
                  {' '}
                  <button type="button" className={`${link} text-ink-3`} disabled={busyId === w.id} onClick={() => onCancel(w)}>
                    取消
                  </button>
                </>
              )}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}
