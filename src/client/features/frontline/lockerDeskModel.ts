/**
 * 前端线第三波第 5–6 组：柜况新版的纯逻辑（不依赖 React），页面在 LockerDeskPage.tsx。
 * 分区页签、认柜号与区名、按状态筛、写原因那一问的回车、锁牌报修暂停「结果待确认」的核对，都在这里，单测 tests/frontline-locker.test.ts。
 */
import { CABINET_TIERS, cabinetTierOf, normalizeTagCode, tagArea, TAG_CODE_PATTERN, ZONE_LABELS, type BoardTag, type CabinetParity, type CabinetTier, type TagZone } from '@shared/frontdesk';
import { toHalfWidth } from '@shared/halfwidth';
import { lockerState, LOCKER_SELECT_ISSUE_LABELS, LOCKER_STATE_LABELS, type LockerRetryResult, type LockerSelectView, type LockerState } from '@shared/lockers';
import { looksLikeScan } from './deskTagText';

export { looksLikeScan };

/** 「刚刚」标在柜子上多久（同前几页） */
export const JUST_MS = 2 * 60_000;

// ───────────── 分区页签 ─────────────

/** 手机柜（自选柜）那一个页签的键：男宾、女宾都列在最后 */
export const PHONE_ZONE = 'PH';
/**
 * 页签的键：普通柜按「男宾 / 女宾 × 区号」（male:A）；VIP 柜各级合成一个页签（需求方第 2 条选 B：male:VIP，卡片上标等级）；
 * 手机柜 PH
 */
export type ZoneKey = string;

export const zoneKeyOf = (t: Pick<BoardTag, 'zone' | 'kind' | 'code'>): ZoneKey => (t.kind === 'vip' ? `${t.zone}:VIP` : `${t.zone}:${tagArea(t.code) || '—'}`);

/** 这一性别有哪几个页签：普通柜的区按字母排，VIP 柜放最后（手机柜由页面另外加） */
export function zonesOf(tags: readonly BoardTag[], sex: TagZone): ZoneKey[] {
  const areas = new Set<string>();
  let vip = false;
  for (const t of tags) {
    if (t.zone !== sex) continue;
    if (t.kind === 'vip') vip = true;
    else areas.add(zoneKeyOf(t));
  }
  return [...[...areas].sort(), ...(vip ? [`${sex}:VIP`] : [])];
}

export function zoneTitle(key: ZoneKey, short = false): string {
  if (key === PHONE_ZONE) return short ? '手机柜' : '手机柜（自选柜）';
  const [sex, area] = key.split(':') as [TagZone, string];
  const name = area === 'VIP' ? 'VIP 柜' : `${area} 区`;
  return short ? name : `${ZONE_LABELS[sex]?.title ?? ''} ${name}`.trim();
}

/** 一个页签里的柜子：VIP 柜按等级、再按板上的顺序 */
export function zoneTags(tags: readonly BoardTag[], key: ZoneKey): BoardTag[] {
  const list = tags.filter((t) => zoneKeyOf(t) === key);
  return key.endsWith(':VIP')
    ? list
        .map((t, i) => ({ t, i }))
        .sort((a, b) => (a.t.vipLevel ?? 0) - (b.t.vipLevel ?? 0) || a.i - b.i)
        .map((x) => x.t)
    : list;
}

export type Counts = Record<LockerState, number>;
export function countStates(list: readonly BoardTag[]): Counts {
  const c: Counts = { in_use: 0, locked: 0, repair: 0, paused: 0, inactive: 0, free: 0 };
  for (const t of list) c[lockerState(t)] += 1;
  return c;
}

// ───────────── 按状态筛（F12） ─────────────

export type LockerFilter = 'all' | LockerState;
/** 照 demo 的顺序：全部、在用、空闲、锁定、维修中、暂停使用、停用（demo 的「待打扫」柚子没有这个状态，见接口清单） */
export const LOCKER_FILTERS: readonly LockerFilter[] = ['all', 'in_use', 'free', 'locked', 'repair', 'paused', 'inactive'];
export const filterLabel = (f: LockerFilter) => (f === 'all' ? '全部' : LOCKER_STATE_LABELS[f]);

