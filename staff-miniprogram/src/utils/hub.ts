// 工作台的两个部门模块（员工小程序 1.10.0，店主 2026-12-04；docs/STAFF_MP.md 第 11 节 1.10.0 的进度）：
//   · 员工食堂：扫码核餐、改菜单、最近一星期每一餐的用餐人数；
//   · 安保巡场：扫码巡场、巡场记录。
// 只有出品部 / 保安部与高级权限部门（总裁、技术支持部、总经办）打得开：门店系统在「我是谁」里给 canteenHub / patrolHub，
// 打不开的给 *Locked（格子照样有，点开写清楚）。模块里每一样还要各自的权限，照「我是谁」的入口显示；接口照旧当场核对。

import type { Meal } from '../../../src/shared/canteen';
import type { StaffMpCanteenCounts, StaffMpEntryKey } from '../../../src/shared/staffmp';
import { call } from './api';

export type HubKind = 'canteen' | 'patrol';

export const loadCanteenCounts = () => call<StaffMpCanteenCounts>('GET', '/canteen/counts');

/** 与饭堂的 MEAL_LABELS 一样（tests/hub.test.ts 核对） */
export const MEAL_NAMES: Record<Meal, string> = { breakfast: '早餐', lunch: '午餐', dinner: '晚餐', supper: '夜宵' };

const OPEN: Record<HubKind, StaffMpEntryKey> = { canteen: 'canteenHub', patrol: 'patrolHub' };

export const HUB_TITLES: Record<HubKind, string> = { canteen: '员工食堂', patrol: '安保巡场' };

/** 打不开时写的话（与门店系统回的一样意思，再加上找谁） */
export const HUB_LOCKED: Record<HubKind, string> = {
  canteen: '员工食堂只有出品部能用（总裁、技术支持部、总经办也能打开）。要用请找人事把岗位调到出品部。',
  patrol: '安保巡场只有保安部能用（总裁、技术支持部、总经办也能打开）。要用请找人事把岗位调到保安部。',
};

export interface HubRow {
  key: StaffMpEntryKey;
  label: string;
  sub: string;
  icon: string;
  page: string;
}

const ROWS: Record<HubKind, HubRow[]> = {
  canteen: [
    { key: 'canteenScan', label: '扫码核餐', sub: '扫同事的饭卡码登记吃饭，也能按名字登记、撤销', icon: 'scan', page: '/pages/canteen-scan/index' },
    { key: 'canteenMenuEdit', label: '改菜单', sub: '每一餐的菜、备注，改好发布', icon: 'menuEdit', page: '/pages/menu-edit/index' },
  ],
  patrol: [
    { key: 'patrol', label: '扫码巡场', sub: '扫场所码记一次巡场，没信号先存着', icon: 'patrol', page: '/pages/patrol/index' },
    { key: 'patrolLog', label: '巡场记录', sub: '哪一天、哪一轮、漏了哪几处', icon: 'patrolLog', page: '/pages/patrol-log/index' },
  ],
};

export interface HubView {
  open: boolean;
  /** 模块里这个人能用的几样 */
  rows: HubRow[];
  /** 打得开但还没对上饭卡（扫码核餐、改菜单、巡场都按饭卡记谁做的）：提示先开通 */
  noCard: boolean;
}

/** 模块页的样子（纯函数）：打不打得开、里面能用哪几样、要不要先开通饭卡 */
export function hubView(kind: HubKind, entries: readonly StaffMpEntryKey[]): HubView {
  const has = (k: StaffMpEntryKey) => entries.indexOf(k) >= 0;
  if (!has(OPEN[kind])) return { open: false, rows: [], noCard: false };
  // 有饭卡的才有「跟柚子说」（门店系统按对上的饭卡给）
  return { open: true, rows: ROWS[kind].filter((r) => has(r.key)), noCard: !has('canteenFeedback') };
}

export interface CountRow {
  date: string;
  label: string;
  today: boolean;
  cells: number[];
  total: number;
}

export interface CountTable {
  head: string[];
  rows: CountRow[];
  /** 7 天每一餐的合计与总数 */
  sum: number[];
  sumTotal: number;
}

const WEEK = '日一二三四五六';

function dayText(date: string, today: string, yesterday: string): string {
  const [, m, d] = date.split('-').map(Number);
  const wd = new Date(`${date}T00:00:00Z`).getUTCDay();
  const head = date === today ? '今天' : date === yesterday ? '昨天' : `周${WEEK[wd]}`;
  return `${head} ${m}/${d}`;
}

/** 一星期用餐人数的表：一行一天（新的在上），一列一餐，最后一列合计；底下一行 7 天合计 */
export function countTable(c: StaffMpCanteenCounts): CountTable {
  const y = new Date(`${c.today}T00:00:00Z`);
  y.setUTCDate(y.getUTCDate() - 1);
  const yesterday = y.toISOString().slice(0, 10);
  const rows = c.days.map((d) => {
    const cells = c.meals.map((m) => d.counts[m] ?? 0);
    return { date: d.date, label: dayText(d.date, c.today, yesterday), today: d.date === c.today, cells, total: cells.reduce((a, b) => a + b, 0) };
  });
  const sum = c.meals.map((_, i) => rows.reduce((a, r) => a + (r.cells[i] ?? 0), 0));
  return { head: c.meals.map((m) => MEAL_NAMES[m]), rows, sum, sumTotal: sum.reduce((a, b) => a + b, 0) };
}
