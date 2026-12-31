// 三个板块按部门分（店主 2026-12-15，docs/CRM_ROOM_FLOW.md 第 57 节）：康美养生（含项目安排）给康美部、保健部，
// 餐饮给餐饮部、出品部，休闲娱乐给娱乐部；店主、店总、总裁、总经办、技术支持部看全部。只管侧栏与登录后落到哪一页，
// 页面地址照旧按权限准入（康美部在房间里点「点单」要进点单页）。
import { expect } from 'vitest';
import { test } from './steps';
import { ALL_PERMISSIONS, type Permission } from '../src/shared/permissions';
import { LINED_DEPARTMENTS, positionDefaults, type PositionKey } from '../src/shared/positions';
import { DEPT_SECTIONS, sectionAllowed, type DeptSection } from '../src/shared/store-sections';
import { storePageDenied, visibleStoreNav } from '../src/client/components/storeNav';
import { deptStoreHome } from '../src/client/lib/landing';

type Session = Parameters<typeof visibleStoreNav>[1];
type Staff = { role: string; position: PositionKey | null; duties: string[] };

const staff = (position: PositionKey | null, over: Partial<Staff> = {}): Staff => ({ role: 'clerk', position, duties: [], ...over });
const sections = (s: Staff) => DEPT_SECTIONS.filter((x) => sectionAllowed(s, x));
const canOf = (perms: readonly Permission[]) => (p: Permission) => perms.includes(p);
const session = (s: Staff, perms: readonly Permission[]): Session => ({ technicians: true, dining: true, rooms: true, permissions: perms, staff: s }) as unknown as Session;

/** 这个岗位（默认权限）侧栏上三个板块的入口 */
function navOf(s: Staff, perms: readonly Permission[]): string[] {
  const shown = visibleStoreNav(canOf(perms), session(s, perms)).flatMap((d) => d.items.map((i) => i.to));
  return ['/crm/dining', '/crm/room-center', '/crm/room-arrange', '/crm/leisure', '/crm/leisure/rooms'].filter((to) => shown.includes(to));
}
const defaults = (key: Exclude<PositionKey, 'president'>) => positionDefaults(key, ALL_PERMISSIONS);

test('哪个板块归哪个部门', async ({ step }) => {
  await step('看全部的：店主、店总（旧岗位）、总裁、总经办、技术支持部', () => {
    const all: DeptSection[] = ['kangmei', 'leisure', 'dining'];
    expect(sections(staff(null, { role: 'owner' }))).toEqual(all);
    expect(sections(staff(null, { role: 'store_manager' }))).toEqual(all);
    // 店主账号即使选了一个部门的岗位也照样看全部
    expect(sections(staff('kangmei.lead', { role: 'owner' }))).toEqual(all);
    for (const p of ['president', 'gmo', 'tech.lead', 'tech.staff'] as PositionKey[]) expect(sections(staff(p)), p).toEqual(all);
  });
  await step('内置部门只看自己的；负责人与员工一样', () => {
    const table: [PositionKey, DeptSection[]][] = [
      ['kangmei.staff', ['kangmei']],
      ['kangmei.lead', ['kangmei']],
      ['wellness.staff', ['kangmei']],
      ['wellness.lead', ['kangmei']],
      ['ent.staff', ['leisure', 'dining']],
      ['ent.lead', ['leisure', 'dining']],
      ['dining.staff', ['dining']],
      ['dining.lead', ['dining']],
      ['kitchen.staff', ['dining']],
      ['kitchen.lead', ['dining']],
      ['front.staff', []],
      ['front.lead', []],
      ['male.staff', []],
      ['female.staff', []],
      ['eng.staff', []],
      ['finance.lead', []],
    ];
    for (const [p, want] of table) expect(sections(staff(p)), p).toEqual(want);
  });
  await step('没有新岗位的老账号：带「康美部」职责的按康美部；其余、专用账号、自建部门不按部门分', () => {
    expect(sections(staff(null, { duties: ['kangmei'] }))).toEqual(['kangmei']);
    expect(sections(staff(null))).toEqual(['kangmei', 'leisure', 'dining']);
    expect(sections(staff(null, { role: 'room_terminal' }))).toEqual(['kangmei', 'leisure', 'dining']);
    expect(sections(staff('xabcdefghi.staff' as PositionKey))).toEqual(['kangmei', 'leisure', 'dining']);
    // 选了新岗位的按岗位，不再看老的职责
    expect(sections(staff('ent.staff', { duties: ['kangmei'] }))).toEqual(['leisure', 'dining']);
  });
});

