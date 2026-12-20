import { ROOM_STATUS_LABELS, type RoomCard, type RoomCenterBoard } from '@shared/room-center';
import type { ServiceItem } from '@shared/types';
import { bookingClash, capacityText, fitsParty, leftMinutes, occupancyText } from './roomDeskCrm';
import { canMoveIntoOccupiedRoom, fitsItem, heldFor, isLobbyBed, isServiceRoom, openSessionsOf, roomName } from './roomDeskModel';

export function supportedRoomsForChange(args: {
  rooms: readonly RoomCard[];
  from: RoomCard;
  guest: RoomCard['guests'][number];
  sessionId: number;
  newItem: ServiceItem;
  itemOf: (id: number) => ServiceItem | null;
  waits: RoomCenterBoard['waits'] | undefined;
  capacityCheck: boolean;
  now: number;
  defaultMinutes: number;
}): RoomCard[] {
  const { rooms, from, guest, sessionId, newItem, itemOf, waits, capacityCheck, now, defaultMinutes } = args;
  const otherItems = [...guest.sessions.filter((s) => s.status !== 'done' && s.id !== sessionId).map((s) => s.itemId), ...(guest.pending ? [guest.pending.itemId] : [])].map(itemOf);
  const needed = [newItem, ...otherItems];
  const canJoinOccupied = !isLobbyBed(from) && canMoveIntoOccupiedRoom(from, from.guests.length > 1);
  const left = leftMinutes(
    openSessionsOf({ ...from, guests: [guest] }).map((s) => s.s),
    now,
    defaultMinutes,
  );
  const roomOk = (t: RoomCard) =>
    t.status === 'free' ||
    t.status === 'booked' ||
    (t.status === 'maintenance' && !t.maintenance?.pending) ||
    (canJoinOccupied && t.status === 'in_use' && !isLobbyBed(t) && t.merged.length <= 1 && !t.usage && !t.hotel);
  return rooms.filter(
    (t) =>
      isServiceRoom(t) &&
      t.spaceId !== from.spaceId &&
      t.spaceId !== null &&
      roomOk(t) &&
      needed.every((n) => fitsItem(n, t)) &&
      !(heldFor(waits, t) && heldFor(waits, t)!.visitId !== guest.visitId) &&
      fitsParty(t, 1, capacityCheck) &&
      !bookingClash(t, now, left),
  );
}

export function askChangeItemWait(args: {
  askFor: (opts: { title: string; prompt: string; options?: { label: string; sub?: string; value: string }[]; placeholder?: string }) => Promise<string | null>;
  itemName: string;
  techNo: string;
  toRoom: RoomCard | null;
}) {
  return args.askFor({
    title: `换项目 · 暂无空闲会做「${args.itemName}」的技师`,
    prompt: `${args.techNo} 号不做「${args.itemName}」，当前也没有空闲的合适技师。可先转为候排，等钟房有空闲技师再补排`,
    options: [
      { label: '先转候排（不终止操作）', sub: `保留房间${args.toRoom ? `（并换至 ${roomName(args.toRoom)}）` : ''}与手牌，进入候排队列`, value: 'wait' },
      { label: '取消', sub: '保持原项目不动', value: 'cancel' },
    ],
  });
}

export async function findItemForAsk(args: {
  all: readonly ServiceItem[];
  title: string;
  v: string;
  room?: RoomCard;
  notId?: number;
  allowUnsupported?: boolean;
  askFor: (opts: { title: string; prompt: string; options?: { label: string; sub?: string; value: string }[]; placeholder?: string }) => Promise<string | null>;
  no: (title: string, body?: string) => void;
  byKey: { name: string | null; items: ServiceItem[] } | null;
  found: ServiceItem[];
  itemDurationText: (i: ServiceItem) => string;
  formatYuan: (cents: number) => string;
  notFitText: (i: ServiceItem, room: RoomCard) => string;
}): Promise<ServiceItem | null> {
  const { title, v, room, notId, allowUnsupported, askFor, no, byKey, found, itemDurationText, formatYuan, notFitText } = args;
  const hits = room && !allowUnsupported ? found.filter((i) => fitsItem(i, room)) : found;
  if (!hits.length && room && found.length) {
    no(byKey ? `${roomName(room)}不做「${byKey.name ?? v.trim()}」这一类` : notFitText(found[0]!, room), '换这间能做的项目（房型能做哪几类在后台「房间 → 房型与房价」里配）');
    return null;
  }
  if (!hits.length) {
    no(byKey ? `「${v.trim()}」没有对应的分类` : `没有找到项目「${v.trim()}」`, byKey ? '分类快捷键在后台「价目与套餐」里设' : '敲项目名或首字母；敲 /1、/2 按分类列');
    return null;
  }
  let it = hits[0]!;
  if (hits.length > 1) {
    const k = await askFor({
      title,
      prompt: byKey ? `${byKey.name}：${hits.length} 个${hits.length > 9 ? '（先列前 9 个，别的敲名字或首字母）' : ''}` : `「${v.trim()}」对上 ${hits.length} 个`,
      options: hits.slice(0, 9).map((i) => ({
        label: i.name,
        sub: `${itemDurationText(i)} · ${formatYuan(i.price)}${room && !fitsItem(i, room) ? ' · 需换房' : ''}`,
        value: String(i.id),
      })),
    });
    const got = hits.find((i) => String(i.id) === k);
    if (!got) return null;
    it = got;
  }
  if (notId !== undefined && it.id === notId) {
    no('就是现在这个项目');
    return null;
  }
  return it;
}

export async function pickRoomForChangeItem(args: {
  askFor: (opts: { title: string; prompt: string; options?: { label: string; sub?: string; value: string }[]; placeholder?: string }) => Promise<string | null>;
  no: (title: string, body?: string) => void;
  rooms: readonly RoomCard[];
  from: RoomCard;
  guest: RoomCard['guests'][number];
  sessionId: number;
  newItem: ServiceItem;
  itemOf: (id: number) => ServiceItem | null;
  waits: RoomCenterBoard['waits'] | undefined;
  capacityCheck: boolean;
  now: number;
  defaultMinutes: number;
}): Promise<RoomCard | null> {
  const targets = supportedRoomsForChange(args);
  if (!targets.length) {
    args.no(`${roomName(args.from)}不支持「${args.newItem.name}」，且当前没有支持的空闲房间`, '请先清理或空出支持该项目的房间，或改换当前房间支持的项目');
    return null;
  }
  const pickedRoom = await args.askFor({
    title: `${roomName(args.from)} 不支持「${args.newItem.name}」· 请重新安排支持的房间`,
    prompt: `换项目将同时把这位客人换到所选房间（${args.from.guests.length > 1 ? '原房其余客人照常保留' : '保留手牌与账单'}）`,
    options: targets.slice(0, 9).map((t) => ({
      label: roomName(t),
      sub: [t.businessType, capacityText(t) ?? '', occupancyText(t) ?? '', ROOM_STATUS_LABELS[t.status]].filter(Boolean).join(' · '),
      value: t.key,
    })),
    placeholder: '房号',
  });
  if (!pickedRoom) return null;
  const toRoom = targets.find((t) => t.key === pickedRoom) ?? targets.find((t) => t.code.toUpperCase() === pickedRoom.trim().toUpperCase()) ?? null;
  if (!toRoom) {
    args.no(`「${pickedRoom}」不是支持「${args.newItem.name}」的可用房间`);
    return null;
  }
  return toRoom;
}
