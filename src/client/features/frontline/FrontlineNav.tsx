/**
 * 前端线 8.3.0（docs/FRONTLINE.md 第 5 节）：新版的入口（8.3.0 三页；第二波加了房态、钟房，第 8 节）。
 *
 * - FrontlineNav：侧栏里排在业务域分组下面的「新版」一栏，有权限的入口按顺序列。列几个按侧栏这一刻的实际高度算
 *   （frontlineNavFit.ts）：业务域那一列不用滚动看得全为先，「新版」放不下的就少列，从后面的少起（其余的在新版页头互相跳），
 *   一个都放不下（1280×720 的收银机收成图标时）就整栏不占地方。展开时两个一行，收成图标一个一行。
 *   入口是少列不是拿掉：放不下的照样在页面上（不显示），用例按 testid 找得到。
 * - FrontlineLinks：新版页头上去别的新版页的链接。
 *
 * 没有放进 storeNav 的导航表：那张表的分组、顺序、每个岗位看得到哪几项都有现成的用例核对，旧版的入口一行不动。
 * 谁看得到照旧版对应入口的规矩（发卡台、收银台按 deskEntries，点单按「餐饮点单」权限与餐饮功能开没开）。
 * 店主说「换」、新版换到原地址以后，这个文件连同 StoreRail 里挂它的那一行一起删。
 */
import {
  Archive,
  Banknote,
  Bath,
  BedDouble,
  ChefHat,
  ConciergeBell,
  CupSoda,
  DoorOpen,
  Gamepad2,
  Hourglass,
  LayoutGrid,
  MessageSquareWarning,
  MonitorPlay,
  PackageX,
  Tablet,
  UtensilsCrossed,
} from 'lucide-react';
import { useRef } from 'react';
import { NavLink } from 'react-router';
import { deskEntries } from '@shared/frontdesk';
import { useCan, useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { FRONTLINE_PATHS, isSwitched, LOCKER_TAB_PATH } from './frontlinePaths';
import { useFrontlineFit } from './frontlineNavFit';
// 新版页面的 ⌥ 键要排在全局快捷键前面看（收银台收款时 ⌥数字 不跳页）：这个模块加载时就挂上监听，
// 侧栏不是按需加载的，所以从这里引用，见 frontlineAltKeys.ts 开头
import './frontlineAltKeys';

type PageKey = 'frontdesk' | 'cashier' | 'order' | 'clockroom' | 'rooms' | 'leisure' | 'soldout' | 'complaints' | 'mealgate' | 'tables' | 'tablet' | 'kitchen' | 'locker' | 'pool' | 'screens' | 'bar';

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
    // 第三波第 1 组：休闲娱乐（照旧版入口：room.operate）、沽清（需求方 12-01 定：有点单权限的也能看，改要厨房出品权限）
    { to: FRONTLINE_PATHS.leisure, key: 'leisure' as PageKey, name: '休闲娱乐', icon: Gamepad2, show: can('room.operate') },
    { to: FRONTLINE_PATHS.soldout, key: 'soldout' as PageKey, name: '沽清', icon: PackageX, show: session.dining && (can('dining.kitchen') || can('dining.order')) },
    // 第三波第 2–4 组（谁看得到照旧版的入口；客诉台账需求方 12-01 选「前台都能看、能登记」，要主线补权限，补上以前照旧版）
    { to: FRONTLINE_PATHS.complaints, key: 'complaints' as PageKey, name: '客诉台账', icon: MessageSquareWarning, show: can('frontdesk.complaints') },
    { to: FRONTLINE_PATHS.mealgate, key: 'mealgate' as PageKey, name: '餐厅入口', icon: DoorOpen, show: session.dining && can('dining.orderRestaurant') },
    { to: FRONTLINE_PATHS.tables, key: 'tables' as PageKey, name: '桌台', icon: LayoutGrid, show: session.dining && (can('dining.order') || can('frontdesk.checkout')) },
    { to: FRONTLINE_PATHS.tablet, key: 'tablet' as PageKey, name: '平板上菜', icon: Tablet, show: session.dining && can('dining.order') },
    { to: FRONTLINE_PATHS.kitchen, key: 'kitchen' as PageKey, name: '后厨出品', icon: ChefHat, show: session.dining && (can('dining.kitchen') || can('dining.order')) },
    // 第三波第 5–6 组（谁看得到照旧版的入口：柜况 frontdesk.read；泡池 technician.dispatch；大屏是上钟播报、上钟轮播、导览三页合一，有其中一页的就能进；吧台照取餐叫号页签）
    // 8.3.36（I10）：柜况是发卡台的页签，看得到发卡台的由发卡台页头的页签进；看不到发卡台的（只收银的）照旧有这个入口
    { to: LOCKER_TAB_PATH, key: 'locker' as PageKey, name: '柜况', icon: Archive, show: can('frontdesk.read') && !desks.issue },
    { to: FRONTLINE_PATHS.pool, key: 'pool' as PageKey, name: '泡池', icon: Bath, show: session.technicians && can('technician.dispatch') },
    {
      to: FRONTLINE_PATHS.screens,
      key: 'screens' as PageKey,
      name: '大屏',
      icon: MonitorPlay,
      show: (session.technicians && (can('technician.announce') || can('technician.dispatch') || can('technician.board'))) || can('guide.view'),
    },
    { to: FRONTLINE_PATHS.bar, key: 'bar' as PageKey, name: '吧台', icon: CupSoda, show: session.dining && (can('dining.kitchen') || can('dining.order')) },
  ].filter((x) => x.show);
}

