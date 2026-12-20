// 新老页面合并第 0 步（底座，docs/FRONTLINE_MERGE.md 第 4、5 节）：页面地址的登记与推导、餐饮页签的登记。把某一格翻过来，地址照规则走。
// 8.3.23（店主 2026-12-03 QM9、QM10）：已在 -old 的 8 页旧版删了，房态、钟房换到原地址、旧版也删了。
// 8.3.24（QM10）：点单、厨房出品换进餐饮的原页签、旧版删了。
// 8.3.25（QM10 第 3 步）：桌台换进原页签、旧版删了；「原地址-old」那一套收掉（oldPerm、oldDeleted、resumeOnNew、侧栏对 -old 的拦截），
// -old 地址只剩一条规则：去掉 -old 跳回原地址（oldAddressTarget，App.tsx 在登录以前就跳，查询参数照带）。
// 8.3.55（店主 2026-12-04 QM15，改 QM1「大屏不合并」）：大屏换到旧版三页的原地址、旧版删了，每块屏一个原地址（SCREEN_PATHS、screenAt）。
import { expect } from 'vitest';
import { test } from './steps';
import type { Permission } from '../src/shared/permissions';
import { storeDomainOf, storePageOf } from '../src/client/components/storeNav';
import { DINING_TABS, diningTabPath, usableDiningTabs } from '../src/client/features/dining/diningTabs';
import {
  derivePaths,
  FRONTLINE_PAGES,
  FRONTLINE_PATHS,
  ICON_ONLY_PAGES,
  isSwitched,
  LEGACY_PATHS,
  MERGE_PAGES,
  oldAddressTarget,
  SCREEN_PATHS,
  screenAt,
  type FrontlineKey,
  type FrontlinePage,
} from '../src/client/features/frontline/frontlinePaths';

const TODAY_FRONT = {
  frontdesk: '/crm/frontdesk',
  cashier: '/crm/cashier',
  order: '/crm/dining/order',
  rooms: '/crm/room-center',
  clockroom: '/crm/clockroom',
  leisure: '/crm/leisure',
  soldout: '/crm/dining/limits',
  complaints: '/crm/complaints',
  mealgate: '/crm/dining/entry',
  tables: '/crm/dining/tables',
  tablet: '/crm/dining/serve',
  kitchen: '/crm/dining/kitchen',
  locker: '/crm/lockers',
  pool: '/crm/pool',
  screens: '/crm/new/screens',
  bar: '/crm/dining/bar',
};
// 换过去的旧版都删了（QM9）：旧版地址记原地址（大屏记上钟播报的）；平板上菜的「回旧版」跟着厨房出品，吧台回取餐叫号
const TODAY_LEGACY = {
  frontdesk: '/crm/frontdesk',
  cashier: '/crm/cashier',
  order: '/crm/dining/order',
  rooms: '/crm/room-center',
  clockroom: '/crm/clockroom',
  leisure: '/crm/leisure',
  soldout: '/crm/dining/limits',
  complaints: '/crm/complaints',
  mealgate: '/crm/dining/entry',
  tables: '/crm/dining/tables',
  tablet: '/crm/dining/kitchen',
  kitchen: '/crm/dining/kitchen',
  locker: '/crm/lockers',
  pool: '/crm/pool',
  screens: '/crm/announcer',
  bar: '/crm/dining/pickup',
};

/** 把一格翻回「还没换」：合并页都换过去了（8.3.23 起），推导的规矩用翻回来的登记核对 */
const unflip = (key: FrontlineKey): Record<FrontlineKey, FrontlinePage> => {
  const p = FRONTLINE_PAGES[key];
  if (p.kind !== 'merge') throw new Error(key);
  return { ...FRONTLINE_PAGES, [key]: { ...p, switched: false } };
};

