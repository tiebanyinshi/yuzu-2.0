// 房态中心「排队等房」（1206-05 + 迁移 1027 康美养生 VIP 优先服务与二级页面）：
// - WaitsEntryButton：康美养生页头常驻入口按钮（带留房/等候人数角标），点击进入二级页 /crm/room-center/waits；
// - WaitsBar：康美养生卡片区上方快捷条，展示已留房与等候摘要，并可直达二级页管理；
// - useRoomWaitsBridge：承接从排队等房二级页跳回康美养生时的 ?room=/?tag=/?arrangeWait= 参数，以及房间候排 20 分钟手动优先保护；
// - WaitPendings：「结果待确认」排队请求恢复面板（Codex #291）。

import { useEffect, useRef, useState } from 'react';
import { Clock } from 'lucide-react';
import { stuckInRoom, type RoomCard, type RoomCenterBoard, type RoomGuestLookup, type RoomGuestView } from '@shared/room-center';
import { heldText, heldTooLong, waitText, type RoomWaitView } from '@shared/room-waits';
import { PRIORITY_PROTECT_MINUTES, waitedMinutesAt } from '@shared/vip-priority-queue';
import { Badge, Button } from '../../components/ui';
import { api, errorMessage, isRejected } from '../../lib/api';
import { keyed, noKeys } from '../../lib/keysMode';
import { cn } from '../../lib/utils';
import { PendingPanel, useFrontdeskOp, useFrontdeskPending } from '../frontdesk/pending';
import { openPrintWindow } from '../print/localPrint';
import type { useAsk } from './deskKit';
import { newOrder, type Order } from './roomDeskArrange';
import { roomName, waitFound } from './roomDeskModel';

export const ROOM_WAITS_PATH = '/crm/room-center/waits';

const link = 'tap relative font-bold underline underline-offset-2 hover:text-pine disabled:opacity-50';

/** 康美养生页头「排队等房」入口按钮（点击进入二级页，实时展示已留房/等候中人数） */
export function WaitsEntryButton({ waits, onOpen }: { waits: readonly RoomWaitView[]; onOpen: () => void }) {
  const held = waits.filter((w) => w.status === 'held').length;
  const waiting = waits.filter((w) => w.status === 'waiting').length;
  return (
    <Button size="sm" variant="secondary" icon={<Clock className="size-4" aria-hidden />} onClick={onOpen} data-testid="room-waits-open">
      排队等房
      {held > 0 && (
        <Badge tone="pine" className="num h-[18px] px-1.5 text-[12px]">
          留 {held}
        </Badge>
      )}
      {waiting > 0 && (
        <Badge tone="ember" className="num h-[18px] px-1.5 text-[12px]">
          排 {waiting}
        </Badge>
      )}
    </Button>
  );
}

