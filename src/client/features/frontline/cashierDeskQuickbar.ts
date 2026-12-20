/**
 * 收银台快捷栏自定义（F10 布局，照 demo）：哪些命令放在外面、先后顺序，存在这台电脑上；以及「/」敲命令的匹配
 * （从 CashierDeskPage 拆出来，那一页到了 1500 行的上限）
 */
import { useMemo, useState } from 'react';
import { CMDS, cmdHit, cmdsFor, type Cmd } from './cashierDeskModel';
import { normalizeQuery } from '@shared/pinyin-initials';
import { useSession } from '../../lib/session';

/** 这个账号能用的命令：没有权限的（如断网补录）不列出来 */
function useCmds(): readonly Cmd[] {
  const perms = useSession().permissions;
  return useMemo(() => cmdsFor((p) => perms.includes(p)), [perms]);
}

/** 「/」后面可以敲中文名、拼音首字母或 F 键名，改了叫法的旧名字也认（CX59 G4）；首字母撞了（补单 / 并单）用 ↑ ↓ 换 */
export function useCmdSearch(cmd: string) {
  const cmds = useCmds();
  const cmdMatches = useMemo(() => (cmd ? cmds.filter((c) => cmdHit(c, cmd.slice(1).trim(), normalizeQuery(cmd.slice(1)))) : []), [cmd, cmds]);
  const [cmdCur, setCmdCur] = useState(0);
  const cmdPick = cmdMatches[Math.min(cmdCur, Math.max(0, cmdMatches.length - 1))];
  return { cmdMatches, cmdCur, setCmdCur, cmdPick };
}

/** 这台电脑存的快捷栏：原来放在外面的「买角」（buy）换成「下单」（店主 2026-12-20），留在原来的位置；已经没有的命令、重复的去掉。存的不是一串命令名时返回 null（用默认的） */
export function savedPins(saved: unknown): string[] | null {
  if (!Array.isArray(saved) || !saved.every((x) => typeof x === 'string')) return null;
  return saved.map((id) => (id === 'buy' ? 'order' : id)).filter((id, i, all) => CMDS.some((c) => c.id === id) && all.indexOf(id) === i);
}

export function useQuickbar() {
  const cmds = useCmds();
  const [barEdit, setBarEdit] = useState(false);
  const [pinned, setPinned] = useState<string[]>(() => {
    try {
      const saved = savedPins(JSON.parse(localStorage.getItem('yuzu.cashier.quickbar') ?? 'null'));
      if (saved) return saved;
    } catch {
      /* 存的东西坏了就用默认的 */
    }
    return CMDS.filter((c) => /^F\d+$/.test(c.key)).map((c) => c.id); // 默认放带 F 键的；F2 促销藏起来以后空着（CX59 G1）
  });
  const savePinned = (next: string[]) => {
    setPinned(next);
    try {
      localStorage.setItem('yuzu.cashier.quickbar', JSON.stringify(next));
    } catch {
      /* 存不了就只在这一次有效 */
    }
  };
  const barCmds = pinned.map((id) => cmds.find((c) => c.id === id)).filter((c): c is Cmd => !!c);
  const moreCmds = cmds.filter((c) => !pinned.includes(c.id));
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
