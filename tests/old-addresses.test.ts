// 新老页面合并第 0 步（底座，docs/FRONTLINE_MERGE.md 第 4、5 节）：页面地址的登记与推导、「原地址-old」的侧栏权限、
// 餐饮页签的登记。把某一格翻过来，地址照规则走。
// 8.3.23（店主 2026-12-03 QM9、QM10）：已在 -old 的 8 页旧版删了，房态、钟房换到原地址、旧版也删了——旧版地址记原地址、
// -old 不再算旧版地址（App.tsx 让它跳回原地址）、横幅去原地址。合并页都没有旧版了，-old 的推导用翻过来的登记核对。
// 8.3.24（QM10）：点单、厨房出品换进餐饮的原页签、旧版删了；点单的新版认得横幅带来的桌台点单（resumeOnNew），桌台还没换（8.3.25）。
import { describe, expect, it } from 'vitest';
import type { Permission } from '../src/shared/permissions';
import { storeDomainOf, storePageOf } from '../src/client/components/storeNav';
import { DINING_TABS, diningResumePath, diningTabPath, resolveDiningTab, usableDiningTabs, type DiningTab } from '../src/client/features/dining/diningTabs';
import {
  derivePaths,
  FRONTLINE_PAGES,
  FRONTLINE_PATHS,
  frontlineResumePath,
  ICON_ONLY_PAGES,
  isSwitched,
  LEGACY_PATHS,
  MERGE_PAGES,
  mergePageOfOld,
  OLD_ADDRESSES,
  type FrontlineKey,
  type FrontlinePage,
  type MergeKey,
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
  tables: '/crm/new/tables',
  tablet: '/crm/dining/serve',
  kitchen: '/crm/dining/kitchen',
  locker: '/crm/lockers',
  pool: '/crm/pool',
  screens: '/crm/new/screens',
  bar: '/crm/dining/bar',
};
// 旧版删了的合并页（8.3.23）与点单、厨房出品（8.3.24）：没有旧版，记原地址；平板上菜的「回旧版」跟着厨房出品，也是原地址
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
/** 8.3.23 删了旧版的合并页：全部 8 页（餐厅入口、沽清在餐饮页签上） */
const DELETED: readonly MergeKey[] = ['frontdesk', 'cashier', 'rooms', 'clockroom', 'leisure', 'complaints', 'locker', 'pool'];

/** 把一格翻回「旧版还在」：switched 给 false 是还没换，给 true 是换了、旧版在 -old */
const keepOld = (key: MergeKey, switched: boolean): Record<FrontlineKey, FrontlinePage> => ({ ...FRONTLINE_PAGES, [key]: { ...MERGE_PAGES[key], switched, oldDeleted: false } });
const flipDining = (key: DiningTab['key'], extra: Partial<DiningTab> = {}): DiningTab[] => DINING_TABS.map((t) => (t.key === key ? { ...t, impl: 'new' as const, ...extra } : t));

