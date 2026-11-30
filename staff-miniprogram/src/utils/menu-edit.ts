// 改菜单（员工小程序 1.8.0，WCP 应用工作台第 3 批；店主「只有出品部的人可以改菜单」，8.2.44 起认岗位的 canteen.menu）：
// 照柚子饭堂网页的改菜单——一天一餐一份：菜（名字、表情、标签）、备注、发没发布。保存带操作编号与打开时的版本号（门店系统 saveMenu）：
// 别人刚改过的回「菜单刚被某某改过」，看过最新的再改；没收到结果的存在手机上原样重提（同一个编号、同一个版本，门店认出来回原来那一份）。
// 这里是不依赖界面的部分（几样与门店系统一样的，tests/menu-edit.test.ts 对着核对）。

import type { CanteenMenu, Dish, DishTag, Meal } from '../../../src/shared/canteen';
import { shiftDate } from './canteen';

export const EDIT_MEALS: Meal[] = ['breakfast', 'lunch', 'dinner', 'supper'];
export const DISH_TAGS: DishTag[] = ['spicy', 'veg', 'new', 'star'];
export const DISH_TAG_LABELS: Record<DishTag, string> = { spicy: '辣', veg: '素', new: '新', star: '招牌' };
/** 一餐最多几道菜、菜名最多几个字、备注最多几个字（与门店系统 MENU_LIMITS 一样） */
export const MENU_LIMITS = { dishes: 30, name: 20, note: 100 } as const;
/** 能改往前几天、往后几天的（与门店系统一样） */
export const EDIT_BACK_DAYS = 7;
export const EDIT_AHEAD_DAYS = 30;
/** 菜的编号（与门店系统 DISH_ID 一样） */
export const DISH_ID = /^[a-z0-9]{1,12}$/;

/** 能改的日子：今天往前 7 天到往后 30 天 */
export function editableDates(today: string): string[] {
  const out: string[] = [];
  for (let d = -EDIT_BACK_DAYS; d <= EDIT_AHEAD_DAYS; d += 1) out.push(shiftDate(today, d));
  return out;
}

/** 新菜的编号：8 位小写字母数字，同一份菜单里不重复 */
export function newDishId(taken: readonly string[], rand: () => number = Math.random): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (;;) {
    let id = '';
    for (let i = 0; i < 8; i += 1) id += chars[Math.floor(rand() * chars.length) % chars.length];
    if (taken.indexOf(id) < 0) return id;
  }
}

export interface MenuDraft {
  /** 打开时的版本号；还没有这份菜单为 0 */
  version: number;
  dishes: Dish[];
  note: string;
  published: boolean;
}

/** 从门店系统的那一份（没有为 null）开始改 */
export function draftOf(m: CanteenMenu | null): MenuDraft {
  if (!m) return { version: 0, dishes: [], note: '', published: false };
  return { version: m.version, dishes: m.dishes.map((d) => ({ ...d, tags: [...d.tags] })), note: m.note, published: m.published };
}

/** 存之前核对；有问题回一句话 */
export function draftError(d: MenuDraft, publish: boolean): string {
  if (d.dishes.length > MENU_LIMITS.dishes) return `一餐最多 ${MENU_LIMITS.dishes} 道菜`;
  for (const x of d.dishes) {
    const n = [...x.name.trim()].length;
    if (!n) return '有一道菜没写名字';
    if (n > MENU_LIMITS.name) return `菜名最多 ${MENU_LIMITS.name} 个字：${x.name.slice(0, 8)}…`;
  }
  if ([...d.note.trim()].length > MENU_LIMITS.note) return `备注最多 ${MENU_LIMITS.note} 个字`;
  if (publish && !d.dishes.length) return '还没有菜，加几道再发布吧';
  return '';
}

/** 交给门店系统的内容（菜名去掉前后空格；表情空着由门店系统按菜名带出） */
export function menuBody(d: MenuDraft, clientKey: string, published: boolean): Record<string, unknown> {
  return {
    clientKey,
    version: d.version,
    dishes: d.dishes.map((x) => ({ id: x.id, name: x.name.trim(), emoji: x.emoji.trim(), tags: x.tags })),
    note: d.note.trim(),
    published,
  };
}

/** 改过没有（与打开时的那一份比） */
export function draftChanged(a: MenuDraft, b: MenuDraft): boolean {
  return JSON.stringify([a.dishes, a.note.trim(), a.published]) !== JSON.stringify([b.dishes, b.note.trim(), b.published]);
}

/** 菜单的状态写什么 */
export function menuStatus(m: CanteenMenu | null): string {
  if (!m) return '还没有';
  return m.published ? '已发布' : '草稿';
}

/** 日子写成「今天 / 明天 / 昨天」加日期 */
export function relativeDay(date: string, today: string): string {
  const diff = Math.round((Date.parse(date) - Date.parse(today)) / 86400000);
  return diff === 0 ? '今天' : diff === 1 ? '明天' : diff === 2 ? '后天' : diff === -1 ? '昨天' : '';
}
