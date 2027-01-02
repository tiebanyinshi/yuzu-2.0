/**
 * 钟房看板、技师牌选中的是哪一位（内测复盘，2027-01-01）：清单自己变了（刚按 F2 下了牌、别的机器给他停了牌、派了钟换了先后），
 * 选中的还是原来那一位，不滑到排第一的技师身上——原来再按一下 F2 就把别人下了牌、轮钟排位没了。
 * 换了页签、筛选、敲了字才在新清单里从第一位来；人点名选的（提醒条、「刚刚」、刚给他下了牌的）不在清单里也认他。
 */
import { useEffect, useRef, useState } from 'react';
import type { BoardTechnician } from '@shared/clockroom';

/** 在看哪一份清单：页签和筛选小块，另加敲的字 */
export interface PickView {
  filter: string;
  text: string;
}
/** 点名选的那一位（每选一次是新的一份，再选同一位也算又选了一次） */
export type Asked = { id: number } | null;
/** 上一次画出来时：看的哪一份、点名选的是谁、实际选中的是谁 */
export type Picked = PickView & { asked: Asked; id: number | null };

export function techAt<T extends { id: number }>(list: readonly T[], all: readonly T[], at: PickView, asked: Asked, was: Picked | null): T | null {
  const of = (from: readonly T[], id: number | null | undefined) => from.find((t) => t.id === id);
  const again = !!was && was.asked === asked && was.filter === at.filter;
  if (again && was.text === at.text) return of(all, was.id) ?? list[0] ?? null;
  // 刚点名选的、敲的字清掉了回到他：不在清单里（没当班的看板上不列）也认
  const byName = was?.asked !== asked || (again && !at.text);
  return of(list, asked?.id) ?? (byName ? of(all, asked?.id) : undefined) ?? list[0] ?? null;
}

export function useTechPick(list: readonly BoardTechnician[], all: readonly BoardTechnician[], { filter, text }: PickView) {
  const [asked, setAsked] = useState<Asked>(null);
  const was = useRef<Picked | null>(null);
  const sel = techAt(list, all, { filter, text }, asked, was.current);
  const id = sel?.id ?? null;
  useEffect(() => {
    was.current = { filter, text, asked, id };
  }, [filter, text, asked, id]);
  return {
    sel,
    setSelId: (to: number) => setAsked({ id: to }),
    /** ↑ ↓：到清单里上一位、下一位；选中的不在清单里了从第一位来 */
    step: (by: 1 | -1) => {
      const next = list[Math.max(0, Math.min(list.length - 1, list.findIndex((t) => t.id === id) + by))];
      if (next) setAsked({ id: next.id });
    },
    /** 做完一件事回来选中做的那一位：发起以后人已经走到别处的（↓ 到下一位、敲了别的工号）不拉回来 */
    follow: (to: number) => {
      if (was.current?.id === id) setAsked({ id: to });
    },
  };
}
