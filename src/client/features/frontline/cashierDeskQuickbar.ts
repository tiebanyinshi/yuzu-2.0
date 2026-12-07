/** 收银台快捷栏自定义（F10 布局，照 demo）：哪些命令放在外面、先后顺序，存在这台电脑上（从 CashierDeskPage 拆出来，那一页到了 1500 行的上限） */
import { useState } from 'react';
import { CMDS } from './cashierDeskModel';

export function useQuickbar() {
  const [barEdit, setBarEdit] = useState(false);
  const [pinned, setPinned] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('yuzu.cashier.quickbar') ?? 'null') as unknown;
      if (Array.isArray(saved) && saved.every((x) => typeof x === 'string')) return (saved as string[]).filter((id) => CMDS.some((c) => c.id === id));
    } catch {
      /* 存的东西坏了就用默认的 */
    }
    return CMDS.slice(0, 12).map((c) => c.id);
  });
  const savePinned = (next: string[]) => {
    setPinned(next);
    try {
      localStorage.setItem('yuzu.cashier.quickbar', JSON.stringify(next));
    } catch {
      /* 存不了就只在这一次有效 */
    }
  };
  const barCmds = pinned.map((id) => CMDS.find((c) => c.id === id)).filter((c): c is (typeof CMDS)[number] => !!c);
  const moreCmds = CMDS.filter((c) => !pinned.includes(c.id));
  const movePinned = (id: string, delta: number) => {
    const i = pinned.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= pinned.length) return;
    const next = [...pinned];
    [next[i], next[j]] = [next[j]!, next[i]!];
    savePinned(next);
  };
  return { barEdit, setBarEdit, pinned, savePinned, barCmds, moreCmds, movePinned };
}
