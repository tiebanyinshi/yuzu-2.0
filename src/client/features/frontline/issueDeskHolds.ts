/**
 * 发卡台先占住（防并发 BK19，店主 2026-12-23「要提前告诉操作员有其他人正在进行操作」）：接待单上的牌替自己占着，两台发卡台同时发牌不会分到同一张。
 *   · 自动分的牌：别处正在发的跳过；刚好撞上、或者别处手里拿的就是这张时，自动换下一张，会员、称呼、类型跟过去，提示一句；
 *   · 手点、手输、滴卡的牌：别处也在发这一张就当场问「换一张 / 我来接手」；
 *   · 别的空牌都用完了才分到别处正在发的，按 Enter 时再问要不要接手，不会因为别处开着接待单就发不了牌。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { holdShort, holdText, type DeskHold, type HoldClash } from '@shared/desk-hold';
import { presenceWho } from '@shared/desk-presence';
import type { useToast } from '../../components/Toast';
import { holdDesk, holdsAnswered, useDeskHolds, useHoldsByKey, type HoldHandle, type HoldsByKey, type HoldWant } from '../../lib/deskHold';
import { serverNowMs } from '../../lib/serverClock';
import type { useAsk } from './deskKit';
import { movedCodes, SEXES, type AvoidTags, type IssuePlan, type Sex } from './issueDeskModel';

/** 别处正在发哪几张；frozen：这一单正在提交、结果待确认，接待单上的牌不再换 */
export function useHeldTags(serving: boolean, frozen: boolean, refetch: () => Promise<unknown>): { by: HoldsByKey; avoid: AvoidTags; texts: ReadonlyMap<string, string> } {
  const by = useHoldsByKey('tag', refetch);
  const seen = useRef(new Set<string>());
  const last = useRef<AvoidTags>(new Map());
  const avoid = useMemo(() => {
    if (frozen) return last.current;
    if (!serving) seen.current = new Set();
    for (const k of by.keys()) seen.current.add(k);
    return (last.current = new Map([...seen.current].map((k) => [k, by.has(k) ? 2 : 1] as const)));
  }, [by, serving, frozen]);
  const texts = useMemo(() => new Map([...by].map(([k, hs]) => [k, holdShort(hs)] as const)), [by]);
  return { by, avoid, texts };
}

/**
 * 这一单的牌。发出去还没回话的这一段，定在发的那几张上（pendingCodes：结果没回来的那一笔带的牌号）。
 * 不定住的话：门店系统其实已经发出去了、只是回话慢，看板先把这几张刷成在用，接待单就自动换成下两张；回话一到，拿新换的去比，
 * 说「还有 2 张没发出去，再按 Enter」，照做就多发 2 张，2 位客人记成 4 位（试营业前排查，2026-12-31）。
 * 返回 [这一单的牌, 提交前定住]
 */
export function useSentPlan(live: IssuePlan, pendingCodes: readonly string[] | undefined): [IssuePlan, () => void] {
  const [sent, setSent] = useState<IssuePlan | null>(null);
  const mine = !!sent && !!pendingCodes?.length && pendingCodes.every((c) => SEXES.some((s) => sent[s].codes.includes(c)));
  return [mine ? sent : live, () => setSent(live)];
}

const want = (keys: string[], auto: boolean): HoldWant[] => (keys.length ? [{ kind: 'tag', act: 'issue', keys, party: null, seats: null, auto }] : []);

