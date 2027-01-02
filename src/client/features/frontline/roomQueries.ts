// 房态中心（8.1.15，docs/ROOM_CENTER_V8115.md）的取数与提交（8.3.23 从 room-center/queries.ts 挪到这里，旧版房态删了）：看板 10 秒刷新一次（共用的 useLivePoll：页面在后台、连不上服务器时不取，
// 回到页面、网络恢复时马上取），房间历史点开时取。
// 房间动作（换房、退房、并房、拆并、维修、恢复、标待清、清洁完成）8.1.16 起带操作编号，照前台的「结果待确认」（useRoomAction）。

import { useEffect, useMemo, useRef } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ClockroomBoard } from '@shared/clockroom';
import type { TagByCard } from '@shared/frontdesk-risk';
import type { RoomCard, RoomCenterBoard, RoomHistory } from '@shared/room-center';
import { api } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useSession } from '../../lib/session';
import { useFrontdeskOp } from '../frontdesk/pending';
import { roomsKey } from '../../lib/rooms';
import type { RoomTalk } from './roomDeskModel';

export const roomCenterKey = ['room-center'] as const;
/**
 * 钟房看板的缓存键：登记、续钟、换房以后让钟房跟着刷新，登记对话框按它取技师（钟房、泡池、大屏、上钟播报共用）。
 * 8.3.23 旧版钟房删了，原来在旧版钟房页里的 clockKey、useClockroom 并到这里
 */
export const clockroomKey = ['clockroom'] as const;

/** 钟房看板，10 秒刷新一次（钟房、泡池用） */
export function useClockroom() {
  return useQuery({ queryKey: clockroomKey, queryFn: () => api.get<ClockroomBoard>('/api/clockroom'), refetchInterval: 10_000 });
}

/** 别台签到不会改变钟单。开始补排时只查一次，筛客人、排位、按工号选人和核价共用本次结果。 */
export function useAssignClock({ no, fail }: Pick<RoomTalk, 'no' | 'fail'>, load: () => Promise<ClockroomBoard | undefined>) {
  const loading = useRef(false);
  return async () => {
    if (loading.current) return;
    loading.current = true;
    try {
      const clock = await load();
      if (!clock) no('技师名单刷新失败', '请重新排技师');
      return clock;
    } catch (e) {
      fail('技师名单刷新失败', e);
    } finally {
      loading.current = false;
    }
  };
}

const historyKey = (spaceId: number | null) => ['room-center', 'history', spaceId] as const;

/** 多台终端同时登记、退房、改房态：看板多久刷新一次 */
const ROOM_CENTER_REFRESH_MS = 10_000;

export function useRoomCenter() {
  const q = useQuery({ queryKey: roomCenterKey, queryFn: () => api.get<RoomCenterBoard>('/api/room-center'), placeholderData: keepPreviousData });
  useLivePoll(
    async (isLive) => {
      if (isLive()) await q.refetch({ cancelRefetch: false });
    },
    [],
    { intervalMs: ROOM_CENTER_REFRESH_MS },
  );
  return q;
}

/**
 * 房间里的钟变了（别处派钟、换人、上钟、下钟）：钟房看板当场跟着取（试营业前排查，2026-12-31）。两份看板各取各的，房态先到、钟房看板最多慢 20 秒，
 * 房卡上写着技师已经派走、右栏还当他空着，按一下又派了一个
 */
export function useClockFollowsRooms(rooms: readonly RoomCard[], refetch: () => unknown, on: boolean) {
  const sig = useMemo(() => (on ? rooms.flatMap((r) => r.guests.flatMap((g) => g.sessions.map((s) => `${s.id}${s.status}${s.technicianId}`))).join() : ''), [rooms, on]);
  const seen = useRef(sig);
  useEffect(() => {
    if (seen.current === sig) return;
    seen.current = sig;
    if (on) void refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, on]);
}