/** 按柜子类型筛（店主 2026-12-04：上柜 / 下柜 / 通柜） */
export type LockerTierFilter = 'all' | CabinetTier;
export const LOCKER_TIER_FILTERS: readonly LockerTierFilter[] = ['all', ...CABINET_TIERS];
export function countTiers(list: readonly BoardTag[], parity: CabinetParity): Record<CabinetTier, number> {
  const c: Record<CabinetTier, number> = { upper: 0, lower: 0, full: 0 };
  for (const t of list) {
    const tier = cabinetTierOf(t, parity);
    if (tier) c[tier] += 1;
  }
  return c;
}

export type PhoneFilter = 'all' | 'held' | 'free' | 'issue';
export const PHONE_FILTERS: readonly PhoneFilter[] = ['all', 'held', 'free', 'issue'];
export const PHONE_FILTER_LABELS: Record<PhoneFilter, string> = { all: '全部', held: '占用', free: '空闲', issue: '要处理' };
export const phoneMatches = (s: LockerSelectView, f: PhoneFilter) => f === 'all' || (f === 'held' ? !!s.uid : f === 'free' ? !s.uid : !!s.issue);
export const phoneStateText = (s: LockerSelectView) => (!s.uid ? '空闲' : s.issue ? LOCKER_SELECT_ISSUE_LABELS[s.issue] : '占用');

// ───────────── 敲柜号、区名 ─────────────

const digitsOf = (code: string) => code.replace(/\D/g, '');

/**
 * 柜号就是手牌号（docs/LOCKERS_V8149.md 第 1 节）：先认整个牌号（小写、全角都行）；只输数字的按牌号的数字部分认
 * （附录 A：全店柜号的数字部分互不重复；VIP 柜本身就是纯数字），前面少写的 0 也认。
 */
export function findLocker(tags: readonly BoardTag[], raw: string): BoardTag | null {
  const v = normalizeTagCode(toHalfWidth(raw).trim());
  if (!v) return null;
  const exact = tags.find((t) => t.code === v);
  if (exact) return exact;
  if (!/^\d+$/.test(v)) return null;
  const hit = tags.filter((t) => digitsOf(t.code) === v);
  if (hit.length === 1) return hit[0]!;
  const n = Number(v);
  const loose = tags.filter((t) => digitsOf(t.code) !== '' && Number(digitsOf(t.code)) === n);
  return loose.length === 1 ? loose[0]! : null;
}

export type QueryHit = { kind: 'tag'; tag: BoardTag } | { kind: 'zone'; sex: TagZone; zone: ZoneKey } | { kind: 'phone'; no: string | null } | { kind: 'clear' } | { kind: 'none'; text: string };

/**
 * 底部输入框敲了字回车：柜号（A8061、8061）找柜子；区名换区（a、b 区、vip、手机柜，前面可以带男 / 女）；只敲「男」「女」换性别；
 * 「清卡」清发卡器上的卡；手机柜号（P012）找手机柜。都对不上的写「没有对得上」。
 */
export function resolveQuery(raw: string, ctx: { tags: readonly BoardTag[]; sex: TagZone; phones: readonly LockerSelectView[] | null }): QueryHit {
  const v = toHalfWidth(raw).trim();
  const tag = findLocker(ctx.tags, v);
  if (tag) return { kind: 'tag', tag };
  let k = v.toLowerCase().replace(/\s/g, '');
  if (/^(清卡|qk)$/.test(k)) return { kind: 'clear' };
  if (/^(手机柜|手机|sjg|ph)$/.test(k)) return { kind: 'phone', no: null };
  if (/^p\d+$/.test(k) && ctx.phones) {
    const n = Number(k.slice(1));
    const slot = ctx.phones.find((s) => s.no.toLowerCase() === k || Number(s.no.replace(/\D/g, '')) === n);
    if (slot) return { kind: 'phone', no: slot.no };
  }
  let sex = ctx.sex;
  const m = /^(男|女)(宾)?(.*)$/.exec(k);
  if (m) {
    sex = m[1] === '男' ? 'male' : 'female';
    k = m[3]!;
  }
  k = k.replace(/区$/, '');
  if (k === '' && m) return { kind: 'zone', sex, zone: zonesOf(ctx.tags, sex)[0] ?? `${sex}:VIP` };
  const zones = zonesOf(ctx.tags, sex);
  if (/^vip\d*(级)?$/.test(k) && zones.includes(`${sex}:VIP`)) return { kind: 'zone', sex, zone: `${sex}:VIP` };
  if (/^[a-z]{1,2}$/.test(k) && zones.includes(`${sex}:${k.toUpperCase()}`)) return { kind: 'zone', sex, zone: `${sex}:${k.toUpperCase()}` };
  const shown = v.length > 20 ? `${v.slice(0, 20)}…` : v;
  if (TAG_CODE_PATTERN.test(normalizeTagCode(v))) return { kind: 'none', text: `没有对得上「${shown}」的柜子：柜号就是手牌号（例如 A8061，只输 8061 也行）` };
  return { kind: 'none', text: `没有对得上「${shown}」的柜子或区：输柜号（A8061 或 8061）、区名（a、vip、手机柜），或者男 / 女` };
}

