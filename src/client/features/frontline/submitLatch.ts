// 同步的「正在提交」锁（Codex 审查 849d2e8，主线复核 #131 时加）：新版点单、吧台用。
// useFrontdeskOp 的 locked 要到 op.submit 里才变；带等叫、加急、打包的单下单前先查一次「还没上的」，
// 那一下连按回车或连点「下单」会用新的操作编号再下一单、重复收钱。run 在第一个 await 之前同步抢锁，
// 一直锁到传进来的整段做完（查、下单、补标记、清空菜篮），这段没做完再按都不进。
// 锁着的这段时间里也不能清空、换人、改菜篮（Codex 审查 8ad0089：慢网下按两次 Esc 清了菜篮、提示「没有下单」，
// 回来照样用原来的客人和明细挂了账）：held() 给按键、改菜篮的入口同步判断，busy 给页面画「正在下单…」、按钮灰掉。
import { useRef, useState } from 'react';

export function useSubmitLatch() {
  const held = useRef(false);
  const [busy, setBusy] = useState(false);
  return {
    /** 现在有一笔在提交（同步读，按键、改菜篮的入口用） */
    held: () => held.current,
    /** 同上，给画页面用（锁上、放开时重画） */
    busy,
    /** 没有在提交的才跑 fn，跑完（成功或出错）放开；在提交时什么都不做 */
    async run(fn: () => Promise<unknown>): Promise<void> {
      if (held.current) return;
      held.current = true;
      setBusy(true);
      try {
        await fn();
      } finally {
        held.current = false;
        setBusy(false);
      }
    },
    /** 包一层：提交中调用的先提示、不做（交回 undefined） */
    guard<A extends unknown[], R>(fn: (...a: A) => R, onHeld: () => void): (...a: A) => R | undefined {
      return (...a: A) => {
        if (held.current) {
          onHeld();
          return undefined;
        }
        return fn(...a);
      };
    },
  };
}
