/**
 * 写完的结果先放进看板（1 月 1 日内测复盘，2027-01-01）：发牌、开台、入住、开单成功以后，看板要等下一次取回来才有这一位；
 * 这一小段里按键认的还是旧看板——F8 打开上一位的客人卡、+ 把下一位并进上一位那一组、刚开的台按 F5 说没有在用餐。
 * 所以先按门店系统的回话把这几位补进看板，再照旧重取；重取回来整份替换，这里补的只用这一小段。只改页面上的看板，不发请求。
 */
import { useQueryClient } from '@tanstack/react-query';
import type { SharedTableBill, TableSessionBrief, TableSessionDetail, TablesBoard } from '@shared/dining';
import type { BoardVisit, CheckinResult, FrontdeskBoard, VisitKids } from '@shared/frontdesk';
import type { RoomCard, RoomCenterBoard } from '@shared/room-center';
import type { StayDetail } from '@shared/rooms';
import { usageGuestText, type UsageDetail } from '@shared/usages';
import { fk, useRefreshFrontdesk } from '../frontdesk/queries';

/** 接待单上记的这一位：会员、称呼、类别、儿童（回话里没有，页面自己知道） */
export type IssuedGuest = Pick<BoardVisit, 'guestLabel' | 'guestCategory'> & { memberId?: number | null; memberName?: string | null; kids?: VisitKids };

/**
 * 刚发的几张牌。金额、券、备注这些等重取（先写 0、空）。看板已经是发牌以后取的就不动：查回的单可能早就换了牌、离了店；
 * 加人时把被加入的那位（joinVisitId）也算进同一组——他原来一个人来的，这次才有组
 */
export function withIssued(b: FrontdeskBoard, sent: CheckinResult['visits'], joinVisitId: number | null, who: (tagCode: string) => IssuedGuest): FrontdeskBoard {
  const fresh = new Map(sent.filter((v) => v.checkedInAt > b.serverTime).map((v) => [v.tagCode, v]));
  if (!fresh.size) return b;
  const groupId = sent.find((v) => v.groupId)?.groupId ?? null;
  const joined = b.tags.find((t) => t.visit?.id === joinVisitId)?.visit;
  const inGroup = (v: BoardVisit) => groupId !== null && (v.groupId === groupId || v.id === joinVisitId);
  const groupOpenCount = b.tags.filter((t) => t.visit && inGroup(t.visit)).length + fresh.size;
  return {
    ...b,
    tags: b.tags.map((t) => {
      if (t.visit) return inGroup(t.visit) ? { ...t, visit: { ...t.visit, groupId, groupOpenCount } } : t;
      const v = fresh.get(t.code);
      if (!v) return t;
      const visit: BoardVisit = {
        id: v.id,
        visitNo: v.visitNo,
        billId: v.billId,
        checkedInAt: v.checkedInAt,
        memberId: null,
        memberName: null,
        memberPhoneTail: null,
        groupId,
        groupNo: joined?.groupNo ?? null,
        groupOpenCount,
        amountCents: 0,
        lineCount: 0,
        memberGradeLabel: null,
        coupons: 0,
        gifts: 0,
        awaySince: null,
        awayLockUntil: null,
        openTodos: 0,
        remarkTags: [],
        ...who(t.code),
      };
      return { ...t, visit };
    }),
  };
}

/** 发卡台发完：先补进看板，再重取；返回这几位的来访编号（接着选中他们那一组） */
export function useShowIssued() {
  const qc = useQueryClient();
  const refresh = useRefreshFrontdesk();
  return (sent: CheckinResult['visits'], joinVisitId: number | null, who: (tagCode: string) => IssuedGuest) => {
    qc.setQueryData<FrontdeskBoard>(fk.board, (b) => b && withIssued(b, sent, joinVisitId, who));
    const ids = sent.map((v) => v.id);
    refresh(ids);
    return ids;
  };
}

/** 刚开的台（拼台的进「拼台」那一列）；查回来时已经结了的不放回去 */
export function withOpenedTable(b: TablesBoard, d: TableSessionDetail): TablesBoard {
  if (d.status !== 'open') return b;
  const lines = d.lines.filter((l) => l.status === 'active');
  const bill: SharedTableBill = { id: d.id, sessionNo: d.sessionNo, guests: d.guests, guestLabel: d.guestLabel, amount: d.amount, kind: d.kind };
  const session: TableSessionBrief = {
    ...bill,
    tableId: d.tableId,
    memberId: d.member?.id ?? null,
    memberName: d.member?.name ?? null,
    openedAt: d.openedAt,
    openedByName: d.openedByName,
    lineCount: lines.length,
    pendingDishes: d.pending.length,
    mergedInto: d.mergedInto?.sessionId ?? null,
  };
  return {
    ...b,
    tables: b.tables.map((t) => {
      if (t.id !== d.tableId) return t;
      if (!t.session || t.session.id === d.id) return { ...t, session };
      return { ...t, shared: [...(t.shared ?? []).filter((s) => s.id !== d.id), bill] };
    }),
  };
}

const patchRoom = (b: RoomCenterBoard, is: (r: RoomCard) => boolean, to: (r: RoomCard) => Partial<RoomCard>): RoomCenterBoard => ({
  ...b,
  rooms: b.rooms.map((r) => (is(r) ? { ...r, ...to(r) } : r)),
});

/** 刚入住的客房 */
export const withCheckedIn = (b: RoomCenterBoard, stay: StayDetail): RoomCenterBoard =>
  stay.status !== 'open'
    ? b
    : patchRoom(
        b,
        (r) => r.hotel?.id === stay.roomId,
        (r) => ({
          status: 'in_use',
          hotel: { ...r.hotel!, status: 'occupied', stay },
          guestText: stay.memberName ?? (stay.guestLabel || `手牌 ${stay.tagCode}`),
          since: stay.checkedInAt,
          amount: stay.chargedAmount,
        }),
      );

/** 刚开的单、刚加的人、刚换的主手牌（轰趴房、棋牌房这些开房计时的） */
export const withUsage = (b: RoomCenterBoard, usage: UsageDetail): RoomCenterBoard =>
  usage.status !== 'open'
    ? b
    : patchRoom(
        b,
        (r) => r.spaceId === usage.spaceId && !r.hotel,
        () => ({ status: 'in_use', usage, usageOpen: true, usagePriced: usage.priced, guestText: usageGuestText(usage), since: usage.openedAt }),
      );
