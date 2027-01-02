// 选桌页的前两屏：选区域、（这一餐有两份以上菜单时）选菜单，和三屏共用的顶栏。

import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import type { TabletZone, TabletZones } from '@shared/emenu-menus';
import { Button } from '../../components/ui';
import { cn } from '../../lib/utils';
import { sortZones, zoneBlocked, type DeskMenu } from './deskModel';

/** 避开屏幕圆角与底部横条：三屏里能滚的那一块都用它 */
export const DESK_BODY =
  'min-h-0 flex-1 touch-pan-y overflow-y-auto overscroll-contain pr-[max(1.25rem,env(safe-area-inset-right))] pb-[max(1.25rem,env(safe-area-inset-bottom))] pl-[max(1.25rem,env(safe-area-inset-left))]';

/** 顶栏：在哪、用哪份菜单，右边是能做的。退出永远在最右 */
export function DeskBar({ title, titleTestId, sub, children, onExit, below }: { title: string; titleTestId?: string; sub?: string; children?: ReactNode; onExit: () => void; below: boolean }) {
  return (
    <header
      className={cn(
        'flex flex-wrap items-center gap-2.5 border-b border-line bg-card py-3 pr-[max(1.25rem,env(safe-area-inset-right))] pl-[max(1.25rem,env(safe-area-inset-left))]',
        // 上面有一条提示时由它避开状态栏
        !below && 'pt-[max(0.75rem,env(safe-area-inset-top))]',
      )}
    >
      <div className="min-w-0 flex-1 basis-44">
        <h1 className="truncate text-[20px] font-bold text-ink" data-testid={titleTestId}>
          {title}
        </h1>
        {sub && (
          <p className="truncate text-[14px] text-ink-3" data-testid="emenu-desk-menu-name">
            {sub}
          </p>
        )}
      </div>
      {children}
      <DeskKey variant="ghost" onClick={onExit} testId="emenu-desk-exit">
        退出平板点餐
      </DeskKey>
    </header>
  );
}

/** 顶栏上的键：高 44 */
export const DeskKey = ({ onClick, testId, children, variant, pressed }: { onClick: () => void; testId: string; children: ReactNode; variant?: 'ghost' | 'danger' | 'accent'; pressed?: boolean }) => (
  <Button variant={variant} className="h-11" aria-pressed={pressed} onClick={onClick} data-testid={testId}>
    {children}
  </Button>
);

/** 选区域：上次选的排最前；这一餐没菜单、没有桌的灰着写原因 */
export function ZonesPage({ data, lastId, onPick }: { data: TabletZones; lastId: number | null; onPick: (z: TabletZone) => void }) {
  const mealName = data.meal?.name ?? '现在';
  const noMenu = data.zones.length > 0 && data.zones.every((z) => z.menus.length === 0);
  return (
    <div className={cn(DESK_BODY, 'pt-5')} data-emenu-scroll="y">
      {(data.zones.length === 0 || noMenu) && (
        <p className="mb-4 max-w-2xl text-[16px] text-ink-2" role="status" data-testid="emenu-desk-zones-empty">
          {data.zones.length === 0
            ? '还没有能点餐的区域。请店长在后台「餐饮 → 桌台」建好区域和桌，再给区域排上电子菜单。'
            : data.meal
              ? `${mealName}没有能用的菜单，现在点不了。请店长在后台「电子菜单 → 菜单」建一份管${mealName}的，或把停用的开回来。`
              : '还没设用餐时段，现在点不了。请店长在后台「餐饮设置」设好时段，再给区域排上电子菜单。'}
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {sortZones(data.zones, lastId).map((z) => {
          const blocked = zoneBlocked(z, data.meal);
          return (
            <button
              key={z.id}
              type="button"
              disabled={!!blocked}
              className={cn(
                'flex min-h-40 flex-col items-start gap-1.5 rounded-xl border p-5 text-left',
                blocked ? 'border-line bg-paper-2 text-ink-3' : 'border-line-strong bg-card text-ink shadow-card active:bg-paper-2',
              )}
              onClick={() => onPick(z)}
              data-testid={`emenu-desk-zone-${z.id}`}
            >
              <span className="flex w-full items-center gap-2">
                <span className="min-w-0 flex-1 text-[24px] font-bold [overflow-wrap:anywhere]">{z.name}</span>
                {z.id === lastId && <span className="shrink-0 rounded-sm bg-yuzu-soft px-2 py-1 text-[13px] font-semibold whitespace-nowrap text-ink">上次选的</span>}
                {!blocked && <ChevronRight className="size-5 shrink-0 text-ink-3" aria-hidden />}
              </span>
              <span className="num text-[15px]">{z.tables} 张桌</span>
              <span className="mt-auto pt-2 text-[15px] text-ink-2">{blocked ?? (z.buffet ? '自助菜品 ¥0，酒水另收费' : '按菜单价记到手牌')}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** 选菜单：这个区域这一餐有两份以上才问；换了一餐重新问；一份都没有的说清楚 */
export function MenusPage({
  zone,
  meal,
  ended,
  current,
  canChangeZone,
  onPick,
}: {
  zone: TabletZone;
  meal: string;
  ended: string | null;
  current: number | null;
  canChangeZone: boolean;
  onPick: (m: DeskMenu) => void;
}) {
  const none = zone.menus.length === 0;
  return (
    <div className={cn(DESK_BODY, 'pt-5')} data-emenu-scroll="y" data-testid="emenu-desk-menus">
      <p className={cn('mb-4 max-w-2xl text-[16px]', ended ? 'rounded-md bg-ember-soft px-4 py-3 text-ink' : 'text-ink-2')} role="status" data-testid={ended ? 'emenu-desk-meal-ended' : undefined}>
        {ended ? `${ended}，` : ''}
        {none ? `${zone.name}${meal}没有能用的菜单。${canChangeZone ? '可以点上面的「换区域」，或' : ''}请店长在后台「电子菜单 → 菜单」建一份。` : `请选${meal}的菜单。`}
      </p>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {zone.menus.map((m) => (
          <button
            key={m.id}
            type="button"
            className="flex min-h-24 items-center gap-2 rounded-xl border border-line-strong bg-card p-5 text-left text-[18px] font-semibold text-ink shadow-card active:bg-paper-2"
            onClick={() => onPick(m)}
            data-testid={`emenu-desk-menu-${m.id}`}
          >
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{m.name}</span>
            {m.id === current && <span className="shrink-0 rounded-sm bg-yuzu-soft px-2 py-1 text-[13px] whitespace-nowrap">正在用</span>}
          </button>
        ))}
      </div>
    </div>
  );
}