test('侧栏（各岗位的默认权限）', async ({ step }) => {
  await step('康美部：有康美养生、项目安排，没有餐饮、休闲娱乐（店主：休闲娱乐是娱乐部的东西）', () => {
    for (const key of ['kangmei.staff', 'kangmei.lead'] as const) expect(navOf(staff(key), defaults(key)), key).toEqual(['/crm/room-center', '/crm/room-arrange']);
    // 老账号带康美部职责的一样（权限照康美部员工）
    expect(navOf(staff(null, { duties: ['kangmei'] }), defaults('kangmei.staff'))).toEqual(['/crm/room-center', '/crm/room-arrange']);
  });
  await step('娱乐部有休闲娱乐与「水吧果吧」入口（并有 CRM 设置进商品管理）；餐饮部、出品部只有餐饮（有那一页的权限才有）', () => {
    const ent = navOf(staff('ent.staff'), defaults('ent.staff'));
    expect(ent).toEqual(['/crm/dining', '/crm/leisure']);
    const entNav = visibleStoreNav(canOf(defaults('ent.staff')), session(staff('ent.staff'), defaults('ent.staff')));
    const diningDomain = entNav.find((d) => d.key === 'dining')!;
    expect(diningDomain.label).toBe('水吧果吧');
    expect(diningDomain.items.map((i) => [i.label, i.to])).toEqual([['水吧果吧', '/crm/dining']]);
    expect(entNav.flatMap((d) => d.items.map((i) => i.to))).toContain('/admin');
    expect(navOf(staff('dining.staff'), defaults('dining.staff'))).toEqual(['/crm/dining']);
    const diningNav = visibleStoreNav(canOf(defaults('dining.staff')), session(staff('dining.staff'), defaults('dining.staff')));
    expect(diningNav.find((d) => d.key === 'dining')!.label).toBe('餐饮');
    for (const key of ['kitchen.staff', 'kitchen.lead'] as const) expect(navOf(staff(key), defaults(key)), key).not.toContain('/crm/room-center');
  });
  await step('同样的权限，店主看全部；不带员工的会话（只给权限的用例）不按部门分', () => {
    const perms = ALL_PERMISSIONS;
    const all = ['/crm/dining', '/crm/room-center', '/crm/room-arrange', '/crm/leisure'];
    expect(navOf(staff(null, { role: 'owner' }), perms)).toEqual(expect.arrayContaining(all));
    expect(navOf(staff('kangmei.staff'), perms)).toEqual(['/crm/room-center', '/crm/room-arrange']);
    const bare = visibleStoreNav(canOf(perms), { technicians: true, dining: true, rooms: true, permissions: perms } as unknown as Session).flatMap((d) => d.items.map((i) => i.to));
    expect(bare).toEqual(expect.arrayContaining(all));
  });
  await step('只是侧栏不显示：地址照旧按权限准入（康美部在房间里点单进点单页、餐饮页不被送回首页）', () => {
    const kangmei = defaults('kangmei.staff');
    expect(navOf(staff('kangmei.staff'), kangmei)).not.toContain('/crm/dining');
    expect(storePageDenied('/crm/dining', canOf(kangmei))).toBe(false);
    expect(storePageDenied('/crm/dining/order', canOf(kangmei))).toBe(false);
    // 带上岗位所在的部门也一样：康美部不在「连地址也不进」的名单上
    expect(storePageDenied('/crm/dining/order', canOf(kangmei), staff('kangmei.staff'))).toBe(false);
  });
});