// ───────────── 写原因 ─────────────

/** 常用原因（照 demo；开柜、写卡、清卡、释放手机柜用柚子接口给的 reasons / cardReasons / selectReasons） */
export const REASONS = {
  lock: ['客人反映打不开，已换别的柜', '柜里有异味，先别发', '手牌没交回，先锁着'],
  unlock: ['找回手牌了', '查过了，能正常用'],
  repair: ['锁打不开', '柜门关不上', '锁芯坏了', '感应没反应'],
  fixed: ['工程部修好了', '试过开关正常'],
  pause: ['柜门变形，先不发', '这一排暂时不用'],
  resume: ['查过了，恢复使用'],
} as const;

/**
 * 写原因那一问的回车（照 demo 的 wkKey）：框里只有 1 位数字（1–n）再回车才算选常用原因，别的字都当原因（「12 点的客人说打不开」不会被 1 选走）；
 * 空着回车：用 ↑↓ 动过就选高亮的那一项，没动过提示一句，不默认选第 1 项。
 */
export type ReasonEnter = { kind: 'pick'; value: string } | { kind: 'text'; value: string } | { kind: 'hint'; text: string };
export function reasonEnter(text: string, cur: number, options: readonly string[]): ReasonEnter {
  const t = toHalfWidth(text).trim();
  const n = options.length;
  if (/^\d$/.test(t)) {
    const o = options[Number(t) - 1];
    if (o) return { kind: 'pick', value: o };
    return { kind: 'hint', text: n ? `没有第 ${t} 项：输 ${n === 1 ? '1' : `1–${n}`} 再回车，或打字写原因` : '原因至少写 2 个字' };
  }
  if (t) {
    const p = reasonProblem(t);
    return p ? { kind: 'hint', text: p } : { kind: 'text', value: t };
  }
  if (cur >= 0 && options[cur]) return { kind: 'pick', value: options[cur]! };
  return { kind: 'hint', text: n ? `写原因：输数字（${n === 1 ? '1' : `1–${n}`}）回车选常用的，或打字写原因（2–100 字）回车` : '写原因：至少 2 个字' };
}

/** 原因 2–100 字（服务端锁牌、开柜、写卡同样拦）；像刷到的卡号的不算原因 */
export function reasonProblem(v: string): string | null {
  const t = v.trim();
  if (t.length < 2 || /^\d+$/.test(t)) return '原因至少写 2 个字（或输数字回车选常用的）';
  if (t.length > 100) return '原因最多 100 字';
  if (looksLikeScan(t)) return '这像是刷到的卡号，不是原因：用字写原因，或输数字回车选常用的';
  return null;
}

// ───────────── 锁牌、报修、暂停（没有操作编号）的结果待确认 ─────────────

/** 柜子上的几样写操作：锁定、解锁、报修、修好了、暂停使用、恢复 */
export type TagOp = 'lock' | 'unlock' | 'repair' | 'fixed' | 'pause' | 'resume';
export const TAG_OP_LABELS: Record<TagOp, string> = { lock: '锁定', unlock: '解锁', repair: '报修', fixed: '修好了', pause: '暂停使用', resume: '恢复使用' };
/**
 * 拼进「X 了」「没 X」「还没 X」里的那个词：「修好了」自己带「了」，直接拿上面那张表拼会多一个字
 * （「A8181 修好了了」「还没修好了」，试营业前排查，2026-12-31）
 */
export const tagOpVerb = (op: TagOp): string => TAG_OP_LABELS[op].replace(/了$/, '');

/** 柜子现在的样子是不是这一笔要的结果（查回、手牌板刷新以后核对用） */
export function tagOpDone(op: TagOp, t: Pick<BoardTag, 'locked' | 'serviceStatus'>): boolean {
  if (op === 'lock') return t.locked;
  if (op === 'unlock') return !t.locked;
  if (op === 'repair') return t.serviceStatus === 'repair';
  if (op === 'pause') return t.serviceStatus === 'paused';
  return t.serviceStatus === 'normal';
}

