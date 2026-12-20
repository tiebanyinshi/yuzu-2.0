import { isLobbyBusinessType, type RoomCard } from '@shared/room-center';

/** 同一份推荐仅抽签一次，房态轮询与弹窗重绘不改变同级房间的先后。 */
export function shuffledRooms<T>(input: readonly T[], seed: number): T[] {
  const rooms = [...input];
  let state = Math.floor(seed * 0x100000000);
  for (let i = rooms.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = Math.floor((state / 0x100000000) * (i + 1));
    [rooms[i], rooms[j]] = [rooms[j]!, rooms[i]!];
  }
  return rooms;
}

export const oneSeat = (r: Pick<RoomCard, 'capacity' | 'businessType'>) => isLobbyBusinessType(r.businessType) || r.capacity === 1;
export const singleFallback = (r: RoomCard) => (!r.capacity ? '没有合适的单人间，这间未填核定人数' : '没有合适的单人间，这间是 ' + r.capacity + ' 人间');
