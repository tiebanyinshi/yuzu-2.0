/**
 * 桌台页、点菜单：加料跟着主菜走（试营业前排查，2026-12-31）。
 * 加料（干炒牛河加煎蛋的煎蛋）在厨房单独一张出品单，桌台页的明细里只当主菜那一行的附注；划菜、起菜、标记的接口一张一张认编号，不会自己带上加料。
 * 原来只发主菜的编号：主菜划完了，加料还挂着，格子一直写「待上 1」、点哪道都划不掉；等叫的主菜起了菜，加料还在等叫。
 * 纯逻辑，tests/table-addons-unit.test.ts 直接测。
 */
import type { PendingDish } from '@shared/dining';
import { isGiftLine, pendingState, type Line, type LineTone } from './tableDeskModel';
import type { MarkPatch } from './tableDeskBills';

/** 挂在这一行主菜上、还没上的加料（pending 是同一张单还没上的菜） */
export const addonsUnder = (mainLineId: number, pending: readonly PendingDish[]): PendingDish[] => pending.filter((p) => p.addonOf === mainLineId && p.status !== 'served');

const leftOf = (p: PendingDish) => Math.max(0, p.quantity - (p.servedQty ?? 0));
const namesOf = (list: readonly { name: string }[]) => list.map((p) => p.name).join('、');

/** 明细一行：主菜这一行、它的出品单（上齐了、退了的没有），和名下还没上的加料 */
export interface AddonRow {
  line: Line;
  p: PendingDish | undefined;
  water: boolean;
  /** 挂在这道菜上、没退的加料（明细里写名字、算钱用） */
  addons: readonly Line[];
  /** 其中还没上的（出品单） */
  waiting: readonly PendingDish[];
}
/** 真退了的（赠送的菜照出，不算退） */
const isGone = (l: Line) => l.status === 'voided' && (!isGiftLine(l) || l.kitchen?.status === 'cancelled');
/** 主菜自己那张出品单还要不要管：退了、上齐了的不用 */
const mainOpen = (x: Pick<AddonRow, 'line' | 'p'>) => (!isGone(x.line) && x.p && x.p.status !== 'served' ? x.p : null);
const stateOf = (p: PendingDish, water: boolean, now: number, warn: number) => pendingState(p, water, now, warn)?.text ?? '';

/** 这一行右边写的状态：主菜上齐（退）了、加料还没上的写加料的，对得上格子里的「待上」；别的照主菜 */
export function addonState(x: AddonRow, own: { text: string; tone: LineTone }, now: number, warn: number): { text: string; tone: LineTone } {
  const a = mainOpen(x) ? undefined : (x.waiting.find((p) => p.status === 'done') ?? x.waiting[0]);
  const s = a && pendingState(a, x.water, now, warn);
  return s ? { text: `加料${s.text}`, tone: s.tone } : own;
}

/** 这一行下面写的加料：主菜上齐（退）了以后，还没上的那几样写到哪一步了 */
export function addonNote(x: AddonRow, now: number, warn: number): string {
  if (!x.addons.length) return '';
  const each = (a: Line) => {
    const p = mainOpen(x) ? undefined : x.waiting.find((w) => w.billLineId === a.id);
    return p ? `${a.name}（${stateOf(p, x.water, now, warn)}）` : a.name;
  };
  return `加料 ${x.addons.map(each).join('、')}`;
}

/** F4 在这一行划什么：main 是主菜那张（还没上齐的），ready 是能一起划的加料，later 是还没出餐的加料；划不了的写原因 */
export type ServePlan = { main: PendingDish | null; ready: PendingDish[]; later: PendingDish[] } | { no: string; sub?: string };
export function servePlan(x: AddonRow, now: number, warn: number): ServePlan {
  const { line: l, waiting } = x;
  const ready = waiting.filter((a) => a.status === 'done' && leftOf(a) > 0);
  const later = waiting.filter((a) => !ready.includes(a));
  const main = mainOpen(x);
  if (main) {
    if (main.hold) return { no: `${l.name} 还在等叫，先按 F2 起菜` };
    // 需求方第 4 条 A：照柚子，厨房出餐以后才能划
    if (main.status !== 'done') return { no: `厨房还没出餐（${stateOf(main, x.water, now, warn)}），出餐后才能划` };
    return { main, ready, later };
  }
  if (ready.length) return { main: null, ready, later };
  // 主菜上齐（退）了，只剩没出餐的加料
  if (later.length)
    return later.every((a) => a.hold)
      ? { no: `${l.name} 的加料 ${namesOf(later)} 还在等叫，先按 F2 起菜` }
      : { no: `${l.name} 的加料 ${namesOf(later)} 厨房还没出餐`, sub: '出餐以后在这一行按 F4 划' };
  if (isGone(l)) return { no: `${l.name} 已经退了` };
  return { no: l.kitchen ? `${l.name} 已经上过了` : `${l.name} 不进厨房，不用划` };
}

