/**
 * 房态里「没有房间的钟」（QM13，店主 2026-12-04 定 A；docs/FRONTLINE_CLOCKROOM.md 第 7.1 节、docs/FRONTLINE_ROOMS.md 第 2.11 节）：
 * 收银台加项目时带了技师、待派钟补派、按预约派钟，派的时候没选房间的钟单，房间卡片里看不到（房态只列房间里的钟）。
 * 在房间卡片上方列出来：选房间（钟房原有的「换房间」接口，选好以后照常出现在那间房里，房间里的操作都能用）、上钟、下钟；
 * 输 wf（没房间）也能做。泡池技师的钟不列（在泡池页下钟）。接口、权限都是柚子现有的（钟房派钟）。
 */
import type { BoardSession, ClockroomBoard } from '@shared/clockroom';
import { normalizeTagCode } from '@shared/frontdesk';
import { ROOM_STATUS_LABELS, type RoomCard as Room } from '@shared/room-center';
import type { ItemFit } from '@shared/room-waits';
import type { ServiceItem } from '@shared/types';
import { api, ApiError } from '../../lib/api';
import type { useAsk } from './deskKit';
import { sideOfKind } from './poolDeskModel';
import { askTag, canHostByHand, fitsItem, roomName, sessionText, sessionsOf } from './roomDeskModel';

type Kit = ReturnType<typeof useAsk>;

