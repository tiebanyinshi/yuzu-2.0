// 门店主导航按业务域分组（8.1.15，《浴族系统需求汇总》系统整体，docs/YUZU_REQ_V8115.md 3.G；
// 2026-12-09 差评评查、差评公示放在「会员」组末尾，docs/CS_REVIEWS.md）：七组的顺序与名字、每个页面在哪一组、按权限与功能开关筛、地址属于哪一组；ERP「返回门店」回到哪一页照旧。
import { describe, expect, it } from 'vitest';
import type { Permission } from '../src/shared/permissions';
import { isStoreWorkPage, storeDomainOf, storePageDenied, storePageOf, visibleStoreNav } from '../src/client/components/storeNav';
import { visibleAdminSections } from '../src/shared/admin';

type Session = Parameters<typeof visibleStoreNav>[1];

function session(over: Partial<{ technicians: boolean; dining: boolean; rooms: boolean; permissions: Permission[] }> = {}): Session {
  return { technicians: true, dining: true, rooms: true, permissions: [], ...over } as unknown as Session;
}

const OWNER: Permission[] = [
  'frontdesk.read',
  'frontdesk.operate',
  'frontdesk.checkout',
  'booking.manage',
  'dining.order',
  'room.operate',
  'technician.dispatch',
  'member.read',
  'customer.read',
  'concierge.read',
  'ledger.readToday',
  'device.view',
  'guide.view',
  'csReview.manage',
  'settings.manage',
];
const canOf = (perms: Permission[]) => (p: Permission) => perms.includes(p);

