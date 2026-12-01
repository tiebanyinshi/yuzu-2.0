/**
 * 前端线 8.3.0（docs/FRONTLINE.md 第 5 节）：新版的入口（8.3.0 三页；第二波加了房态、钟房，第 8 节）。
 *
 * - FrontlineNav：侧栏里排在业务域分组下面的「新版」一栏。展开时三个入口都列出来；收成图标时，屏幕够高（高过 940）
 *   照样列三个，矮一些的只留第一个（其余的在新版页头互相跳），再矮（1280×720 的收银机）就不占地方——那里一列图标
 *   刚好排满，多一个就要滚，展开导航能看到全部。
 * - FrontlineLinks：新版页头上去另外两页新版的链接。
 *
 * 没有放进 storeNav 的导航表：那张表的分组、顺序、每个岗位看得到哪几项都有现成的用例核对，旧版的入口一行不动。
 * 谁看得到照旧版对应入口的规矩（发卡台、收银台按 deskEntries，点单按「餐饮点单」权限与餐饮功能开没开）。
 * 店主说「换」、新版换到原地址以后，这个文件连同 StoreRail 里挂它的那一行一起删。
 */
import { Banknote, BedDouble, ConciergeBell, Hourglass, UtensilsCrossed } from 'lucide-react';
import { NavLink } from 'react-router';
import { deskEntries } from '@shared/frontdesk';
import { useCan, useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { FRONTLINE_PATHS } from './frontlinePaths';

type PageKey = 'frontdesk' | 'cashier' | 'order' | 'clockroom' | 'rooms';

/** 能看房态的权限（照导航表里旧版房态中心的入口：storeNav.ts） */
const ROOM_PERMS = ['room.operate', 'room.housekeep', 'technician.dispatch', 'frontdesk.checkout', 'dining.orderWater', 'dining.orderFruit'] as const;
const ROOM_DESK_PERMS = ['room.operate', 'technician.dispatch', 'frontdesk.checkout', 'dining.orderWater', 'dining.orderFruit'] as const;

/** 房态新版谁能进：照旧版房态中心在导航表里的入口（有任一项权限；只管打扫的还要客房功能开着） */
export function canSeeRooms(session: ReturnType<typeof useSession>, can: ReturnType<typeof useCan>) {
  return ROOM_PERMS.some((p) => can(p)) && (session.rooms || ROOM_DESK_PERMS.some((p) => can(p)));
}

function useFrontlinePages() {
  const session = useSession();
  const can = useCan();
  const desks = deskEntries(session.permissions);
  return [
    { to: FRONTLINE_PATHS.frontdesk, key: 'frontdesk' as PageKey, name: '发卡台', icon: ConciergeBell, show: can('frontdesk.read') && desks.issue },
    { to: FRONTLINE_PATHS.cashier, key: 'cashier' as PageKey, name: '收银台', icon: Banknote, show: can('frontdesk.read') && desks.cashier },
    { to: FRONTLINE_PATHS.order, key: 'order' as PageKey, name: '点单', icon: UtensilsCrossed, show: session.dining && can('dining.order') },
    // 前端线第二波：房态、钟房（谁看得到照旧版的入口）
    { to: FRONTLINE_PATHS.rooms, key: 'rooms' as PageKey, name: '房态', icon: BedDouble, show: canSeeRooms(session, can) },
    { to: FRONTLINE_PATHS.clockroom, key: 'clockroom' as PageKey, name: '钟房', icon: Hourglass, show: session.technicians && can('technician.dispatch') },
  ].filter((x) => x.show);
}

export function FrontlineNav({ expanded }: { expanded: boolean }) {
  const items = useFrontlinePages();
  if (!items.length) return null;
  return (
    <div className={cn('shrink-0 flex-col border-t border-white/10 pt-1', expanded ? 'mx-2 flex gap-0.5' : 'flex items-center gap-0.5 [@media(max-height:740px)]:hidden')} data-testid="frontline-nav">
      {expanded && <span className="px-3 pt-1 text-[12px] font-semibold text-paper/50">新版</span>}
      {/* 展开时排成两列（第二波加了房态、钟房以后五个入口占三行，和原来三个入口一样高：侧栏的分组列表不能因此要滚动） */}
      <div className={expanded ? 'grid grid-cols-2 gap-0.5' : 'contents'}>
        {items.map(({ to, key, name, icon: Icon }, i) => (
          <NavLink
            key={key}
            to={to}
            aria-label={`${name}（新版）`}
            title={expanded ? undefined : `${name}（新版）`}
            data-testid={`frontline-nav-${key}`}
            className={({ isActive }) =>
              cn(
                'relative items-center transition-colors',
                expanded ? 'flex h-10 min-w-0 gap-2 rounded-lg px-2.5 text-[14px] font-semibold' : cn('size-10 justify-center rounded-[12px]', i === 0 ? 'flex' : 'flex short:hidden'),
                isActive ? 'bg-white/12 text-paper' : 'text-paper/60 hover:bg-white/6 hover:text-paper',
              )
            }
          >
            <Icon className="size-[18px] shrink-0" strokeWidth={1.8} />
            {expanded ? <span className="truncate">{name}</span> : <span className="absolute -top-0.5 -right-0.5 rounded-full bg-yuzu px-1 text-[12px] leading-[14px] font-bold text-ink">新</span>}
          </NavLink>
        ))}
      </div>
    </div>
  );
}

/** 新版页头：去另外两页新版（按权限显示；没有别的可去就不画） */
export function FrontlineLinks({ current }: { current: PageKey }) {
  const others = useFrontlinePages().filter((x) => x.key !== current);
  if (!others.length) return null;
  return (
    <span className="flex items-center gap-2 text-[12.5px] text-ink-3" data-testid="frontline-links">
      新版
      {others.map((x) => (
        <NavLink key={x.key} to={x.to} className="font-semibold underline-offset-2 hover:underline" data-testid={`frontline-link-${x.key}`}>
          {x.name}
        </NavLink>
      ))}
    </span>
  );
}
