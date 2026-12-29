// 正在操作标签（防并发第二期 BK12、BK13，docs/PENDING_DECISIONS.md「防并发」）：谁正在给哪张手牌（哪一桌）结账、加单。
//
// 只在进程里记（应用只有一个进程）：不进数据库、不加锁，重启就清空；45 秒没报到的不算。记不下、取不到都不影响结账和下单。
// 一处登录的一个页面（page）一份，每次报到整份换掉；seq 是那个页面自己的先后，晚到的旧报到不认，关页面那一下不会被前一次盖回来。
// 别人正在结账时加单先回 409 BILL_SETTLING 问一句：在操作编号查回、锁住账单以后才看，原样重提照旧拿回原结果。

import type { HoldReply } from '@shared/desk-hold';
import { BILL_SETTLING_CODE, presenceText, type DeskAction, type DeskPresence, type DeskPresenceReply } from '@shared/desk-presence';
import type { Db } from '../../db';
import type { OpContext } from '../../lib/context';
import { conflict } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { loadFrontdeskRules } from './common';
import { noteConflict } from './conflict-stats';
import { createDeskPages, MAX_PAGES_PER_LOGIN, type DeskPage, type PresenceWho } from './desk-pages';
import { clearHolds, dropLoginHolds, reportHolds, type HoldReport } from './desk-holds';

export interface PresenceItem {
  action: DeskAction;
  visitIds: number[];
  sessionIds: number[];
}
export interface PresenceReport {
  page: string;
  seq: number;
  device: string;
  items: PresenceItem[];
}
interface Entry extends PresenceItem {
  id: number;
}
interface PageState extends DeskPage {
  entries: Entry[];
}

/** 门店 → 登录与页面 → 正在做的几件事 */
const presencePages = createDeskPages<PageState>();
let lastId = 0;

const shares = (a: readonly number[], b: readonly number[]) => a.some((x) => b.includes(x));

/** 报到：这个页面现在正在做的几件事（空的是「没在做，只看看」）。同一件事接着做的编号不变，员工看过的不会再问一次 */
export function reportPresence(storeId: number, who: PresenceWho, r: PresenceReport, now = Date.now()): void {
  const pages = presencePages.pagesOf(storeId, now);
  const key = `${who.login}:${r.page}`;
  const old = pages.get(key);
  if (old && r.seq <= old.seq) return;
  const entries = r.items
    .filter((i) => i.visitIds.length + i.sessionIds.length > 0)
    .map((i) => {
      const same = old?.entries.find((e) => e.action === i.action && (shares(e.visitIds, i.visitIds) || shares(e.sessionIds, i.sessionIds)));
      return { action: i.action, visitIds: i.visitIds, sessionIds: i.sessionIds, id: same?.id ?? ++lastId };
    });
  // 刚选上一位客人、别处正在给他安排、加单、结账：页面会问一句（BK30），每周统计记一次（BK31）
  const planned = (r.items.find((i) => i.action === 'plan')?.visitIds ?? []).filter((v) => !old?.entries.some((e) => e.action === 'plan' && e.visitIds.includes(v)));
  for (const v of planned)
    if ([...pages.values()].some((p) => p.login !== who.login && p.entries.some((e) => e.action !== 'view' && e.visitIds.includes(v)))) noteConflict(storeId, 'guest', 'asked', new Date(now));
  // 同一个浏览器换了账号：这个页面原来那处登录的一起换掉
  for (const k of pages.keys()) if (k.endsWith(`:${r.page}`)) pages.delete(k);
  pages.set(key, { ...who, seq: r.seq, at: now, device: r.device, entries });
  const mine = [...pages].filter(([, p]) => p.login === who.login);
  for (const [k] of mine.slice(0, Math.max(0, mine.length - MAX_PAGES_PER_LOGIN))) pages.delete(k);
}

/** 别处正在做的事（自己这处登录的不算，不管开了几个页面） */
export function presenceOthers(storeId: number, me: Pick<PresenceWho, 'login' | 'staffId'>, now = Date.now()): DeskPresence[] {
  return [...presencePages.pagesOf(storeId, now).values()]
    .filter((p) => p.login !== me.login)
    .flatMap((p) => p.entries.map((e) => ({ id: e.id, by: p.by, device: p.device, sameStaff: p.staffId === me.staffId, action: e.action, visitIds: e.visitIds, sessionIds: e.sessionIds })));
}

/** 退出登录：标签与占着的房间、手牌马上放开，不等 45 秒（退出以后的报到是 401，页面自己发不出去） */
export function leaveDesk(login: string): void {
  presencePages.dropLogin(login);
  dropLoginHolds(login);
}

/** 后台关掉以后：记着的也清掉 */
export const clearPresence = presencePages.clearStore;

export async function deskPresence(db: Db, ctx: Pick<OpContext, 'actor' | 'login'>, r: PresenceReport & HoldReport): Promise<DeskPresenceReply & HoldReply> {
  const storeId = currentStoreId();
  const rules = await loadFrontdeskRules(db);
  const who = { login: ctx.login ?? `staff:${ctx.actor.id}`, staffId: ctx.actor.id, by: ctx.actor.displayName };
  if (rules.deskPresence) reportPresence(storeId, who, r);
  else clearPresence(storeId);
  if (!rules.deskHold) clearHolds(storeId);
  return {
    on: rules.deskPresence,
    others: rules.deskPresence ? presenceOthers(storeId, who) : [],
    holdOn: rules.deskHold,
    ...(rules.deskHold ? reportHolds(storeId, who, r) : { holds: [], clashes: [] }),
  };
}

/** 往账单上加东西之前：别处正在给这张手牌（这一桌）结账就先问一句（BK13）；员工点了「还是要加」带着看过的编号再来，照常入账 */
export async function assertNotSettling(db: Db, a: { visitId?: number; sessionId?: number; ctx: Pick<OpContext, 'actor' | 'login' | 'settlingSeen'> }): Promise<void> {
  const { ctx } = a;
  if (ctx.settlingSeen === undefined) return;
  const seen = new Set(ctx.settlingSeen);
  const settling = presenceOthers(currentStoreId(), { login: ctx.login ?? `staff:${ctx.actor.id}`, staffId: ctx.actor.id }).filter(
    (p) => p.action === 'settle' && ((a.visitId !== undefined && p.visitIds.includes(a.visitId)) || (a.sessionId !== undefined && p.sessionIds.includes(a.sessionId))),
  );
  if (settling.every((p) => seen.has(p.id)) || !(await loadFrontdeskRules(db)).deskPresence) return;
  throw conflict(BILL_SETTLING_CODE, `${presenceText(settling[0]!, a.visitId === undefined ? '这一桌' : '这张手牌')}，这次没有加：确定还要加请再提交一次`, { settling });
}
