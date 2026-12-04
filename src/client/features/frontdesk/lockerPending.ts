// 柜锁「结果待确认」的本机记录（Codex 审查 34a7c87，docs/LOCKERS_V8149.md 第 6.4、7.3 节）：
// 发卡器写卡、清卡与释放手机柜，发请求以前先记在本机并读回核对，存不了就不发（AGENTS.md 开发约定）；明确做成、明确没做成才删，
// 没收到回答（桥没回答、浏览器没收到门店系统的回话）的留着，页面列出来：发卡器的读卡核对（settleLockerCardPending），
// 手机柜的等列表刷新核对（settleLockerSelectPending），有结论再删。
// 这几样都没有操作编号：再做一次对卡、对柜子没坏处，核对靠看卡上、锁上现在的样子，不靠重提。

import type { LockerPending } from '@shared/lockers';
import { createLocalList } from '../../lib/localList';

const isObject = (v: unknown): v is LockerPending => !!v && typeof v === 'object';
const { readAll, persist, useAll } = createLocalList<LockerPending>('yuzu.lockers.cardPending', isObject);

export const lockerPending = {
  /**
   * 发请求以前记下；存不了（或读回对不上）返回 false，调用方不发。
   * 不设条数上限、不挤掉旧的：没核对的那一次可能已经改了卡、放了柜，提醒不能自己消失（Codex 审查 b446d09）
   */
  add(p: LockerPending): boolean {
    return persist([...readAll().filter((x) => x.id !== p.id), p]);
  },
  /** 此刻本机记着的（不经渲染：同一轮里刚记下、刚删掉的也看得到） */
  list(): LockerPending[] {
    return readAll();
  },
  remove(id: string): void {
    const list = readAll();
    if (list.some((x) => x.id === id)) persist(list.filter((x) => x.id !== id));
  },
};

/** 这家店没核对的写卡、清卡（换店登录只列本店的） */
export function useLockerPending(storeId: number): LockerPending[] {
  return useAll().filter((p) => p.storeId === storeId);
}
