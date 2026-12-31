/**
 * 点单页的「楼层」与「餐段」两样（餐饮菜单与包房套餐第 1 批，店主 2026-12-12 RS1–RS3、RS10，docs/DINING_ROOM_SETS.md 第 3 节）：
 *   · 楼层就是分区：有菜限了分区才分楼层。点给桌台的按桌所在的分区列菜；没选桌、点给手牌房号的按「本机楼层」（orderDeskFloor.ts），都没有就列全部；
 *   · 餐段：出品口下面先选餐段（按菜的售卖餐段自动归），再选小分类；这个出品口一道按餐段卖的菜都没有时不列这一层；
 *     默认停在现在这一餐（两餐中间停在下一餐）；看的不是现在这一餐时，这一餐的菜灰着列出来、点不了。
 *   · 包房套餐（第 2 批，docs/DINING_ROOM_SETS.md 第 4.1 节）：这一层有包房套餐时，餐段旁边多一栏「包房套餐」（按金额排），
 *     包房套餐只列在这一栏；没有按餐段卖的菜时另一栏叫「零点」。
 * 只管列哪些菜，不改下单规则：服务端照旧按桌所在的分区、此刻的餐段核对。
 */
import { useMemo } from 'react';
import type { DiningOutlet, MenuDish, TablesBoard } from '@shared/dining';
import type { MealPeriod, MealPeriodKey } from '@shared/dining-meals';
import { minuteOfDay } from '@shared/business-date';
import { defaultMeal, inMeal, mealLabel, mealNow, mealTabsOf, onFloor } from '@shared/menu-tiers';
import { roomSetGuestsText } from '@shared/room-sets';
import { serverNowMs } from '../../lib/serverClock';
import { cn } from '../../lib/utils';
import { Kbd, Select } from '../../components/ui';
import { tableBillOf } from './dishOrderKit';
import { useDeviceFloor } from './orderDeskFloor';
import type { Target } from './orderDeskCart';

type Zone = { id: number; name: string; active: boolean };
/** 一级：餐段，或「零点」（没有按餐段卖的菜时）、「包房套餐」 */
export type MenuTier = MealPeriodKey | 'plain' | 'rooms';
export const tierLabel = (k: MenuTier) => (k === 'rooms' ? '包房套餐' : k === 'plain' ? '零点' : mealLabel(k));
const byPrice = (a: MenuDish, b: MenuDish) => a.price - b.price || a.name.localeCompare(b.name, 'zh-Hans-CN');
/** 包房套餐那一格的小字：「适合 6–8 人 · 8 道」；不是包房套餐为 null */
export const roomSetSmall = (d: MenuDish) => (d.roomSet ? `适合 ${roomSetGuestsText(d.roomSet)} · ${d.combo?.length ?? 0} 道` : null);
/** 包房套餐含的菜（需求第 3 条：前台看得到含哪些菜）：「清蒸鲈鱼、白切鸡×2……」 */
export const roomSetParts = (d: MenuDish) => (d.combo ?? []).map((c) => (c.quantity > 1 ? `${c.name}×${c.quantity}` : c.name)).join('、');