describe('主导航的业务域', () => {
  it('七组按需求的顺序：前台、餐饮、房态、技师、会员、财务、设置；每页在对的组里', () => {
    const nav = visibleStoreNav(canOf(OWNER), session({ permissions: OWNER }));
    expect(nav.map((d) => d.label)).toEqual(['前台', '餐饮', '房态', '技师', '会员', '财务', '设置']);
    const where = Object.fromEntries(nav.flatMap((d) => d.items.map((i) => [i.label, d.label])));
    expect(where).toMatchObject({
      发卡台: '前台',
      收银台: '前台',
      预约: '前台',
      餐饮: '餐饮',
      康美养生: '房态',
      休闲娱乐: '房态',
      钟房: '技师',
      会员: '会员',
      客户部: '会员',
      管家: '会员',
      差评评查: '会员',
      差评公示: '会员',
      流水: '财务',
      日结: '财务',
      交班: '财务',
      设备: '设置',
      导览: '设置',
      'CRM 设置': '设置',
    });
  });

  it('功能没开、没有权限的入口不显示，空了的组整组不显示', () => {
    const off = visibleStoreNav(canOf(OWNER), session({ technicians: false, dining: false, rooms: false, permissions: OWNER }));
    // 房态中心（8.1.16）不看客房功能开没开：技师服务的房间、派对房、大厅都在里面
    expect(off.map((d) => d.label)).toEqual(['前台', '房态', '会员', '财务', '设置']);
    // 休闲娱乐（8.2.20）：有房态操作就有，不看客房功能
    // 第二份文档需求 3（店主 2026-12-09）：房态中心改名「康美养生」
    expect(off.find((d) => d.label === '房态')!.items.map((i) => i.label)).toEqual(['康美养生', '休闲娱乐']);
    // 只管打扫的后勤：房态这一组是康美养生（原来的「客房」页并进来了）与休闲娱乐的房间（没有开单权限，直接进「房间」那一页）
    const housekeep: Permission[] = ['room.housekeep'];
    const hk = visibleStoreNav(canOf(housekeep), session({ permissions: housekeep })).flatMap((d) => d.items);
    expect(hk.map((i) => [i.label, i.to])).toEqual([
      ['康美养生', '/crm/room-center'],
      ['休闲娱乐', '/crm/leisure/rooms'],
    ]);
    // 后勤（库存、采购、财务也是后勤，都有「客房打扫、维修」）：客房功能没开时没有房态中心，只用 ERP 的人不多出门店入口（CI e2e/inventory.spec.ts）
    expect(visibleStoreNav(canOf(housekeep), session({ rooms: false, permissions: housekeep }))).toEqual([]);
    const kitchen: Permission[] = ['room.housekeep', 'dining.kitchen'];
    expect(visibleStoreNav(canOf(kitchen), session({ rooms: false, dining: false, permissions: kitchen }))).toEqual([]);
    // 钟房、收银的岗位客房功能没开也有
    for (const perm of ['technician.dispatch', 'frontdesk.checkout', 'room.operate'] as Permission[]) {
      const perms: Permission[] = ['room.housekeep', perm];
      expect(visibleStoreNav(canOf(perms), session({ rooms: false, permissions: perms })).flatMap((d) => d.items.map((i) => i.label))).toContain('康美养生');
    }
    expect(storeDomainOf('/crm/room-center')).toBe('rooms');
    expect(storePageOf('/crm/room-center')?.label).toBe('康美养生');
    expect(storeDomainOf('/crm/leisure/rooms')).toBe('rooms');
    // 只有管家职责的后勤：会员这一组只剩「管家」，加上所有岗位都能看的差评公示与导览
    const concierge: Permission[] = ['concierge.read', 'guide.view'];
    const nav = visibleStoreNav(canOf(concierge), session({ permissions: concierge }));
    expect(nav.map((d) => [d.label, d.items.map((i) => i.label)])).toEqual([
      ['会员', ['管家', '差评公示']],
      ['设置', ['导览']],
    ]);
    // 他店查询：没有会员查看权限、有「查会员档阶」的看到「会员查询」，看得到会员的不另显示
    const lookup: Permission[] = ['member.lookup'];
    expect(visibleStoreNav(canOf(lookup), session({ permissions: lookup })).flatMap((d) => d.items.map((i) => i.label))).toEqual(['会员查询']);
    const both: Permission[] = ['member.lookup', 'member.read'];
    expect(visibleStoreNav(canOf(both), session({ permissions: both })).flatMap((d) => d.items.map((i) => i.label))).toEqual(['会员']);
  });

  it('子页面按自己的入口准入：休闲娱乐的房间不落到「休闲娱乐」开单页的权限上；每个入口自己的地址都认到自己（Codex 审查 #354）', () => {
    expect(storePageOf('/crm/leisure/rooms')?.to).toBe('/crm/leisure/rooms');
    expect(storePageOf('/crm/leisure')?.to).toBe('/crm/leisure');
    // 没有开单权限、看得到「休闲娱乐」入口的岗位（打扫、派钟、收银、水吧果吧点单）点进去不被送回首页；开单的也进得去（从页头「房间」过来）
    for (const perm of ['room.housekeep', 'technician.dispatch', 'frontdesk.checkout', 'dining.orderWater', 'dining.orderFruit', 'room.operate'] as Permission[]) {
      expect(storePageDenied('/crm/leisure/rooms', canOf([perm])), perm).toBe(false);
    }
    // 开单页照旧只认开单权限；看不了房态的岗位两页都进不去
    expect(storePageDenied('/crm/leisure', canOf(['room.housekeep']))).toBe(true);
    expect(storePageDenied('/crm/leisure', canOf(['room.operate']))).toBe(false);
    expect(storePageDenied('/crm/leisure/rooms', canOf(['member.read']))).toBe(true);
    // 看得到的入口都进得去：每个岗位导航里的每一项，按门店外壳的准入都放行（不只看导航显示不显示）
    const roles: Permission[][] = [
      OWNER,
      ['room.housekeep'],
      ['technician.dispatch'],
      ['frontdesk.checkout'],
      ['dining.orderWater'],
      ['dining.orderFruit'],
      ['member.lookup'],
      ['concierge.read', 'guide.view'],
    ];
    for (const perms of roles)
      for (const i of visibleStoreNav(canOf(perms), session({ permissions: perms })).flatMap((d) => d.items)) expect(storePageDenied(i.to, canOf(perms)), `${perms.join('+')} → ${i.to}`).toBe(false);
  });

  it('地址属于哪一组：子页面也算；会员工作台只认「/crm」（店主 2026-11-24 起 CRM 在 /crm 下面）；改密码这类不属于任何一组', () => {
    expect(storeDomainOf('/crm/frontdesk')).toBe('frontdesk');
    expect(storeDomainOf('/crm/cashier')).toBe('frontdesk');
    expect(storeDomainOf('/crm/dining/ledger')).toBe('dining');
    expect(storeDomainOf('/crm/settlement/2026-11-19')).toBe('finance');
    expect(storeDomainOf('/crm/concierge/members')).toBe('members');
    expect(storeDomainOf('/crm')).toBe('members');
    expect(storeDomainOf('/crm/password')).toBeNull();
    expect(storeDomainOf('/network')).toBeNull();
    // 没有权限时退回首页用的判断照旧：会员工作台不算
    expect(storePageOf('/crm')).toBeNull();
    expect(storePageOf('/crm/shift')?.label).toBe('交班');
    expect(storePageOf('/admin/studio')?.label).toBe('CRM 设置');
  });

  it('两个台的入口按各自的权限（YB2）；只有菜品权限、进不了餐饮的看到「菜品」（CP7），都在对的组里', () => {
    const cashierOnly: Permission[] = ['frontdesk.read', 'frontdesk.checkout'];
    // 只有结账的：看得到收银台，没有发卡台（结账权限另外还带出餐饮、客房的看账单）
    const cashierItems = visibleStoreNav(canOf(cashierOnly), session({ permissions: cashierOnly })).flatMap((d) => d.items.map((i) => i.label));
    expect(cashierItems).toContain('收银台');
    expect(cashierItems).not.toContain('发卡台');
    // 8.3.36（I10）：柜况是发卡台的页签；看不到发卡台的（只收银的）主导航照旧有「柜况」，进的是那个页签，归前台这一组
    const cashierNav = visibleStoreNav(canOf(cashierOnly), session({ permissions: cashierOnly }));
    const locker = cashierNav.flatMap((d) => d.items).find((i) => i.label === '柜况');
    expect(locker?.to).toBe('/crm/frontdesk?tab=tags');
    expect(cashierNav.find((d) => d.items.includes(locker!))?.label).toBe('前台');
    // 只有查看的：两个台都看得到（进去只能看）；柜况在发卡台的页签里，主导航不再单列（8.3.36 I10）
    const readOnly: Permission[] = ['frontdesk.read'];
    expect(visibleStoreNav(canOf(readOnly), session({ permissions: readOnly })).flatMap((d) => d.items.map((i) => i.label))).toEqual(['发卡台', '收银台']);
    // 店长（看得到发卡台）也没有单列的柜况
    expect(visibleStoreNav(canOf(OWNER), session({ permissions: OWNER })).flatMap((d) => d.items.map((i) => i.label))).not.toContain('柜况');
    // 柜况页签的地址归发卡台：没权限的门店外壳照发卡台的权限拦
    expect(storePageOf('/crm/frontdesk')?.label).toBe('发卡台');
    // 菜单配置第 1 批（店主 2026-12-10，docs/MENU_CONFIG.md）：菜品管理搬到后台「餐饮 → 菜品管理」，
    // 只有菜品权限的人从「CRM 设置」进去，后台里只看得到「餐饮」；旧地址 /crm/dishes 不再归门店主导航拦，打开后转到后台
    const dishesOnly: Permission[] = ['dish.water'];
    const nav = visibleStoreNav(canOf(dishesOnly), session({ permissions: dishesOnly }));
    expect(nav.flatMap((d) => d.items.map((i) => i.to))).toEqual(['/admin']);
    expect(visibleAdminSections(canOf(dishesOnly), [])).toEqual(['dining']);
    expect(storePageOf('/crm/dishes')).toBeNull();
  });
});

