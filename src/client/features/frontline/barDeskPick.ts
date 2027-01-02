// 吧台、后厨出品、上菜三页共用：清单里选中的是哪一单（哪一道、哪一桌）。底下是 deskRowPick.ts 的 useRowPick（记的是哪一条，不是第几行），
// 这里多管推单的几件事（内测复盘，2027-01-01：选中的被别处推走后悄悄换成第一单，空格、回车做到了别的客人头上）：
//   · 别处推走、退掉的：谁也不选，要人再选一次（lost，页面说一句）；
//   · 自己刚推走的：照旧自动换到下一单（第一单，SO24），记着是自动换上来的，给 deskStepGuard.ts 判断手快多按的；
//   · 换页签、换出品口、清框的同时点名要选哪一单：换过去以后再认，这一栏里还没有它时谁也不选；
//   · 写完以后回来才改选中的：选着的还是发起时那一单才改（is、stepped），员工已经走到别处就不拉回来。
import { useLayoutEffect, useRef, useState } from 'react';
import { useRowPick, type WhenGone } from './deskRowPick';

/** 点名要选的那一单；mine = 自己刚推的：它离开了这份清单就换到第一单，不是别处推走的 */
type Want = { key: string | null; mine?: boolean };

export function useDeskPick(keys: readonly string[], { gone = 'none', wrap = false, filter = '' }: { gone?: WhenGone; wrap?: boolean; filter?: string } = {}) {
  const [round, setRound] = useState(0);
  const cursor = useRowPick(keys, { scope: round, gone, wrap });
  const [want, setWant] = useState<Want | null>(null);
  const key = want ? (want.key !== null && keys.includes(want.key) ? want.key : null) : (keys[cursor.row] ?? null);
  /** 选着的是哪一单：走了的也还是它（没选过、从头来为 null） */
  const at = useRef<string | null>(null);
  if (key !== null) at.current = key;
  /** 现在这一单是推完哪一单自动换上来的；人自己选过就清掉 */
  const auto = useRef<string | null>(null);

  const restart = () => {
    at.current = null;
    auto.current = null;
    setWant(null);
    setRound((n) => n + 1);
  };
  const select = (k: string | null) => {
    at.current = k;
    auto.current = null;
    setWant({ key: k });
  };
  const { pick, pickKey } = cursor;
  useLayoutEffect(() => {
    if (!want) return;
    if (want.key !== null && keys.includes(want.key)) pickKey(want.key);
    else if (want.mine) {
      restart();
      auto.current = want.key;
      return;
    } else return;
    setWant(null);
  });
  // 自己敲的字把选中的筛掉了：不是走了，从筛出来的第一行来
  useLayoutEffect(() => {
    if (!want && cursor.row < 0 && keys.length) restart();
  }, [filter]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    /** 现在选中的；谁也没选中为 null */
    key,
    /** 选着的那一单已经不在清单里了（别处推走、退掉的）；清单空着、等刚下的单进来的不算 */
    lost: key === null && !want && keys.length > 0,
    /** 点名要的那一单还没进清单（刚下的单） */
    waiting: key === null && !!want,
    select,
    restart,
    move: (by: 1 | -1) => {
      auto.current = null;
      if (!want || key !== null) return cursor.move(by);
      if (!keys.length) return;
      setWant(null);
      pick(by > 0 ? 0 : keys.length - 1);
    },
    /** 选着的还是这一单（走了的也算） */
    is: (k: string | null) => at.current === k,
    /** 推完了这一单：还在这份清单里就接着选它，离开了换到第一单；推的路上已经选了别的，不动 */
    stepped: (k: string) => {
      if (at.current === k) setWant({ key: k, mine: true });
    },
    /** 撤回了自己刚推的那一单：屏还停在自动换上来的那一单上，就回到它 */
    back: (k: string) => {
      if (auto.current === k) select(k);
    },
    /** 给 deskStepGuard.ts 的 picked：自动换上来的写刚推的那一单，别的是自己选着的 */
    picked: () => auto.current ?? at.current,
  };
}
