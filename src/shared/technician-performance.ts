// 技师提成绩效（店主 2026-12-13 第一份技师需求第 3 条，docs/TECH_1213.md 第 4 节；店主 2026-12-16 确认方案 A 双口径）：技师管理「提成绩效」页签。
// 正式发薪与财务对账仍严格按结账口径（结账那一刻账单上的技师明细，时段内反结账的冲回，每条明细按结账时刻的规则版本）；
// 同时单列「已下钟待结账（预计）」口径（客人仍在店未结账、钟单已下钟的有效明细，按当前生效提成规则与实际分钟实时估算），
// 结账后自动转入已结账，不重复计入。按当前版本的板块分列（SPA、康养……；没归板块、按原规则算的进「其他」），按岗位（名册里的技师类型）分段。

import { businessDateOf } from './business-date';
import type { PriceTier } from './catalog';
import { shiftDate } from './labels';

/** 提成没归到板块的那一列（按原规则算的、按分钟的规则里没归板块的项目） */
export const PERFORMANCE_OTHER_BOARD = '其他';
/** 没设类型的技师那一段 */
export const PERFORMANCE_NO_KIND = '未设类型';

/** 视图口径：含已下钟待结账（实时，默认） / 仅已结账（财务对账） */
export const PERFORMANCE_SCOPES = [
  { key: 'live', label: '含已下钟待结账' },
  { key: 'settled', label: '仅已结账' },
] as const;
export type PerformanceScope = (typeof PERFORMANCE_SCOPES)[number]['key'];

/** 已下钟待结账的预计绩效（客人仍在店未结账，按当前生效提成规则与实际分钟实时估算） */
export interface TechPerformanceUnsettled {
  clocks: number;
  designated: number;
  rotation: number;
  call: number;
  extension: number;
  amount: number;
  commission: number;
  byBoard: Record<string, number>;
}

export const emptyUnsettled = (): TechPerformanceUnsettled => ({
  clocks: 0,
  designated: 0,
  rotation: 0,
  call: 0,
  extension: 0,
  amount: 0,
  commission: 0,
  byBoard: {},
});

/** 钟数、营业额与提成的一组数 */
interface PerformanceClocks {
  /** 上钟数（已结账正式钟数，含加钟；反结账的冲回） */
  clocks: number;
  designated: number;
  rotation: number;
  /** 扩钟（已结账，不含加钟） */
  call: number;
  extension: number;
  /** 营业额（已结账，分） */
  amount: number;
  /** 提成合计（已结账，分，各板块之和；扩钟待确认的按建议金额算进来） */
  commission: number;
  /** 其中扩钟待确认（已结账，分） */
  pending: number;
  /** 按板块分列的提成（已结账，分）：键是板块名称，没有的不写 */
  byBoard: Record<string, number>;
}

export interface TechPerformanceRow extends PerformanceClocks {
  technicianId: number;
  techNo: string;
  /** 绑定的 OA 员工账号编号（未绑定为空，供发薪对账与 .xlsx 导出） */
  staffId: number | null;
  /** 绑定的 OA 员工工号 emp_no（未绑定或未填工号为空，供发薪对账与 .xlsx 导出） */
  empNo: string | null;
  name: string;
  nickname: string;
  /** 岗位：名册里的技师类型（足浴、按摩、SPA……）；没设为空字符串 */
  kind: string;
  grade: PriceTier;
  groupName: string | null;
  /** 离职的只在有业绩（已结账或已下钟待结账）时列出 */
  active: boolean;
  /** 已下钟待结账（预计口径，不混入已结账正式字段） */
  unsettled: TechPerformanceUnsettled;
}

export interface TechPerformance {
  from: string;
  to: string;
  /** 板块列：当前规则版本的板块顺序，再加时段里出现过的旧板块，有归不进板块的再加「其他」 */
  boards: string[];
  /** 岗位的先后：名册的类型清单，再加在用的；有没设类型的放最后 */
  kinds: string[];
  rows: TechPerformanceRow[];
}

export type PerformanceTotals = Pick<TechPerformanceRow, 'clocks' | 'designated' | 'rotation' | 'call' | 'extension' | 'amount' | 'commission' | 'pending' | 'byBoard' | 'unsettled'>;

/** 展示用的一组汇总值：includeUnsettled=true 时合并已结账 + 已下钟待结账；false 时只取已结账正式口径 */
export interface PerformanceDisplayTotals extends PerformanceClocks {
  unsettledClocks: number;
  unsettledCommission: number;
}

