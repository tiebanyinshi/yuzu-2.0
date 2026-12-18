// 房态中心「排队等房」（1206-05，店主 2026-12-06；RE05）：页面上方一条，按排队先后列还排着的客人。
// 房间空出来时服务端按排队先后把房间留给项目对得上的那位：留了房的排在前面、标出是哪间，点「安排」就带上客人、项目和这间房接着派钟；
// 「取消」把这一位从队里拿掉（留着的房间接着留给下一位）。客人结账离店的服务端自己拿掉。
// 排的人多时这一条最多占 7rem、里面滚动，不把房间卡片挤没（手机竖屏上筛选已经占了大半屏）。
// 排队请求结果待确认的（超时、断网、服务器出错；Codex #291）列在这一条下面（WaitPendings）：查回、按原内容重新提交或确认作废。
// 店主 2026-12-18（docs/ROOM_WAITS.md 第 8 节，PW1–PW7）：排队到了不自动叫，提醒员工去找——留了房的那一行写客人现在在哪、留了几分钟、
// 通知了没有；员工当面告诉了客人点「已通知客人」（记谁、几点）；留满 5 分钟还没通知、也没安排的变红。

import type { RoomCard, RoomCenterBoard } from '@shared/room-center';
import { api, errorMessage, isRejected } from '../../lib/api';
import { heldNotice, waitText, whereText, type RoomWaitView } from '@shared/room-waits';
import { PendingPanel, useFrontdeskOp, useFrontdeskPending } from '../frontdesk/pending';
import { displayTimeZone } from '../../lib/utils';
import type { Ask } from './deskKit';
import { roomName, waitFound } from './roomDeskModel';

const link = 'tap relative font-bold underline underline-offset-2 hover:text-pine disabled:opacity-50';

