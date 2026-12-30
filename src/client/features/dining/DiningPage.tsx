// 餐饮（S5）：点单（挂到客人的手牌账单上，或点到桌台上）、桌台（不洗浴客人开台、单独结账）、厨房出品屏、沽清。
// 8.3.20 起餐厅入口、沽清、吧台、上菜，8.3.24 起点单、厨房出品，8.3.25 起桌台是新版（frontline/*DeskPage，在页签行下面画；
// docs/FRONTLINE_MERGE.md 第 4 节）；餐饮页自己画的只剩后厨总览、台账（取餐叫号收进吧台「待取餐」，水吧功能变更需求第 1 条）。
// 功能关闭时（默认）主导航没有「餐饮」；直接打开地址时提示店主到后台开启。
// 店员默认四页都有；后勤（厨房）只有厨房出品与沽清；只有点单权限的服务员在出品屏上只能「上菜」；
// 收银（结账收款）能看桌台并结账。
// 8.0.8：桌台点单下架时（餐饮设置，默认关）「桌台」叫「桌台账单」，只结账、退菜；加「台账」「退菜记录」（点单的与看日结的都能看、能导出）。
// 8.1.15（块 B2）：「退菜记录」并进「台账」（按类型筛「退菜」），旧地址 /dining/voids 跳到台账的「退菜」。
// 8.1.15：加「菜品管理」（docs/DISHES_V8115.md）——有任一项菜品权限（维护餐厅 / 水吧 / 果吧的菜品、定价与改价）的才看得到。

