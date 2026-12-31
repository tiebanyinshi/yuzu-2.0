/**
 * 技师先占住（防并发 BK25，店主 2026-12-23）：点名选了一位技师就先替自己占着，别处点到当场问「换一位 / 我来接手」。
 *   · 轮钟轮到的那位不占、不跳过：跳过排在前面的要写改派原因（钟房规则），跳了反而派不出去。只写明别处也轮到他，
 *     谁先派算谁的，派出去以后另一处自动换成下一位；别处点名在排他的，派之前问一句；
 *   · 点钟选了正在上钟（派了还没到）的：先说前面还有几位、大约几点轮到，确认要等才排上（钟房规则能关）。
 */
import { useEffect, useMemo, useRef } from 'react';
import { aheadOf, type BoardTechnician, type ClockroomBoard } from '@shared/clockroom';
import { holdShort, type DeskHold } from '@shared/desk-hold';
import { presenceWho } from '@shared/desk-presence';
import type { CallType } from '@shared/technicians';
import { useDeskHolds, useHoldsByKey, type HoldWant } from '../../lib/deskHold';
import { serverNowMs } from '../../lib/serverClock';
import { formatTime } from '../../lib/utils';
import { askHeldBy, keepHeld, TECH_WORDS, TURN_WORDS, useHeldRun, type HeldKeep } from './deskHeld';
import type { useAsk } from './deskKit';
import { techLabel } from './roomDeskModel';

type Kit = ReturnType<typeof useAsk>;
type Say = (title: string, body?: string) => void;
type Tech = Pick<BoardTechnician, 'id' | 'techNo' | 'name'>;

/** 「正在上钟，前面还有 2 位，大约 15:40 轮到」 */
export const aheadText = (a: ReturnType<typeof aheadOf>) =>
  `${a.serving ? '正在上钟' : '派了钟还没上'}，前面还有 ${a.n} 位${a.serving ? '（含正在做的）' : ''}，大约 ${formatTime(new Date(a.freeAt).toISOString())} 轮到`;

export const assignWant = (techId: number, auto = false): HoldWant => ({ kind: 'tech', act: 'assign', keys: [String(techId)], party: null, seats: null, auto });
const manual = (hs: readonly DeskHold[] | undefined) => (hs ?? []).filter((h) => !h.auto);

/**
 * 在钟上的先问等不等（钟房规则能关）；愿意等、不用等返回 true。同一位客人自己的钟不算排在前面。
 * 康美部、泡池的账号看不到（别处的）钟单，看板只给名册与状态：照名册上的「不空」问，说不出前面几位、几点轮到
 * （原来当他空着，两台机器能给同一位技师各派一单；试营业前排查，2026-12-31）
 */
export async function askWait(
  kit: Pick<Kit, 'askFor'>,
  clock: (Pick<ClockroomBoard, 'sessions' | 'rules'> & { technicians?: readonly Pick<BoardTechnician, 'id' | 'busy'>[] }) | undefined,
  t: Tech,
  visitId: number | null,
  nowMs: number,
): Promise<boolean> {
  if (!clock || !clock.rules.askQueued) return true;
  const a = aheadOf(t.id, clock.sessions, nowMs, visitId);
  const known = clock.sessions.some((s) => s.technicianId === t.id);
  const busy = known ? null : (clock.technicians?.find((x) => x.id === t.id)?.busy ?? null);
  if (!a.n && !busy) return true;
  const v = await kit.askFor({
    title: `${techLabel(t)} 现在不空`,
    prompt: `${busy ? (busy.status === 'serving' ? '正在上钟' : '别处刚派了钟给他，还没上') : aheadText(a)}。客人愿意等就排上，不愿意等换一位`,
    options: [
      { label: '换一位', sub: '重新选技师', value: 'swap' },
      { label: '客人愿意等，排上', sub: busy ? '排在他手上这一钟后面' : `排在前面 ${a.n} 位后面`, value: 'wait' },
    ],
  });
  return v === 'wait';
}

/** 选好的技师：skipReason 是轮钟改派（不派排第一的），也算点名 */
export interface TechPick {
  tech: BoardTechnician;
  call: CallType;
  skipReason?: string;
}
export interface TechHolds {
  /** 选技师的选项、卡片上写的「小王 正在安排」 */
  text: (techId: number) => string | undefined;
  /** 别处点名在排他的 */
  named: (techId: number) => readonly DeskHold[];
  /** 点名选了他：在钟上的先问等不等；愿意等、不用等返回 true */
  waitOk: (t: Tech, visitId?: number | null) => Promise<boolean>;
  /** 要派之前再核一次：别处可能刚派给他，这一页的钟房看板还没跟上。当场取一次，已经不空的照 waitOk 问 */
  recheck: (t: Tech, visitId?: number | null) => Promise<boolean>;
  /** 选好以后到派出去为止替自己占着；别处点名在排他的先问，选了「换一位」不做、返回 swap */
  run: (pick: TechPick, fn: () => Promise<unknown>) => Promise<'swap' | void>;
  /** 一次填好几位的（大厅开单） */
  keep: () => HeldKeep<Tech>;
}