export function WaitsBar({
  waits,
  rooms,
  now,
  busyId,
  onArrange,
  onCancel,
  onInformed,
  readOnly,
}: {
  waits: readonly RoomWaitView[];
  rooms: readonly RoomCard[];
  now: number;
  busyId: number | null;
  onArrange: (w: RoomWaitView, room: RoomCard) => void;
  onCancel: (w: RoomWaitView) => void;
  /** 员工已当面告诉客人（PW4） */
  onInformed: (w: RoomWaitView) => void;
  /** 只看房态的岗位（只管打扫的后勤）：只看，不安排、不取消 */
  readOnly: boolean;
}) {
  if (!waits.length) return null;
  const roomOf = (w: RoomWaitView) => (w.heldSpaceId === null ? null : (rooms.find((r) => r.spaceId === w.heldSpaceId) ?? null));
  const held = waits.filter((w) => roomOf(w));
  const rest = waits.filter((w) => !roomOf(w));
  /** 客人现在在哪（PW3）：登记在哪间房、哪张床位 */
  const whereOf = (w: RoomWaitView) => {
    const r = rooms.find((x) => x.guests.some((g) => g.visitId === w.visitId));
    return r ? roomName(r) : null;
  };
  const tz = displayTimeZone();
  return (
    <div className="max-h-28 shrink-0 space-y-1 overflow-y-auto overscroll-contain border-b border-line bg-lake/8 px-4 py-1.5 text-[12.5px]" data-testid="room-waits">
      {held.map((w) => {
        const room = roomOf(w)!;
        const notice = heldNotice(w, now, tz);
        return (
          <p key={w.id} className="font-semibold text-pine" data-testid="room-wait-held">
            {roomName(room)} 空出来了，留给排队第 {w.position} 位的手牌 {w.tagCode}
            {w.guest ? `（${w.guest}）` : ''} · {w.itemName} · <span className="font-normal text-ink-2">{whereText(whereOf(w))}</span>
            {notice && (
              <>
                {' · '}
                <span className={notice.late ? 'text-clay' : w.informedAt ? 'font-normal text-ink-2' : 'text-ink'} data-testid="room-wait-notice" data-late={notice.late || undefined}>
                  {notice.text}
                </span>
              </>
            )}
            {!readOnly && (
              <>
                {' '}
                {!w.informedAt && (
                  <>
                    <button type="button" className={link} disabled={busyId === w.id} onClick={() => onInformed(w)} data-testid="room-wait-informed">
                      已通知客人
                    </button>{' '}
                  </>
                )}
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

/**
 * 排队等房结果待确认的（本机记着原编号与原请求）：一位一个处理框，进来先自动查回一次。
 * 正在给这位客人下单时在下单框里处理（exceptVisitId，不重复列）；只看房态的岗位不列（查回、作废要排队的权限）
 */
export function WaitPendings({ exceptVisitId, staffName, onResolved }: { exceptVisitId: number | null; staffName: string; onResolved: () => void }) {
  const list = useFrontdeskPending().filter((p) => p.type === 'room_wait' && p.visitId !== null && p.visitId !== exceptVisitId);
  if (!list.length) return null;
  return (
    <div className="max-h-64 shrink-0 overflow-y-auto overscroll-contain border-b border-line px-4 pt-3" data-testid="room-wait-pendings">
      {list.map((p) => (
        <WaitPending key={p.key} visitId={p.visitId!} staffName={staffName} onResolved={onResolved} />
      ))}
    </div>
  );
}

function WaitPending({ visitId, staffName, onResolved }: { visitId: number; staffName: string; onResolved: () => void }) {
  const op = useFrontdeskOp<RoomCenterBoard | true>({ type: 'room_wait', visitId, staffName, pick: waitFound });
  return <PendingPanel op={op} onResolved={onResolved} />;
}

/**
 * 排队那一条上的两个写操作（房态页用）：取消排队、已通知客人。都按这一行做，点两次和点一次一样，所以没有「结果待确认」；
 * 已通知客人还带上看到的那一次留房，放回又留了房以后重提的旧请求服务端拒绝（WAIT_HOLD_CHANGED）
 */
export function useWaitWrites(o: {
  ask: (a: Omit<Ask, 'resolve'>) => Promise<string | null>;
  refresh: (board?: RoomCenterBoard | null) => void;
  no: (title: string, body?: string) => void;
  fail: (title: string, e: unknown) => void;
  setBusy: (id: number | null) => void;
}) {
  const { ask, refresh, no, fail, setBusy } = o;
  /**
   * 员工已当面告诉客人房间留好了（店主 2026-12-18 PW4）：只记一笔（谁、几点），不改房间、不派钟。
   * 同一次留房点过的再点照样答记上了；房间已经不留了的（WAIT_NOT_HELD）、换过房的（WAIT_HOLD_CHANGED）服务端拒绝
   */
  const informWait = async (w: RoomWaitView) => {
    setBusy(w.id);
    try {
      refresh(await api.post<RoomCenterBoard>(`/api/room-center/waits/${w.id}/informed`, { holdId: w.holdId }));
      no(`已记下：手牌 ${w.tagCode} 知道房间留好了`, '接着点「安排」派技师');
    } catch (e) {
      if (isRejected(e)) return fail('没记上「已通知客人」', e);
      refresh();
      no(`手牌 ${w.tagCode} 的「已通知客人」记上没有还不确定（${errorMessage(e)}）`, '看页面上方那一行写没写「已通知客人」；没写的再点一次（点两次只记一次）');
    } finally {
      setBusy(null);
    }
  };
  /** 取消排队：留给这位客人的房间接着留给下一位 */
  const cancelWait = async (w: RoomWaitView) => {
    const v = await ask({
      title: `取消手牌 ${w.tagCode} 的排队等房？`,
      prompt: '回车取消；Esc 不取消',
      confirmDigit: true,
      options: [{ label: '取消排队', sub: w.heldSpaceId ? '留给这位客人的房间接着留给下一位' : w.itemName, value: 'yes' }],
    });
    if (v !== 'yes') return;
    setBusy(w.id);
    try {
      refresh(await api.post<RoomCenterBoard>(`/api/room-center/waits/${w.id}/cancel`, {}));
      no(`手牌 ${w.tagCode} 不再排队等房`);
    } catch (e) {
      if (isRejected(e)) return fail('排队没取消成', e);
      // 超时、断网、服务器出错：取消上没有不确定（取消是按这一行的，取消过的再点一次照样答取消了，不会出错）
      refresh();
      no(`手牌 ${w.tagCode} 的排队取消上没有还不确定（${errorMessage(e)}）`, '看页面上方「排队等房」里还有没有这一位；还在的再点一次「取消」');
    } finally {
      setBusy(null);
    }
  };
  return { cancelWait, informWait };
}
