/**
 * 收银台「团队手牌」（8.3.26，I06 / I22）：这次结账的一组手牌锚在最初打开的那一组上，焦点手牌另算。
 *
 * 原来组的标识（teamKey）跟着当前选中的手牌算：按 Tab 切到扫码加进来的别组手牌时，标识变了，加进来的手牌、勾选、
 * 整单减免、券都被当成「换了一组」清掉。现在：焦点切到这次结账里已有的手牌（含加进来的）时，组还是原来那一组。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BoardTag, VisitDetail } from '@shared/frontdesk';
import { countsAtCheckout } from '@shared/tag-deposit';
import type { Mate } from './cashierDeskModel';

/** 当前手牌所在组在店的手牌（没有同行的就只有自己），当前手牌排在组里原来的位置，没在组里时排最前 */
function ownMates(v: VisitDetail | null, open: boolean): Mate[] {
  if (!v || !open) return [];
  const list: Mate[] = (v.group?.mates ?? [])
    .filter((m) => m.status === 'open')
    .map((m) => ({
      visitId: m.visitId,
      tagCode: m.tagCode,
      label: m.memberName ?? (m.guestLabel || '散客'),
      amountCents: m.amountCents,
      lineCount: m.lineCount,
      ...(m.master ? { master: true } : {}),
      ...(m.teamLeft ? { teamLeft: true } : {}),
    }));
  if (!list.some((m) => m.visitId === v.id))
    list.unshift({ visitId: v.id, tagCode: v.tag.code, label: v.member?.name ?? (v.guestLabel || '散客'), amountCents: v.bill.amountCents, lineCount: v.bill.lineCount });
  return list;
}

/**
 * 前台体验 09（店主 2026-12-15）：结清以后按「下一位」，下一张手牌那份资料要是结账以前取的（同行名单里还列着刚结掉的那几张），
 * 先不当真——原来新账没到的那一下，屏上还是上一位的勾选和金额，结账按钮能按，F12 能对着已经结掉的那张再收一遍。
 * 只认结账以前取的那一份（取回的时刻不晚于结清那一刻；批量取回顶上的那份没有时刻，也算）：结账以后重新取回来还列着的
 * （反结账恢复在店了）照常显示
 */
export type Settled = { ids: readonly number[]; at: number };
export const settledOf = (detail: { bills: readonly { visitId: number | null }[] }, at = Date.now()): Settled => ({
  ids: detail.bills.flatMap((b) => (b.visitId === null ? [] : [b.visitId])),
  at,
});
export function staleAfterSettle(visit: { data?: VisitDetail; dataUpdatedAt: number; isPlaceholderData?: boolean }, settled: Settled): boolean {
  if (!visit.data || !settled.ids.length) return false;
  if (!visit.isPlaceholderData && visit.dataUpdatedAt > settled.at) return false;
  return ownMates(visit.data, visit.data.status === 'open').some((m) => settled.ids.includes(m.visitId));
}
/**
 * 页面用的：on（结清页已经按过「下一位」）时那份资料是结账前取的就算旧的，并马上重取一次——结清以后只重取了结掉的那几张，
 * 同组剩下的那张自己的那份要等 15 秒一次的定时刷新，原来这段时间屏上一直是旧的
 */
export function useStaleAfterSettle(visit: Parameters<typeof staleAfterSettle>[0] & { refetch: () => unknown }, settled: Settled, on: boolean): boolean {
  const stale = on && staleAfterSettle(visit, settled);
  const refetch = useRef(visit.refetch);
  refetch.current = visit.refetch;
  useEffect(() => {
    if (stale) void refetch.current();
  }, [stale]);
  return stale;
}

/** 下一位的闸（前台体验 09，给 CashierDeskPage 用）：mark 记下刚结掉的几张；stale = 开着的这张的资料还是结账前取的（先不显示，去取新的） */
export function useNextGate(visit: Parameters<typeof useStaleAfterSettle>[0], on: boolean) {
  const settled = useRef<Settled>({ ids: [], at: 0 });
  const stale = useStaleAfterSettle(visit, settled.current, on);
  return { stale, mark: (detail: Parameters<typeof settledOf>[0]) => void (settled.current = settledOf(detail)) };
}

