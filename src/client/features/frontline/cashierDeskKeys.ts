/**
 * 收银台快捷键表（CX59 G5）：按「?」或敲「/快捷键表」打开，能打出来贴在收银机旁。
 * F 键从 CMDS 里读（F 键跟着命令走，改了 CMDS 这里跟着变）；其余几个键写在下面，改了页面的按键要一起改这里。
 */
import { CMDS } from './cashierDeskModel';

export type KeyRow = { keys: string; does: string };

export const CASHIER_KEY_GROUPS: { title: string; rows: KeyRow[] }[] = [
  {
    title: 'F 键',
    rows: CMDS.filter((c) => /^F\d+$/.test(c.key)).map((c) => ({ keys: c.key, does: c.name })),
  },
  {
    title: '找牌、选牌',
    rows: [
      { keys: '数字', does: '敲牌号，回车打开（滴卡也行）' },
      { keys: 'Tab / ⇧Tab', does: '同行里换一张手牌' },
      { keys: '空格', does: '这张勾上一起结 / 这次不管' },
      { keys: 'Ctrl+A', does: '全组离场 ↔ 全部不管' },
      { keys: '/', does: '敲命令（中文名或拼音首字母，旧叫法也认）' },
      { keys: '字母', does: '敲项目名加到这张手牌' },
    ],
  },
  {
    title: '明细',
    rows: [
      { keys: '↑ ↓', does: '选明细行' },
      { keys: '→', does: '单项操作（打折、赠送、改价、转项）' },
      { keys: 'Del', does: '退项' },
    ],
  },
  {
    title: '收款',
    rows: [
      { keys: 'Enter', does: '买单 → 收这一笔 → 看汇总 → 结清' },
      { keys: '↑ ↓', does: '换收款方式' },
      { keys: '⇧空格', does: '买单不离场（这次收齐，人留下）' },
      { keys: 'F8', does: '预付当前消费' },
      { keys: 'Esc', does: '一层层退；结清汇总里按是回去改收款' },
    ],
  },
  {
    title: '其他',
    rows: [
      { keys: '?', does: '打开这张快捷键表' },
      { keys: 'Esc Esc', does: '放下这一组（这次不买单，账照旧挂在手牌上）' },
    ],
  },
];
