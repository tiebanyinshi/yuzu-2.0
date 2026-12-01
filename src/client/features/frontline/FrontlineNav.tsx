/**
 * 前端线 8.3.0（docs/FRONTLINE.md 第 5 节）：三页新版的入口。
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
import { Banknote, ConciergeBell, UtensilsCrossed } from 'lucide-react';
import { NavLink } from 'react-router';
import { deskEntries } from '@shared/frontdesk';
import { useCan, useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { FRONTLINE_PATHS } from './frontlinePaths';

type PageKey = 'frontdesk' | 'cashier' | 'order';

function useFrontlinePages() {
  const session = useSession();
  const can = useCan();
  const desks = deskEntries(session.permissions);
  return [
    { to: FRONTLINE_PATHS.frontdesk, key: 'frontdesk' as PageKey, name: '发卡台', icon: ConciergeBell, show: can('frontdesk.read') && desks.issue },
    { to: FRONTLINE_PATHS.cashier, key: 'cashier' as PageKey, name: '收银台', icon: Banknote, show: can('frontdesk.read') && desks.cashier },
    { to: FRONTLINE_PATHS.order, key: 'order' as PageKey, name: '点单', icon: UtensilsCrossed, show: session.dining && can('dining.order') },
  ].filter((x) => x.show);
}

export function FrontlineNav({ expanded }: { expanded: boolean }) {
  const items = useFrontlinePages();
  if (!items.length) return null;
  return (
    <div className={cn('shrink-0 flex-col border-t border-white/10 pt-1', expanded ? 'mx-2 flex gap-0.5' : 'flex items-center gap-0.5 [@media(max-height:740px)]:hidden')} data-testid="frontline-nav">
      {expanded && <span className="px-3 pt-1 text-[12px] font-semibold text-paper/50">新版</span>}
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
              expanded ? 'flex h-10 gap-2.5 rounded-lg px-3 text-[14px] font-semibold' : cn('size-10 justify-center rounded-[12px]', i === 0 ? 'flex' : 'flex short:hidden'),
              isActive ? 'bg-white/12 text-paper' : 'text-paper/60 hover:bg-white/6 hover:text-paper',
            )
          }
        >
          <Icon className="size-[18px] shrink-0" strokeWidth={1.8} />
          {expanded ? `${name}（新版）` : <span className="absolute -top-0.5 -right-0.5 rounded-full bg-yuzu px-1 text-[12px] leading-[14px] font-bold text-ink">新</span>}
        </NavLink>
      ))}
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