/** 对着这张牌的账办的键（全页按键）；F 键、「/」命令走 runCmd，说的是同一句 */
const BILL_KEYS: ReadonlySet<string> = new Set([' ', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowRight', 'Delete']);
/**
 * 牌点开了、账还没取回来（#638，TY13）：这一下先不办，当场说正在取哪张的账。原来空格、⇧空格、回车一点反应没有，F12 报「先敲牌号打开一张手牌」。
 * 不替人记着等取回来再办：中间可能又按了别的。id = 还在取的那张来访，没有是 null
 */
export function billGate(o: { id: number | null; tags: readonly BoardTag[]; toast: (t: { tone: 'info'; title: string; body?: string }) => void }) {
  const opening = o.id !== null;
  const code = opening ? o.tags.find((t) => t.visit?.id === o.id)?.code : undefined;
  const say = () => o.toast(opening ? { tone: 'info', title: code ? `正在取手牌 ${code} 的账` : '正在取这张手牌的账', body: '取到了再按一次' } : { tone: 'info', title: '先敲牌号打开一张手牌' });
  return {
    opening,
    say,
    /** 是对着账办的键就拦下说一句、返回 true；按住不放的连发只拦不说 */
    key: (e: Pick<KeyboardEvent, 'key' | 'repeat' | 'preventDefault'>): boolean => {
      if (!opening || !BILL_KEYS.has(e.key)) return false;
      e.preventDefault();
      if (!e.repeat) say();
      return true;
    },
  };
}

/** 手牌自己的组标识：有同行组是 g<组>，没有是 v<来访> */
const rawTeamKey = (v: Pick<VisitDetail, 'id' | 'group'> | null) => (v ? (v.group ? `g${v.group.id}` : `v${v.id}`) : '');

/**
 * 纯函数版（便于测）：焦点在这次结账已有的手牌上（含加进来的）且它属于别的组时，沿用锚定的那一组；否则以焦点手牌自己的组为准
 */
export function resolveTeam(focus: { key: string; id: number | null; own: Mate[] }, anchor: { key: string; base: Mate[] }, extra: { key: string; tags: Mate[] }) {
  const extraOf = (key: string) => (extra.key === key ? extra.tags : []);
  const onExtra = focus.id !== null && anchor.key !== '' && focus.key !== anchor.key && [...anchor.base, ...extraOf(anchor.key)].some((m) => m.visitId === focus.id);
  const teamKey = onExtra ? anchor.key : focus.key;
  const base = onExtra ? anchor.base : focus.own;
  const mates = [...base, ...extraOf(teamKey).filter((t) => !base.some((m) => m.visitId === t.visitId))];
  return { onExtra, teamKey, mates };
}

export function useAnchoredTeam(v: VisitDetail | null, open: boolean, extra: { key: string; tags: Mate[] }) {
  const key = rawTeamKey(v);
  const own = useMemo(() => ownMates(v, open), [v, open]);
  const [anchor, setAnchor] = useState<{ key: string; base: Mate[] }>({ key: '', base: [] });
  const r = resolveTeam({ key, id: v && open ? v.id : null, own }, anchor, extra);
  const { onExtra } = r;
  // 焦点在本组的手牌上：锚定的组跟着它的最新名单（别人结了、加了人）
  useEffect(() => {
    if (!onExtra && key && open) setAnchor((a) => (a.key === key && a.base === own ? a : { key, base: own }));
  }, [onExtra, key, open, own]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const mates = useMemo(() => (v && open ? r.mates : []), [v, open, r.teamKey, own, anchor, extra]);
  return { teamKey: r.teamKey, mates };
}

/**
 * 换组以后滴过的只留这一组里的（和焦点那张）。焦点那张还在取（teamKey 还是空的）时不算换组，原样留着：
 * 原来在同组里换到还没取过的那张，中间那一下组是空的，先滴的那张被清掉，勾选跟着跳（店主 2026-12-12「选中乱跳」）
 */
export function keepScanned(scanned: readonly number[], o: { selectedId: number | null; teamKey: string; mates: readonly Mate[] }): readonly number[] {
  if (!o.teamKey && o.selectedId) return scanned;
  const next = scanned.filter((id) => id === o.selectedId || o.mates.some((m) => m.visitId === id));
  return next.length === scanned.length ? scanned : next;
}

/**
 * CX10：滴过（敲牌号、刷卡、扫码打开）的手牌。在组里换焦点不算滴：Tab、点左栏的牌、点中栏别的手牌都走 focus
 * （原来点左栏、中栏的牌算滴，点一下看看就把那张勾成「结账离场」）
 */
export function useScannedTags(selectedId: number | null, teamKey: string, mates: readonly Mate[], select: (id: number | null) => void) {
  const [scanned, setScanned] = useState<readonly number[]>([]);
  const moved = useRef(false);
  useEffect(() => {
    if (selectedId && !moved.current) setScanned((s) => (s.includes(selectedId) ? s : [...s, selectedId]));
    moved.current = false;
  }, [selectedId]);
  const idle = !selectedId;
  useEffect(() => {
    setScanned((s) => keepScanned(s, { selectedId, teamKey, mates }));
    // 只在换组、关掉手牌时收拾；同组里换焦点、名单变了不动
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teamKey, idle]);
  return {
    scanned,
    /** 打开的这张算滴过了（默认勾上）。刚打开的那一拍还没有：带着事情过来的（发卡台的外出、去处理的结账）等它再办，不然当成一张都没勾 */
    opened: selectedId !== null && scanned.includes(selectedId),
    /** 问过「加入本单」的几张都算滴过 */
    markScanned: (ids: readonly number[]) => setScanned((s) => [...s, ...ids.filter((id) => !s.includes(id))]),
    /** 在组里换焦点（不算滴） */
    focus: (id: number) => {
      if (id === selectedId) return;
      moved.current = true;
      select(id);
    },
  };
}

/**
 * 收银台改版 CX10（店主 2026-12-07）：每张手牌三种之一——结账离场 / 买单不离场 / 这次不管。
 * 「买单不离场」原来写「留下 · 先付到现在」，店主 2026-12-12 改名（钱是当场收齐的，只是人不走；记账照旧记成这张的预付，CX12）。
 * 手选过的照手选的；没选过的，滴过的（敲牌号、刷卡、扫码打开）是结账离场，其余这次不管（在组里 Tab 换焦点不算滴）。
 * 被代付的（店主 2026-12-16 代付离场，cashierDeskPayByLeave.tsx）：付钱的那张离场，它默认一起结，也可以手选买单不离场
 * （付钱的那张这次替它付到现在）或这次不管（结账区拦着，给「去办」）；付钱的那张不走，它自己勾上（或滴过）就是代付离场，
 * 不能买单不离场
 */
export type MateChoice = 'leave' | 'stay' | 'skip';
export const MATE_CHOICE_LABELS: Record<MateChoice, string> = { leave: '结账离场', stay: '买单不离场', skip: '这次不管' };
export function choiceOf(id: number, picks: Readonly<Record<number, MateChoice>>, scanned: readonly number[], payByMap: Readonly<Record<number, number>>): MateChoice {
  const own = (x: number): MateChoice => picks[x] ?? (scanned.includes(x) ? 'leave' : 'skip');
  const payer = payByMap[id];
  if (payer === undefined) return own(id);
  if (own(payer) === 'leave') return picks[id] ?? 'leave';
  return own(id) === 'leave' ? 'leave' : 'skip';
}

/**
 * 按勾选定这次结账带哪几张、走哪条（店主 2026-12-12 CX78、CX79，docs/CASHIER_REVAMP.md 第 12.7 节）：
 *   · 已办团员离场的（teamLeft）不能手勾：勾了主手牌，或团里还在店的都勾上了（最后一起结账），他们自动算进这次结账；否则不带；
 *   · leave：只勾了团员、团里还有别人在店——团员离场（一张或几张一起）；勾了主手牌、勾了别组的、勾的是团里最后还在店的几位照常结账；
 *   · unticked：勾了主手牌、团里还有没勾的在店团员（要先勾上或先办团员离场，checkoutBlock）。
 * 不是团队的（组里没有主手牌）照勾选原样，不走离场。服务端按 `leaveRouteOf` 再定一次，这里只管页面先显示哪一种
 */
export function ticksOf(mates: readonly Mate[], ticked: readonly number[]): { payIds: number[]; leave: boolean; unticked: Mate[] } {
  const team = mates.filter((m) => !m.merged);
  if (!team.some((m) => m.master)) return { payIds: mates.filter((m) => ticked.includes(m.visitId)).map((m) => m.visitId), leave: false, unticked: [] };
  const on = (m: Mate) => ticked.includes(m.visitId);
  const staying = team.filter((m) => !m.teamLeft);
  const picked = staying.filter(on);
  const masterIn = picked.some((m) => m.master);
  const all = picked.length > 0 && picked.length === staying.length;
  const withLeft = masterIn || all;
  const payIds = mates.filter((m) => (m.teamLeft && !m.merged ? withLeft && picked.length > 0 : on(m))).map((m) => m.visitId);
  const merged = mates.some((m) => m.merged && on(m));
  return {
    payIds,
    leave: picked.length > 0 && !masterIn && !all && !merged,
    unticked: masterIn ? staying.filter((m) => !on(m)) : [],
  };
}

/** CX79：已办团员离场的不能手勾、不能标买单不离场：是这种就提示一句、返回 true。已代付离场的（payer 是付钱那张的牌号）跟着付钱的那张走 */
export function leftMateNote(mates: readonly Mate[], id: number, note: (t: { tone: 'info'; title: string; body: string }) => void, payer?: string): boolean {
  const m = mates.find((x) => x.visitId === id);
  if (!m?.teamLeft || (m.merged && !payer)) return false;
  if (payer) note({ tone: 'info', title: `${m.tagCode} 已代付离场`, body: `勾了付钱的 ${payer} 就自动带上，跟 ${payer} 一起结` });
  else note({ tone: 'info', title: `${m.tagCode} 已办团员离场`, body: '勾了主手牌（或团里还在店的都勾上）就自动带上，跟团队一起结' });
  return true;
}

/** 「全组离场 / 全部不管」（CX11，Ctrl+A 在两者之间切）：代付的跟着付钱的那张走，不单独记 */
export function chooseAll(mates: readonly Mate[], payByMap: Record<number, number>, c: 'leave' | 'skip'): Record<number, MateChoice> {
  return Object.fromEntries(mates.filter((m) => !payByMap[m.visitId]).map((m) => [m.visitId, c]));
}

/** 结清以后同组还没结的手牌（I06）：这次结账以前组里在店、这次没结的；加进来的别组手牌不算 */
/**
 * 回车、「结账」按钮、命令「结账」走哪条路（#332 cashier-pending-team-member-recovery）：一般团队成员先问「挂主离场」（team）；
 * 只有「留下 · 先付到现在」、没有离场的（stayOnly）收那几张的预付（stay，CX11）。
 * 这一单结账结果待确认时一律直接进收款（pay），在那里的「结果待确认」查回——不然团队副手牌按回车就弹出离场、
 * 或又收一笔预付，待确认的结账还没查回又办一笔（预付与 CX47 锁着时不让用的命令一样不让走）。补录纸质单、加了别组手牌的照常收款
 */
export function payRoute(o: { locked: boolean; open: boolean; backfill: boolean; merged: boolean; stayOnly?: boolean }): 'stay' | 'team' | 'pay' {
  if (o.locked || !o.open) return 'pay';
  if (o.stayOnly) return 'stay';
  return !o.backfill && !o.merged ? 'team' : 'pay';
}

export function remainingAfter(mates: readonly Mate[], settledVisitIds: readonly (number | null)[]): Mate[] {
  const done = new Set(settledVisitIds.filter((x): x is number => x !== null));
  return mates.filter((m) => !m.merged && !done.has(m.visitId));
}

type Picks = { key: string; map: Record<number, MateChoice> };

/** 设代付时把被代付的那张手选的去掉：它跟着付钱的那张走（收银台排查 2026-12-05） */
export const dropPayees = (picks: Picks, map: Record<number, number>): Picks => {
  const keys = Object.keys(picks.map).filter((id) => Number(id) in map);
  if (!keys.length) return picks;
  const next = { ...picks.map };
  for (const k of keys) delete next[Number(k)];
  return { ...picks, map: next };
};

/** 团队手牌每张手选的那一种（CX10）；被代付的那张跟着付钱的那张走（choiceOf），手选的不算 */
export function useMateChoices() {
  // 代付（A11）存在服务端（CX49，cashierDeskMember.ts 的 useServerPayBy）；这里只记每张手选的那一种
  const [picks, setPicks] = useState<Picks>({ key: '', map: {} });
  return { picks, setPicks };
}

/**
 * 左栏勾选（CX10、CX11、CX79）：勾 / 不勾、买单不离场、只分「结 / 不结」的老入口；
 * 结账区的「去办」按钮（收银改版第一批：勾了主手牌、团里还有没勾的在店，点一下就勾上或先让他们走）也在这里
 */
export function useMateTicks(o: {
  mates: readonly Mate[];
  teamKey: string;
  pickMap: Readonly<Record<number, MateChoice>>;
  choiceFor: (id: number) => MateChoice;
  payByMap: Readonly<Record<number, number>>;
  setPicks: (x: { key: string; map: Record<number, MateChoice> }) => void;
  locked: boolean;
  /** CX53：收了扫码的钱不能丢下离开；能动是 true */
  leavePay: () => boolean;
  toast: (t: { tone: 'info'; title: string; body: string }) => void;
}) {
  const { mates, teamKey, pickMap, choiceFor, payByMap, setPicks, locked, leavePay, toast } = o;
  const codeOf = (id: number) => mates.find((m) => m.visitId === id)?.tagCode ?? '';
  const free = mates.filter((m) => !payByMap[m.visitId]);
  const leftNote = (id: number) => leftMateNote(mates, id, toast, payByMap[id] ? codeOf(payByMap[id]) : undefined); // CX79：已离场的不能手勾、不能标买单不离场
  const setChoice = (id: number, c: MateChoice) => setPicks({ key: teamKey, map: { ...pickMap, [id]: c } });
  /** 只分「这次结 / 这次不结」两种的老入口（团队先离场、本人买单）：列着的不结，其余离场 */
  const setSkip = (x: { key: string; ids: number[] }) => setPicks({ key: x.key, map: Object.fromEntries(free.map((m) => [m.visitId, x.ids.includes(m.visitId) ? 'skip' : 'leave'])) });
  /** 被代付的也能勾：付钱的那张不走时只勾它就是代付离场；付钱的离场时取消勾，结账区拦着给「去办」（店主 2026-12-16） */
  const toggleMate = (id: number) => {
    if (locked || leftNote(id)) return;
    if (!leavePay()) return;
    setChoice(id, choiceFor(id) === 'leave' ? 'skip' : 'leave');
  };
  /**
   * ⇧空格（CX11）与命令栏「/买单不离场」（QY5）：买单不离场 ↔ 这次不管（付此刻全额，不能改金额；F12 / 回车和离场的一起收）。
   * 标上了、改回了是 true；没动（结果待确认锁着、被代付、收了扫码的钱不能丢下）是 false
   */
  const toggleStay = (id: number): boolean => {
    if (locked || leftNote(id)) return false;
    const payer = payByMap[id];
    // 被代付的：付钱的那张这次离场才能买单不离场（付钱的那张替它付到现在，店主 2026-12-16）
    if (payer && choiceFor(payer) !== 'leave') {
      toast({ tone: 'info', title: `${codeOf(id)} 由 ${codeOf(payer)} 代付`, body: `${codeOf(payer)} 这次离场时 ${codeOf(id)} 才能买单不离场；要它自己先付，先在这张牌上按 F7 撤销代付` });
      return false;
    }
    if (!leavePay()) return false;
    setChoice(id, choiceFor(id) === 'stay' ? 'skip' : 'stay');
    return true;
  };
  /** 「去办」：只勾这几张（先让他们走，别的这次不管） */
  const tickOnly = (ids: readonly number[]) => {
    if (locked || !leavePay()) return;
    setSkip({ key: teamKey, ids: free.filter((m) => !ids.includes(m.visitId)).map((m) => m.visitId) });
  };
  /** 「去办」：把这几张也勾上，一起结（被代付的勾它自己：付钱的那张不走就是代付离场） */
  const tickAlso = (ids: readonly number[]) => {
    if (locked || !leavePay()) return;
    setPicks({ key: teamKey, map: { ...pickMap, ...Object.fromEntries(ids.map((id) => [id, 'leave' as const])) } });
  };
  return { setSkip, toggleMate, toggleStay, tickOnly, tickAlso };
}

/**
 * 团员先走时收的预付（这张已离场，或团里主手牌已先走）不能单独退（服务端 tag-deposits.ts 的 TEAM_LEFT）：中栏不给「退预付」，写「团队一起结账时抵」。
 * 普通储值扣的、押金照常能退；离场时刷会员卡付的（CX103，照原方式转记）算放行的钱，也不能单独退
 */
export function teamLeftPrepay(d: { method: string; kind?: string | null; carried?: boolean }, mates: readonly Mate[], visitId: number): boolean {
  if (!countsAtCheckout(d) || (d.kind !== 'current_bill_prepay' && d.kind !== 'group_master_prepay')) return false;
  return mates.some((m) => m.teamLeft && !m.merged && (m.visitId === visitId || m.master));
}
