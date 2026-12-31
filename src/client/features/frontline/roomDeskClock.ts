/**
 * 房间页 F5 上钟 / 下钟（从 RoomDeskPage.tsx 原样拆出来，页面不过 1500 行）：要到房核对的先问客人的手牌号（技师自己填，不带入）；几个钟先问是哪一个。
 * 上钟前核对客人（CRM 房态 P02 需求 8），对了才开始计时；到房核对开着的走技师填手牌那一步；没到钟就下的先问一句（finishAsk.ts）
 */
import { normalizeTagCode } from '@shared/frontdesk';
import type { RoomCard as Room, RoomCenterBoard } from '@shared/room-center';
import { api, ApiError, errorMessage } from '../../lib/api';
import { keyed } from '../../lib/keysMode';
import { serverNowMs } from '../../lib/serverClock';
import { confirmEarlyFinish } from './finishAsk';
import { askTag, awaitingOf, openSessionsOf, roomName, type RoomTalk } from './roomDeskModel';

export interface ClockToggleCtx extends RoomTalk {
  roomScoped?: boolean;
  bad: (title: string, body?: string) => void;
  refresh: (board?: RoomCenterBoard) => void;
  refetchClock: () => void;
}

export function clockToggle(c: ClockToggleCtx) {
  const { kit, say, no, fail, refresh } = c;
  return async (r: Room) => {
    const list = openSessionsOf(r);
    if (!list.length)
      return no(`${roomName(r)}没有可以上钟、下钟的项目`, awaitingOf(r).length ? keyed('候排的客人还没排技师：按 F9 或回车排技师', '候排的客人还没排技师：点「排候排的技师」') : undefined);
    let one = list[0]!;
    if (list.length > 1) {
      const v = await kit.askFor({
        title: `上钟 / 下钟 · ${roomName(r)}`,
        prompt: '哪一个钟？',
        options: list.map((x, k) => ({
          // 手牌放在最前面：滴客人的手牌就选这一个钟（tagOptionsOf）
          label: `手牌 ${x.g.tagCode} · ${x.s.techNo} 号 ${x.s.techName} · ${x.s.itemName}`,
          sub: x.s.status === 'waiting' ? (x.s.needsTagCheck ? '等到房核对' : '待上钟') : '在钟上',
          value: `clock:${k}`,
        })),
      });
      if (v === null) return;
      // 选的、滴的是选项（值带前缀）；敲的是手牌号时按手牌找，找不到不做（以前敲的对不上时默认第一个钟，Codex 审查 9ece91c 同类）
      const hit = list.find((_, k) => `clock:${k}` === v) ?? list.find((x) => x.g.tagCode === normalizeTagCode(v));
      if (!hit) return no(`${roomName(r)}没有手牌「${v.trim()}」的钟`, '按序号选，或敲客人的手牌号');
      one = hit;
    }
    const { s } = one;
    const endpoint = c.roomScoped ? `/api/room-center/rooms/${r.spaceId}/sessions/${s.id}` : `/api/clockroom/sessions/${s.id}`;
    // 康美房内接口已经返回新房态。先更新卡片再报成功，紧接着点加钟也按上钟后的状态判断。
    const applyClock = async (action: 'arrive' | 'start' | 'finish', body?: { tagCode: string }) => {
      const url = `${endpoint}/${action}`;
      if (c.roomScoped) refresh(await api.post<RoomCenterBoard>(url, body));
      else {
        await api.post(url, body);
        refresh();
      }
      c.refetchClock();
    };
    if (s.status === 'waiting' && s.needsTagCheck) {
      // 滴客人的手牌也行（认刷卡）：等于技师敲了这个牌号，照样由柚子核对
      const tag = await askTag(kit, {
        title: `到房核对 · ${s.techNo} 号 ${s.techName}`,
        prompt: `${roomName(r)} · ${s.itemName}：技师到客人跟前当面核对手牌，自己填客人的手牌号；对上了这一刻开始计时`,
        placeholder: '客人的手牌号（技师填）',
      });
      if (!tag?.trim()) return;
      try {
        await applyClock('arrive', { tagCode: tag.trim() });
        return say(`${s.techNo} 号到房核对通过，开始计时`, `${roomName(r)} · ${s.itemName} · ${s.minutes} 分钟`, r.key);
      } catch (e) {
        refresh();
        if (e instanceof ApiError && e.code === 'TAG_MISMATCH') return c.bad('手牌号对不上，没有开始计时', `${errorMessage(e)}（已记一条异常，前台在页面顶上核实）`);
        return fail('没核对上', e, '核对');
      }
    }
    const start = s.status === 'waiting';
    if (start) {
      // CRM 房态 P02 需求 8：技师核对客人信息后再点「上钟」，这一刻开始计时（开着到房核对的走上面技师填手牌那一步）
      const ok = await kit.askFor({
        title: `上钟 · ${s.techNo} 号 ${s.techName}`,
        prompt: `核对客人：手牌 ${one.g.tagCode}${one.g.guest && !one.g.guest.startsWith('手牌') ? ` · ${one.g.guest}` : ''} · ${s.itemName} · ${s.minutes} 分钟；对了回车上钟，开始计时`,
        confirmDigit: true,
        options: [{ label: '上钟', sub: `${roomName(r)} 从待上钟转服务中`, value: 'go' }],
      });
      if (ok !== 'go') return;
    } else if (!(await confirmEarlyFinish(kit, s, serverNowMs(), `${roomName(r)} · 手牌 ${one.g.tagCode}`))) {
      // 上钟、下钟是同一个键：没到钟的先问（JB6，finishAsk.ts）
      return no(`${s.techNo} 号 ${s.techName}没有下钟`, '还在钟上，计时没断');
    }
    try {
      await applyClock(start ? 'start' : 'finish');
      say(
        start ? `${s.techNo} 号 ${s.techName}上钟，开始计时` : `${s.techNo} 号 ${s.techName}下钟`,
        start ? `${roomName(r)} · ${s.itemName} · ${s.minutes} 分钟` : `${roomName(r)} · ${s.itemName}；技师按店里的规则回排位`,
        r.key,
      );
    } catch (e) {
      refresh();
      fail(start ? '没上钟' : '没下钟', e, start ? '上钟' : '下钟');
    }
  };
}