export function FrontlineNav({ expanded }: { expanded: boolean }) {
  // 换到原地址的页由主导航的原入口进，侧栏「新版」一栏不再列（新老页面合并，docs/FRONTLINE_MERGE.md）；页头的新版链接照旧
  const items = useFrontlinePages().filter((x) => !isSwitched(x.key));
  const ref = useRef<HTMLDivElement>(null);
  const shown = useFrontlineFit(ref, items.length, expanded ? 2 : 1);
  if (!items.length) return null;
  return (
    <div
      ref={ref}
      className={cn('shrink-0 flex-col border-t border-white/10 pt-1', shown === 0 ? 'hidden' : expanded ? 'mx-2 flex gap-0.5' : 'flex items-center gap-0.5')}
      data-testid="frontline-nav"
      data-shown={shown}
    >
      {expanded && <span className="px-3 pt-1 text-[12px] font-semibold text-paper/50">新版</span>}
      {/* 展开时排成两列（入口多了也只多占几行：侧栏的分组列表不能因此要滚动）。两列按字数分宽、入口内边距收一点：
          第三波加了「休闲娱乐」，对半分的一列（91 像素）放不下四个字，会被截成「休闲…」；
          入口再多、两列都有四个字的时，图标与字的间距、左右内边距再收一点：两列加起来 182 像素，放得进 184 */}
      <div data-frontline-grid className={expanded ? 'grid grid-cols-[auto_auto] gap-0.5' : 'contents'}>
        {items.map(({ to, key, name, icon: Icon }, i) => (
          <NavLink
            key={key}
            to={to}
            aria-label={`${name}（新版）`}
            title={expanded ? undefined : `${name}（新版）`}
            data-testid={`frontline-nav-${key}`}
            data-frontline-item
            className={({ isActive }) =>
              cn(
                'relative items-center transition-colors',
                i < shown ? 'flex' : 'hidden',
                expanded ? 'h-10 min-w-0 gap-1 rounded-lg px-1.5 text-[14px] font-semibold' : 'size-10 justify-center rounded-[12px]',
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

/** 新版页头：去别的新版页（按权限显示；没有别的可去就不画）。入口多了（第三波七个）页头放不下一行时整个链接换行，不把字挤成一字一行 */
export function FrontlineLinks({ current }: { current: PageKey }) {
  const others = useFrontlinePages().filter((x) => x.key !== current);
  if (!others.length) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] whitespace-nowrap text-ink-3" data-testid="frontline-links">
      新版
      {others.map((x) => (
        <NavLink key={x.key} to={x.to} className="font-semibold underline-offset-2 hover:underline" data-testid={`frontline-link-${x.key}`}>
          {x.name}
        </NavLink>
      ))}
    </span>
  );
}
