/**
 * 一线工作台「结果待确认」共用的几步（各页自己定哪些操作、哪个对象、话怎么写）：
 *   · useRedraw：提交以前先把操作编号挂到要动的对象（桌、台、来访）上，等页面按新的对象重画一次，再用那一次的 submit——
 *     「结果待确认」按对象记，同一个对象上没处理完的，别的入口也认得出来；
 *   · useWaitingWatch：一笔没收到结果的出现、处理完时各做什么；
 *   · useMealEntryOp：登记进餐的操作编号（餐厅入口、平板开台）。
 */
import { useEffect, useRef, useState } from 'react';
import type { MealEntryPreview } from '@shared/dining-meals';
import { useFrontdeskOp, useFrontdeskPending } from '../frontdesk/pending';

export function useRedraw() {
  const waiters = useRef<{ ok: () => boolean; done: () => void }[]>([]);
  const [, setNudge] = useState(0);
  useEffect(() => {
    waiters.current = waiters.current.filter((w) => {
      if (!w.ok()) return true;
      w.done();
      return false;
    });
  });
  return {
    /** 等到某次重画以后 ok() 成立：已经成立的马上回，没成立的先 change（换对象） */
    until: (ok: () => boolean, change: () => void) =>
      new Promise<void>((done) => {
        if (ok()) return done();
        waiters.current.push({ ok, done });
        change();
      }),
    /** 等页面再画一次（提交没拿到结果时，读那一次的 op.state 看是被拒绝还是不确定） */
    next: () =>
      new Promise<void>((done) => {
        waiters.current.push({ ok: () => true, done });
        setNudge((n) => n + 1);
      }),
  };
}

/**
 * 没收到结果的那一笔：出现（或换了一笔）时 shown；没有了先 gone。查回、重提生效的由处理区回调写「核对过了」（回调比这里晚一步到，
 * 回调里把编号记进返回的 ref）；等 0.8 秒还没回调的，就是确认作废了，再 voided。
 */
export function useWaitingWatch<W extends { key: string }>(waiting: W | null, on: { shown: (w: W) => void; gone: () => void; voided: () => void }) {
  const last = useRef<string | null>(null);
  const resolvedKey = useRef<string | null>(null);
  useEffect(() => {
    const prev = last.current;
    last.current = waiting?.key ?? null;
    if (waiting && waiting.key !== prev) on.shown(waiting);
    else if (!waiting && prev) {
      on.gone();
      const timer = window.setTimeout(() => {
        if (resolvedKey.current !== prev) on.voided();
      }, 800);
      return () => window.clearTimeout(timer);
    }
  }, [waiting?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  return resolvedKey;
}

/** 登记进餐（POST /api/dining/meal-entries）：每位一个操作编号，挂在这一位的来访上；有一笔没收到结果就先处理它 */
export function useMealEntryOp(staffName: string) {
  const allPending = useFrontdeskPending();
  const waiting = allPending.find((p) => p.type === 'meal_entry') ?? null;
  const [focusVisit, setFocusVisit] = useState<number | null>(null);
  const op = useFrontdeskOp<MealEntryPreview | number>({
    type: 'meal_entry',
    visitId: waiting ? waiting.visitId : focusVisit,
    staffName,
    pick: (f) => (f.found && f.type === 'meal_entered' ? f.visitId : null),
  });
  const live = useRef({ op, focusVisit, allPending });
  live.current = { op, focusVisit, allPending };
  const redraw = useRedraw();
  return {
    waiting,
    op,
    live,
    focusOn: (visitId: number) =>
      redraw.until(
        () => live.current.focusVisit === visitId,
        () => setFocusVisit(visitId),
      ),
    settled: redraw.next,
  };
}