export function useTechHolds(c: { kit: Kit; clock: ClockroomBoard | undefined; no: Say; bad: Say; refetch: () => Promise<unknown> }): TechHolds {
  const latest = useRef(c);
  latest.current = c;
  const all = useHoldsByKey('tech', c.refetch);
  const texts = useMemo(() => new Map([...all].map(([k, hs]) => [k, holdShort(hs)] as const)), [all]);
  const named = (techId: number) => manual(all.get(String(techId)));
  const go = useHeldRun(c);
  const waitOn = (clock: ClockroomBoard | undefined, t: Tech, visitId: number | null) => askWait(latest.current.kit, clock, t, visitId, serverNowMs());
  return {
    text: (techId) => texts.get(String(techId)),
    named,
    waitOk: (t, visitId = null) => waitOn(latest.current.clock, t, visitId),
    recheck: async (t, visitId = null) => {
      const got = (await latest.current.refetch()) as { data?: ClockroomBoard } | undefined;
      return waitOn(got?.data ?? latest.current.clock, t, visitId);
    },
    run: async ({ tech: t, call, skipReason }, fn) => {
      const known = named(t.id);
      if (call !== 'rotation' || skipReason) return go({ name: techLabel(t), want: assignWant(t.id), known, words: TECH_WORDS }, fn);
      if (known.length && !(await askHeldBy(latest.current.kit, techLabel(t), known[0]!, TURN_WORDS))) return;
      await fn();
    },
    keep: () =>
      keepHeld<Tech>({
        of: (t) => named(t.id),
        want: (t) => assignWant(t.id),
        key: (t) => String(t.id),
        name: techLabel,
        words: TECH_WORDS,
        lost: '填好的还在：删掉这一行，换一位技师',
        kit: () => latest.current.kit,
        no: (a, b) => latest.current.no(a, b),
        bad: (a, b) => latest.current.bad(a, b),
      }),
  };
}

/**
 * 「这一单」的技师：点名的占着；轮钟轮到的只让别处知道。
 *   · 被别处接手了：技师空出来（回到轮钟），客人、项目、房间都留着；
 *   · 选的时候空着、还没派之前别处先派了他：当场说前面还有几位，等还是换一位。
 */
export function useOrderTech(c: {
  kit: Kit;
  holds: TechHolds;
  /** 这一单：null 是没在开单 */
  order: { visitId: number } | null;
  /** 点名选的 */
  named: BoardTechnician | null;
  /** 轮钟轮到的 */
  turn: BoardTechnician | null;
  sending: boolean;
  bad: Say;
  /** 技师空出来；again：接着选别的 */
  drop: (again: boolean) => void;
}): void {
  const latest = useRef(c);
  latest.current = c;
  const t = c.order ? c.named : null;
  const turn = c.order && !c.named ? c.turn : null;
  const take = useDeskHolds(t ? [assignWant(t.id)] : turn ? [assignWant(turn.id, true)] : [], ([x], w) => {
    const cur = latest.current;
    if (w.auto || !cur.order || String(cur.named?.id) !== x!.key || cur.sending) return;
    const name = techLabel(cur.named!);
    if (x!.taken) {
      cur.drop(false);
      return cur.bad(`${name} 被 ${presenceWho(x!.by)} 接手了`, '这一单的客人、项目、房间都还在：换一位，或者按轮钟排');
    }
    if (cur.kit.ask) cur.kit.done(null);
    void askHeldBy(cur.kit, name, x!.by, TECH_WORDS).then((go) => (go ? take(x!.key) : latest.current.drop(true)));
  });

  const seen = useRef<{ id: number; busy: boolean } | null>(null);
  const busy = !!t?.busy;
  useEffect(() => {
    const cur = latest.current;
    const was = seen.current;
    seen.current = t ? { id: t.id, busy } : null;
    if (!t || cur.sending || !busy || was?.id !== t.id || was.busy) return;
    if (cur.kit.ask) cur.kit.done(null);
    void cur.holds.waitOk(t, cur.order?.visitId).then((ok) => ok || latest.current.drop(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t?.id, busy, c.sending]);
}

/** 右栏技师那一行后面：别处也在排他；turn：轮钟轮到的 */
export const techAlso = (holds: TechHolds, techId: number, turn: boolean): string => {
  const also = holds.text(techId);
  return also ? `（${also}${turn ? '：谁先派算谁的，派走了自动换下一位' : ''}）` : '';
};