test('页面地址的登记（底座；8.3.18 客诉台账、柜况，8.3.19 休闲娱乐、泡池，8.3.20 餐厅入口、沽清、吧台、上菜，8.3.21 发卡台、收银台，8.3.23 房态、钟房，8.3.24 点单、厨房出品，8.3.25 桌台，8.3.55 大屏）', async ({
  step,
}) => {
  await step('推导出来的新版、旧版地址：没换的与原来逐项相同，换了的新版在原地址；旧版都删了，旧版地址记原地址', () => {
    expect(FRONTLINE_PATHS).toEqual(TODAY_FRONT);
    expect(LEGACY_PATHS).toEqual(TODAY_LEGACY);
    // 8.3.18 换过去的：客诉台账、柜况（不用补，QM2）；8.3.19：休闲娱乐、泡池（补齐以后换）；
    // 8.3.20（餐饮第 1 步）：餐厅入口、沽清换进原页签，吧台、平板上菜搬进餐饮的新页签；8.3.21：发卡台、收银台（一起换）；8.3.23：房态、钟房（一起换）；
    // 8.3.24（餐饮第 2、3 步）：点单、厨房出品换进原页签；8.3.25（餐饮第 4 步）：桌台换进原页签
    expect((Object.keys(FRONTLINE_PAGES) as FrontlineKey[]).filter((k) => isSwitched(k))).toEqual([
      'frontdesk',
      'cashier',
      'rooms',
      'clockroom',
      'leisure',
      'complaints',
      'locker',
      'pool',
      'order',
      'soldout',
      'mealgate',
      'tables',
      'kitchen',
      'tablet',
      'screens',
      'bar',
    ]);
  });
  await step('只留图标的页：发卡台、收银台的原地址，点单', () => expect(new Set(ICON_ONLY_PAGES)).toEqual(new Set(['/crm/frontdesk', '/crm/cashier', '/crm/dining/order'])));

  await step('钟房与房态一起换（FRONTLINE_MERGE.md 第 2 节）', () => expect(MERGE_PAGES.rooms.switched).toBe(MERGE_PAGES.clockroom.switched));

  await step('翻回一格（推导的规矩）：还没换的新版在 /crm/new/*、原地址记旧版；换了的新版在原地址，旧版记原地址（不再搬去 -old）；别的页（钟房）不动，只留图标的不变', () => {
    const d = derivePaths(unflip('rooms'));
    expect(d.FRONTLINE_PATHS.rooms).toBe('/crm/new/rooms');
    expect(d.LEGACY_PATHS.rooms).toBe('/crm/room-center');
    expect(d.FRONTLINE_PATHS.clockroom).toBe('/crm/clockroom');
    expect(d.ICON_ONLY_PAGES).toEqual(ICON_ONLY_PAGES);
    expect(isSwitched('rooms', unflip('rooms'))).toBe(false);
    expect(isSwitched('rooms')).toBe(true);
    expect(LEGACY_PATHS.rooms).toBe('/crm/room-center');
  });
  await step('吧台、平板上菜搬进了页签（inTab）：新版在页签上；吧台的「回旧版」是取餐叫号', () => {
    expect(FRONTLINE_PATHS.bar).toBe('/crm/dining/bar');
    expect(FRONTLINE_PATHS.tablet).toBe('/crm/dining/serve');
    expect(LEGACY_PATHS.bar).toBe('/crm/dining/pickup');
  });
  await step('大屏（8.3.55，QM15）：三块屏各占旧版一页的原地址，选哪块看地址；/crm/new/screens 不是哪一块（页面跳到这台电脑上次看的）', () => {
    expect(SCREEN_PATHS).toEqual({ call: '/crm/announcer', rest: '/crm/tech-board', guide: '/crm/guide' });
    expect(screenAt('/crm/announcer')).toBe('call');
    expect(screenAt('/crm/tech-board/')).toBe('rest');
    expect(screenAt('/crm/guide')).toBe('guide');
    for (const p of ['/crm/new/screens', '/guide/screen', '/crm/announcer-old', '/crm/guide/x', '/crm/clockroom']) expect(screenAt(p), p).toBeNull();
    // 三个原地址都在侧栏的导航表里：门店外壳照旧按入口的权限拦（上钟播报、上钟轮播、导览）
    expect(storePageOf('/crm/announcer')?.label).toBe('上钟播报');
    expect(storePageOf('/crm/tech-board')?.label).toBe('候钟大屏');
    expect(storePageOf('/crm/guide')?.label).toBe('导览');
    expect(LEGACY_PATHS.screens).toBe(SCREEN_PATHS.call);
  });
});

