// 门店主导航按业务域分组（8.1.15，《浴族系统需求汇总》系统整体，docs/YUZU_REQ_V8115.md 3.G；
// 2026-12-09 差评评查、差评公示放在「会员」组末尾，docs/CS_REVIEWS.md）：七组的顺序与名字、每个页面在哪一组、按权限与功能开关筛、地址属于哪一组；ERP「返回门店」回到哪一页照旧。
import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { ALL_PERMISSIONS, type Permission } from '../src/shared/permissions';
import { positionDefaults } from '../src/shared/positions';
import { canSeeRooms, isStoreWorkPage, storeDomainOf, storePageDenied, storePageOf, visibleStoreNav } from '../src/client/components/storeNav';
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

test('主导航的业务域', async ({ step }) => {
  await step('九组按需求的顺序：前台、餐饮、康美养生、项目安排、休闲娱乐、技师、会员、财务、设置；每页在对的组里（店主 2026-12-14：「房态」拆成三组）', () => {
    const nav = visibleStoreNav(canOf(OWNER), session({ permissions: OWNER }));
    expect(nav.map((d) => d.label)).toEqual(['前台', '餐饮', '康美养生', '项目安排', '休闲娱乐', '技师', '会员', '财务', '设置']);
    // 「房态」这一组不要了：三组各只有一个入口（侧栏上直接是那一页的链接）
    expect(nav.find((d) => d.label === '房态')).toBeUndefined();
    for (const key of ['kangmei', 'arrange', 'leisure']) expect(nav.find((d) => d.key === key)!.items, key).toHaveLength(1);
    const where = Object.fromEntries(nav.flatMap((d) => d.items.map((i) => [i.label, d.label])));
    expect(where).toMatchObject({
      发卡台: '前台',
      收银台: '前台',
      预约: '前台',
      餐饮: '餐饮',
      康美养生: '康美养生',
      项目安排: '项目安排',
      休闲娱乐: '休闲娱乐',
      钟房: '技师',
      会员: '会员',
      客户部: '会员',
      管家: '会员',
      流水: '财务',
      日结: '财务',
      交班: '财务',
      设备: '设置',
      导览: '设置',
      'CRM 设置': '设置',
    });
  });
  await step('功能没开、没有权限的入口不显示，空了的组整组不显示', () => {
    const off = visibleStoreNav(canOf(OWNER), session({ technicians: false, dining: false, rooms: false, permissions: OWNER }));
    // 房态中心（8.1.16）不看客房功能开没开：技师服务的房间、派对房、大厅都在里面
    // 休闲娱乐（8.2.20）：有房态操作就有，不看客房功能；项目安排要技师功能开着
    // 第二份文档需求 3（店主 2026-12-09）：房态中心改名「康美养生」
    expect(off.map((d) => d.label)).toEqual(['前台', '康美养生', '休闲娱乐', '会员', '财务', '设置']);
    // 只管打扫的后勤：康美养生（原来的「客房」页并进来了）与休闲娱乐的房间（没有开单权限，直接进「房间」那一页）
    const housekeep: Permission[] = ['room.housekeep'];
    const hk = visibleStoreNav(canOf(housekeep), session({ permissions: housekeep })).flatMap((d) => d.items);
    expect(hk.map((i) => [i.label, i.to])).toEqual([
      ['康美养生', '/crm/room-center'],
      ['休闲娱乐', '/crm/leisure/rooms'],
    ]);
    // 后勤（库存、采购、财务也是后勤，都有「客房打扫、维修」）：客房功能没开时没有房态中心，只用 ERP 的人不多出门店入口（CI e2e/inventory.spec.ts）
    expect(visibleStoreNav(canOf(housekeep), session({ rooms: false, permissions: housekeep }))).toEqual([]);
    expect(canSeeRooms(session({ rooms: false, permissions: housekeep }))).toBe(false);
    const roomSession = session({ rooms: false, permissions: ['room.session'] });
    expect(canSeeRooms(roomSession)).toBe(true);
    expect(visibleStoreNav(canOf(roomSession.permissions), roomSession).map((d) => d.key)).toContain('kangmei');
    expect(storePageDenied('/crm/leisure/rooms', canOf(['room.session']))).toBe(true);
    const kitchen: Permission[] = ['room.housekeep', 'dining.kitchen'];
    expect(visibleStoreNav(canOf(kitchen), session({ rooms: false, dining: false, permissions: kitchen }))).toEqual([]);
    // 钟房、收银的岗位客房功能没开也有
    for (const perm of ['technician.dispatch', 'frontdesk.checkout', 'room.operate'] as Permission[]) {
      const perms: Permission[] = ['room.housekeep', perm];
      expect(visibleStoreNav(canOf(perms), session({ rooms: false, permissions: perms })).flatMap((d) => d.items.map((i) => i.label))).toContain('康美养生');
    }
    expect(storeDomainOf('/crm/room-center')).toBe('kangmei');
    expect(storePageOf('/crm/room-center')?.label).toBe('康美养生');
    expect(storeDomainOf('/crm/room-arrange')).toBe('arrange');
    expect(storeDomainOf('/crm/leisure')).toBe('leisure');
    expect(storeDomainOf('/crm/leisure/rooms')).toBe('leisure');
    // 只有管家职责的后勤：会员这一组只剩「管家」，加上所有岗位都能看的导览（差评公示已迁至 WCP 应用工作台）
    const concierge: Permission[] = ['concierge.read', 'guide.view'];
    const nav = visibleStoreNav(canOf(concierge), session({ permissions: concierge }));
    expect(nav.map((d) => [d.label, d.items.map((i) => i.label)])).toEqual([
      ['会员', ['管家']],
      ['设置', ['导览']],
    ]);
    // 他店查询：没有会员查看权限、有「查会员档阶」的看到「会员查询」，看得到会员的不另显示
    const lookup: Permission[] = ['member.lookup'];
    expect(visibleStoreNav(canOf(lookup), session({ permissions: lookup })).flatMap((d) => d.items.map((i) => i.label))).toEqual(['会员查询']);
    const both: Permission[] = ['member.lookup', 'member.read'];
    expect(visibleStoreNav(canOf(both), session({ permissions: both })).flatMap((d) => d.items.map((i) => i.label))).toEqual(['会员']);
  });
  await step('子页面按自己的入口准入：休闲娱乐的房间不落到「休闲娱乐」开单页的权限上；每个入口自己的地址都认到自己（Codex 审查 #354）', () => {
    expect(storePageOf('/crm/leisure/rooms')?.to).toBe('/crm/leisure/rooms');
    expect(storePageOf('/crm/leisure')?.to).toBe('/crm/leisure');
    // 没有开单权限、看得到「休闲娱乐」入口的岗位（打扫、派钟、收银、水吧果吧点单）点进去不被送回首页；开单的也进得去（从页头「房间」过来）
    for (const perm of ['room.housekeep', 'technician.dispatch', 'frontdesk.checkout', 'dining.orderWater', 'dining.orderFruit', 'room.operate'] as Permission[]) {
      expect(storePageDenied('/crm/leisure/rooms', canOf([perm])), perm).toBe(false);
    }
    // 台位页：开单的进得去；店主 2026-12-15 起只能打扫的也进得去（收拾、报修台位），侧栏上照旧只有「房间」那一个；看不了房态的岗位两页都进不去
    expect(storePageDenied('/crm/leisure', canOf(['room.housekeep']))).toBe(false);
    expect(storePageDenied('/crm/leisure', canOf(['room.operate']))).toBe(false);
    expect(storePageDenied('/crm/leisure', canOf(['technician.dispatch']))).toBe(true);
    expect(visibleStoreNav(canOf(['room.housekeep']), session({ permissions: ['room.housekeep'] })).flatMap((d) => d.items.map((i) => i.to))).not.toContain('/crm/leisure');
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
  await step('地址属于哪一组：子页面也算；会员工作台只认「/crm」（店主 2026-11-24 起 CRM 在 /crm 下面）；改密码这类不属于任何一组', () => {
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
  await step('两个台的入口按各自的权限（YB2）；只有菜品权限、进不了餐饮的看到「菜品」（CP7），都在对的组里', () => {
    const cashierOnly: Permission[] = ['frontdesk.read', 'frontdesk.checkout'];
    // 只有结账的：看得到收银台，没有发卡台（结账权限另外还带出餐饮、客房的看账单）
    const cashierItems = visibleStoreNav(canOf(cashierOnly), session({ permissions: cashierOnly })).flatMap((d) => d.items.map((i) => i.label));
    expect(cashierItems).toContain('收银台');
    expect(cashierItems).not.toContain('发卡台');
    // 8.3.36（I10）：柜况是发卡台的页签；看不到发卡台但有柜况权限（frontdesk.lockers，店主 2026-12-27 权限收敛）的主导航照旧有「柜况」，进的是那个页签，归前台这一组
    const cashierNoLocker = visibleStoreNav(canOf(cashierOnly), session({ permissions: cashierOnly }));
    expect(cashierNoLocker.flatMap((d) => d.items).find((i) => i.label === '柜况')).toBeUndefined();
    const cashierWithLocker: Permission[] = ['frontdesk.read', 'frontdesk.checkout', 'frontdesk.lockers'];
    const cashierNav = visibleStoreNav(canOf(cashierWithLocker), session({ permissions: cashierWithLocker }));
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

describe('差评公示迁至 WCP 应用工作台（2026-12-15，KF22，docs/CS_REVIEWS.md）', () => {
  it('差评评查与差评公示不再占 CRM 侧栏；只有 csReview.manage 的账号通过 WCP 应用工作台进入，不影响普通员工的 CRM 入口', () => {
    const staff: Permission[] = ['guide.view'];
    const nav = visibleStoreNav(canOf(staff), session({ permissions: staff }));
    expect(nav.map((d) => [d.label, d.items.map((i) => i.label)])).toEqual([['设置', ['导览']]]);
    expect(nav.flatMap((d) => d.items).filter(isStoreWorkPage)).toEqual([]);
    const cs: Permission[] = ['guide.view', 'csReview.manage'];
    expect(visibleAdminSections(canOf(cs), [])).toEqual(['apps', 'csReviews']);
    expect(storePageOf('/crm/cs-reviews')).toBeNull();
    expect(storePageOf('/crm/cs-board')).toBeNull();
  });
});

test('8.1.37：只有「餐饮台账」也进得了餐饮（Codex 审查 f260ca3）', async ({ step }) => {
  // 重点观察：技师组 1280 × 720 不用滚动；来源 PR #355 视口冒烟（小屏电脑主导航多出一项要滚动）
  await step('包房终端不占技师组的一行：看得到技师管理的从它的页头进；只来响应呼叫的岗位侧栏留一个入口；地址按自己的权限准入、属于技师组', () => {
    for (const perms of [OWNER, ['technician.dispatch'], ['technician.manage']] as Permission[][]) {
      const tech = visibleStoreNav(canOf(perms), session({ permissions: perms })).find((d) => d.key === 'technicians');
      expect(tech?.items.map((i) => i.to) ?? [], perms.join('+')).not.toContain('/crm/room-terminals');
      expect(storePageDenied('/crm/room-terminals', canOf(perms)), perms.join('+')).toBe(false);
    }
    expect(storeDomainOf('/crm/room-terminals')).toBe('technicians');
    // 进不了技师管理、要来响应呼叫的岗位（康美部 room.arrange / room.dispatch）：侧栏留这一个入口，进得去；
    // 店主 2026-12-30 收窄准入：frontdesk.operate / room.operate 不再露出包房终端（前厅/餐饮/男宾/女宾均无入口）
    for (const perms of [['room.arrange'], ['room.dispatch']] as Permission[][]) {
      const tech = visibleStoreNav(canOf(perms), session({ permissions: perms })).find((d) => d.key === 'technicians');
      expect(
        tech?.items.map((i) => i.to),
        perms.join('+'),
      ).toEqual(['/crm/room-terminals']);
      expect(storePageDenied('/crm/room-terminals', canOf(perms)), perms.join('+')).toBe(false);
    }
    for (const perms of [['room.operate'], ['frontdesk.operate'], ['technician.board'], ['frontdesk.read'], ['room.housekeep']] as Permission[][]) {
      const tech = visibleStoreNav(canOf(perms), session({ permissions: perms })).find((d) => d.key === 'technicians');
      expect(tech?.items.map((i) => i.to) ?? [], perms.join('+')).not.toContain('/crm/room-terminals');
      expect(storePageDenied('/crm/room-terminals', canOf(perms)), perms.join('+')).toBe(true);
    }
  });
  await step('只给 dining.ledger：主导航有「餐饮」；什么都没有的没有', () => {
    const only = ['dining.ledger'] as Permission[];
    const nav = visibleStoreNav(canOf(only), session({ permissions: only }));
    expect(nav.flatMap((d) => d.items.map((i) => i.to))).toContain('/crm/dining');
    const none = [] as Permission[];
    expect(visibleStoreNav(canOf(none), session({ permissions: none })).flatMap((d) => d.items.map((i) => i.to))).not.toContain('/crm/dining');
  });
});

test('技师预约挪到钟房（店主 2026-12-14《技师预约功能需求》，docs/TECH_1213.md 第 10 节，TB1–TB2、TB5）', async ({ step }) => {
  await step('技师组里排在候钟大屏（原上钟轮播）与技师管理之间；地址属于技师组、按「技师预约」准入；技师功能没开不显示', () => {
    const perms: Permission[] = [...OWNER, 'booking.technician'];
    const tech = visibleStoreNav(canOf(perms), session({ permissions: perms })).find((d) => d.key === 'technicians')!;
    expect(tech.items.map((i) => i.label)).toEqual(['钟房', '上钟播报', '泡池', '候钟大屏', '技师预约', '技师管理']);
    expect(tech.items.find((i) => i.label === '技师预约')!.to).toBe('/crm/tech-bookings');
    // 打开页面（两个页签）侧栏停在技师组、「技师预约」是当前项，不再落到前台组的「预约」
    for (const path of ['/crm/tech-bookings', '/crm/tech-bookings/query']) {
      expect(storeDomainOf(path), path).toBe('technicians');
      expect(storePageOf(path)?.label, path).toBe('技师预约');
    }
    // 前台「预约」照旧在前台组，只剩派对房、客房（TB5：技师预约从那里撤掉）
    expect(storeDomainOf('/crm/bookings')).toBe('frontdesk');
    expect(storePageOf('/crm/bookings')?.label).toBe('预约');
    // 准入：要「技师预约」；只有派对房、客房的「预约」进不去
    expect(storePageDenied('/crm/tech-bookings', canOf(['booking.technician']))).toBe(false);
    expect(storePageDenied('/crm/tech-bookings/query', canOf(['booking.manage', 'technician.dispatch']))).toBe(true);
    // 没有「技师预约」的钟房岗位（保健部员工的默认）看不到这一项
    const staff: Permission[] = ['technician.dispatch', 'technician.announce', 'technician.board'];
    expect(
      visibleStoreNav(canOf(staff), session({ permissions: staff }))
        .flatMap((d) => d.items)
        .map((i) => i.to),
    ).not.toContain('/crm/tech-bookings');
    // 技师功能没开：技师组整组不显示，这一项也没有
    expect(
      visibleStoreNav(canOf(perms), session({ technicians: false, permissions: perms }))
        .flatMap((d) => d.items)
        .map((i) => i.to),
    ).not.toContain('/crm/tech-bookings');
  });
  await step('保健部负责人默认看得到、员工默认看不到（TB2，迁移 976）', () => {
    const lead = positionDefaults('wellness.lead', ALL_PERMISSIONS);
    const staff = positionDefaults('wellness.staff', ALL_PERMISSIONS);
    expect(lead).toContain('booking.technician');
    expect(staff).not.toContain('booking.technician');
    const leadNav = visibleStoreNav(canOf(lead), session({ permissions: lead })).find((d) => d.key === 'technicians')!;
    expect(leadNav.items.map((i) => i.to)).toContain('/crm/tech-bookings');
    expect(storePageDenied('/crm/tech-bookings', canOf(lead))).toBe(false);
    expect(storePageDenied('/crm/tech-bookings', canOf(staff))).toBe(true);
  });
  await step('前台「预约」只要「预约」权限：只有「技师预约」的（保健部负责人）前台组里没有「预约」、进不去（TB5）', () => {
    const lead = positionDefaults('wellness.lead', ALL_PERMISSIONS);
    expect(lead).not.toContain('booking.manage');
    const items = visibleStoreNav(canOf(lead), session({ permissions: lead })).flatMap((d) => d.items);
    expect(items.map((i) => i.to)).not.toContain('/crm/bookings');
    expect(items.map((i) => i.to)).toContain('/crm/tech-bookings');
    expect(storePageDenied('/crm/bookings', canOf(['booking.technician']))).toBe(true);
    expect(storePageDenied('/crm/bookings', canOf(['booking.manage']))).toBe(false);
    // 前厅部负责人与员工（店主 2026-12-30，迁移 1188）：前台组「预约」与技师组「技师预约」都在，且技师组仅剩「技师预约」一项
    for (const key of ['front.lead', 'front.staff'] as const) {
      const front = positionDefaults(key, ALL_PERMISSIONS);
      const frontNav = visibleStoreNav(canOf(front), session({ permissions: front }));
      const frontItems = frontNav.flatMap((d) => d.items);
      const frontPaths = frontItems.map((i) => i.to);
      const techGroup = frontNav.find((d) => d.key === 'technicians');
      const techPaths = techGroup?.items.map((i) => i.to);
      expect(frontPaths, key).toEqual(expect.arrayContaining(['/crm/bookings', '/crm/tech-bookings']));
      expect(techPaths, key).toEqual(['/crm/tech-bookings']);
      for (const blocked of ['/crm/clockroom', '/crm/announcer', '/crm/pool', '/crm/tech-board', '/crm/technicians', '/crm/room-terminals']) {
        expect(storePageDenied(blocked, canOf(front)), `${key} ${blocked}`).toBe(true);
      }
      expect(storePageDenied('/crm/tech-bookings', canOf(front)), key).toBe(false);
    }
    // 餐饮部不再露出「技师」组；男宾/女宾部「技师」组只剩「泡池」
    for (const key of ['dining.lead', 'dining.staff'] as const) {
      const perms = positionDefaults(key, ALL_PERMISSIONS);
      const nav = visibleStoreNav(canOf(perms), session({ permissions: perms }));
      const techGroup = nav.find((d) => d.key === 'technicians');
      expect(techGroup, key).toBeUndefined();
      expect(storePageDenied('/crm/room-terminals', canOf(perms)), key).toBe(true);
    }
    for (const key of ['male.lead', 'male.staff', 'female.lead', 'female.staff'] as const) {
      const perms = positionDefaults(key, ALL_PERMISSIONS);
      const nav = visibleStoreNav(canOf(perms), session({ permissions: perms }));
      const techGroup = nav.find((d) => d.key === 'technicians');
      const techPaths = techGroup?.items.map((i) => i.to);
      expect(techPaths, key).toEqual(['/crm/pool']);
      expect(storePageDenied('/crm/room-terminals', canOf(perms)), key).toBe(true);
    }
  });
});

test('康美部用「项目安排」（店主 2026-12-15，docs/CRM_ROOM_FLOW.md 第 55 节，RF85、RF89）', async ({ step }) => {
  const items = (perms: Permission[], over: Parameters<typeof session>[0] = {}) => visibleStoreNav(canOf(perms), session({ permissions: perms, ...over })).flatMap((d) => d.items.map((i) => i.to));

  await step('康美部负责人、员工默认有「项目安排」与「看平面图」，无前台与挂账权限，侧栏有项目安排、无发卡台和钟房；地址按自己的权限准入', () => {
    for (const key of ['kangmei.lead', 'kangmei.staff'] as const) {
      const perms = positionDefaults(key, ALL_PERMISSIONS);
      expect(perms, key).toEqual(expect.arrayContaining(['room.arrange', 'room.map', 'room.dispatch', 'room.session']));
      expect(perms, key).not.toContain('technician.dispatch');
      expect(perms, key).not.toContain('frontdesk.read');
      expect(perms, key).not.toContain('frontdesk.operate');
      expect(perms, key).not.toContain('frontdesk.correct');
      expect(items(perms), key).toContain('/crm/room-arrange');
      expect(items(perms), key).not.toContain('/crm/clockroom');
      expect(items(perms), key).not.toContain('/crm/frontdesk');
      expect(storePageDenied('/crm/room-arrange', canOf(perms)), key).toBe(false);
      expect(storePageDenied('/crm/clockroom', canOf(perms)), key).toBe(true);
      expect(storePageDenied('/crm/frontdesk', canOf(perms)), key).toBe(true);
    }
  });
  await step('后台去掉「项目安排」或技师功能没开的，都没有入口；有「项目安排」不依赖前台操作；有钟房派钟的仍需配合前台操作', () => {
    const kangmei = positionDefaults('kangmei.staff', ALL_PERMISSIONS);
    const noArrange = kangmei.filter((p) => p !== 'room.arrange');
    expect(items(noArrange)).not.toContain('/crm/room-arrange');
    expect(storePageDenied('/crm/room-arrange', canOf(noArrange))).toBe(true);
    expect(items(kangmei, { technicians: false })).not.toContain('/crm/room-arrange');
    const clock: Permission[] = ['technician.dispatch', 'frontdesk.operate'];
    expect(items(clock)).toContain('/crm/room-arrange');
    expect(items(['technician.dispatch'])).not.toContain('/crm/room-arrange');
    // 保健部员工本来就能用（钟房派钟 + 前台操作），不靠新的一项；前厅部员工 2026-12-30 移除钟房派钟后不再有项目安排入口
    const wellness = positionDefaults('wellness.staff', ALL_PERMISSIONS);
    expect(wellness).not.toContain('room.arrange');
    expect(items(wellness)).toContain('/crm/room-arrange');
    const front = positionDefaults('front.staff', ALL_PERMISSIONS);
    expect(front).not.toContain('room.arrange');
    expect(front).not.toContain('technician.dispatch');
    expect(items(front)).not.toContain('/crm/room-arrange');
    expect(storePageDenied('/crm/room-arrange', canOf(front))).toBe(true);
  });
});

test('退储值审批：新的退款规则到了启用日才在侧栏出现，要有退储值、核对或批准的权限', () => {
  const shown = (from: string | null, perm: string) => {
    const session = { permissions: [perm], rules: { walletLotsFrom: from }, today: '2027-01-10' } as unknown as Parameters<typeof visibleStoreNav>[1];
    return visibleStoreNav((p) => p === perm, session)
      .flatMap((d) => d.items)
      .some((i) => i.to === '/crm/refund-requests');
  };
  expect(['2027-01-10', '2027-01-11', null].map((from) => shown(from, 'memberRefund.review'))).toEqual([true, false, false]);
  expect(shown('2027-01-10', 'memberRefund.approve')).toBe(true);
  // 收银员：批准以后在这一页办理，地址不能被门店外壳拦回去
  expect(shown('2027-01-10', 'member.refund')).toBe(true);
  expect(storePageDenied('/crm/refund-requests', (p) => p === 'member.refund')).toBe(false);
  expect(shown('2027-01-10', 'member.read')).toBe(false);
});