/** 没有房间、房间卡片里也看不到的钟（泡池技师的除外）：在钟上的在前，再按派的先后 */
export function looseSessions(clock: ClockroomBoard | undefined, rooms: readonly Room[]): BoardSession[] {
  if (!clock) return [];
  const inRooms = new Set(rooms.flatMap((r) => sessionsOf(r).map((x) => x.s.id)));
  const pool = new Set(clock.technicians.filter((t) => sideOfKind(t.kind) !== null).map((t) => t.id));
  return clock.sessions
    .filter((s) => s.space === null && !inRooms.has(s.id) && !pool.has(s.technicianId))
    .sort((a, b) => Number(b.status === 'serving') - Number(a.status === 'serving') || a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
}

/** 一张钟单的写法：「手牌 A023 · 07 号 张三 · 足疗 60 分钟」 */
export const looseLabel = (s: BoardSession) => `手牌 ${s.tagCode} · ${s.techNo} 号 ${s.techName} · ${s.itemName} ${s.minutes} 分钟`;
const looseState = (s: BoardSession, now: number) => sessionText(s, now, s.createdAt);

/**
 * 能把这张钟单排进去的房间：空着的技师房、大厅床位（同「这一单」选房间；维修的手动选照常，店主 2026-12-18），再加这位客人已经在、没经房态登记的那间
 * （钟房直接派进来的；经房态登记的客人钟单跟着登记走，那间房看不到登记以前的钟，不列）
 */
export const roomsForLoose = (rooms: readonly Room[], s: BoardSession, item: ItemFit | null = null) => {
  const own = rooms.filter((r) => r.spaceId !== null && r.guests.some((g) => g.visitId === s.visitId && g.registrationId === null));
  // 店主 2026-12-15 需求 4：做不了这张钟单的项目的空房不列（客人已经在的那间照旧列，服务端再核对）
  return [...own, ...rooms.filter((r) => canHostByHand(r) && !own.includes(r) && fitsItem(item, r))];
};

export function useLooseClocks(c: {
  kit: Kit;
  rooms: readonly Room[];
  /** 项目（看这张钟单的项目能进哪几间，需求 4） */
  items: readonly ServiceItem[];
  clock: ClockroomBoard | undefined;
  now: number;
  say: (title: string, body: string | undefined, roomKey: string | null) => void;
  no: (title: string, body?: string) => void;
  fail: (title: string, e: unknown) => void;
  refresh: () => void;
}) {
  const { kit, rooms, no, fail, say, refresh } = c;
  const list = looseSessions(c.clock, rooms);

  /** 选房间：选好以后这个钟出现在那间房里（照钟房原有的换房间，带房间的版本号，刚被别人改过就拒绝） */
  const pickRoom = async (s: BoardSession) => {
    const options = roomsForLoose(rooms, s, c.items.find((i) => i.id === s.itemId) ?? null);
    if (!options.length) return no('现在没有空着的技师房、床位', '先等房间清出来；上钟、下钟不用等房间');
    const v = await kit.askFor({
      title: `选房间 · ${s.techNo} 号 ${s.techName} · ${s.itemName}`,
      prompt: `手牌 ${s.tagCode} 的这个钟排进哪一间？输入序号或房号后回车；直接回车用第一间`,
      confirmDigit: true,
      options: options.slice(0, 9).map((r) => ({
        label: roomName(r),
        sub: [r.guests.some((g) => g.visitId === s.visitId) ? '客人在这间' : '', r.businessType, ROOM_STATUS_LABELS[r.status]].filter(Boolean).join(' · '),
        value: r.key,
      })),
      placeholder: '房号',
    });
    if (!v) return;
    const to = rooms.find((r) => r.key === v) ?? rooms.find((r) => r.code.toUpperCase() === v.trim().toUpperCase());
    if (!to) return no(`没有房间「${v}」`);
    if (!options.includes(to) || to.spaceId === null)
      return no(
        `${roomName(to)}现在是「${ROOM_STATUS_LABELS[to.status]}」，不能排进去`,
        to.status === 'dirty' ? '先清洁完成再用' : to.status === 'inspect' ? '查房员点「查房完成」以后再用' : '换一间空着的技师房或床位',
      );
    try {
      await api.post(`/api/clockroom/sessions/${s.id}/space`, { spaceId: to.spaceId, expectedVersion: s.spaceVersion });
      refresh();
      say(`${s.techNo} 号 ${s.techName}的钟排进 ${roomName(to)}`, `手牌 ${s.tagCode} · ${s.itemName}；上钟、下钟、加钟在这间房里做`, to.key);
    } catch (e) {
      refresh();
      fail('没排进房间', e);
    }
  };

  /** 上钟 / 下钟（同房间里的 F5）：要到房核对的先问客人的手牌号（技师自己填，不带入） */
  const toggle = async (s: BoardSession) => {
    if (s.status === 'waiting' && s.needsTagCheck) {
      const tag = await askTag(kit, {
        title: `到房核对 · ${s.techNo} 号 ${s.techName}`,
        prompt: `${s.itemName}（还没选房间）：技师到客人跟前当面核对手牌，自己填客人的手牌号；对上了这一刻开始计时`,
        placeholder: '客人的手牌号（技师填）',
      });
      if (!tag?.trim()) return;
      try {
        await api.post(`/api/clockroom/sessions/${s.id}/arrive`, { tagCode: tag.trim() });
        refresh();
        return say(`${s.techNo} 号到房核对通过，开始计时`, `手牌 ${s.tagCode} · ${s.itemName} · ${s.minutes} 分钟；还没选房间`, null);
      } catch (e) {
        refresh();
        if (e instanceof ApiError && e.code === 'TAG_MISMATCH') return fail('手牌号对不上，没有开始计时', e);
        return fail('没核对上', e);
      }
    }
    const start = s.status === 'waiting';
    try {
      await api.post(`/api/clockroom/sessions/${s.id}/${start ? 'start' : 'finish'}`);
      refresh();
      say(
        start ? `${s.techNo} 号 ${s.techName}上钟，开始计时` : `${s.techNo} 号 ${s.techName}下钟`,
        start ? `手牌 ${s.tagCode} · ${s.itemName} · ${s.minutes} 分钟；还没选房间` : `手牌 ${s.tagCode} · ${s.itemName}；技师按店里的规则回排位`,
        null,
      );
    } catch (e) {
      refresh();
      fail(start ? '没上钟' : '没下钟', e);
    }
  };

  /** 输 wf（没房间）：几个钟先问是哪一个（滴客人的手牌也行），再问选房间还是上钟 / 下钟 */
  const command = async () => {
    if (!list.length) return no('没有没选房间的钟', '收银台加项目带技师、待派钟补派、按预约派钟时没选房间的钟会列在房间卡片上方');
    let one = list[0]!;
    if (list.length > 1) {
      const v = await kit.askFor({
        title: '没有房间的钟',
        prompt: '哪一个钟？',
        // 手牌放在最前面：滴客人的手牌就选这一个钟（tagOptionsOf）
        // 选项的值带前缀（session:钟单编号），敲的手牌号（也可能是一串数字）不会被当成钟单编号（Codex 审查 9ece91c）
        options: list.slice(0, 9).map((s) => ({ label: looseLabel(s), sub: looseState(s, c.now).text, value: `session:${s.id}` })),
      });
      if (v === null) return;
      // 选的、滴的是选项；敲的是手牌号时按手牌找（一张牌几个钟取第一个）
      const hit = list.find((s) => `session:${s.id}` === v) ?? list.find((s) => s.tagCode === normalizeTagCode(v));
      if (!hit) return no(`没有手牌「${v.trim()}」的钟`, '按序号选，或敲客人的手牌号');
      one = hit;
    }
    const act = await kit.askFor({
      title: `没有房间的钟 · ${one.techNo} 号 ${one.techName}`,
      prompt: `${looseLabel(one)}：${looseState(one, c.now).text}`,
      options: [
        { label: '选房间', sub: '选好以后在那间房里上钟、下钟、加钟', value: 'room' },
        { label: one.status === 'serving' ? '下钟' : one.needsTagCheck ? '到房核对' : '上钟', sub: '不选房间直接做', value: 'clock' },
      ],
    });
    if (act === 'room') return pickRoom(one);
    if (act === 'clock') return toggle(one);
  };

  return { list, pickRoom, toggle, command };
}

const barButton = 'tap relative h-8 rounded-full border border-line bg-card px-3 font-semibold text-ink-2 hover:border-line-strong disabled:text-ink-4';

/** 房间卡片上方一条：没有房间的钟，每个钟一行「选房间」「上钟 / 下钟」 */
export function LooseClocksBar({ loose, now }: { loose: ReturnType<typeof useLooseClocks>; now: number }) {
  if (!loose.list.length) return null;
  return (
    <div className="max-h-[168px] shrink-0 overflow-y-auto border-b border-line bg-ember/10 px-4 py-2 text-[12.5px]" data-testid="room-loose">
      <p className="font-bold text-ember-deep">没有房间的钟 {loose.list.length} 个：派的时候没选房间，房间卡片里看不到；选个房间，或直接上钟、下钟（输 wf 也行）</p>
      <ul className="mt-1 grid gap-1">
        {loose.list.map((s) => {
          const st = looseState(s, now);
          return (
            <li key={s.id} className="flex flex-wrap items-center gap-2 text-ink-2" data-testid={`room-loose-${s.id}`}>
              <span className="min-w-0 flex-1">
                {looseLabel(s)}
                <span className={st.late ? 'font-semibold text-clay' : 'text-ink-3'}> · {st.text}</span>
              </span>
              <button type="button" onClick={() => void loose.pickRoom(s)} className={barButton} data-testid={`room-loose-room-${s.id}`}>
                选房间
              </button>
              <button type="button" onClick={() => void loose.toggle(s)} className={barButton} data-testid={`room-loose-clock-${s.id}`}>
                {s.status === 'serving' ? '下钟' : s.needsTagCheck ? '到房核对' : '上钟'}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
