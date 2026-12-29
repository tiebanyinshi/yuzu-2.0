// 先占住（防并发第三期 BK19，docs/PENDING_DECISIONS.md「防并发」）：谁先选中一间房、一张手牌、一张桌、一位技师，就先替谁占着。
//
// 和正在操作标签（desk-presence.ts）同一个报到接口、同一套做法：只在进程里记，不进数据库、不加锁，重启就清空，45 秒没报到的不算。
// 这里只决定「先告诉谁」，不拦任何提交：真正能不能开、能不能发，照旧由各个写接口锁住以后核对。
// 应用只有一个进程，报到一笔一笔处理：同一间房两个人几乎同时点，先到的占上，后到的当场拿到「谁占着」。

import { holdsClash, type DeskHold, type HoldClaim, type HoldClash, type HoldReply } from '@shared/desk-hold';
import { noteConflict } from './conflict-stats';
import { createDeskPages, MAX_PAGES_PER_LOGIN, type DeskPage, type PresenceWho } from './desk-pages';

/** 一间（一张）的状态：占着，或者被别处接手了（页面收到以后会撤掉这一次占位，撤之前一直记着，免得晚到的报到又抢回来） */
interface Spot {
  since: number;
  lostTo: DeskHold | null;
}
interface Held extends Omit<HoldClaim, 'take' | 'keys'> {
  no: number;
  /** 这几间已经告诉过「别处占着」：同一次占位一间只算一次（每周统计 BK31） */
  told: Set<string>;
  /** 这一次占位的「接手」已经用掉了：回包没收到、又带着 take 重发的不再抢第二次 */
  took: boolean;
  spots: Map<string, Spot>;
}
interface HoldPage extends DeskPage {
  held: Map<string, Held>;
}

const holdPages = createDeskPages<HoldPage>();
let lastNo = 0;

const said = (p: HoldPage, h: Held, keys: string[], me: PresenceWho): DeskHold => ({
  id: h.no,
  by: p.by,
  device: p.device,
  sameStaff: p.staffId === me.staffId,
  kind: h.kind,
  act: h.act,
  keys,
  party: h.party,
  auto: h.auto,
  since: Math.min(...keys.map((k) => h.spots.get(k)!.since)),
});

/** 别的登录占着这一间（这一张）的，先占的在前 */
function rivalsOf(pages: ReadonlyMap<string, HoldPage>, me: PresenceWho, kind: HoldClaim['kind'], key: string): { page: HoldPage; held: Held; spot: Spot }[] {
  const out: { page: HoldPage; held: Held; spot: Spot }[] = [];
  for (const page of pages.values()) {
    if (page.login === me.login) continue;
    for (const held of page.held.values()) {
      const spot = held.kind === kind ? held.spots.get(key) : undefined;
      if (spot && !spot.lostTo) out.push({ page, held, spot });
    }
  }
  return out.sort((a, b) => a.spot.since - b.spot.since);
}

export interface HoldReport {
  page: string;
  seq: number;
  device: string;
  holds: HoldClaim[];
}

/** 报到：这个页面现在占着的几件（整份换掉，不在里面的就是放开了），回别处占着的、自己没占上的 */
export function reportHolds(storeId: number, who: PresenceWho, r: HoldReport, now = Date.now()): Omit<HoldReply, 'holdOn'> {
  const pages = holdPages.pagesOf(storeId, now);
  const pageKey = `${who.login}:${r.page}`;
  const old = pages.get(pageKey);
  const clashes: HoldClash[] = [];
  // 晚到的旧报到不认（关页面那一下不会被前一次盖回来），只回现在的样子
  if (!old || r.seq > old.seq) {
    // 同一个浏览器换了账号：这个页面原来那处登录占着的是它自己的，不留着当成别人
    for (const k of pages.keys()) if (k.endsWith(`:${r.page}`)) pages.delete(k);
    // 一处登录开着很多页签时丢最早的（和标签一样，不越积越多）
    const mine = [...pages.keys()].filter((k) => k.startsWith(`${who.login}:`));
    for (const k of mine.slice(0, Math.max(0, mine.length - MAX_PAGES_PER_LOGIN + 1))) pages.delete(k);
    const page: HoldPage = { ...who, seq: r.seq, at: now, device: r.device, held: new Map() };
    pages.set(pageKey, page);
    for (const c of r.holds) {
      const was = old?.held.get(c.id);
      const held: Held = {
        id: c.id,
        kind: c.kind,
        act: c.act,
        party: c.party,
        seats: c.seats,
        auto: c.auto,
        no: was?.no ?? ++lastNo,
        took: was?.took || c.take,
        told: was?.told ?? new Set(),
        spots: new Map(),
      };
      page.held.set(c.id, held);
      for (const key of new Set(c.keys)) {
        const mine = was?.spots.get(key);
        if (mine) {
          held.spots.set(key, mine);
          if (mine.lostTo) clashes.push({ claim: c.id, key, taken: true, by: mine.lostTo });
          continue;
        }
        const rivals = rivalsOf(pages, who, c.kind, key);
        const full = () =>
          holdsClash(
            c,
            rivals.map((x) => x.held),
          );
        // 同一个页面原来就占着的（多选了一位、换了一批牌，编号是新的）：照原来占的时候算
        const prior = old && [...old.held.values()].find((x) => x.kind === c.kind && x.spots.get(key)?.lostTo === null)?.spots.get(key);
        const spot: Spot = { since: prior?.since ?? now, lostTo: null };
        if (full() && ((c.take && !was?.took) || (!c.auto && rivals.every((x) => x.held.auto)))) {
          // 接手：从最晚占的开始让出来，够放就停；自动分牌挑中的那张，别处手工要就直接让
          held.spots.set(key, spot);
          if (c.take) noteConflict(storeId, c.kind, 'taken', new Date(now));
          while (rivals.length && full()) {
            const x = rivals.pop()!;
            x.spot.lostTo = said(page, held, [key], x.page);
          }
          continue;
        }
        if (full()) {
          const x = rivals[0]!;
          if (!held.told.has(key)) noteConflict(storeId, c.kind, c.auto ? 'dodged' : 'asked', new Date(now));
          held.told.add(key);
          clashes.push({ claim: c.id, key, taken: false, by: said(x.page, x.held, [key], who) });
          continue;
        }
        held.spots.set(key, spot);
      }
    }
  }
  const holds: DeskHold[] = [];
  for (const p of pages.values()) {
    if (p.login === who.login) continue;
    for (const h of p.held.values()) {
      const keys = [...h.spots].filter(([, s]) => !s.lostTo).map(([k]) => k);
      if (keys.length) holds.push(said(p, h, keys, who));
    }
  }
  return { holds, clashes };
}

/** 退出登录：这处登录占着的马上放开 */
export function dropLoginHolds(login: string): void {
  holdPages.dropLogin(login);
}

/** 后台关掉以后：记着的也清掉 */
export const clearHolds = holdPages.clearStore;