describe('页面地址的登记（底座；8.3.18 客诉台账、柜况，8.3.19 休闲娱乐、泡池，8.3.20 餐厅入口、沽清、吧台、上菜，8.3.21 发卡台、收银台，8.3.23 房态、钟房，8.3.24 点单、厨房出品）', () => {
  it('推导出来的新版、旧版地址：没换的与原来逐项相同，换了的新版在原地址、旧版在 -old；旧版删了的旧版地址记原地址', () => {
    expect(FRONTLINE_PATHS).toEqual(TODAY_FRONT);
    expect(LEGACY_PATHS).toEqual(TODAY_LEGACY);
    // 8.3.18 换过去的：客诉台账、柜况（不用补，QM2）；8.3.19：休闲娱乐、泡池（补齐以后换）；
    // 8.3.20（餐饮第 1 步）：餐厅入口、沽清换进原页签，吧台、平板上菜搬进餐饮的新页签；8.3.21：发卡台、收银台（一起换）；8.3.23：房态、钟房（一起换）；
    // 8.3.24（餐饮第 2、3 步）：点单、厨房出品换进原页签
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
      'kitchen',
      'tablet',
      'bar',
    ]);
  });

  it('-old 地址只给旧版还在的合并页：8.3.23 起一页都没有了（大屏不合并、餐饮按页签）；只留图标的页：发卡台、收银台的原地址，点单', () => {
    expect([...OLD_ADDRESSES.keys()]).toEqual([]);
    expect(new Set(ICON_ONLY_PAGES)).toEqual(new Set(['/crm/frontdesk', '/crm/cashier', '/crm/dining/order']));
    // 旧版删了的：-old 不再算旧版地址（App.tsx 里跳回原地址）
    expect((Object.keys(MERGE_PAGES) as MergeKey[]).sort()).toEqual([...DELETED].sort());
    for (const k of DELETED) {
      const p = MERGE_PAGES[k];
      expect(p.oldDeleted, k).toBe(true);
      expect(p.switched, k).toBe(true);
      expect(mergePageOfOld(`${p.orig}-old`), k).toBeNull();
      expect(mergePageOfOld(p.orig), k).toBeNull();
    }
    expect(mergePageOfOld('/crm/cashier-requests')).toBeNull();
    expect(mergePageOfOld('/crm/frontdesk-older')).toBeNull();
    expect(mergePageOfOld('/crm/announcer-old')).toBeNull();
  });

  it('钟房与房态一起换（FRONTLINE_MERGE.md 第 2 节）、旧版一起删', () => {
    expect(MERGE_PAGES.rooms.switched).toBe(MERGE_PAGES.clockroom.switched);
    expect(MERGE_PAGES.rooms.oldDeleted).toBe(MERGE_PAGES.clockroom.oldDeleted);
  });

  it('翻一格（推导的规矩还在，8.3.25 才收 -old）：旧版还在、没换的新版在 /crm/new/*、旧版在原地址；换了的新版在原地址、旧版在 -old；别的页不动', () => {
    const before = derivePaths(keepOld('rooms', false));
    expect(before.FRONTLINE_PATHS.rooms).toBe('/crm/new/rooms');
    expect(before.LEGACY_PATHS.rooms).toBe('/crm/room-center');
    expect([...before.OLD_ADDRESSES.keys()]).toEqual(['/crm/room-center']);
    const d = derivePaths(keepOld('rooms', true));
    expect(d.FRONTLINE_PATHS.rooms).toBe('/crm/room-center');
    expect(d.LEGACY_PATHS.rooms).toBe('/crm/room-center-old');
    expect(d.FRONTLINE_PATHS.clockroom).toBe('/crm/clockroom');
    expect(d.LEGACY_PATHS.clockroom).toBe('/crm/clockroom');
    expect(d.ICON_ONLY_PAGES).toEqual(ICON_ONLY_PAGES);
    expect(isSwitched('rooms', keepOld('rooms', false))).toBe(false);
    expect(isSwitched('rooms', keepOld('rooms', true))).toBe(true);
  });

  it('发卡台、收银台、房态、钟房旧版删了（8.3.23）：「结果待确认」横幅去原地址（新版）；餐厅入口、沽清的也是；8.3.24 起桌台点单去原地址的新版点单', () => {
    expect(frontlineResumePath('frontdesk')).toBe('/crm/frontdesk');
    expect(frontlineResumePath('cashier')).toBe('/crm/cashier');
    expect(frontlineResumePath('rooms')).toBe('/crm/room-center');
    expect(frontlineResumePath('clockroom')).toBe('/crm/clockroom');
    expect(diningResumePath('entry')).toBe('/crm/dining/entry');
    expect(diningResumePath('limits')).toBe('/crm/dining/limits');
    // 横幅的桌台点单（table_post）去 diningResumePath('order')?table=，新版点单认得（resumeOnNew）；旧版删了也就不会去 -old
    expect(diningResumePath('order')).toBe('/crm/dining/order');
    expect(diningResumePath('kitchen')).toBe('/crm/dining/kitchen');
    expect(
      diningResumePath(
        'order',
        DINING_TABS.map((t) => (t.key === 'order' ? { ...t, oldDeleted: false } : t)),
      ),
    ).toBe('/crm/dining/order');
    expect(
      diningResumePath(
        'order',
        DINING_TABS.map((t) => (t.key === 'order' ? { ...t, oldDeleted: false, resumeOnNew: false } : t)),
      ),
    ).toBe('/crm/dining/order-old');
    // 旧版删了就不再去 -old，跟 resumeOnNew 设没设无关
    const back = { ...MERGE_PAGES, frontdesk: { ...MERGE_PAGES.frontdesk, oldDeleted: false } };
    expect(frontlineResumePath('frontdesk', back)).toBe('/crm/frontdesk-old');
  });

  it('翻一格：餐饮的页签换新——桌台在原地址、旧版在 tables-old；旧版还在的厨房出品，平板上菜的「回旧版」跟着去 kitchen-old；吧台（回取餐叫号）、大屏不动', () => {
    const tables = derivePaths(FRONTLINE_PAGES, flipDining('tables'));
    expect(tables.FRONTLINE_PATHS.tables).toBe('/crm/dining/tables');
    expect(tables.LEGACY_PATHS.tables).toBe('/crm/dining/tables-old');
    expect(tables.ICON_ONLY_PAGES).toEqual(ICON_ONLY_PAGES);
    expect(isSwitched('tables', FRONTLINE_PAGES, flipDining('tables'))).toBe(true);
    const kitchen = derivePaths(FRONTLINE_PAGES, flipDining('kitchen', { oldDeleted: false }));
    expect(kitchen.LEGACY_PATHS.tablet).toBe('/crm/dining/kitchen-old');
    expect(kitchen.LEGACY_PATHS.kitchen).toBe('/crm/dining/kitchen-old');
    expect(kitchen.LEGACY_PATHS.bar).toBe('/crm/dining/pickup');
    expect(kitchen.LEGACY_PATHS.screens).toBe('/crm/announcer');
    // 吧台、平板上菜搬进了页签（inTab）：新版在页签上，跟厨房出品换没换无关
    expect(kitchen.FRONTLINE_PATHS.bar).toBe('/crm/dining/bar');
    expect(kitchen.FRONTLINE_PATHS.tablet).toBe('/crm/dining/serve');
  });

  it('「结果待确认」横幅（旧版还在时）：没换去原地址；换了但新版还不认得的去 -old；认得了（resumeOnNew）才去原地址', () => {
    expect(frontlineResumePath('rooms', { ...MERGE_PAGES, rooms: { ...MERGE_PAGES.rooms, switched: false, oldDeleted: false } })).toBe('/crm/room-center');
    const switched = { ...MERGE_PAGES, rooms: { ...MERGE_PAGES.rooms, switched: true, resumeOnNew: false, oldDeleted: false } };
    expect(frontlineResumePath('rooms', switched)).toBe('/crm/room-center-old');
    expect(frontlineResumePath('rooms', { ...switched, rooms: { ...switched.rooms, resumeOnNew: true } })).toBe('/crm/room-center');
    expect(diningResumePath('tables')).toBe('/crm/dining/tables');
    expect(diningResumePath('tables', flipDining('tables'))).toBe('/crm/dining/tables-old');
    expect(diningResumePath('tables', flipDining('tables', { resumeOnNew: true }))).toBe('/crm/dining/tables');
  });
});