/** 承接康美养生页排队等房安排/取消、二级页跳回参数（?room=&tag=、?arrangeWait=）及候排手动优先保护 */
export function useRoomWaitsBridge(opts: {
  board: RoomCenterBoard | undefined;
  rooms: readonly RoomCard[];
  params: URLSearchParams;
  setParams: (next: URLSearchParams, opts?: { replace?: boolean }) => void;
  now: number;
  kit: ReturnType<typeof useAsk>;
  order: Order | null;
  setOrder: (o: Order) => void;
  focusInput: () => void;
  refetchClock: () => void;
  onSelectRoom: (r: RoomCard) => void;
  onOpenGuest: (g: RoomGuestLookup, into?: string) => boolean;
  refresh: (b?: RoomCenterBoard | null) => void;
  no: (title: string, body?: string) => void;
  say: (title: string, body: string | undefined, roomKey: string | null) => void;
  fail: (title: string, e: unknown) => void;
}) {
  const [waitBusy, setWaitBusy] = useState<number | null>(null);
  const [protectBusy, setProtectBusy] = useState(false);
  const latest = useRef(opts);
  latest.current = opts;
  const roomParam = opts.params.get('room');
  const tagParam = opts.params.get('tag');
  const arrangeWaitParam = opts.params.get('arrangeWait');

  const arrangeWait = async (w: RoomWaitView, r: RoomCard) => {
    const cur = latest.current;
    /** 正在给别的客人安排：说一句、不换人 */
    const taken = () => {
      const o = latest.current.order;
      if (!o || o.guest.visitId === w.visitId) return false;
      cur.no(`正在给手牌 ${o.guest.tagCode} 安排`, keyed('一次排一位：先回车派掉这一单，或 Esc 退回', '一次排一位：先派掉这一单，或点「上一步」退回'));
      return true;
    };
    if (taken()) return;
    setWaitBusy(w.id);
    try {
      const g = await api.get<RoomGuestLookup>(`/api/room-center/guest?tag=${encodeURIComponent(w.tagCode)}`);
      if (stuckInRoom(g)) return cur.no(`手牌 ${g.tagCode} 还在 ${g.registeredIn}`, '先给这位客人退房（或换到留的这间），再安排');
      if (taken()) return; // 查的时候已经刷了别人、开了一单：不盖掉
      cur.onSelectRoom(r);
      cur.setOrder({ ...newOrder(g, r.key), itemId: w.itemId, tier: w.tier, vip: !!w.vip });
      if (!noKeys()) cur.focusInput();
      cur.refetchClock();
    } catch (e) {
      cur.fail('取不到这位客人', e);
    } finally {
      setWaitBusy(null);
    }
  };

  const cancelWait = async (w: RoomWaitView) => {
    const cur = latest.current;
    const v = await cur.kit.askFor({
      title: `取消手牌 ${w.tagCode} 的排队等房？`,
      prompt: '回车取消；Esc 不取消',
      confirmDigit: true,
      options: [{ label: '取消排队', sub: w.heldSpaceId ? '留给这位客人的房间接着留给下一位' : w.itemName, value: 'yes' }],
    });
    if (v !== 'yes') return;
    setWaitBusy(w.id);
    try {
      cur.refresh(await api.post<RoomCenterBoard>(`/api/room-center/waits/${w.id}/cancel`, {}));
      cur.no(`手牌 ${w.tagCode} 不再排队等房`);
    } catch (e) {
      if (isRejected(e)) return cur.fail('排队没取消成', e);
      cur.refresh();
      cur.no(`手牌 ${w.tagCode} 的排队取消上没有还不确定（${errorMessage(e)}）`, '看页面上方「排队等房」里还有没有这一位；还在的再点一次「取消」');
    } finally {
      setWaitBusy(null);
    }
  };

  const arrangeWaitRef = useRef(arrangeWait);
  arrangeWaitRef.current = arrangeWait;

  useEffect(() => {
    const cur = latest.current;
    if (!cur.board) return;
    if (!roomParam && !arrangeWaitParam) return;
    const next = new URLSearchParams(cur.params);
    next.delete('room');
    next.delete('tag');
    next.delete('arrangeWait');
    cur.setParams(next, { replace: true });

    if (arrangeWaitParam) {
      const waitId = Number(arrangeWaitParam);
      const w = cur.board.waits.find((x) => x.id === waitId);
      const r = w?.heldSpaceId ? cur.rooms.find((x) => x.spaceId === w.heldSpaceId) : null;
      if (w && r) void arrangeWaitRef.current(w, r);
      return;
    }
    if (roomParam) {
      const r = cur.rooms.find((x) => x.code.toUpperCase() === roomParam.trim().toUpperCase());
      if (r) {
        cur.onSelectRoom(r);
        if (tagParam) {
          void api
            .get<RoomGuestLookup>(`/api/room-center/guest?tag=${encodeURIComponent(tagParam.trim())}`)
            .then((g) => cur.onOpenGuest(g))
            .catch((e) => cur.fail(`手牌 ${tagParam}`, e));
        }
      }
    }
  }, [opts.board, roomParam, tagParam, arrangeWaitParam]);

  const protectAwait = async (r: RoomCard, g: RoomGuestView) => {
    if (r.spaceId === null || g.registrationId === null || protectBusy) return;
    const cur = latest.current;
    const waited = waitedMinutesAt(g.since, cur.now);
    const v = await cur.kit.askFor({
      title: `手牌 ${g.tagCode} 加入优先保护？`,
      prompt: `已候排 ${waited} 分钟（满 ${PRIORITY_PROTECT_MINUTES} 分钟）；仅在客人主动反馈后手动操作，保留原登记时间，不改会员等级`,
      confirmDigit: true,
      options: [{ label: '确认加入优先保护', sub: '进入优先服务队列，与 VIP 同等优先按原登记时间排序', value: 'yes' }],
    });
    if (v !== 'yes') return;
    setProtectBusy(true);
    try {
      const next = await api.post<RoomCenterBoard>(`/api/room-center/rooms/${r.spaceId}/await-protect`, { registrationId: g.registrationId });
      cur.refresh(next);
      cur.say(`手牌 ${g.tagCode} 已加入优先保护`, '已进入优先服务队列并保留原登记时间，仅本次安排有效', r.key);
    } catch (e) {
      cur.fail('未能加入优先保护', e);
    } finally {
      setProtectBusy(false);
    }
  };

  return { waitBusy, arrangeWait, cancelWait, protectAwait, protectBusy };
}