/** 划一张出品单：quantity 这次上几份 */
export type ServeOne = (p: PendingDish, quantity: number) => Promise<unknown>;
/**
 * 先划主菜（没划成就整个算没成），主菜上齐了再一张张划加料：哪样没划成写出来，它还留在这一行，再按 F4 就是划它。
 * 只划加料、一样都没成的照没成报
 */
export async function serveRow(plan: Extract<ServePlan, { ready: PendingDish[] }>, quantity: number, send: ServeOne, why: (e: unknown) => string): Promise<{ done: PendingDish[]; failed: string[] }> {
  if (plan.main) await send(plan.main, quantity);
  const done: PendingDish[] = [];
  const failed: string[] = [];
  let last: unknown;
  for (const a of plan.main && quantity < leftOf(plan.main) ? [] : plan.ready) {
    try {
      await send(a, leftOf(a));
      done.push(a);
    } catch (e) {
      last = e;
      failed.push(`加料 ${a.name} 没划成：${why(e)}`);
    }
  }
  if (!plan.main && !done.length) throw last;
  return { done, failed };
}

/** 划完「刚刚」写什么 */
export function servedText(
  x: Pick<AddonRow, 'line'>,
  plan: Extract<ServePlan, { ready: PendingDish[] }>,
  quantity: number,
  r: { done: PendingDish[]; failed: string[] },
): { title: string; more: string[] } {
  const { main, later } = plan;
  if (!main) return { title: `已划菜：${r.done.map((a) => `${a.name} ×${a.quantity}`).join('、')}（${x.line.name} 的加料）`, more: r.failed };
  const left = leftOf(main);
  if (quantity < left) return { title: `已划菜：${x.line.name} 上了 ${quantity} 份，还差 ${left - quantity} 份`, more: [] };
  return {
    title: `已划菜：${x.line.name} ×${main.quantity} 上齐了${r.done.length ? `，连同加料 ${namesOf(r.done)}` : ''}`,
    more: [...(later.length ? [`加料 ${namesOf(later)} 还没出餐，出餐以后在这一行再按 F4`] : []), ...r.failed],
  };
}

/** F3 催这一行催哪一张：主菜还在等厨房的催主菜；主菜上齐了、出餐了的，催名下还在等厨房的加料；都不用催为 null */
export const rushOf = (x: Pick<AddonRow, 'line' | 'p' | 'waiting'>): PendingDish | null => {
  const wants = (p: PendingDish) => !p.hold && (p.status === 'queued' || p.status === 'cooking' || (p.status === 'done' && !!p.paper));
  const main = mainOpen(x);
  if (main && (wants(main) || main.hold)) return main;
  return x.waiting.find(wants) ?? main;
};

/** F2 起菜：这一桌（含并进来的桌）等叫着、还没开始做的，主菜和加料都算；赠送的加料自己也有一行，按编号去重 */
export function heldIn(rows: readonly Pick<AddonRow, 'p' | 'waiting'>[]): PendingDish[] {
  const all = rows.flatMap((x) => [...(x.p ? [x.p] : []), ...x.waiting]).filter((p) => p.hold && p.status === 'queued');
  return [...new Map(all.map((p) => [p.id, p])).values()];
}

/**
 * 改一道主菜的标记时一起发的出品单编号：等叫、加急、打包跟着主菜走，和下单时一起标的一样。
 * 等叫只能标在还没开始做的上（接口整批核对），加急只管没出餐的；加料已经上了的不动
 */
export function markIds(p: PendingDish, addons: readonly PendingDish[], patch: MarkPatch): number[] {
  const fits = (a: PendingDish) => (patch.hold !== undefined ? a.status === 'queued' : patch.urgent !== undefined ? a.status === 'queued' || a.status === 'cooking' : a.status !== 'served');
  return [p.id, ...addons.filter(fits).map((a) => a.id)];
}

/** 点单页点菜单里标一道菜（F2 等叫 / 起菜、F3 加急、F4 打包，再按一次取消）：连它名下的加料一起发 */
export function markBody(p: PendingDish, pending: readonly PendingDish[], f: keyof MarkPatch): MarkPatch & { ids: number[] } {
  const patch: MarkPatch = { [f]: !p[f] };
  return { ids: markIds(p, addonsUnder(p.billLineId, pending), patch), ...patch };
}

/** 点单页点菜单里 F7 整单等叫 / 整单起菜：还没开始做的主菜和加料一起发，道数只数主菜；一道都没有为 null */
export function holdAllBody(pending: readonly PendingDish[]): { count: number; body: { ids: number[]; hold: boolean } } | null {
  const all = pending.filter((p) => p.status === 'queued');
  if (!all.length) return null;
  const mains = all.filter((p) => !p.addonOf);
  const rows = mains.length ? mains : all;
  return { count: rows.length, body: { ids: all.map((p) => p.id), hold: !rows.every((p) => p.hold) } };
}