describe('「原地址-old」的侧栏权限：旧版都删了，-old 不拦（跳回原地址，在那里照原入口拦）', () => {
  it('原地址照侧栏原来的入口拦：房态中心、钟房的权限没变（同合并那天记下的 oldPerm）', () => {
    const want: [MergeKey, string, string, Permission[]][] = [
      ['clockroom', '钟房', 'technicians', ['technician.dispatch']],
      ['rooms', '房态中心', 'rooms', ['room.operate', 'room.housekeep', 'technician.dispatch', 'frontdesk.checkout', 'dining.orderWater', 'dining.orderFruit']],
    ];
    for (const [key, label, domain, perm] of want) {
      const path = MERGE_PAGES[key].orig;
      const item = storePageOf(path);
      expect(item?.label, path).toBe(label);
      expect(item?.to).toBe(path);
      expect([item?.perm].flat()).toEqual(perm);
      expect(MERGE_PAGES[key].oldPerm).toEqual(perm);
      expect(storeDomainOf(path)).toBe(domain);
    }
  });

  it('只认登记过的：收银申请不被收银台吞掉，大屏三页、预约的 -old 不认；旧版删了的 -old 不拦（跳回原地址，在那里照新版的入口拦）；餐饮的 -old 照餐饮的入口拦', () => {
    expect(storePageOf('/crm/cashier-requests')?.label).not.toBe('收银台');
    for (const p of ['/crm/announcer-old', '/crm/tech-board-old', '/crm/guide-old', '/crm/bookings-old', '/crm/frontdesk-older']) expect(storePageOf(p), p).toBeNull();
    for (const p of ['/crm/frontdesk-old', '/crm/cashier-old', '/crm/room-center-old', '/crm/clockroom-old', '/crm/lockers-old', '/crm/complaints-old', '/crm/pool-old', '/crm/leisure-old']) {
      expect(storePageOf(p), p).toBeNull();
      expect(storeDomainOf(p), p).toBeNull();
    }
    expect(storePageOf('/crm/dining/limits-old')?.label).toBe('餐饮');
  });
});