describe('客服（2026-12-09，docs/CS_REVIEWS.md）', () => {
  it('差评评查要「差评评查」权限；差评公示全店员工都有，和导览一样不算门店的工作页面', () => {
    const staff: Permission[] = ['guide.view'];
    const nav = visibleStoreNav(canOf(staff), session({ permissions: staff }));
    expect(nav.map((d) => [d.label, d.items.map((i) => i.label)])).toEqual([
      ['会员', ['差评公示']],
      ['设置', ['导览']],
    ]);
    // 只有导览与差评公示的（只用 ERP 的后勤）：没有门店的工作页面，ERP 不多出「返回门店」
    expect(nav.flatMap((d) => d.items).filter(isStoreWorkPage)).toEqual([]);
    const cs: Permission[] = ['guide.view', 'csReview.manage'];
    const items = visibleStoreNav(canOf(cs), session({ permissions: cs })).flatMap((d) => d.items);
    expect(items.filter(isStoreWorkPage).map((i) => i.label)).toEqual(['差评评查']);
    expect(storeDomainOf('/crm/cs-reviews/sends')).toBe('members');
    expect(storePageOf('/crm/cs-reviews/review')?.label).toBe('差评评查');
    expect(storePageOf('/crm/cs-board')?.label).toBe('差评公示');
  });
});

