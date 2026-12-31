// 吧台、后厨出品共用：按键推完一单（取餐、做好、上菜），选中的自动换成下一单，手快多按的那几下不能推到下一单头上
// （试营业前排查，2026-12-31：待取餐页连按几下空格，每下隔 150 毫秒，不是按住不放，排在后面的三位客人都记成了「已取餐」）。
// 只管键盘：点按钮、点卡片，点的是哪一单就推哪一单，照旧；自己用 ↑↓、点选换了单的也马上能按。
import { useRef } from 'react';

/** 推完一单、自动换到下一单以后，同一个键这么久以内（毫秒）不推新换上来的那一单 */
export const NEXT_GUARD_MS = 900;

/**
 * 刚用键盘按完的一下：哪个键、推的哪一张、推之前它什么样（没推上、说不准推没推上的为 null）、什么时候完的
 * （performance.now：只算隔了多久，机器的钟不准不影响）
 */
export type StepDone = { press: string; key: string; was: string | null; at: number };
/** 又按了一下：picked 是自己选着的那一张（没选过为 null），cur 是屏上现在选中的（一单都没有了为 null），is 是它现在什么样 */
export type StepPress = { press: string; picked: string | null; cur: string | null; is: string; at: number };

/** 这一下是不是手快多按的（不算数） */
export function pressedOver(last: StepDone | null, now: StepPress): boolean {
  if (!last || now.press !== last.press || now.at - last.at >= NEXT_GUARD_MS) return false;
  // 选中的还是刚推的那一张：推上了、屏还没换过来（还是推之前的样子）不算；到了下一步的（开始做 → 做好）、没推上要再推的照推
  if (now.cur === last.key) return now.is === last.was;
  // 选中的是别的：自己换的单，选着的就是它，照推；选着的还是刚推的那一张，就是推完自动换上来的，不算
  return now.picked === last.key;
}

/** 页面用的：over 问这一下算不算（不算的，头一下跟人说一声），done 记下推完的这一下 */
export function useStepGuard() {
  const last = useRef<(StepDone & { told?: boolean }) | null>(null);
  return {
    over: (now: Omit<StepPress, 'at'>, tell: () => void): boolean => {
      const l = last.current;
      if (!l || !pressedOver(l, { ...now, at: performance.now() })) return false;
      if (now.cur !== null && now.cur !== l.key && !l.told) {
        l.told = true;
        tell();
      }
      return true;
    },
    done: (d: Omit<StepDone, 'at'>) => {
      last.current = { ...d, at: performance.now() };
    },
  };
}
