/**
 * CRM 房态流程优化 P01（店主 2026-12-08《CRM房态流程优化需求开发文档》，docs/CRM_ROOM_FLOW.md）房态新版用的小工具，不带界面：
 * 需求 3 房里几位 / 核定几位、需求 5 自动排房怎么挑「最合适的一间」、需求 7 这一单的「上一步」走到哪一步。
 */
import type { BoardTechnician } from '@shared/clockroom';
import type { RoomCard as Room } from '@shared/room-center';

/** 还能进几位：房里的客人（登记了的、钟房直接派进来的都算，与服务端的核对同一个数）对核定人数；没填核定人数（容量）的为 null，不限 */
export const seatsLeft = (r: Pick<Room, 'guests' | 'capacity'>) => (r.capacity && r.capacity > 0 ? Math.max(0, r.capacity - r.guests.length) : null);

/** 卡片上的「当前人数/核定人数」：在用的写 2/4 人，空着的写 4 人；没填核定人数的不写 */
export const occupancyText = (r: Pick<Room, 'guests' | 'capacity' | 'status'>) =>
  !r.capacity || r.capacity <= 0 ? null : r.status === 'in_use' ? `${r.guests.length}/${r.capacity} 人` : `${r.capacity} 人间`;

/**
 * 需求 6 重房检查：这间房今天还没到店的预约（看板给的是最早的一张）和这一单 [现在, 现在 + 时长) 重叠——自动排房不推荐，
 * 敲房号选了也先说；服务端照样核对（预约不止一张时以服务端为准）
 */
export const bookingClash = (r: Pick<Room, 'booking' | 'kind'>, now: number, minutes: number) =>
  r.kind !== 'hall' && !!r.booking && new Date(r.booking.startsAt).getTime() < now + minutes * 60_000 && new Date(r.booking.endsAt).getTime() > now;

/** 一间房放不放得下这几位（按核定人数拦开着、填了核定人数时才算） */
export const fitsParty = (r: Pick<Room, 'guests' | 'capacity'>, party: number, check: boolean) => {
  const left = seatsLeft(r);
  return !check || left === null || left >= party;
};

/**
 * 自动排房（需求 5）：在能用的空房里挑最合适的一间排第一，其余按合适的先后。
 * 先后：留给这位客人的（排队等房等到的）→ 选中的那间 → 核定人数够、又最接近这几位的（不占大房）→ 没填核定人数的 → 房号。
 * 放不下这几位的（按核定人数拦开着时）不列。
 */
export function rankRooms(list: readonly Room[], party: number, o: { check: boolean; held?: (r: Room) => boolean; prefer?: string | null }): Room[] {
  const cap = (r: Room) => (r.capacity && r.capacity > 0 ? r.capacity : Number.POSITIVE_INFINITY);
  const score = (r: Room) => (o.held?.(r) ? 0 : o.prefer && r.key === o.prefer ? 1 : 2);
  return list
    .filter((r) => fitsParty(r, party, o.check))
    .slice()
    .sort((a, b) => score(a) - score(b) || cap(a) - cap(b) || a.code.localeCompare(b.code, 'zh-Hans-CN', { numeric: true }));
}

/** 自动排房推荐的那一间为什么排第一（右下就地问的小字） */
export function rankReason(r: Room, party: number, o: { held?: (r: Room) => boolean; prefer?: string | null }) {
  if (o.held?.(r)) return '留给这位客人（排队等到的）';
  if (o.prefer && r.key === o.prefer) return '选中的这间';
  if (r.capacity && r.capacity > 0) return r.capacity === party ? `${r.capacity} 人间，刚好 ${party} 位` : `${r.capacity} 人间，够 ${party} 位里最小的`;
  return '空闲';
}

/**
 * 这一单的「上一步」（需求 7）：手牌 → 项目 → 房间 → 技师 → 确认（null）。退回去只是把光标挪到那一步，已经填的都留着；
 * 回车保留这一步、往下走一步；在那一步敲新的（项目、房号、#工号）就换掉。退到手牌再退是取消这一单。
 */
export const ORDER_STEPS = ['guest', 'item', 'room', 'tech'] as const;
export type OrderStep = (typeof ORDER_STEPS)[number];
export const ORDER_STEP_LABELS: Record<OrderStep, string> = { guest: '手牌', item: '项目', room: '房间', tech: '技师' };

/** 现在在哪一步：退回去的那一步；没退的按还差的第一样；都齐了是确认（null） */
export const stepNow = (back: OrderStep | null, missing: OrderStep | null): OrderStep | null => back ?? missing;

/** 上一步：确认 → 技师 → 房间 → 项目 → 手牌 → 取消 */
export function prevStep(at: OrderStep | null): OrderStep | 'cancel' {
  if (at === null) return 'tech';
  const i = ORDER_STEPS.indexOf(at);
  return i <= 0 ? 'cancel' : ORDER_STEPS[i - 1]!;
}

/** 回车保留这一步、往下走：下一步还没填的交给平常的流程（null），填了的停在那一步 */
export function nextStep(at: OrderStep, filled: (s: OrderStep) => boolean): OrderStep | null {
  const i = ORDER_STEPS.indexOf(at);
  const next = ORDER_STEPS[i + 1];
  return next && filled(next) ? next : null;
}

/** 需求 9：技师现在为什么不是当班空闲（停牌、没上牌、暂离、在钟上、派了没到）；是当班空闲的为 null（与服务端 assertDesignatedIdle 同一个判断） */
export const notIdleText = (t: Pick<BoardTechnician, 'suspendedAt' | 'state' | 'busy'>): string | null =>
  t.suspendedAt ? '停牌中' : t.state !== 'on' ? (t.state === 'rest' ? '暂离' : '还没上牌') : t.busy ? (t.busy.status === 'serving' ? '在钟上' : '派了钟还没上') : null;