export const useRoomHistory = (spaceId: number | null) =>
  useQuery({ queryKey: historyKey(spaceId), queryFn: () => api.get<RoomHistory>(`/api/room-center/rooms/${spaceId}/history`), enabled: spaceId !== null });

/** 房态中心动过以后别的页面也要跟着变的几份数据：钟房看板、客房看板与平面图（都在 ['rooms'] 下）、派对房看板 */
export function useRefreshRoomCenter() {
  const qc = useQueryClient();
  return async (board?: RoomCenterBoard | null): Promise<void> => {
    // 服务端回了最新的看板就直接用上，只让房间历史、退房预览这些重新取；没回（出错、结果不确定、查回的）整份重新取。
    // 先取消还在路上的那次取看板：动作之前发出、之后才回来的是旧的，会把这间盖回动作之前，接着按就被拒（同 ClockDeskPage 的 setBoard）
    if (board) {
      await qc.cancelQueries({ queryKey: roomCenterKey, exact: true });
      qc.setQueryData(roomCenterKey, board);
    }
    void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === roomCenterKey[0] && (!board || q.queryKey.length > 1) });
    void qc.invalidateQueries({ queryKey: clockroomKey });
    void qc.invalidateQueries({ queryKey: roomsKey });
    void qc.invalidateQueries({ queryKey: ['usages'] });
  };
}

/** 房间动作的两类操作编号：改房态（维修、恢复、标待清、清洁完成）、调度（换房、退房、并房、拆并） */
export type RoomOpType = 'space_state' | 'space_dispatch';

/**
 * 房间动作（8.1.16）：带操作编号，照前台的「结果待确认」——提交前本机存原编号与原请求（存不了就不发），超时、断网、服务器出错以后
 * 这间房上同一类的动作锁住，只能查回、按原内容重新提交（同一个编号只生效一次）或确认作废（服务端登记以后原请求再到也不生效）。
 * 房态版本号照旧带着（第二道：两个人同时点、带着旧状态重做的被拒绝）。成功时服务端回最新的看板，直接用上；查回的没有看板，重新取。
 */
export function useRoomAction(room: Pick<RoomCard, 'spaceId' | 'code'>, type: RoomOpType) {
  const session = useSession();
  const refresh = useRefreshRoomCenter();
  const op = useFrontdeskOp<RoomCenterBoard | true>({
    type,
    visitId: null,
    spaceId: room.spaceId,
    staffName: session.staff.displayName,
    pick: (found) => (found.type === type ? true : null),
  });
  /** 提交一个动作；生效了（含查回、按原内容重新提交）返回 true。also：换房、并房连着的另一间（那一间上也不能另起一笔） */
  const run = async (action: string, body: Record<string, unknown>, summary: string, also?: number): Promise<boolean> => {
    const r = await op.submit((key) => ({
      url: roomUrl(room.spaceId!, action),
      body: { clientKey: key, ...body },
      tagCodes: [`房 ${room.code}`],
      summary,
      amount: null,
      ...(also ? { spaceIds: [room.spaceId!, also] } : {}),
    }));
    await refresh(r && r !== true ? r : null);
    return r !== null;
  };
  return { type, op, run, busy: op.busy, locked: op.locked, resolved: () => void refresh() };
}

/** 「结果待确认」查回来：按挂账的编号查到这位客人的账单或房态挂账结果，就是登记（续钟/加项/补单等）已经生效——交给页面重新取 */
export const foundPosted = (found: { found: true; type?: string } | { found: false }): true | null => (found.found && ('visit' in found || found.type === 'room_bill') ? true : null);

/** 房态与项目安排按芯片号查手牌（不依赖 frontdesk.read） */
export const lookupRoomCard = (uid: string) => api.get<TagByCard>(`/api/room-center/tags/by-card?uid=${encodeURIComponent(uid)}`);

/** 房间的操作地址 */
export const roomUrl = (spaceId: number, action: string) => `/api/room-center/rooms/${spaceId}/${action}`;
