// 同步的「正在提交」锁（Codex 审查 849d2e8，主线复核 #131 时加）：新版点单、吧台下单用。
// useFrontdeskOp 的 locked 要到 op.submit 里才变；带等叫、加急、打包的单下单前先查一次「还没上的」，
// 那一下连按回车或连点「下单」会用新的操作编号再下一单、重复收钱。run 在第一个 await 之前同步抢锁，
// 一直锁到传进来的整段做完（查、下单、补标记、清空菜篮），这段没做完再按都不进。
import { useRef } from 'react';

export function useSubmitLatch() {
  const held = useRef(false);
  return {
    /** 现在有一笔在提交 */
    held: () => held.current,
    /** 没有在提交的才跑 fn，跑完（成功或出错）放开；在提交时什么都不做 */
    async run(fn: () => Promise<unknown>): Promise<void> {
      if (held.current) return;
      held.current = true;
      try {
        await fn();
      } finally {
        held.current = false;
      }
    },
  };
}
