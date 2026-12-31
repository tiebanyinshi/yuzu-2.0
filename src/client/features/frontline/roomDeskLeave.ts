/**
 * 同房先做完的客人去别的房接着做（试营业前排查，2026-12-31）：几位客人同一间房，先做完的那位要做这间做不了的项目（先 SPA、后足疗）。
 * 原来「退房」要等同房的人都做完、「换房」只能换同一类房、再刷手牌又说「先退房或换房」，三条路都走不通。
 * 现在刷到他先问在这间接着做还是去别的房；去别的房照平常安排，派出去时服务端自动让他离开这间（room-center-leave.ts），同房的人照常用。
 */
import { stuckInRoom, type RoomCard, type RoomGuestLookup, type RoomGuestView } from '@shared/room-center';
import { api } from '../../lib/api';
import type { useAsk } from './deskKit';
import { idleGuestsOf, isPartyHost, isServiceRoom, roomName, type RoomTalk } from './roomDeskModel';

/** 客人菜单里放不放「去别的房做」：钟都下了、没在候排、没有排着的钟，房里还有别的客人（服务端照登记单再核对一遍） */
export const canGoElsewhere = (r: RoomCard, g: Pick<RoomGuestView, 'visitId' | 'kind' | 'queued'>): boolean =>
  isServiceRoom(r) &&
  r.kind !== 'hall' &&
  !isPartyHost(r) &&
  g.kind !== 'room' &&
  g.kind !== 'rest' &&
  g.queued.length === 0 &&
  idleGuestsOf(r).some((x) => x.visitId === g.visitId) &&
  r.guests.some((x) => x.visitId !== g.visitId && x.registrationId !== null);

/** 去别的房做，说清会怎样 */
export const ELSEWHERE_SUB = '另选项目和房间；派出去时自动离开这间，同房的客人照常用';

/** 刷到同房先做完的那位：问在这间接着做，还是去别的房 */
export async function askNextRoom(kit: Pick<ReturnType<typeof useAsk>, 'askFor'>, g: RoomGuestLookup, at: RoomCard, c: { stay: (guest: RoomGuestView) => unknown; go: () => unknown }) {
  const guest = at.guests.find((x) => x.visitId === g.visitId);
  const v = await kit.askFor({
    title: `手牌 ${g.tagCode} 在 ${roomName(at)}，项目都做完了`,
    prompt: '还要做项目的话，在哪做？',
    options: [
      { label: '在这间接着做', sub: '列这间能做的项目', value: 'stay' },
      { label: '去别的房做', sub: ELSEWHERE_SUB, value: 'go' },
    ],
  });
  if (v === 'stay' && guest) c.stay(guest);
  if (v === 'go') c.go();
}

/** 客人菜单选了「去别的房做」：照刷了一张没进房的手牌那样开一单；取的时候又派了钟、排了钟的照实说 */
export async function goElsewhere(tag: string, c: Pick<RoomTalk, 'no' | 'fail'> & { open: (g: RoomGuestLookup) => unknown }) {
  try {
    const g = await api.get<RoomGuestLookup>(`/api/room-center/guest?tag=${encodeURIComponent(tag)}`);
    if (stuckInRoom(g)) return c.no(`手牌 ${g.tagCode} 还在 ${g.registeredIn}`, '他还有没做完的项目，或同房只剩他一位：做完按 F6 退房，再安排去别的房');
    c.open({ ...g, registeredIn: null });
  } catch (e) {
    c.fail(`手牌 ${tag}`, e);
  }
}
