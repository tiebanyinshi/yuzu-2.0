/**
 * 收银台「团队手牌」（8.3.26，I06 / I22）：这次结账的一组手牌锚在最初打开的那一组上，焦点手牌另算。
 *
 * 原来组的标识（teamKey）跟着当前选中的手牌算：按 Tab 切到扫码加进来的别组手牌时，标识变了，加进来的手牌、勾选、
 * 整单减免、券都被当成「换了一组」清掉。现在：焦点切到这次结账里已有的手牌（含加进来的）时，组还是原来那一组。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { VisitDetail } from '@shared/frontdesk';
import type { Mate } from './cashierDeskModel';

/** 当前手牌所在组在店的手牌（没有同行的就只有自己），当前手牌排在组里原来的位置，没在组里时排最前 */
function ownMates(v: VisitDetail | null, open: boolean): Mate[] {
  if (!v || !open) return [];
  const list: Mate[] = (v.group?.mates ?? [])
    .filter((m) => m.status === 'open')
    .map((m) => ({ visitId: m.visitId, tagCode: m.tagCode, label: m.memberName ?? (m.guestLabel || '散客'), amountCents: m.amountCents, lineCount: m.lineCount }));
  if (!list.some((m) => m.visitId === v.id))
    list.unshift({ visitId: v.id, tagCode: v.tag.code, label: v.member?.name ?? (v.guestLabel || '散客'), amountCents: v.bill.amountCents, lineCount: v.bill.lineCount });
  return list;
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
 * 代付的跟着付钱的那张走：付钱的离场它就结，付钱的留下或不管，它这次不结
 */
export type MateChoice = 'leave' | 'stay' | 'skip';
export const MATE_CHOICE_LABELS: Record<MateChoice, string> = { leave: '结账离场', stay: '买单不离场', skip: '这次不管' };
export function choiceOf(id: number, picks: Readonly<Record<number, MateChoice>>, scanned: readonly number[], payByMap: Readonly<Record<number, number>>): MateChoice {
  const payer = payByMap[id] ?? id;
  const c = picks[payer] ?? (scanned.includes(payer) ? 'leave' : 'skip');
  return payer !== id && c === 'stay' ? 'skip' : c;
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