/** 接待单上的牌占着；返回 go()：按 Enter 发牌之前看一眼，要先换牌、先问的返回 false */
export function useTagClaims(c: {
  kit: ReturnType<typeof useAsk>;
  toast: ReturnType<typeof useToast>;
  serving: boolean;
  frozen: boolean;
  plan: IssuePlan;
  manual: Record<Sex, string[]>;
  by: HoldsByKey;
  avoid: AvoidTags;
  /** 手点的这几张不要了：人数不变，页面另分 */
  giveBack: (codes: readonly string[]) => void;
  /** 牌换了（旧 → 新）：会员、称呼、单独改的类型跟过去 */
  carry: (moved: ReadonlyMap<string, string>) => void;
}): { go: () => Promise<boolean> } {
  const latest = useRef(c);
  latest.current = c;
  const codes = SEXES.flatMap((s) => c.plan[s].codes);
  const mine = SEXES.flatMap((s) => c.manual[s]).filter((x) => codes.includes(x));
  const asking = useRef(false);
  /** 刚还回去的几张：asked 自己选的「换一张」，不用再提示 */
  const gave = useRef<'asked' | DeskHold | null>(null);

  /** 问「换一张 / 我来接手」 */
  const askTake = async (list: readonly string[], by: DeskHold, swap: { label: string; sub: string }) => {
    asking.current = true;
    const v = await latest.current.kit.askFor({
      title: `手牌 ${list.join('、')} 别处也在发`,
      prompt: `${holdText(by, serverNowMs())}。牌在你手里就接手，不然换一张`,
      options: [
        { ...swap, value: 'swap' },
        { label: '我来接手', sub: `${by.by} 那边自动换别的牌，马上收到提示`, value: 'take' },
      ],
    });
    asking.current = false;
    return v === 'take';
  };
  const drop = (list: readonly string[], why: 'asked' | DeskHold) => {
    gave.current = why;
    latest.current.giveBack(list);
  };
  const take = useDeskHolds(
    [
      ...want(mine, false),
      ...want(
        codes.filter((x) => !mine.includes(x) && c.avoid.get(x) !== 2),
        true,
      ),
    ],
    (clashes: HoldClash[], w) => {
      // 自动分的不用问：别处占着的那几张跟着回话一起回来了，分牌时已经跳过
      if (w.auto || latest.current.frozen) return;
      const taken = clashes.filter((x) => x.taken);
      if (taken.length)
        drop(
          taken.map((x) => x.key),
          taken[0]!.by,
        );
      const other = clashes.filter((x) => !x.taken);
      if (!other.length) return;
      const list = other.map((x) => x.key);
      if (latest.current.kit.ask) latest.current.kit.done(null);
      void askTake(list, other[0]!.by, { label: '换一张', sub: '人数不变，页面另分一张' }).then((go) => (go ? take(list[0]!) : drop(list, 'asked')));
    },
  );

  // 牌换了：会员、称呼、类型跟过去，说一句换成了哪张（人已经把牌拿在手上时要看到）
  const was = useRef({ plan: c.plan, avoid: c.avoid });
  useEffect(() => {
    const prev = was.current;
    was.current = { plan: c.plan, avoid: c.avoid };
    if (prev.plan === c.plan) return;
    const why = gave.current;
    gave.current = null;
    if (prev.avoid === c.avoid && !why) return;
    const moved = movedCodes(prev.plan, c.plan);
    if (!moved.size) return;
    latest.current.carry(moved);
    const lost = [...moved.keys()];
    const by = typeof why === 'object' && why ? why : c.by.get(lost[0]!)?.[0];
    if (why !== 'asked')
      latest.current.toast({
        tone: 'info',
        title: `手牌 ${lost.join('、')} 别处先拿去发了，这一单换成 ${[...moved.values()].join('、')}`,
        body: by ? `${presenceWho(by)} 正在发；按接待单上的牌拿` : '按接待单上的牌拿',
      });
  }, [c.plan, c.avoid, c.by]);

  // 接手的那几张（空牌不够时）：占到这一单发完、清空
  const forced = useRef<HoldHandle | null>(null);
  const letGo = () => {
    forced.current?.release();
    forced.current = null;
  };
  useEffect(() => {
    if (!c.serving) letGo();
  }, [c.serving]);
  useEffect(() => letGo, []);

  const checking = useRef(false);
  const go = async (): Promise<boolean> => {
    if (checking.current || asking.current) return false;
    checking.current = true;
    try {
      const shown = codes.join();
      const wait = holdsAnswered();
      if (wait) {
        await wait;
        // 等页面照回话重画一遍，再看牌换了没有
        await new Promise((r) => window.setTimeout(r));
        if (asking.current || latest.current.frozen) return false;
      }
      const cur = latest.current;
      const now = SEXES.flatMap((s) => cur.plan[s].codes);
      if (now.join() !== shown) return false;
      const held = now.filter((x) => cur.avoid.get(x) === 2);
      if (!held.length) return true;
      const by = held.flatMap((x) => cur.by.get(x) ?? [])[0];
      if (!by) return true;
      if (!(await askTake(held, by, { label: '先不发', sub: '别的空牌都用完了：改少人数，或等他发完' }))) return false;
      letGo();
      forced.current = holdDesk(want(held, false)[0]!, () => undefined, true);
      return true;
    } finally {
      checking.current = false;
    }
  };
  return { go };
}