export function WaitsBar({
  waits,
  rooms,
  now,
  busyId,
  onArrange,
  onCancel,
  onOpenPage,
  readOnly,
}: {
  waits: readonly RoomWaitView[];
  rooms: readonly RoomCard[];
  now: number;
  busyId: number | null;
  onArrange: (w: RoomWaitView, room: RoomCard) => void;
  onCancel: (w: RoomWaitView) => void;
  onOpenPage?: () => void;
  /** 只看房态的岗位（只管打扫的后勤）：只看，不安排、不取消 */
  readOnly: boolean;
}) {
  if (!waits.length) return null;
  const roomOf = (w: RoomWaitView) => (w.heldSpaceId === null ? null : (rooms.find((r) => r.spaceId === w.heldSpaceId) ?? null));
  const held = waits.filter((w) => roomOf(w));
  const rest = waits.filter((w) => !roomOf(w));
  const tagMark = (w: RoomWaitView) => (w.vip ? '[VIP] ' : w.priorityProtected ? '[优先保护] ' : '');
  return (
    <div className="max-h-28 shrink-0 space-y-1 overflow-y-auto overscroll-contain border-b border-line bg-lake/8 px-4 py-1.5 text-[12.5px]" data-testid="room-waits">
      {held.map((w) => {
        const room = roomOf(w)!;
        return (
          <p key={w.id} className="font-semibold text-pine" data-testid="room-wait-held">
            {roomName(room)} 空出来了，留给排队第 {w.position} 位的{tagMark(w)}手牌 {w.tagCode}
            {w.guest ? `（${w.guest}）` : ''} · {w.itemName}
            {w.heldAt && <span className={cn('num', heldTooLong(w, now) && 'text-ember-deep')}> · {heldText(w, now)}</span>}
            {!readOnly && (
              <>
                {' '}
                <button type="button" className={link} disabled={busyId === w.id} onClick={() => onArrange(w, room)} data-testid="room-wait-arrange">
                  安排
                </button>{' '}
                <button type="button" className={link} onClick={() => openPrintWindow(`/print/room-wait/${w.id}?auto=1`)} data-testid="room-wait-held-print">
                  领位单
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
              {w.position}. {tagMark(w)}
              {waitText(w, now)}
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
          {onOpenPage && (
            <>
              {' '}
              <button type="button" className={`${link} text-pine`} onClick={onOpenPage} data-testid="room-waits-bar-manage">
                查看排队页 →
              </button>
            </>
          )}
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