export function useMenuTiers(args: {
  dishes: readonly MenuDish[];
  zones: readonly Zone[];
  target: Target | null;
  /** 手牌点的菜送到哪张桌（平板开的台，orderDeskSeat.ts）：照那张桌所在的分区列菜 */
  seat?: { name: string; area: string } | null;
  tables: TablesBoard['tables'] | undefined;
  outlet: DiningOutlet | null;
  mealPeriods: readonly MealPeriod[];
  timeZone: string;
  storeId: number;
  /** 选的一级；null 为跟着现在这一餐 */
  meal: MenuTier | null;
}) {
  const { dishes, zones, target, seat, tables, outlet, mealPeriods, meal } = args;
  const [deviceFloor, setDeviceFloor] = useDeviceFloor(args.storeId);
  const floorsOn = zones.length > 0 && dishes.some((d) => !!d.zoneIds?.length);
  const tableArea = target?.kind === 'table' ? tableBillOf(tables ?? [], target.sessionId)?.area : seat?.area;
  const tableName = target?.kind === 'table' ? target.name : (seat?.name ?? '');
  const tableZone = tableArea === undefined ? undefined : (zones.find((z) => z.name === tableArea) ?? null);
  const deviceZone = zones.find((z) => z.id === deviceFloor && z.active) ?? null;
  /** 按哪一层列菜：undefined 不分楼层；null 是这张桌没有分区（只列没限分区的菜，与下单时一样） */
  const floorId = !floorsOn ? undefined : tableZone !== undefined ? (tableZone?.id ?? null) : (deviceZone?.id ?? undefined);
  const floorText = floorsOn && tableZone !== undefined ? `按桌 ${tableName}：${tableZone?.name ?? '没有分区'}` : '';
  const visible = useMemo(() => (floorId === undefined ? dishes : dishes.filter((d) => onFloor(d, floorId))), [dishes, floorId]);
  const inOutlet = useMemo(() => visible.filter((d) => d.outlet === outlet), [visible, outlet]);
  const minute = minuteOfDay(new Date(serverNowMs()), args.timeZone);
  const rooms = useMemo(() => inOutlet.filter((d) => d.roomSet).sort(byPrice), [inOutlet]);
  const plain = useMemo(() => (rooms.length ? inOutlet.filter((d) => !d.roomSet) : inOutlet), [inOutlet, rooms.length]);
  const meals = useMemo(() => mealTabsOf(plain), [plain]);
  const mealTabs: MenuTier[] = rooms.length ? [...(meals.length ? meals : (['plain'] as const)), 'rooms'] : meals;
  const nowMeal = mealNow(meals, mealPeriods, minute);
  const atMeal = mealTabs.length ? (meal && mealTabs.includes(meal) ? meal : (defaultMeal(meals, mealPeriods, minute) ?? mealTabs[0]!)) : null;
  const inTab = useMemo(() => (atMeal === 'rooms' ? rooms : atMeal === null || atMeal === 'plain' ? plain : plain.filter((d) => inMeal(d, atMeal))), [rooms, plain, atMeal]);
  return {
    floorsOn,
    floorText,
    deviceZone,
    setDeviceFloor,
    /** 这一层的菜（搜菜用，不分出品口） */
    visible,
    /** 这个出品口、这一层的菜（筛选里的价目表分类用） */
    inOutlet,
    mealTabs,
    nowMeal,
    atMeal,
    /** 看的不是现在这一餐（RS10）：这一餐的菜灰着列出来、写几点供应，点不了 */
    browsing: atMeal !== null && atMeal !== 'rooms' && atMeal !== 'plain' && atMeal !== nowMeal,
    /** 这个出品口、这一层、这一餐的菜 */
    inTab,
  };
}

/** 出品口那一行右边：「按桌 A12：三楼餐厅」与本机楼层 */
export function FloorPicker({ zones, text, value, onPick }: { zones: readonly Zone[]; text: string; value: Zone | null; onPick: (id: number | null) => void }) {
  return (
    <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]" data-testid="order-floor">
      {text && <span className="font-semibold text-ink-2">{text}</span>}
      <label className="flex items-center gap-1.5 text-ink-3">
        本机楼层
        <Select
          fullWidth={false}
          className="h-9 min-w-[120px] text-[13px]"
          value={value ? String(value.id) : ''}
          onChange={(e) => onPick(e.target.value ? Number(e.target.value) : null)}
          data-testid="order-floor-select"
        >
          <option value="">全部楼层</option>
          {zones
            .filter((z) => z.active)
            .map((z) => (
              <option key={z.id} value={z.id}>
                {z.name}
              </option>
            ))}
        </Select>
      </label>
    </div>
  );
}

/** 一级：餐段（出品口下面、小分类上面） */
export function MealTabs({ tabs, at, now, browsing, onPick }: { tabs: readonly MenuTier[]; at: MenuTier | null; now: MealPeriodKey | null; browsing: boolean; onPick: (k: MenuTier) => void }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-line px-4" data-testid="order-meals">
      <div role="tablist" aria-label="餐段与包房套餐" className="flex gap-1">
        {tabs.map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={k === at}
            onClick={() => onPick(k)}
            data-testid={`order-tier-${k}`}
            className={cn('tap relative -mb-px h-10 border-b-2 px-3 text-[14px] font-semibold transition-colors', k === at ? 'border-pine text-ink' : 'border-transparent text-ink-2 hover:text-ink')}
          >
            {tierLabel(k)}
            {k === now && <span className="ml-1 text-[12px] font-normal text-pine">现在</span>}
          </button>
        ))}
      </div>
      <span className="text-[12px] text-ink-3">
        <Kbd>Shift</Kbd> + <Kbd>←</Kbd> <Kbd>→</Kbd> 换{tabs.includes('rooms') ? '一栏' : '餐段'}
      </span>
      {browsing && at && (
        <span className="ml-auto text-[12px] font-semibold text-ember-deep" data-testid="order-meal-browsing">
          {tierLabel(at)}不是现在这一餐：先看看，到点才能点
        </span>
      )}
    </div>
  );
}