describe('餐饮页签的登记', () => {
  it('页签的先后与权限照原来（防止顺手改了权限）；8.3.20 加了「上菜」（只给点单）、「吧台」（同取餐叫号）', () => {
    expect(DINING_TABS.map((t) => [t.key, t.perms.slice(0, 3)])).toEqual([
      ['order', ['dining.order']],
      ['entry', ['dining.orderRestaurant']],
      ['tables', ['dining.order', 'frontdesk.checkout']],
      ['serve', ['dining.order']],
      ['kitchen', ['dining.kitchen', 'dining.order']],
      ['bar', ['dining.kitchen', 'dining.order']],
      ['pickup', ['dining.kitchen', 'dining.order']],
      // 8.3.20 换成新版：照新版的规矩点单也能看（需求方 12-01）；旧版另记只给厨房出品
      ['limits', ['dining.kitchen', 'dining.order']],
      ['ledger', ['dining.ledger', 'ledger.export', 'report.executive']],
      ['dishes', DINING_TABS.find((t) => t.key === 'dishes')!.perms.slice(0, 3)],
    ]);
    // 换成新版的：餐厅入口、沽清（8.3.20）、点单、厨房出品（8.3.24，换进原页签），上菜、吧台（生来就是新版）；还剩桌台
    expect(DINING_TABS.filter((t) => t.impl === 'new').map((t) => t.key)).toEqual(['order', 'entry', 'serve', 'kitchen', 'bar', 'limits']);
    // 旧版删了的：餐厅入口、沽清（8.3.23）、点单、厨房出品（8.3.24；-old 还认得，餐饮页跳回原地址）
    expect(DINING_TABS.filter((t) => t.oldDeleted).map((t) => t.key)).toEqual(['order', 'entry', 'kitchen', 'limits']);
    // 认得横幅带来的「结果待确认」的：只有点单（桌台点单）
    expect(DINING_TABS.filter((t) => t.resumeOnNew).map((t) => t.key)).toEqual(['order']);
  });

  it('有旧版要搬的正好是点单、餐厅入口、桌台、厨房出品、沽清；取餐叫号（D1 不动）、台账、菜品管理没有', () => {
    expect(DINING_TABS.filter((t) => t.oldKey).map((t) => [t.key, t.oldKey])).toEqual([
      ['order', 'order-old'],
      ['entry', 'entry-old'],
      ['tables', 'tables-old'],
      ['kitchen', 'kitchen-old'],
      ['limits', 'limits-old'],
    ]);
    expect(resolveDiningTab('limits')).toMatchObject({ old: false, tab: { key: 'limits' } });
    expect(resolveDiningTab('limits-old')).toMatchObject({ old: true, tab: { key: 'limits' } });
    for (const p of ['pickup-old', 'dishes-old', 'ledger-old', 'bar-old', 'serve-old', 'voids', 'nope']) expect(resolveDiningTab(p), p).toBeNull();
    expect(diningTabPath('kitchen')).toBe('/crm/dining/kitchen');
  });

  it('不带页签打开餐饮时落到第一个能用的页签（与原来渲染的第一个相同）', () => {
    const first = (perms: Permission[]) => usableDiningTabs((p) => perms.includes(p))[0]?.key;
    expect(first(['dining.order', 'dining.kitchen', 'dining.ledger'])).toBe('order');
    expect(first(['dining.kitchen'])).toBe('kitchen');
    expect(first(['dining.orderRestaurant'])).toBe('entry');
    expect(first(['dining.ledger'])).toBe('ledger');
    expect(first([])).toBeUndefined();
  });
});
