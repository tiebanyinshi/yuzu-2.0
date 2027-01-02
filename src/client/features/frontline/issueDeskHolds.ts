/**
 * 发卡台先占住（防并发 BK19，店主 2026-12-23「要提前告诉操作员有其他人正在进行操作」）：接待单上的牌替自己占着，两台发卡台同时发牌不会分到同一张。
 *   · 自动分的牌：别处正在发的跳过；刚好撞上、或者别处手里拿的就是这张时，自动换下一张，会员、称呼、类型跟过去，提示一句；
 *     分好就定下来，不跟着看板换成别的区的（手里可能已经拿着这张）：只有人数、选的区变了才重新分，不能发了才换；
 *   · 手点、手输、滴卡的牌：别处也在发这一张就当场问「换一张 / 我来接手」；
 *   · 别的空牌都用完了才分到别处正在发的，按 Enter 时再问要不要接手，不会因为别处开着接待单就发不了牌。
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { AreaStatus } from '@shared/desk-areas';
import { holdShort, holdText, type DeskHold, type HoldClash } from '@shared/desk-hold';
import type { BoardTag } from '@shared/frontdesk';
import { presenceWho } from '@shared/desk-presence';
import type { useToast } from '../../components/Toast';
import { holdDesk, holdsAnswered, useDeskHolds, useHoldsByKey, type HoldHandle, type HoldsByKey, type HoldWant } from '../../lib/deskHold';
import { serverNowMs } from '../../lib/serverClock';
import type { useAsk } from './deskKit';
import { movedCodes, planTags, SEXES, type AvoidTags, type IssuePlan, type Sex } from './issueDeskModel';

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
 * 分牌，分好就定下来（内测复盘，2027-01-01）：推荐的区跟着看板变（别处往这个区发了一张、有人离场、15 分钟过去、一张打扫好了），
 * 原来接待单上的牌也跟着悄悄换成另一区的，手里拿的是原来那张，记好的会员、称呼也没带过去。
 * 人数、选的区没变就留着上次分到的，能发就不换；frozen（这一单正在提交、结果待确认）时一张都不换。
 * 只跟着两格的人数重算（敲牌号、读卡器打进来的字不改人数，不用每个字都重新分一遍牌）。返回 [这一单的牌, 员工要的是什么：变了才是他自己改的]
 */
export function useKeptPlan(c: {
  tags: readonly BoardTag[];
  areas: readonly AreaStatus[];
  male: number;
  female: number;
  pref: Record<Sex, string | null>;
  manual: Record<Sex, string[]>;
  avoid: AvoidTags;
  frozen: boolean;
}): [IssuePlan, string] {
  const { tags, areas, male, female, pref, manual, avoid, frozen } = c;
  const last = useRef<{ plan: IssuePlan; want: Record<Sex, string>; asked: string; auto: Record<Sex, string[]> } | null>(null);
  return useMemo(() => {
    const count = { male, female };
    const wantOf = (s: Sex) => `${count[s]}@${pref[s] ?? ''}`;
    const want = { male: wantOf('male'), female: wantOf('female') };
    const asked = JSON.stringify([want, manual]);
    const was = last.current;
    if (frozen && was?.asked === asked) return [was.plan, asked];
    const keep = (s: Sex) => (was?.want[s] === want[s] ? was.auto[s] : []);
    const plan = planTags(tags, areas, (s) => count[s], pref, manual, avoid, { male: keep('male'), female: keep('female') });
    const auto = (s: Sex) => plan[s].codes.filter((x) => !manual[s].includes(x));
    last.current = { plan, want, asked, auto: { male: auto('male'), female: auto('female') } };
    return [plan, asked];
  }, [tags, areas, male, female, pref, manual, avoid, frozen]);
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
  /** 员工要的是什么（useKeptPlan） */
  asked: string;
  /** 第几张接待单：发完、清空就加一 */
  orderNo: RefObject<number>;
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

  // 牌换了：会员、称呼、类型跟过去，说一句换成了哪张（人已经把牌拿在手上时要看到）。员工自己改了人数、换了区的不算
  const was = useRef({ plan: c.plan, asked: c.asked });
  const follow = () => {
    const cur = latest.current;
    const prev = was.current;
    was.current = { plan: cur.plan, asked: cur.asked };
    if (prev.plan === cur.plan) return;
    const why = gave.current;
    gave.current = null;
    if (prev.asked !== cur.asked && !why) return;
    const moved = movedCodes(prev.plan, cur.plan);
    if (!moved.size) return;
    cur.carry(moved);
    if (why === 'asked') return;
    const lost = [...moved.keys()];
    const to = [...moved.values()].join('、');
    const by = why ?? cur.by.get(lost[0]!)?.[0];
    cur.toast(
      by
        ? { tone: 'info', title: `手牌 ${lost.join('、')} 别处先拿去发了，这一单换成 ${to}`, body: `${presenceWho(by)} 正在发；按接待单上的牌拿` }
        : { tone: 'info', title: `手牌 ${lost.join('、')} 现在不能发了，这一单换成 ${to}`, body: '别处发走了、停用了或锁离线了；按接待单上的牌拿' },
    );
  };
  const thawed = useRef(false);
  useEffect(() => {
    if (c.frozen) {
      thawed.current = true;
      return;
    }
    if (!thawed.current) return follow();
    // 刚提交完：发成了的紧跟着就清这一单，这会儿看板上这几张已经在用，不是要换牌；等清完再看，没清的（被拒绝了）才算换了
    thawed.current = false;
    const no = c.orderNo.current;
    const id = window.setTimeout(() => latest.current.orderNo.current === no && follow());
    return () => window.clearTimeout(id);
    // follow 读 latest，只跟着牌变、提交完跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.plan, c.asked, c.frozen]);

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
