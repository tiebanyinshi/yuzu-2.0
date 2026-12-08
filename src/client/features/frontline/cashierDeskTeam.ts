/**
 * 收银台「团队手牌」（8.3.26，I06 / I22）：这次结账的一组手牌锚在最初打开的那一组上，焦点手牌另算。
 *
 * 原来组的标识（teamKey）跟着当前选中的手牌算：按 Tab 切到扫码加进来的别组手牌时，标识变了，加进来的手牌、勾选、
 * 整单减免、券都被当成「换了一组」清掉。现在：焦点切到这次结账里已有的手牌（含加进来的）时，组还是原来那一组。
 */
import { useEffect, useMemo, useState } from 'react';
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
 * 收银台改版 CX10（店主 2026-12-07）：每张手牌三种之一——结账离场 / 留下 · 先付到现在 / 这次不管。
 * 手选过的照手选的；没选过的，滴过的（敲牌号、刷卡、扫码打开）是结账离场，其余这次不管（在组里 Tab 换焦点不算滴）。
 * 代付的跟着付钱的那张走：付钱的离场它就结，付钱的留下或不管，它这次不结
 */
export type MateChoice = 'leave' | 'stay' | 'skip';
export const MATE_CHOICE_LABELS: Record<MateChoice, string> = { leave: '结账离场', stay: '留下 · 先付到现在', skip: '这次不管' };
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
export function remainingAfter(mates: readonly Mate[], settledVisitIds: readonly (number | null)[]): Mate[] {
  const done = new Set(settledVisitIds.filter((x): x is number => x !== null));
  return mates.filter((m) => !m.merged && !done.has(m.visitId));
}

type PayBy = { key: string; map: Record<number, number> };
type Picks = { key: string; map: Record<number, MateChoice> };

/** 设代付时把被代付的那张手选的去掉：它跟着付钱的那张走（收银台排查 2026-12-05） */
export const dropPayees = (picks: Picks, map: Record<number, number>): Picks => {
  const keys = Object.keys(picks.map).filter((id) => Number(id) in map);
  if (!keys.length) return picks;
  const next = { ...picks.map };
  for (const k of keys) delete next[Number(k)];
  return { ...picks, map: next };
};

/** 团队手牌的两样选择：代付（谁由谁买单）与每张手选的那一种（CX10）；设代付时顺带 dropPayees */
export function useMateChoices() {
  const [payBy, setPayByOnly] = useState<PayBy>({ key: '', map: {} });
  const [picks, setPicks] = useState<Picks>({ key: '', map: {} });
  const setPayBy = (x: PayBy) => {
    setPayByOnly(x);
    setPicks((s) => (s.key === x.key ? dropPayees(s, x.map) : s));
  };
  return { payBy, setPayBy, picks, setPicks };
}