/** 这一笔请求（接口与请求体）：锁定、解锁都带原因（解锁的 2026-12-27 起服务端必填）；报修、暂停的原因写进说明 */
export function tagOpRequest(op: TagOp, tagId: number, reason: string, expectedVersion?: string): { url: string; body: Record<string, unknown> } {
  if (op === 'lock') return { url: `/api/frontdesk/tags/${tagId}/lock`, body: { reason } };
  if (op === 'unlock') return { url: `/api/frontdesk/tags/${tagId}/unlock`, body: { reason } };
  const status = op === 'repair' ? 'repair' : op === 'pause' ? 'paused' : 'normal';
  return { url: `/api/frontdesk/tags/${tagId}/service`, body: { status, note: reason, ...(expectedVersion && { expectedVersion }) } };
}

// ───────────── 显示 ─────────────

/** 在场多久：「在场 6.3 小时」，不满 1 小时写分钟 */
export function stayText(checkedInAt: string, now: number): string {
  const min = Math.max(0, Math.floor((now - Date.parse(checkedInAt)) / 60_000));
  return min < 60 ? `在场 ${min} 分钟` : `在场 ${(min / 60).toFixed(1)} 小时`;
}

/** 空了多久（8.3.36 I10）：「空 35 分钟」「空 2.5 小时」，两天以上写天 */
export function idleText(min: number): string {
  if (min < 60) return `空 ${min} 分钟`;
  if (min < 48 * 60) return `空 ${(min / 60).toFixed(1)} 小时`;
  return `空 ${Math.floor(min / 1440)} 天`;
}

/**
 * 闲置最久的排前面（8.3.36 I10：推荐先发空得最久的，柜子轮着用）：空闲的按空了多久从长到短，从没发过的算最久；
 * 不是空闲的排在后面；一样久的照原来的先后（牌号）
 */
export function idleFirst(list: readonly BoardTag[], now: number): BoardTag[] {
  const rank = (t: BoardTag) => (lockerState(t) !== 'free' ? -1 : t.lastReleasedAt ? now - Date.parse(t.lastReleasedAt) : Number.POSITIVE_INFINITY);
  return list
    .map((t, i) => ({ t, i, r: rank(t) }))
    .sort((a, b) => (a.r === b.r ? a.i - b.i : b.r - a.r))
    .map((x) => x.t);
}

/** 一个柜子做完一笔以后还发不发得出去：还有别的原因挡着的写出来 */
export function afterText(t: BoardTag): string {
  if (t.visit) return '客人还在用';
  const parts: string[] = [];
  if (!t.active) parts.push('停用了');
  if (t.locked) parts.push(`锁定了（${t.lockReason ?? '没写原因'}）`);
  if (t.serviceStatus !== 'normal') parts.push(`${t.serviceStatus === 'repair' ? '维修中' : '暂停使用'}${t.serviceNote ? `（${t.serviceNote}）` : ''}`);
  return parts.length ? `还${parts.join('、')}，发卡台照旧不发` : '现在可以发';
}

// ───────────── 泰格衣柜同步「一键重试」 ─────────────

/** 一键重试以后写哪几句：桥不回话就停下（不一个一个等超时），没轮到的由每分钟任务接着补 */
export function retrySyncText(r: LockerRetryResult): { title: string; body: string | undefined; tone: 'ok' | 'warn' } {
  const rest = r.remaining > 0 ? `还有 ${r.remaining} 个没补，每分钟自动接着补，在店客人的先补。` : '';
  if (r.bridgeUnavailable) {
    return { title: '柜锁桥没有回话，先停下', body: `成功 ${r.succeeded} / ${r.attempted}。${rest}请检查柜锁桥和泰格 9001 接口的网络。`, tone: 'warn' };
  }
  if (r.attempted === 0) return { title: rest ? '衣柜同步正在下发，稍等再看' : '当前没有待重试的衣柜同步', body: undefined, tone: 'ok' };
  const failed = r.failed > 0 ? `${r.failed} 个没成功，请检查泰格 9001 接口网络后重试。` : '';
  return { title: `补发泰格衣柜同步：成功 ${r.succeeded} / ${r.attempted}`, body: `${failed}${rest}` || undefined, tone: r.failed > 0 ? 'warn' : 'ok' };
}
