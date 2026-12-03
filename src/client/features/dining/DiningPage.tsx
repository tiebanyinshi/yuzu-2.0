// 餐饮（S5）：点单（挂到客人的手牌账单上，或点到桌台上）、桌台（不洗浴客人开台、单独结账）、厨房出品屏、沽清。
// 8.3.20 起餐厅入口、沽清、吧台、上菜，8.3.23 起点单、厨房出品是新版（frontline/*DeskPage，在页签行下面画；docs/FRONTLINE_MERGE.md 第 4 节）。
// 功能关闭时（默认）主导航没有「餐饮」；直接打开地址时提示店主到后台开启。
// 店员默认四页都有；后勤（厨房）只有厨房出品与沽清；只有点单权限的服务员在出品屏上只能「上菜」；
// 收银（结账收款）能看桌台并结账。
// 8.0.8：桌台点单下架时（餐饮设置，默认关）「桌台」叫「桌台账单」，只结账、退菜；加「台账」「退菜记录」（点单的与看日结的都能看、能导出）。
// 8.1.15（块 B2）：「退菜记录」并进「台账」（按类型筛「退菜」），旧地址 /dining/voids 跳到台账的「退菜」。
// 8.1.15：加「菜品管理」（docs/DISHES_V8115.md）——有任一项菜品权限（维护餐厅 / 水吧 / 果吧的菜品、定价与改价）的才看得到。

import type { ComponentType } from 'react';
import { Navigate, NavLink, useLocation, useParams } from 'react-router';
import { lazyPage } from '../../lib/lazyPage';
import { useCan, useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { Notice } from '../../components/ui';
import { DishesTab } from './DishesTab';
import { LedgerTab } from './LedgerTab';
import { PickupBoardTab } from './PickupBoardTab';
import { diningTabPath, resolveDiningTab, usableDiningTabs, type DiningTabKey } from './diningTabs';
import { useDiningMenu } from './queries';
import { TablesTab } from './TablesTab';
import { TablesTodoBadge } from './TableReminders';

// 换成新版的页签（新老页面合并，docs/FRONTLINE_MERGE.md 第 4 节）：新版整页画在页签行下面，按需加载
const NEW_TABS: Partial<Record<DiningTabKey, ComponentType>> = {
  order: lazyPage(() => import('../frontline/OrderDeskPage').then((m) => m.OrderDeskPage)),
  entry: lazyPage(() => import('../frontline/MealGateDeskPage').then((m) => m.MealGateDeskPage)),
  limits: lazyPage(() => import('../frontline/SoldoutDeskPage').then((m) => m.SoldoutDeskPage)),
  serve: lazyPage(() => import('../frontline/TabletDeskPage').then((m) => m.TabletDeskPage)),
  kitchen: lazyPage(() => import('../frontline/KitchenDeskPage').then((m) => m.KitchenDeskPage)),
  bar: lazyPage(() => import('../frontline/BarDeskPage').then((m) => m.BarDeskPage)),
};

/** 桌台点单下架时（8.0.8，A05）「桌台」只结账、退菜 */
const TABLES_OFF = { label: '桌台账单', subtitle: '桌台点单已下架：这里只把还开着的桌结账、退菜；新的消费请挂手牌点单（后台「餐饮」里可以重新打开桌台点单）' };

export function DiningPage() {
  const session = useSession();
  const can = useCan();
  const { tab } = useParams();
  const { pathname, search, hash } = useLocation();
  const menu = useDiningMenu();
  // 8.1.15：退菜记录并进台账，旧地址（书签、交接说明里的链接）跳到台账的「退菜」
  if (tab === 'voids') return <Navigate to="/crm/dining/ledger?type=voided" replace />;
  const tablesOff = menu.data ? !menu.data.rules.tablesEnabled : false;
  // 页签都从登记表来（diningTabs.ts，新老页面合并第 0 步）
  const tabs = usableDiningTabs(can).map((t) => (t.key === 'tables' && tablesOff ? { ...t, ...TABLES_OFF } : t));
  if (!tabs.length) return <Navigate to="/" replace />;
  // 认 <页签> 与换页以后旧版搬去的 <页签>-old；权限按这个页签自己的查。不带页签的照旧画第一个能用的页签
  const hit = tab ? resolveDiningTab(tab) : { tab: tabs[0]!, old: false };
  const current = hit ? tabs.find((t) => t.key === hit.tab.key) : undefined;
  if (!current) return <Navigate to="/crm/dining" replace />;
  // 旧版删了的（8.3.22 起餐厅入口、沽清，8.3.23 起点单、厨房出品，QM9、QM10）：<页签>-old 跳回原地址，查询参数照带（书签、站内通知里还有）
  if (hit!.old && current.oldDeleted) return <Navigate to={{ pathname: diningTabPath(current.key), search, hash }} replace />;
  // 这一页画旧版吗：没换的页签、或者换了以后的 <页签>-old（换页的 PR 在下面挂新版）
  const showOld = current.impl === 'old' || hit!.old;
  // 不带页签：地址补成第一个能用的页签（查询参数照带；点单的落到点单，只有厨房出品的落到厨房出品）。
  // 8.3.23 起点单是新版、页签一换就卸下，没下单的菜篮记在本标签页里，回来放回（orderDeskCart.ts）
  const canonical = tab ? null : <Navigate to={{ pathname: diningTabPath(current.key), search, hash }} replace />;

  if (!session.dining) {
    return (
      <>
        <PageHeader title="餐饮" />
        <div className="p-8">
          <Notice tone="info" title="餐饮功能没有开启">
            店主在「后台 → 餐饮」建好出品档口、把菜挂到档口上并开启餐饮功能后，这里点单、看厨房出品与沽清。
          </Notice>
        </div>
      </>
    );
  }

  // 新版页签：新版有自己的页头，这里不再画餐饮的页头，只留页签行
  const NewTab = showOld ? undefined : NEW_TABS[current.key];
  return (
    <>
      {canonical}
      {!NewTab && <PageHeader title="餐饮" subtitle={current.subtitle} />}
      {tabs.length > 1 && (
        <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-line px-5 md:px-7" role="tablist" aria-label="餐饮">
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
              {t.key === 'tables' && <TablesTodoBadge enabled />}
              {t.key === current.key && <span className="absolute inset-x-2 bottom-0 h-[3px] rounded-t-full bg-pine" />}
            </NavLink>
          ))}
        </div>
      )}
      {NewTab && (
        <div className="min-h-0 flex-1" data-testid={`dining-new-${current.key}`}>
          <NewTab />
        </div>
      )}
      <div className={NewTab ? 'contents' : 'scroll-thin min-h-0 flex-1 overflow-y-auto'}>
        {!showOld ? null : current.key === 'tables' ? (
          <TablesTab />
        ) : current.key === 'pickup' ? (
          <PickupBoardTab />
        ) : current.key === 'ledger' ? (
          <LedgerTab />
        ) : current.key === 'dishes' ? (
          <DishesTab />
        ) : null}
      </div>
    </>
  );
}