describe('8.1.37：只有「餐饮台账」也进得了餐饮（Codex 审查 f260ca3）', () => {
  // 重点观察：技师组 1280 × 720 不用滚动；来源 PR #355 视口冒烟（小屏电脑主导航多出一项要滚动）
  it('包房终端不占技师组的一行：看得到技师管理的从它的页头进；只来响应呼叫的岗位侧栏留一个入口；地址按自己的权限准入、属于技师组', () => {
    for (const perms of [OWNER, ['technician.dispatch'], ['technician.manage']] as Permission[][]) {
      const tech = visibleStoreNav(canOf(perms), session({ permissions: perms })).find((d) => d.key === 'technicians');
      expect(tech?.items.map((i) => i.to) ?? [], perms.join('+')).not.toContain('/crm/room-terminals');
      expect(storePageDenied('/crm/room-terminals', canOf(perms)), perms.join('+')).toBe(false);
    }
    expect(storeDomainOf('/crm/room-terminals')).toBe('technicians');
    // 进不了技师管理、要来响应呼叫的岗位（只管前台接待、只管客房；BT8）：侧栏留这一个入口，进得去
    for (const perms of [['room.operate'], ['frontdesk.operate']] as Permission[][]) {
      const tech = visibleStoreNav(canOf(perms), session({ permissions: perms })).find((d) => d.key === 'technicians');
      expect(
        tech?.items.map((i) => i.to),
        perms.join('+'),
      ).toEqual(['/crm/room-terminals']);
      expect(storePageDenied('/crm/room-terminals', canOf(perms)), perms.join('+')).toBe(false);
    }
    expect(storePageDenied('/crm/room-terminals', canOf(['technician.board']))).toBe(true);
    expect(storePageDenied('/crm/room-terminals', canOf(['frontdesk.read']))).toBe(true);
    // 只管打扫的后勤（库存、采购、财务都带打扫权限）不多出这个入口
    expect(storePageDenied('/crm/room-terminals', canOf(['room.housekeep']))).toBe(true);
  });

  it('只给 dining.ledger：主导航有「餐饮」；什么都没有的没有', () => {
    const only = ['dining.ledger'] as Permission[];
    const nav = visibleStoreNav(canOf(only), session({ permissions: only }));
    expect(nav.flatMap((d) => d.items.map((i) => i.to))).toContain('/crm/dining');
    const none = [] as Permission[];
    expect(visibleStoreNav(canOf(none), session({ permissions: none })).flatMap((d) => d.items.map((i) => i.to))).not.toContain('/crm/dining');
  });
});
