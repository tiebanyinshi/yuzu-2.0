// 敏感操作日报（员工小程序 1.11.0，店主 2026-12-04；docs/STAFF_MP.md 第 11.2 节）：把主线回的汇总（GET /api/oa/daily-sensitive，
// 与日结「敏感操作汇总」、每天的日报通知同一份）排成页面要显示的字符串。只显示，不算钱（金额是分，主线算好的）。
// 谁能看由主线当场核对（总裁、总经办、技术支持部与店主账号），没权限的回 403，页面照原文显示。

import type { DailySensitiveDay } from '../../../src/shared/daily-sensitive';
import { dayLabel, storeClock } from './format';
import { yuan } from './money';

/**
 * 主线回的一份日报（src/shared/sensitive-ops.ts 的 SensitiveOpsReport）。那个文件引了收银的类型，小程序编不了，
 * 这里照抄字段；tests/staffmp-daily-sensitive.test.ts 用真接口的回包核对字段对得上
 */
export interface SensitiveOpsReport {
  date: string;
  count: number;
  groups: { kind: string; label: string; count: number; amount: number; items: { at: string | null; docNo: string | null; amount: number | null; description: string }[] }[];
}

export interface ItemRow {
  key: string;
  time: string;
  docNo: string;
  amount: string;
  negative: boolean;
  description: string;
}

export interface GroupRow {
  kind: string;
  label: string;
  countText: string;
  /** 这一类都没记金额（解开锁单、撤销误开的牌）时为空 */
  amountText: string;
  items: ItemRow[];
}

export interface ReportView {
  title: string;
  countText: string;
  amountText: string;
  empty: boolean;
  groups: GroupRow[];
}

export interface DayChip {
  date: string;
  label: string;
  countText: string;
  on: boolean;
  quiet: boolean;
}

const hm = (iso: string | null): string => {
  if (!iso) return '';
  const at = new Date(iso);
  if (isNaN(at.getTime())) return '';
  const c = storeClock(at);
  return `${String(c.hour).padStart(2, '0')}:${String(c.minute).padStart(2, '0')}`;
};

/** 金额的写法：¥1,280.00；负数（撤销、恢复原价那一行）写 -¥12.00 */
export const moneyText = (cents: number): string => (cents < 0 ? `-¥${yuan(-cents)}` : `¥${yuan(cents)}`);

/** 页面要显示的一份日报（纯函数，单元测试核对） */
export function reportView(r: SensitiveOpsReport): ReportView {
  const groups = r.groups.map((g) => {
    const hasAmount = g.items.some((i) => i.amount !== null);
    return {
      kind: g.kind,
      label: g.label,
      countText: `${g.count} 笔`,
      amountText: hasAmount ? moneyText(g.amount) : '',
      items: g.items.map((i, n) => ({
        key: `${g.kind}-${n}`,
        time: hm(i.at),
        docNo: i.docNo ?? '',
        amount: i.amount === null ? '' : moneyText(i.amount),
        negative: i.amount !== null && i.amount < 0,
        description: i.description,
      })),
    };
  });
  const withAmount = r.groups.filter((g) => g.items.some((i) => i.amount !== null));
  return {
    title: dayLabel(r.date),
    countText: `${r.count}`,
    amountText: withAmount.length ? moneyText(withAmount.reduce((n, g) => n + g.amount, 0)) : '—',
    empty: r.count === 0,
    groups,
  };
}

/** 上面一排日期（最近几天每天几笔），选中的那天高亮；没有的那天写「没有」 */
export function dayChips(days: readonly DailySensitiveDay[], picked: string): DayChip[] {
  return days.map((d) => {
    const [, m, day] = d.date.split('-').map(Number);
    return { date: d.date, label: `${m}/${day}`, countText: d.count ? `${d.count} 笔` : '没有', on: d.date === picked, quiet: d.count === 0 };
  });
}

/** 通知点开（/settlement/2026-12-03，日报通知的地址）带的营业日；不像日期的返回 '' */
export function dateOfParam(v: string | undefined): string {
  return v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '';
}
