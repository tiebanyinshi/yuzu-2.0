/**
 * 收银台快捷栏自定义（F10 布局，照 demo）：哪些命令放在外面、先后顺序，存在这台电脑上；以及「/」敲命令的匹配
 * （从 CashierDeskPage 拆出来，那一页到了 1500 行的上限）
 */
import { useMemo, useState } from 'react';
import { readPrefJson, savePref } from './devicePref';
import { CMDS, cmdHit, cmdsFor, type Cmd } from './cashierDeskModel';
import type { Permission } from '@shared/permissions';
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

/**
 * 改了 id 的命令（店主 2026-12-20）：买角（buy）换成「下单」；XD8 并掉的几条换成并进去的那条——
 * 仅打单、锁单 → 打单，撤下备注 → 备注，外出记录 → 外出清单。全组离场、全部不管没有替代的命令，去掉
 */
const RENAMED_PINS: Readonly<Record<string, string>> = { buy: 'order', printonly: 'print', lock: 'print', unnote: 'note', awayRecords: 'awayList' };

/** 这台电脑存的快捷栏：改了 id 的换成新的那条，留在原来的位置；已经没有的命令、重复的去掉。存的不是一串命令名时返回 null（用默认的） */
export function savedPins(saved: unknown): string[] | null {
  if (!Array.isArray(saved) || !saved.every((x) => typeof x === 'string')) return null;
  return saved.map((id) => RENAMED_PINS[id] ?? id).filter((id, i, all) => CMDS.some((c) => c.id === id) && all.indexOf(id) === i);
}

const BAR_PREF = 'yuzu.cashier.quickbar';
export function useQuickbar() {
  const cmds = useCmds();
  const [barEdit, setBarEdit] = useState(false);
  const [pinned, setPinned] = useState<string[]>(
    // 没存过、存的坏了就用默认的：放带 F 键的；F2 促销藏起来以后空着（CX59 G1）
    () => savedPins(readPrefJson(BAR_PREF)) ?? CMDS.filter((c) => /^F\d+$/.test(c.key)).map((c) => c.id),
  );
  const savePinned = (next: string[]) => {
    setPinned(next);
    savePref(BAR_PREF, JSON.stringify(next));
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

/**
 * 服务端要「结账」权限的命令。男宾、女宾、娱乐、餐饮、保健部没有这一项，却能从发卡台客人卡进收银台看账单：
 * 一按就说清楚——原来「减免」一路问到值班经理输完账号密码，才报「当前岗位没有这项操作的权限」（试营业前排查 2026-12-31）。
 * F12 结账不在这里：它自己的那句「这个账号没有结账权限」照旧，只有「留下 · 先付到现在」时走的是收预付
 */
const CHECKOUT_CMDS: ReadonlySet<string> = new Set(['discount', 'reduce', 'comp', 'price', 'proxy', 'coupon', 'single', 'leave']);
export function checkoutCmdStop(id: string, can: (p: Permission) => boolean): { title: string; body: string } | null {
  if (!CHECKOUT_CMDS.has(id) || can('frontdesk.checkout')) return null;
  return { title: `这个账号不能办「${CMDS.find((c) => c.id === id)?.name ?? id}」`, body: '要有结账权限的同事办：请客人带手牌到收银台' };
}