import { useState, type ComponentType } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Link, Navigate, NavLink, useLocation, useParams } from 'react-router';
import { DEFAULT_DINING_RULES } from '@shared/dining';
import { tableTodos } from '@shared/frontdesk-v8117';
import { isEntBarStaff } from '@shared/store-sections';
import { lazyPage } from '../../lib/lazyPage';
import { useCan, useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { canOpenDishManage, dishManageHref } from '../../components/DishManageLink';
import { Notice } from '../../components/ui';
import { LedgerTab } from './LedgerTab';
import { OverviewTab } from './OverviewTab';
import { diningTabPath, usableDiningTabs, type DiningTab, type DiningTabKey } from './diningTabs';
import { useDiningMenu, useServerNow, useTablesBoard } from './queries';

/** 娱乐部走「水吧果吧」入口时的聚焦页签顺序：默认直达吧台（水吧/果吧下单、出品、叫号、杯贴），旁列点单与沽清 */
const ENT_BAR_TAB_ORDER: readonly DiningTabKey[] = ['bar', 'order', 'limits'];
function orderEntBarTabs(tabs: DiningTab[]): DiningTab[] {
  const byKey = new Map(tabs.map((t) => [t.key, t]));
  return ENT_BAR_TAB_ORDER.flatMap((k) => {
    const found = byKey.get(k);
    return found ? [found] : [];
  });
}

// 换成新版的页签（新老页面合并，docs/FRONTLINE_MERGE.md 第 4 节）：新版整页画在页签行下面，按需加载
const NEW_TABS: Partial<Record<DiningTabKey, ComponentType>> = {
  order: lazyPage(() => import('../frontline/OrderDeskPage').then((m) => m.OrderDeskPage)),
  tables: lazyPage(() => import('../frontline/TableDeskPage').then((m) => m.TableDeskPage)),
  entry: lazyPage(() => import('../frontline/MealGateDeskPage').then((m) => m.MealGateDeskPage)),
  limits: lazyPage(() => import('../frontline/SoldoutDeskPage').then((m) => m.SoldoutDeskPage)),
  serve: lazyPage(() => import('../frontline/TabletDeskPage').then((m) => m.TabletDeskPage)),
  kitchen: lazyPage(() => import('../frontline/KitchenDeskPage').then((m) => m.KitchenDeskPage)),
  bar: lazyPage(() => import('../frontline/BarDeskPage').then((m) => m.BarDeskPage)),
};

/** 桌台点单下架时（8.0.8，A05）「桌台」只结账、退菜：页签叫「桌台账单」（新版页头跟着叫） */
const TABLES_OFF = { label: '桌台账单' };

/**
 * 「桌台」页签上的待办数（8.1.17 BW-2，餐饮的待办数）：没在用餐的桌里维修过了预计恢复时间、待清台超过 N 分钟（餐饮规则，默认 15）的几桌；
 * 没有时不显示。按看板上的状态与时刻算（服务器的钟），不另存
 */
function TablesTodoBadge() {
  const board = useTablesBoard();
  const minutes = useDiningMenu().data?.rules.dirtyAlertMinutes ?? DEFAULT_DINING_RULES.dirtyAlertMinutes;
  const now = useServerNow(board.data?.serverTime, 30_000);
  if (!board.data) return null;
  const todo = tableTodos(board.data.tables, now, minutes);
  if (todo.total === 0) return null;
  return (
    <span
      className="ml-1.5 inline-flex h-[22px] items-center rounded-full bg-clay-soft px-2 text-[12px] font-bold text-clay"
      title={`已过预计恢复时间 ${todo.overdue} 桌，待清台超过 ${minutes} 分钟 ${todo.dirtyLong} 桌`}
      data-testid="tables-todo-badge"
    >
      待办 {todo.total}
    </span>
  );
}

export function DiningPage() {
  const session = useSession();
  const can = useCan();
  const { tab } = useParams();
  const { pathname, search, hash } = useLocation();
  const menu = useDiningMenu();
  // 后厨总览的「注意项」画在页头右上角：页头留一个位置给它（OverviewTab 用 portal 画进来，数据跟着它自己的看板）
  const [headerSlot, setHeaderSlot] = useState<HTMLSpanElement | null>(null);
  // 8.1.15：退菜记录并进台账，旧地址（书签、交接说明里的链接）跳到台账的「退菜」
  if (tab === 'voids') return <Navigate to="/crm/dining/ledger?type=voided" replace />;
  // 菜单配置第 1 批（MC23）：菜品管理挪到后台「餐饮」，旧地址（书签、交接说明里的链接）跳过去，查询参数照带
  if (tab === 'dishes') return <Navigate to={`/admin/dining/dishes${search}${hash}`} replace />;
  // 水吧功能变更需求第 1 条：「取餐叫号」页签删了，叫号收进吧台「待取餐」；旧地址（门口大屏的书签）跳到那一页
  if (tab === 'pickup') return <Navigate to="/crm/dining/bar?view=ready" replace />;
  const tablesOff = menu.data ? !menu.data.rules.tablesEnabled : false;
  const entBar = isEntBarStaff(session.staff);
  const entBarOnly = entBar && !can('dish.restaurant');
  // 页签都从登记表来（diningTabs.ts，新老页面合并第 0 步）；娱乐部账号单独露吧台（水吧/果吧）、点单与沽清（不混入后厨餐厅档口），默认直达吧台
  const allTabs = usableDiningTabs(can).map((t) => (t.key === 'tables' && tablesOff ? { ...t, ...TABLES_OFF } : t));
  const tabs = entBar ? orderEntBarTabs(allTabs) : allTabs;
  if (!tabs.length) return <Navigate to="/" replace />;
  // 权限按这个页签自己的查；娱乐部不混入后厨餐厅档口（直输 /crm/dining/kitchen 等地址回 /crm/dining/bar）
  const current = tab ? (entBarOnly ? tabs.find((t) => t.key === tab) : (tabs.find((t) => t.key === tab) ?? allTabs.find((t) => t.key === tab))) : tabs[0];
  if (!current) return <Navigate to="/crm/dining" replace />;
  const canManageDishes = canOpenDishManage(can);
  // 不带页签：地址补成第一个能用的页签（查询参数照带；点单的落到点单，只有厨房出品的落到厨房出品）。
  // 8.3.24 起点单是新版、页签一换就卸下，没下单的菜篮记在本标签页里，回来放回（orderDeskCart.ts）
  const canonical = tab ? null : <Navigate to={{ pathname: diningTabPath(current.key), search, hash }} replace />;

  if (!session.dining) {
    return (
      <>
        <PageHeader title="餐饮" />
        <div className="p-8">
          <Notice tone="info" title="餐饮功能没有开启">
            店主在「后台 → 餐饮 → 餐饮设置」建好出品档口、把菜挂到档口上并开启餐饮功能后，这里点单、看厨房出品与沽清。
          </Notice>
        </div>
      </>
    );
  }

  // 新版页签：新版有自己的页头，这里不再画餐饮的页头，只留页签行
  const NewTab = NEW_TABS[current.key];
  return (
    <>
      {canonical}
      {!NewTab && (
        <PageHeader
          title="餐饮"
          subtitle={current.subtitle}
          actions={current.key === 'overview' ? <span ref={setHeaderSlot} className="flex shrink-0 items-center" data-testid="dining-header-slot" /> : undefined}
        />
      )}
      {(tabs.length > 1 || canManageDishes) && (
        <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-line px-5 md:px-7" role="tablist" aria-label={entBar ? '水吧果吧' : '餐饮'}>
          {tabs.map((t) => (
            <NavLink
              key={t.key}
              to={t.key === current.key ? pathname : diningTabPath(t.key)}
              role="tab"
              aria-selected={t.key === current.key}
              className={cn('relative flex h-11 items-center px-3.5 text-[14px] font-semibold whitespace-nowrap', t.key === current.key ? 'text-ink' : 'text-ink-3 hover:text-ink')}
              data-testid={`dining-tab-${t.key}`}
            >
              {t.label}
              {/* 8.1.17（BW-2）：餐饮的待办数——维修过了预计恢复时间、待清台太久的桌 */}
              {t.key === 'tables' && <TablesTodoBadge />}
              {t.key === current.key && <span className="absolute inset-x-2 bottom-0 h-[3px] rounded-t-full bg-pine" />}
            </NavLink>
          ))}
          {canManageDishes && (
            <Link
              to={dishManageHref({ from: entBar ? '水吧果吧' : '餐饮', back: `${pathname}${search}` })}
              className="ml-auto inline-flex h-9 shrink-0 items-center gap-1 rounded-md px-3 text-[13px] font-semibold whitespace-nowrap text-pine hover:bg-pine-tint"
              data-testid="dining-goods-manage-link"
            >
              商品管理
              <ArrowUpRight className="size-3.5" aria-hidden />
            </Link>
          )}
        </div>
      )}
      {NewTab && (
        <div className="min-h-0 flex-1" data-testid={`dining-new-${current.key}`}>
          <NewTab />
        </div>
      )}
      <div className={NewTab ? 'contents' : 'scroll-thin min-h-0 flex-1 overflow-y-auto'}>
        {NewTab ? null : current.key === 'overview' ? <OverviewTab headerSlot={headerSlot} /> : current.key === 'ledger' ? <LedgerTab /> : null}
      </div>
    </>
  );
}
