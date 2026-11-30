/**
 * 发卡台（IssueDeskPage）用到的纯数据和纯函数：类型、常量、分牌、在店分组、区域说明。
 * 都不碰组件状态，要用的东西从参数传进来。
 */
import { AREA_BUSY_WINDOW_MINUTES, AREA_STATE_LABELS, type AreaStatus } from '@shared/desk-areas';
import { tagArea, tagIssuable, type BoardTag } from '@shared/frontdesk';

export type Sex = 'male' | 'female';
export const SEXES: readonly Sex[] = ['male', 'female'];
export type View = 'areas' | 'tags';
/** 柚子发牌接口一次最多收几位（服务端的规矩）。一单超过这个数，页面分几次提交，后面的并进第一次那一组 */
export const MAX_GUESTS = 12;
/** 发卡台的 F 键（照 demo 的键位）。st：ok 已接上；todo 柚子有现成接口、下一批接；wait 要等主线加接口 */
export const KEYS: { key: string; name: string; st: 'ok' | 'todo' | 'wait' }[] = [
  { key: 'F2', name: '称呼 / 票种', st: 'ok' },
  { key: 'F3', name: '快记客诉', st: 'ok' },
  { key: 'F4', name: '会员', st: 'ok' },
  { key: 'F5', name: '有预约', st: 'wait' },
  { key: 'F6', name: '验券', st: 'wait' },
  { key: 'F7', name: '看手牌 / 看区域', st: 'ok' },
  { key: 'F8', name: '客人卡', st: 'ok' },
  { key: 'F9', name: '异常待办', st: 'ok' },
];
export const areaKey = (zone: string, area: string) => `${zone}:${area}`;
export const byCode = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

/** 这一单里某张牌记的会员 */
export type IssueMember = { id: number; name: string; level: number; grade: string; owing: string };
/** 男、女各分到哪几张牌、还差几张、落在哪几个区 */
export type IssuePlan = Record<Sex, { codes: string[]; short: number; areas: string[] }>;
/** 在店的一组：主牌、组里的牌（按发牌先后）、最后一张的发牌时刻 */
export type IssueGroup = { key: string; lead: BoardTag; tags: BoardTag[]; latest: string };

/** 分牌（照 demo）：手点 / 手输的牌先占位；其余先找一个能一次放下的区（想要的区优先，再按推荐顺序），放不下就接着往下一个区分 */
export function planTags(tags: readonly BoardTag[], areas: readonly AreaStatus[], typedCount: (s: Sex) => number, pref: Record<Sex, string | null>, manual: Record<Sex, string[]>): IssuePlan {
  const out: Record<Sex, { codes: string[]; short: number; areas: string[] }> = { male: { codes: [], short: 0, areas: [] }, female: { codes: [], short: 0, areas: [] } };
  for (const s of SEXES) {
    const taken = manual[s].filter((c) => tags.some((t) => t.code === c && t.zone === s && tagIssuable(t)));
    const need = Math.max(typedCount(s), taken.length) - taken.length;
    const order = areas.filter((a) => a.zone === s && a.state !== 'full').map((a) => a.area);
    const wanted = pref[s] !== null && order.includes(pref[s]!) ? [pref[s]!, ...order.filter((a) => a !== pref[s])] : order;
    const freeOf = (area: string) =>
      tags
        .filter((t) => t.zone === s && t.kind === 'normal' && tagArea(t.code) === area && tagIssuable(t) && !taken.includes(t.code))
        .map((t) => t.code)
        .sort(byCode);
    const fit = pref[s] === null ? wanted.find((a) => freeOf(a).length >= need) : undefined;
    const seq = fit !== undefined ? [fit, ...wanted.filter((a) => a !== fit)] : wanted;
    const auto: string[] = [];
    for (const a of seq) for (const c of freeOf(a)) if (auto.length < need) auto.push(c);
    const codes = [...taken, ...auto];
    out[s] = { codes, short: need - auto.length, areas: [...new Set(codes.map((c) => tagArea(c)))] };
  }
  return out;
}

/** 在店已登记，一组一行；主牌 = 组里最早发的那张（柚子没有「主牌」，页面自己算） */
export function groupTags(tags: readonly BoardTag[]): IssueGroup[] {
  const map = new Map<string, BoardTag[]>();
  for (const t of tags) if (t.visit) map.set(t.visit.groupId ? `g${t.visit.groupId}` : `v${t.visit.id}`, [...(map.get(t.visit.groupId ? `g${t.visit.groupId}` : `v${t.visit.id}`) ?? []), t]);
  return [...map.entries()]
    .map(([key, list]) => {
      const sorted = [...list].sort((a, b) => a.visit!.checkedInAt.localeCompare(b.visit!.checkedInAt) || byCode(a.code, b.code));
      return { key, lead: sorted[0]!, tags: sorted, latest: sorted[sorted.length - 1]!.visit!.checkedInAt };
    })
    .sort((a, b) => b.latest.localeCompare(a.latest));
}

const minutesSince = (iso: string | null, now: number) => (iso ? Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000)) : null);
/** 区域卡片、接待单上那句「空闲 / 繁忙 / 几分钟前发过」 */
export const areaText = (a: AreaStatus, now: number) => {
  const m = minutesSince(a.lastIssuedAt, now);
  return a.state === 'full'
    ? '已满'
    : a.state === 'busy'
      ? `繁忙 · ${AREA_BUSY_WINDOW_MINUTES} 分钟发了 ${a.recent} 张`
      : a.state === 'idle'
        ? m === null
          ? '空闲 · 还没发过'
          : `空闲 ${m} 分钟`
        : m === null
          ? AREA_STATE_LABELS.normal
          : `${m} 分钟前发过`;
};