test('「原地址-old」（8.3.25 起只剩一条规则：去掉 -old 跳回原地址）', async ({ step }) => {
  await step('每个合并页的「原地址-old」、每个餐饮页签的 /crm/dining/<页签>-old 都跳回原地址；末尾带 / 的也认', () => {
    for (const p of Object.values(MERGE_PAGES)) {
      expect(oldAddressTarget(`${p.orig}-old`), p.orig).toBe(p.orig);
      expect(oldAddressTarget(`${p.orig}-old/`), p.orig).toBe(p.orig);
    }
    for (const t of DINING_TABS) expect(oldAddressTarget(`/crm/dining/${t.key}-old`), t.key).toBe(diningTabPath(t.key));
    // 不按页登记：没登记过的也是这一条
    expect(oldAddressTarget('/crm/announcer-old')).toBe('/crm/announcer');
  });
  await step('不是 -old 地址的不动：原地址、收银申请、-older、子路径、/crm/new/*、门店以外的', () => {
    for (const p of [
      '/crm/frontdesk',
      '/crm/dining/tables',
      '/crm/cashier-requests',
      '/crm/frontdesk-older',
      '/crm/frontdesk-old/x',
      '/crm/new/tables-old',
      '/crm/dining/order/x-old',
      '/admin/dining-old',
      '/erp/payables-old',
      '/crm/-old',
    ])
      expect(oldAddressTarget(p), p).toBeNull();
  });
  await step('侧栏不再认 -old（到不了门店外壳就跳走了）；收银申请照旧不被收银台吞掉', () => {
    for (const p of ['/crm/clockroom-old', '/crm/room-center-old', '/crm/frontdesk-old', '/crm/cashier-old', '/crm/lockers-old']) {
      expect(storePageOf(p), p).toBeNull();
      expect(storeDomainOf(p), p).toBeNull();
    }
    expect(storePageOf('/crm/cashier-requests')?.label).not.toBe('收银台');
    expect(storePageOf('/crm/clockroom')?.label).toBe('钟房');
    expect(storeDomainOf('/crm/room-center')).toBe('kangmei');
  });
});

test('餐饮页签的登记', async ({ step }) => {
  await step('页签的先后与权限照原来（防止顺手改了权限）；8.3.20 加了「上菜」（只给点单）、「吧台」（同取餐叫号）', () => {
    expect(DINING_TABS.map((t) => [t.key, t.perms.slice(0, 3)])).toEqual([
      ['order', ['dining.order']],
      ['entry', ['dining.orderRestaurant']],
      ['tables', ['dining.order', 'frontdesk.checkout']],
      ['serve', ['dining.order']],
      ['kitchen', ['dining.kitchen', 'dining.order']],
      ['bar', ['dining.kitchen', 'dining.order']],
      // 水吧功能变更需求第 1 条：「取餐叫号」页签删了，收进吧台「待取餐」（/crm/dining/pickup 跳过去）
      // 店主 2026-12-05：后厨总览（只读），不改落地的第一个页签
      ['overview', ['dining.kitchen', 'dining.order']],
      // 8.3.20 换成新版：照新版的规矩点单也能看（需求方 12-01）
      ['limits', ['dining.kitchen', 'dining.order']],
      ['ledger', ['dining.ledger', 'ledger.export', 'report.executive']],
      // 菜单配置第 1 批（店主 2026-12-10，docs/MENU_CONFIG.md）：「菜品管理」搬到后台「餐饮 → 菜品管理」，前台不再有这个页签
    ]);
    // 新版的：餐厅入口、沽清（8.3.20）、点单、厨房出品（8.3.24）、桌台（8.3.25），上菜、吧台（生来就是新版）；
    // 餐饮页自己画的只剩取餐叫号（D1 不动）、台账（菜品管理 12-10 搬去后台）
    expect(DINING_TABS.filter((t) => t.impl === 'new').map((t) => t.key)).toEqual(['order', 'entry', 'tables', 'serve', 'kitchen', 'bar', 'limits']);
    expect(diningTabPath('tables')).toBe('/crm/dining/tables');
  });
  await step('不带页签打开餐饮时落到第一个能用的页签（与原来渲染的第一个相同）', () => {
    const first = (perms: Permission[]) => usableDiningTabs((p) => perms.includes(p))[0]?.key;
    expect(first(['dining.order', 'dining.kitchen', 'dining.ledger'])).toBe('order');
    expect(first(['dining.kitchen'])).toBe('kitchen');
    expect(first(['frontdesk.checkout'])).toBe('tables');
    expect(first(['dining.orderRestaurant'])).toBe('entry');
    expect(first(['dining.ledger'])).toBe('ledger');
    expect(first([])).toBeUndefined();
  });
});