test('连地址也不进的板块（店主 2026-12-16，docs/POSITIONS_V8118.md 第 6 节）', async ({ step }) => {
  const ROOM_PAGES = ['/crm/room-center', '/crm/room-arrange', '/crm/leisure', '/crm/leisure/rooms'];
  await step('男宾部、女宾部：房态几页都不进（有权限也回首页）；发卡台、泡池、点单照旧', () => {
    for (const key of ['male.staff', 'male.lead', 'female.staff', 'female.lead'] as const) {
      const perms = defaults(key);
      expect(navOf(staff(key), perms), key).toEqual([]);
      for (const to of ROOM_PAGES) {
        expect(storePageDenied(to, canOf(perms), staff(key)), `${key} ${to}`).toBe(true);
        // 给了全部权限也一样
        expect(storePageDenied(to, canOf(ALL_PERMISSIONS), staff(key)), `${key} ${to} 全部权限`).toBe(true);
      }
      expect(storePageDenied('/crm/pool', canOf(perms), staff(key)), `${key} 泡池`).toBe(false);
      expect(storePageDenied('/crm/clockroom', canOf(perms), staff(key)), `${key} 钟房`).toBe(true);
      const shown = visibleStoreNav(canOf(perms), session(staff(key), perms)).flatMap((d) => d.items.map((i) => i.to));
      expect(shown, key).toContain('/crm/pool');
      expect(shown, key).not.toContain('/crm/clockroom');
    }
  });
  await step('娱乐部：不进康美养生、项目安排；休闲娱乐与钟房照旧', () => {
    for (const key of ['ent.staff', 'ent.lead'] as const) {
      const perms = defaults(key);
      for (const to of ['/crm/room-center', '/crm/room-arrange']) {
        expect(storePageDenied(to, canOf(perms), staff(key)), `${key} ${to}`).toBe(true);
        expect(storePageDenied(to, canOf(ALL_PERMISSIONS), staff(key)), `${key} ${to} 全部权限`).toBe(true);
      }
      expect(storePageDenied('/crm/leisure', canOf(perms), staff(key)), `${key} 休闲娱乐`).toBe(false);
      expect(storePageDenied('/crm/clockroom', canOf(perms), staff(key)), `${key} 钟房`).toBe(false);
    }
  });
  await step('看全部的、别的部门、老账号、自建部门不受限：只按权限', () => {
    for (const s of [staff(null, { role: 'owner' }), staff('gmo'), staff('tech.staff'), staff('front.lead'), staff('kangmei.staff'), staff(null), staff('xabcdefghi.staff' as PositionKey)])
      for (const to of ROOM_PAGES) expect(storePageDenied(to, canOf(ALL_PERMISSIONS), s), `${s.position ?? s.role} ${to}`).toBe(false);
    // 店主账号选了男宾部的岗位也照样都进
    expect(storePageDenied('/crm/room-center', canOf(ALL_PERMISSIONS), staff('male.staff', { role: 'owner' }))).toBe(false);
  });
});

// 8.1.18 起每个岗位都能提采购需求，首页又先看「有没有 ERP 的模块」：娱乐、男女宾、餐饮、出品部直接打开 /crm 都落到「采购需求单」（试营业前排查，2026-12-31）
test('直接打开 /crm：一线部门落自己部门的门店页，别的照旧', async ({ step }) => {
  const homeOf = (key: Exclude<PositionKey, 'president'>, perms = defaults(key), features: Partial<Session> = {}) => {
    const shown = visibleStoreNav(canOf(perms), { ...session(staff(key), perms), ...features } as Session).flatMap((d) => d.items.map((i) => i.to));
    return deptStoreHome(key, shown);
  };
  await step('默认权限：娱乐落休闲娱乐，餐饮、出品落餐饮，男宾、女宾落发卡台（和门户点进去的一样）；落的那一页自己进得去', () => {
    const want: Record<string, string> = { ent: '/crm/leisure', dining: '/crm/dining', kitchen: '/crm/dining', male: '/crm/frontdesk', female: '/crm/frontdesk' };
    for (const dept of LINED_DEPARTMENTS)
      for (const level of ['lead', 'staff'] as const) {
        const key = `${dept}.${level}` as Exclude<PositionKey, 'president'>;
        const home = homeOf(key);
        expect(home, key).toBe(want[dept] ?? null);
        if (home) expect(storePageDenied(home, canOf(defaults(key)), staff(key)), `${key} ${home}`).toBe(false);
      }
  });
  await step('这一页被收回、或者这家店没开这个功能：落下一个；都没有的不管，照旧往下走', () => {
    const without = (key: Exclude<PositionKey, 'president'>, drop: RegExp) => defaults(key).filter((p) => !drop.test(p));
    expect(homeOf('ent.staff', without('ent.staff', /^room\./))).toBe('/crm/dining');
    expect(homeOf('male.staff', without('male.staff', /^frontdesk\./))).toBe('/crm/pool');
    expect(homeOf('dining.staff', defaults('dining.staff'), { dining: false } as Partial<Session>)).toBeNull();
    expect(homeOf('dining.staff', [])).toBeNull();
  });
  await step('没有岗位的老账号、总经办、自建部门：不归这一条', () => {
    for (const p of [null, undefined, '', 'gmo', 'president', 'xabcdefghi.staff', 'finance.keeper'])
      expect(deptStoreHome(p, ['/crm/dining', '/crm/leisure', '/crm/frontdesk', '/crm/pool']), String(p)).toBeNull();
  });
});
