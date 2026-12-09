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

/** 全选 / 全不选（I06）：全不选时只勾掉付钱的那几张（由别人代付的跟着付钱的那张走，不单独记） */
export function skipAll(mates: readonly Mate[], payByMap: Record<number, number>, on: boolean): number[] {
  return on ? [] : mates.filter((m) => !payByMap[m.visitId]).map((m) => m.visitId);
}

/** 结清以后同组还没结的手牌（I06）：这次结账以前组里在店、这次没结的；加进来的别组手牌不算 */
/**
 * 回车、「结账」按钮、命令「结账」走哪条路（#332 cashier-pending-team-member-recovery）：一般团队成员先问「挂主离场」（team）。
 * 这一单结账结果待确认时一律直接进收款（pay），在那里的「结果待确认」查回——不然团队副手牌按回车就弹出离场，
 * 待确认的结账还没查回又办一笔离场。补录纸质单、加了别组手牌的照常收款
 */
export function payRoute(o: { locked: boolean; open: boolean; backfill: boolean; merged: boolean }): 'team' | 'pay' {
  return !o.locked && o.open && !o.backfill && !o.merged ? 'team' : 'pay';
}

export function remainingAfter(mates: readonly Mate[], settledVisitIds: readonly (number | null)[]): Mate[] {
  const done = new Set(settledVisitIds.filter((x): x is number => x !== null));
  return mates.filter((m) => !m.merged && !done.has(m.visitId));
}

type PayBy = { key: string; map: Record<number, number> };
type Skip = { key: string; ids: number[] };

/** 设代付时把被代付的那张从「这次不结」里拿掉：它跟着付钱的那张走，撤销代付以后照页面上看到的（勾着）留着，不悄悄变回没勾（收银台排查 2026-12-05） */
export const dropPayees = (skip: Skip, map: Record<number, number>): Skip => {
  const ids = skip.ids.filter((id) => !(id in map));
  return ids.length === skip.ids.length ? skip : { ...skip, ids };
};

/** 团队手牌的两样选择：代付（谁由谁买单）与「这次不结」的几张；设代付时顺带 dropPayees */
export function useMateChoices() {
  const [payBy, setPayByOnly] = useState<PayBy>({ key: '', map: {} });
  const [skip, setSkip] = useState<Skip>({ key: '', ids: [] });
  const setPayBy = (x: PayBy) => {
    setPayByOnly(x);
    setSkip((s) => (s.key === x.key ? dropPayees(s, x.map) : s));
  };
  return { payBy, setPayBy, skip, setSkip };
}
