/**
 * 前端线第三波第 1 组 · 新沽清（docs/FRONTLINE_SOLDOUT.md）的纯逻辑：输入框里敲的字怎么认、表里的先后、份数的叫法、
 * 全店恢复那一句怎么写、这台机器记住的出品口。页面在 SoldoutDeskPage.tsx。
 */
import { slotKey, slotLabel, type DiningOutlet, type DiningOutletDef, type DishLimitChange, type MenuDish } from '@shared/dining';
import { toHalfWidth } from '@shared/halfwidth';
import { matchesQuery, normalizeQuery, pinyinInitials } from '@shared/pinyin-initials';

/** 份数最多 9999（同旧版沽清、服务端 setDishLimit） */
export const MAX_REMAINING = 9999;

export type Parsed =
  /** 空着 */
  | { kind: 'empty' }
  /** 只有数字：改选中那道的份数（不过滤） */
  | { kind: 'qty'; qty: number }
  /** 字母（汉字）找菜；后面跟着数字的是份数（nmc3、nmc 3、hl 2） */
  | { kind: 'find'; word: string; qty: number | null };

/** 输入框里的字：全角转半角；纯数字是份数；字母后面接数字的，数字当份数 */
export function parseInput(raw: string): Parsed {
  const t = toHalfWidth(raw).trim();
  if (!t) return { kind: 'empty' };
  if (/^\d+$/.test(t)) return { kind: 'qty', qty: Number(t) };
  const m = t.match(/^(.*?[^\d\s])\s*(\d{1,5})$/);
  if (m) return { kind: 'find', word: normalizeQuery(m[1]!), qty: Number(m[2]) };
  return { kind: 'find', word: normalizeQuery(t), qty: null };
}

/** 份数合不合规矩：0–9999 的整数；不合的返回一句话 */
export const qtyProblem = (n: number) => (!Number.isInteger(n) || n < 0 ? '份数要是 0 或正整数' : n > MAX_REMAINING ? `份数最多 ${MAX_REMAINING}` : null);

/** 找菜：名字或拼音首字母对得上；开头对上的排前面 */
export function findDishes(list: readonly MenuDish[], word: string): MenuDish[] {
  if (!word) return [...list];
  const head = (d: MenuDish) => pinyinInitials(d.name).startsWith(word) || normalizeQuery(d.name).startsWith(word);
  return list.filter((d) => matchesQuery(word, [d.name])).sort((a, b) => Number(!head(a)) - Number(!head(b)));
}

/** 表里的先后：按出品口（餐厅、水吧、果吧）、再按后台设的小类排，同一类里照接口给的顺序（菜品表排过的先后） */
export function orderDishes(list: readonly MenuDish[], outlets: readonly DiningOutletDef[]): MenuDish[] {
  const oi = (d: MenuDish) => {
    const i = outlets.findIndex((o) => o.key === d.outlet);
    return i < 0 ? outlets.length : i;
  };
  const gi = (d: MenuDish) => {
    const groups = outlets.find((o) => o.key === d.outlet)?.groups ?? [];
    const i = groups.indexOf(d.group);
    return i < 0 ? groups.length : i;
  };
  return list
    .map((d, i) => ({ d, i }))
    .sort((a, b) => oi(a.d) - oi(b.d) || gi(a.d) - gi(b.d) || a.i - b.i)
    .map((x) => x.d);
}

/** 今天的份数怎么叫（需求方 2026-12-01 第 3 条：0 份叫「已沽清」，跟柚子别的页一样） */
export const remainingText = (r: number | null) => (r === null ? '不限量' : r === 0 ? '已沽清' : `剩 ${r} 份`);

/** 改完以后点单页会怎样（写进「刚刚」） */
export const effectText = (r: number | null) => (r === null ? '点单页照常能点' : r === 0 ? '点单页马上停售' : `点单页还能点 ${r} 份，点完自动停售`);

/** 出品口 · 小类（果吧不分小类）：就是 @shared/dining 的 slotLabel */
export const slotText = (d: MenuDish) => slotLabel(d);

/**
 * 「选中这道」的最后一次（8.3.46 沽1，看板带 limitChange）：「10:12 店员 某某 改成剩 2 份」「11:05 店长 某某 全部恢复（改回不限量）」；
 * 今天没改过的写「今天没改过」；升级前的服务端不带（undefined），写 null 让页面照旧提示
 */
export function lastChangeText(c: DishLimitChange | null | undefined, timeOf: (iso: string) => string): string | null {
  if (c === undefined) return null;
  if (c === null) return '今天没改过';
  const who = c.staffName ?? '（账号已删）';
  const what = c.restoreAll ? '全部恢复（改回不限量）' : c.remaining === null ? '改回不限量' : c.remaining === 0 ? '改成已沽清' : `改成剩 ${c.remaining} 份`;
  return `${timeOf(c.at)} ${who} ${what}`;
}

export type SlotGroup = { key: string; label: string; list: MenuDish[] };
/**
 * 按「出品口 · 小类」分成几张卡片（店主 2026-12-02：列表版式改回旧版的分组卡片）。照传进来的先后：
 * 先出现的那一类先出卡片，卡片里照原顺序。传 orderDishes 排过的就是出品口 → 小类的先后；传 findDishes 的结果，
 * 开头对上的那道所在的卡片在最前。后台没登记的小类不像旧版那样丢掉，单独一张卡片（orderDishes 已排在最后）。
 */
export function groupBySlot(list: readonly MenuDish[]): SlotGroup[] {
  const m = new Map<string, SlotGroup>();
  for (const d of list) {
    const k = slotKey(d);
    const g = m.get(k);
    if (g) g.list.push(d);
    else m.set(k, { key: k, label: slotLabel(d), list: [d] });
  }
  return [...m.values()];
}

/** F9 全店恢复要恢复的：各出品口几道、沽清几道、限量几道 */
export function restoreSummary(list: readonly MenuDish[], outlets: readonly DiningOutletDef[]) {
  const hit = list.filter((d) => d.remaining !== null);
  const soldOut = hit.filter((d) => d.remaining === 0).length;
  const byOutlet = outlets.map((o) => ({ label: o.label, n: hit.filter((d) => d.outlet === o.key).length })).filter((x) => x.n > 0);
  return {
    total: hit.length,
    soldOut,
    limited: hit.length - soldOut,
    text: `${byOutlet.map((x) => `${x.label} ${x.n} 道`).join('、')}；已沽清 ${soldOut} 道、限量 ${hit.length - soldOut} 道`,
  };
}

// ── 这台机器记住的出品口（需求方 2026-12-01 第 1 条）：读写都包 try/catch，存不了就每次从「全部」开始 ──
const OUTLET_KEY = 'yuzu.frontline.soldout.outlet';
export function loadOutlet(): DiningOutlet | null {
  try {
    const v = localStorage.getItem(OUTLET_KEY);
    return v === 'restaurant' || v === 'water' || v === 'fruit' ? v : null;
  } catch {
    return null;
  }
}
export function saveOutlet(v: DiningOutlet | null) {
  try {
    if (v) localStorage.setItem(OUTLET_KEY, v);
    else localStorage.removeItem(OUTLET_KEY);
  } catch {
    /* 存不了：这台机器下次还是从「全部」开始 */
  }
}