/** 按口径合成展示用的指标（不修改入参对象） */
export function displayPerformance(t: PerformanceTotals, includeUnsettled: boolean): PerformanceDisplayTotals {
  const u = t.unsettled ?? emptyUnsettled();
  if (!includeUnsettled) {
    return {
      clocks: t.clocks,
      designated: t.designated,
      rotation: t.rotation,
      call: t.call,
      extension: t.extension,
      amount: t.amount,
      commission: t.commission,
      pending: t.pending,
      byBoard: { ...t.byBoard },
      unsettledClocks: u.clocks,
      unsettledCommission: u.commission,
    };
  }
  const byBoard: Record<string, number> = { ...t.byBoard };
  for (const [b, v] of Object.entries(u.byBoard)) byBoard[b] = (byBoard[b] ?? 0) + v;
  return {
    clocks: t.clocks + u.clocks,
    designated: t.designated + u.designated,
    rotation: t.rotation + u.rotation,
    call: t.call + u.call,
    extension: t.extension + u.extension,
    amount: t.amount + u.amount,
    commission: t.commission + u.commission,
    pending: t.pending,
    byBoard,
    unsettledClocks: u.clocks,
    unsettledCommission: u.commission,
  };
}

/** 几行加起来（每段小计、合计、导出的合计行共用） */
export function sumPerformance(rows: readonly TechPerformanceRow[]): PerformanceTotals {
  const t: PerformanceTotals = { clocks: 0, designated: 0, rotation: 0, call: 0, extension: 0, amount: 0, commission: 0, pending: 0, byBoard: {}, unsettled: emptyUnsettled() };
  for (const r of rows) {
    t.clocks += r.clocks;
    t.designated += r.designated;
    t.rotation += r.rotation;
    t.call += r.call;
    t.extension += r.extension;
    t.amount += r.amount;
    t.commission += r.commission;
    t.pending += r.pending;
    for (const [b, v] of Object.entries(r.byBoard)) t.byBoard[b] = (t.byBoard[b] ?? 0) + v;
    const u = r.unsettled;
    if (u) {
      t.unsettled.clocks += u.clocks;
      t.unsettled.designated += u.designated;
      t.unsettled.rotation += u.rotation;
      t.unsettled.call += u.call;
      t.unsettled.extension += u.extension;
      t.unsettled.amount += u.amount;
      t.unsettled.commission += u.commission;
      for (const [b, v] of Object.entries(u.byBoard)) t.unsettled.byBoard[b] = (t.unsettled.byBoard[b] ?? 0) + v;
    }
  }
  return t;
}

/** 按岗位分段：段的先后照 kinds，没设类型的叫「未设类型」放最后；空的段不要 */
export function groupByKind(rows: readonly TechPerformanceRow[], kinds: readonly string[]): { kind: string; rows: TechPerformanceRow[] }[] {
  const order = [...kinds.filter(Boolean), ...new Set(rows.map((r) => r.kind).filter((k) => k && !kinds.includes(k)))];
  const out = order.map((kind) => ({ kind, rows: rows.filter((r) => r.kind === kind) }));
  out.push({ kind: PERFORMANCE_NO_KIND, rows: rows.filter((r) => !r.kind) });
  return out.filter((g) => g.rows.length > 0);
}

/** 时段的快捷选项（今天、昨天、本周、本月、上月；另有自定义起止） */
export const PERFORMANCE_PRESETS = [
  { key: 'today', label: '今天' },
  { key: 'yesterday', label: '昨天' },
  { key: 'week', label: '本周' },
  { key: 'month', label: '本月' },
  { key: 'lastMonth', label: '上月' },
] as const;
export type PerformancePreset = (typeof PERFORMANCE_PRESETS)[number]['key'];

/**
 * 判断一条「已下钟待结账」明细是否应计入 [from, to] 的待结账预计口径：
 *   1. 若该明细在本查询区间内已有正的已结账净值（例如历史日结账、之后跨日反结账重开，而当前仅查历史结账日），跳过防双计；
 *   2. 按下钟时刻（endedAt）换算门店营业日（按门店时区与营业日切换点），落在 [from, to] 内才计入。
 */
export function includeUnsettledLine(endedAt: Date | string, settledNetSign: number, range: { from: string; to: string }, clock: { tz: string; startHour: number }): boolean {
  if (settledNetSign > 0) return false;
  const endedDay = businessDateOf(new Date(endedAt), clock.tz, clock.startHour);
  return endedDay >= range.from && endedDay <= range.to;
}

/** 快捷选项的起止（today 是今天的营业日 YYYY-MM-DD）：本周从周一算，本月、上月按自然月，都到今天为止 */
export function presetRange(preset: PerformancePreset, today: string): { from: string; to: string } {
  if (preset === 'today') return { from: today, to: today };
  if (preset === 'yesterday') return { from: shiftDate(today, -1), to: shiftDate(today, -1) };
  if (preset === 'week') return { from: shiftDate(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7)), to: today };
  const first = `${today.slice(0, 8)}01`;
  if (preset === 'month') return { from: first, to: today };
  const lastEnd = shiftDate(first, -1);
  return { from: `${lastEnd.slice(0, 8)}01`, to: lastEnd };
}
