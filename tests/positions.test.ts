// 8.1.18 组织架构与岗位（docs/POSITIONS_V8118.md）：岗位模板按店主表格《分部门岗位职权配置》逐列核对，不要数据库。

import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { ALL_PERMISSIONS, LOCKED_PERMISSIONS, PERMISSIONS, permissionsOf, type Permission } from '../src/shared/permissions';
import { ERP_MODULES } from '../src/shared/erp';
import {
  CUSTOM_DEFAULTS,
  customPositionTitle,
  departmentName,
  hasAllPermissions,
  isPositionKey,
  LINED_DEPARTMENTS,
  ORG_DEPARTMENTS,
  OWNER_GRANTS,
  PERMISSION_COLUMN,
  POSITIONS,
  positionDefaults,
  positionLabel,
  positionOf,
  positionsOfDepartment,
  selfSelectablePositions,
  setCustomDepartmentNames,
  TABLE3_DEPARTMENTS,
  type PermissionColumn,
  type PositionKey,
} from '../src/shared/positions';

const columnsOf = (perms: readonly Permission[]) => new Set(perms.map((p) => PERMISSION_COLUMN[p]));
/** 去掉店主点名给的例外（OWNER_GRANTS）：表 3 逐列的核对只看表里的 */
const withoutOwnerGrants = (key: PositionKey, perms: readonly Permission[]) => perms.filter((p) => !(OWNER_GRANTS[key as keyof typeof OWNER_GRANTS] ?? []).includes(p));

test('组织架构（表 1）', async ({ step }) => {
  await step('总裁、总经办与十三个部门；大客户部新增；保安部、技术支持部 8.2.41 新增；客服部 2026-12-09 新增；每个部门下设负责人与员工', () => {
    expect(ORG_DEPARTMENTS.map((d) => d.name)).toEqual([
      '汤崎汤泉生活（公司）',
      '总经办',
      '人力行政部',
      '前厅部',
      '男宾部',
      '女宾部',
      '娱乐部',
      '餐饮部',
      '康美部',
      '出品部',
      '保健部',
      '工程部',
      '财务部',
      '外联部',
      '大客户部',
      '保安部',
      '技术支持部',
      '客服部',
    ]);
    expect(TABLE3_DEPARTMENTS).toHaveLength(13);
    // 另有财务部的库管（店主 2026-12-16）
    expect(POSITIONS).toHaveLength(2 + LINED_DEPARTMENTS.length * 2 + 1);
    for (const d of LINED_DEPARTMENTS.filter((x) => x !== 'tech')) {
      expect(positionOf(`${d}.lead`).level).toBe('senior');
      expect(positionOf(`${d}.staff`).level).toBe('admin');
    }
    // 不再单独设库存岗、采购岗（表 4 第 4 条）：岗位里没有
    expect(POSITIONS.some((p) => /库存|采购|仓库/.test(p.title))).toBe(false);
  });
  await step('三级管理员（表 2）：总裁 = 超级管理员；总经办成员、各部门负责人 = 高级管理员；各部门员工 = 管理员；技术支持部等同超级管理员', () => {
    expect(positionOf('president').level).toBe('super');
    expect(positionOf('president').legacyRole).toBe('owner');
    expect(positionOf('gmo').level).toBe('senior');
    expect(POSITIONS.filter((p) => p.level === 'super').map((p) => p.key)).toEqual(['president', 'tech.lead', 'tech.staff']);
    // 技术支持部不是店主：不进店主的审批组、不算「至少一位在职店主」
    expect(positionOf('tech.lead').legacyRole).not.toBe('owner');
    expect(positionOf('tech.staff').legacyRole).not.toBe('owner');
  });
});

describe('权限模板（表 3 逐列）', () => {
  test('权限分栏、部门管理与库存归属', async ({ step }) => {
    await step('每项权限都归到了八列中的一列', () => {
      for (const p of ALL_PERMISSIONS) expect(PERMISSION_COLUMN[p], p).toBeTruthy();
    });
    await step('总裁、技术支持部全部权限；别的岗位都没有「基础数据 / 价格配置」与店主专属的权限', () => {
      expect(positionDefaults('president', ALL_PERMISSIONS)).toEqual(ALL_PERMISSIONS);
      expect(positionDefaults('tech.staff', ALL_PERMISSIONS)).toEqual(ALL_PERMISSIONS);
      for (const pos of POSITIONS.filter((p) => !hasAllPermissions(p.key))) {
        // 店主点名给的例外（OWNER_GRANTS，如导入菜品表）不算：只放过那里列的几项
        const perms = withoutOwnerGrants(pos.key, positionDefaults(pos.key, ALL_PERMISSIONS));
        expect(columnsOf(perms).has('base'), pos.title).toBe(false);
        for (const l of LOCKED_PERMISSIONS) expect(perms, `${pos.title} ${l}`).not.toContain(l);
      }
    });
    await step('岗位只拿表上打了 ✔ 的那几列里的权限', () => {
      for (const pos of POSITIONS.filter((p) => !hasAllPermissions(p.key))) {
        const cols = columnsOf(withoutOwnerGrants(pos.key, positionDefaults(pos.key, ALL_PERMISSIONS)));
        for (const c of cols) expect(pos.columns, `${pos.title}：${c}`).toContain(c);
      }
    });
    await step('管理员（各部门员工）：不能审核审批、不能配置账号权限与基础数据；只有财务部员工能看本岗账务、大客户部员工能登记权益', () => {
      for (const d of TABLE3_DEPARTMENTS) {
        const cols = columnsOf(withoutOwnerGrants(`${d}.staff`, positionDefaults(`${d}.staff`, ALL_PERMISSIONS)));
        for (const c of ['approve', 'account', 'base'] as PermissionColumn[]) expect(cols.has(c), `${d}.staff ${c}`).toBe(false);
        expect(cols.has('cross'), `${d}.staff cross`).toBe(false);
        expect(cols.has('dept'), `${d}.staff dept`).toBe(d === 'finance');
        expect(cols.has('member'), `${d}.staff member`).toBe(d === 'vip');
        expect(cols.has('entry'), `${d}.staff entry`).toBe(true);
      }
    });
    await step('负责人：账号与权限配置（本部门员工）除财务部外都有；跨部门、会员与券按表', () => {
      const cross: Record<string, boolean> = {
        hr: true,
        front: true,
        male: false,
        female: false,
        ent: false,
        // 餐饮部、出品部负责人的库存范围店主 2026-12-16 收回：只看本部门的小仓
        dining: false,
        kangmei: false,
        kitchen: false,
        wellness: false,
        eng: true,
        finance: true,
        // 外联部负责人的「看成本」店主 2026-12-25 收回（DA24）
        outreach: false,
        vip: true,
      };
      const member: Record<string, boolean> = {
        hr: false,
        front: true,
        male: false,
        female: false,
        ent: false,
        dining: false,
        kangmei: true,
        kitchen: false,
        wellness: true,
        eng: false,
        finance: true,
        outreach: false,
        vip: true,
      };
      for (const d of TABLE3_DEPARTMENTS) {
        const perms = positionDefaults(`${d}.lead`, ALL_PERMISSIONS);
        expect(perms.includes('staff.dept'), `${d} staff.dept`).toBe(d !== 'finance');
        expect(perms, `${d} approval`).toContain('approval.act');
        expect(columnsOf(perms).has('cross'), `${d} cross`).toBe(cross[d]);
        expect(columnsOf(perms).has('member'), `${d} member`).toBe(member[d]);
      }
    });
    await step('采购归外联部（表 4 第 4 条）；库存、入库店主 2026-12-16 起归财务部的库管：外联部只做采购，负责人审核', () => {
      const staff = positionDefaults('outreach.staff', ALL_PERMISSIONS);
      for (const p of ['purchase.manage', 'payment.request', 'supplierReturn.answer', 'petty.use', 'costcard.price'] as Permission[]) expect(staff).toContain(p);
      const lead = positionDefaults('outreach.lead', ALL_PERMISSIONS);
      for (const p of ['inventory.read', 'inventory.approve', 'request.review', 'payable.read', 'purchase.manage', 'contract.manage'] as Permission[]) expect(lead).toContain(p);
      // 库管的活外联部都不再有
      for (const perms of [staff, lead])
        for (const p of ['inventory.operate', 'supplierReturn.create', 'linen.read', 'linen.manage', 'asset.read', 'asset.manage', 'deptStock.audit', 'inventory.void'] as Permission[])
          expect(perms, p).not.toContain(p);
      // 别的部门的员工都不能入库、采购（库管只入库、不采购）
      for (const d of LINED_DEPARTMENTS.filter((x) => x !== 'outreach' && x !== 'tech')) {
        const perms = positionDefaults(`${d}.staff`, ALL_PERMISSIONS);
        expect(perms, d).not.toContain('inventory.operate');
        expect(perms, d).not.toContain('purchase.manage');
      }
      expect(positionDefaults('finance.keeper', ALL_PERMISSIONS)).not.toContain('purchase.manage');
    });
    await step('库管是财务部另设的岗位：只有店主点名的那几项，不带财务部员工的账务，不跟着部门多拿每日用品、本部门小仓（店主 2026-12-16）', () => {
      expect(positionOf('finance.keeper')).toMatchObject({ department: 'finance', title: '库管', level: 'admin' });
      expect(positionsOfDepartment('finance')).toEqual(['finance.lead', 'finance.staff', 'finance.keeper']);
      expect([...positionDefaults('finance.keeper', ALL_PERMISSIONS)].sort()).toEqual(
        [
          'guide.view',
          'device.view',
          'print.network',
          'inventory.read',
          'inventory.operate',
          'inventory.receiptPrice',
          'supplierReturn.create',
          'request.stock',
          'linen.read',
          'linen.manage',
          'asset.read',
          'asset.manage',
          'deptStock.audit',
        ].sort(),
      );
      // 别的部门的岗位还是只有负责人、员工两个
      for (const d of LINED_DEPARTMENTS.filter((x) => x !== 'finance')) expect(positionsOfDepartment(d), d).toEqual([`${d}.lead`, `${d}.staff`]);
    });
    await step('各部门只看自己的小仓，库管及以上看所有部门与总仓（店主 2026-12-16，迁移 699）', () => {
      const holders = (perm: Permission) => POSITIONS.filter((p) => !hasAllPermissions(p.key) && positionDefaults(p.key, ALL_PERMISSIONS).includes(perm)).map((p) => p.key);
      // 表 3 的 13 个部门的负责人与员工都有本部门小仓；保安部、客服部没有
      for (const d of TABLE3_DEPARTMENTS) for (const r of ['lead', 'staff'] as const) expect(positionDefaults(`${d}.${r}`, ALL_PERMISSIONS), `${d}.${r}`).toContain('deptStock.operate');
      for (const k of ['security.lead', 'security.staff', 'cs.lead', 'cs.staff'] as const) expect(positionDefaults(k, ALL_PERMISSIONS), k).not.toContain('deptStock.operate');
      // 所有部门的小仓：库管、财务部负责人与总经办；总仓（库存台账）另有外联部（采购页要它）；成本金额库管不看，只看入库价格（店主 2026-12-25）
      expect(holders('deptStock.audit').sort()).toEqual(['finance.keeper', 'finance.lead', 'gmo']);
      expect(holders('inventory.read').sort()).toEqual(['finance.keeper', 'finance.lead', 'gmo', 'outreach.lead', 'outreach.staff']);
      for (const p of ['inventory.operate', 'inventory.receiptPrice'] as const) expect(holders(p).sort()).toEqual(['finance.keeper', 'gmo']);
      expect(holders('inventory.cost').sort()).toEqual(['finance.lead', 'gmo']);
      // 各部门的每月使用成本（店主 2026-12-25 DA9、DA24）：总经办、财务部负责人看全部；外联部负责人改成只看采购价
      expect(holders('deptCost.read').sort()).toEqual(['finance.lead', 'gmo']);
      expect(positionDefaults('outreach.lead', ALL_PERMISSIONS)).toContain('purchase.manage');
      // 核库：库管，外联部照 ES39（店主 2026-12-12「核库是采购做的」）留着
      expect(holders('request.stock').sort()).toEqual(['finance.keeper', 'gmo', 'outreach.lead', 'outreach.staff']);
      const keeper = positionDefaults('finance.keeper', ALL_PERMISSIONS);
      for (const p of ['inventory.cost', 'inventory.void', 'inventory.export', 'deptStock.operate', 'costcard.daily', 'expense.read', 'payable.read'] as Permission[])
        expect(keeper, p).not.toContain(p);
      // 自建部门（人事新建的）负责人与员工也有本部门小仓
      expect(positionDefaults('xlaundryaa.lead', ALL_PERMISSIONS)).toContain('deptStock.operate');
      expect(positionDefaults('xlaundryaa.staff', ALL_PERMISSIONS)).toContain('deptStock.operate');
    });
    await step('男宾部、女宾部看泡池不看房态；娱乐部有钟房与房态（店主 2026-12-16，迁移 699）', () => {
      for (const d of ['male', 'female'] as const)
        for (const r of ['lead', 'staff'] as const) {
          const perms = positionDefaults(`${d}.${r}`, ALL_PERMISSIONS);
          expect(perms, `${d}.${r}`).toContain('technician.pool');
          expect(perms, `${d}.${r}`).not.toContain('room.housekeep');
          expect(perms, `${d}.${r}`).not.toContain('technician.dispatch');
          expect(perms, `${d}.${r}`).toContain('frontdesk.operate');
        }
      for (const r of ['lead', 'staff'] as const) {
        const perms = positionDefaults(`ent.${r}`, ALL_PERMISSIONS);
        expect(perms, `ent.${r}`).toContain('room.housekeep');
        expect(perms, `ent.${r}`).toContain('technician.dispatch');
      }
    });
    await step('前厅部技师板块仅保留并向员工开放「技师预约」，其余技师权限全部移除（店主 2026-12-30，迁移 1188）', () => {
      for (const key of ['front.lead', 'front.staff'] as const) {
        const perms = positionDefaults(key, ALL_PERMISSIONS);
        expect(perms, key).toContain('booking.technician');
        for (const removed of [
          'technician.dispatch',
          'technician.announce',
          'technician.board',
          'technician.pool',
          'technician.manage',
          'technician.performance',
          'technician.voidLate',
          'technician.phone',
        ] as Permission[]) {
          expect(perms, `${key} ${removed}`).not.toContain(removed);
        }
      }
      // 旧岗位规则不受影响
      expect(permissionsOf({ role: 'clerk', position: null })).toContain('technician.dispatch');
      expect(permissionsOf({ role: 'duty_manager', position: null })).toEqual(expect.arrayContaining(['technician.dispatch', 'technician.voidLate', 'technician.phone', 'booking.technician']));
    });
  });

  test('岗位确认、出品口退菜与跨部门权限', async ({ step }) => {
    await step('入库、采购、负责人确认的岗位都看得到库存（ERP 的库存、采购页要先有「查看库存与物资单据」）', () => {
      for (const pos of POSITIONS) {
        const perms = positionDefaults(pos.key, ALL_PERMISSIONS);
        if (perms.some((p) => ['inventory.operate', 'purchase.manage', 'inventory.approve'].includes(p))) expect(perms, pos.title).toContain('inventory.read');
      }
    });
    await step('能登记布草的岗位都看得到对应的页面（页面与列表接口要「看」那一项，Codex 审查 036b336）；备用金申用一项就能进申用页（8.1.42）', () => {
      for (const pos of POSITIONS) {
        const perms = positionDefaults(pos.key, ALL_PERMISSIONS);
        if (perms.includes('linen.manage')) expect(perms, pos.title).toContain('linen.read');
      }
      expect(ERP_MODULES.expenses.perms).toContain('petty.use');
      // 原来零采备用金的两项不再有（迁移 340 改成 petty.use）
      expect(ALL_PERMISSIONS.some((p) => p.startsWith('pool.'))).toBe(false);
      expect(positionDefaults('outreach.staff', ALL_PERMISSIONS)).toContain('petty.use');
    });
    await step('退菜按出品口（8.1.17）跟着下单：能在哪个出品口下单就能退哪个出品口的菜；康美部支持餐厅点单/退菜（店主 2026-12-19，迁移 1033）', () => {
      for (const pos of POSITIONS.filter((p) => p.key !== 'president')) {
        const perms = positionDefaults(pos.key, ALL_PERMISSIONS);
        for (const [order, voids] of [
          ['dining.orderRestaurant', 'dining.voidRestaurant'],
          ['dining.orderWater', 'dining.voidWater'],
          ['dining.orderFruit', 'dining.voidFruit'],
          ['dining.orderRestaurantDrinks', 'dining.voidRestaurantDrinks'],
        ] as [Permission, Permission][])
          expect(perms.includes(voids), `${pos.title} ${voids}`).toBe(perms.includes(order));
      }
      for (const key of ['kangmei.lead', 'kangmei.staff'] as const) {
        const perms = positionDefaults(key, ALL_PERMISSIONS);
        expect(perms, key).toEqual(expect.arrayContaining(['dining.orderRestaurant', 'dining.voidRestaurant', 'dining.orderWater', 'dining.voidWater', 'dining.orderFruit', 'dining.voidFruit']));
        expect(perms, key).not.toContain('frontdesk.read');
        expect(perms, key).not.toContain('frontdesk.operate');
        expect(perms, key).not.toContain('frontdesk.correct');
      }
    });
    await step('娱乐部在餐厅只点、只退酒水（店主 2026-12-31，迁移 1198）：不带整个餐厅的下单、退菜；别的岗位一项不动，也不带「仅酒水」', () => {
      const drinks: Permission[] = ['dining.orderRestaurantDrinks', 'dining.voidRestaurantDrinks'];
      const whole: Permission[] = ['dining.orderRestaurant', 'dining.voidRestaurant'];
      for (const key of ['ent.lead', 'ent.staff'] as const) {
        const perms = positionDefaults(key, ALL_PERMISSIONS);
        expect(perms, key).toEqual(
          expect.arrayContaining([...drinks, 'dining.order', 'dining.orderWater', 'dining.orderFruit', 'dining.voidWater', 'dining.voidFruit', 'dining.kitchen', 'room.operate']),
        );
        for (const p of [...whole, 'dish.restaurant'] as Permission[]) expect(perms, `${key} ${p}`).not.toContain(p);
      }
      const holders = (perm: Permission) => POSITIONS.filter((p) => !hasAllPermissions(p.key) && positionDefaults(p.key, ALL_PERMISSIONS).includes(perm)).map((p) => p.key);
      for (const p of drinks) expect(holders(p).sort(), p).toEqual(['ent.lead', 'ent.staff']);
      for (const key of ['male.lead', 'male.staff', 'female.lead', 'female.staff', 'front.staff', 'dining.staff', 'kangmei.staff', 'gmo'] as const)
        expect(positionDefaults(key, ALL_PERMISSIONS), key).toEqual(expect.arrayContaining(whole));
      // 旧岗位里只有店主：店里从收银、平板上去掉了「在餐厅下单」的，不会又从「仅酒水」点到餐厅的酒水
      for (const p of drinks) expect(PERMISSIONS[p].roles, p).toEqual(['owner']);
    });
    await step('能点单的岗位除康美部外都能在平板上确认下单（要「餐饮点单」+「前台挂账」；康美部 2026-12-19 去掉前台与挂账权限，只在房态/点单页点餐）', () => {
      for (const pos of POSITIONS) {
        if (pos.department === 'kangmei') continue;
        const perms = positionDefaults(pos.key, ALL_PERMISSIONS);
        if (perms.includes('dining.order')) expect(perms, pos.title).toContain('frontdesk.operate');
      }
    });
    await step('总经办成员：跨部门，除账号与基础数据外都开', () => {
      const perms = positionDefaults('gmo', ALL_PERMISSIONS);
      expect(perms).toContain('report.executive');
      expect(perms).toContain('approval.act');
      expect(perms).not.toContain('catalog.manage');
      expect(perms).not.toContain('staff.dept');
    });
    await step('柜况管理与衣柜远程开柜 / 泰格同步（frontdesk.lockers，店主 2026-12-27）：默认仅授前厅部负责人与员工、总经办、技术支持部与总裁', () => {
      const holders = POSITIONS.filter((p) => !hasAllPermissions(p.key) && positionDefaults(p.key, ALL_PERMISSIONS).includes('frontdesk.lockers')).map((p) => p.key);
      expect(holders.sort()).toEqual(['front.lead', 'front.staff', 'gmo']);
      for (const k of ['president', 'tech.lead', 'tech.staff'] as const) expect(positionDefaults(k, ALL_PERMISSIONS), k).toContain('frontdesk.lockers');
      for (const k of [
        'male.lead',
        'male.staff',
        'female.lead',
        'female.staff',
        'dining.lead',
        'dining.staff',
        'ent.lead',
        'ent.staff',
        'wellness.staff',
        'eng.staff',
        'finance.lead',
        'xlaundryaa.staff',
      ] as const)
        expect(positionDefaults(k, ALL_PERMISSIONS), k).not.toContain('frontdesk.lockers');
    });
  });
});

test('保安部、技术支持部与自建部门（8.2.41，店主 2026-11-30）', async ({ step }) => {
  await step('保安部只有巡场：员工后台什么都不开（巡场在 WCP 里按岗位），负责人只看巡场记录', () => {
    expect(positionDefaults('security.staff', ALL_PERMISSIONS)).toEqual([]);
    expect(positionDefaults('security.lead', ALL_PERMISSIONS)).toEqual(['patrol.read']);
    expect(positionOf('security.lead').level).toBe('senior');
    expect(positionOf('security.staff').level).toBe('admin');
  });
  await step('差评公示权限收敛（KF22，迁移 968）：默认给大客户部负责人与员工、总经办；客服部与其他部门默认不含 csReview.manage', () => {
    expect(positionDefaults('vip.lead', ALL_PERMISSIONS)).toContain('csReview.manage');
    expect(positionDefaults('vip.staff', ALL_PERMISSIONS)).toContain('csReview.manage');
    expect(positionDefaults('gmo', ALL_PERMISSIONS)).toContain('csReview.manage');
    expect(positionDefaults('cs.staff', ALL_PERMISSIONS)).not.toContain('csReview.manage');
    expect(positionDefaults('cs.lead', ALL_PERMISSIONS)).not.toContain('csReview.manage');
    expect(positionDefaults('cs.lead', ALL_PERMISSIONS)).toEqual(expect.arrayContaining(['approval.act', 'staff.dept', 'hr.attendanceDept']));
    expect(positionDefaults('cs.lead', ALL_PERMISSIONS)).not.toContain('ledger.readToday');
    expect(positionDefaults('front.lead', ALL_PERMISSIONS)).not.toContain('csReview.manage');
    expect(positionOf('cs.lead').legacyRole).toBe('backoffice');
  });
  await step('小程序客服归业务录入，普通岗位单独授权，与内容维护互不包含', () => {
    expect(PERMISSION_COLUMN['mp.support']).toBe('entry');
    for (const { key } of POSITIONS) {
      expect(positionDefaults(key, ALL_PERMISSIONS).includes('mp.support'), key).toBe(hasAllPermissions(key));
    }
    const manager = permissionsOf({ role: 'store_manager', position: null });
    expect(manager).toContain('mp.content');
    expect(manager).not.toContain('mp.support');
    const seat = permissionsOf({ role: 'backoffice', position: 'cs.staff' }, { roles: {}, positions: { 'cs.staff': { add: ['mp.support'], remove: [] } } });
    expect(seat).toContain('mp.support');
    expect(seat).not.toContain('mp.content');
  });
  await step('技术支持部在平台上的权限等同超级管理员：含店主专属的几项；个人微调不减', () => {
    for (const key of ['tech.lead', 'tech.staff'] as const) {
      expect(permissionsOf({ role: 'backoffice', position: key })).toEqual(ALL_PERMISSIONS);
      expect(permissionsOf({ role: 'backoffice', position: key, adjust: { add: [], remove: ['staff.manage'] } })).toContain('staff.manage');
    }
    for (const l of LOCKED_PERMISSIONS) expect(permissionsOf({ role: 'backoffice', position: 'tech.staff' })).toContain(l);
  });
  await step('自建部门（x + 9 个小写字母）：两个岗位按键认，名字跟着部门名，权限按库里的建议、没有时按默认', () => {
    expect(isPositionKey('xabcdefghi.lead')).toBe(true);
    expect(isPositionKey('xabcdefghi.staff')).toBe(true);
    expect(isPositionKey('xabc.lead')).toBe(false);
    expect(isPositionKey('xabcdefghi.boss')).toBe(false);
    expect(positionsOfDepartment('xabcdefghi')).toEqual(['xabcdefghi.lead', 'xabcdefghi.staff']);
    expect(positionsOfDepartment('company')).toEqual(['president']);
    setCustomDepartmentNames([{ key: 'xabcdefghi', name: '新生乐园' }]);
    expect(positionLabel('xabcdefghi.lead')).toBe('新生乐园负责人');
    expect(departmentName('xabcdefghi')).toBe('新生乐园');
    const lead = positionOf('xabcdefghi.lead');
    expect(lead).toMatchObject({ department: 'xabcdefghi', level: 'senior', legacyRole: 'backoffice', duties: [] });
    expect(positionOf('xabcdefghi.staff')).toMatchObject({ level: 'admin', legacyRole: 'backoffice' });
    expect(positionDefaults('xabcdefghi.staff', ALL_PERMISSIONS)).toEqual(ALL_PERMISSIONS.filter((p) => CUSTOM_DEFAULTS.staff.includes(p)));
    expect(permissionsOf({ role: 'backoffice', position: 'xabcdefghi.lead' })).toContain('staff.dept');
    // 库里的建议优先
    expect(permissionsOf({ role: 'backoffice', position: 'xabcdefghi.staff' }, { roles: {}, positions: {}, suggested: { 'xabcdefghi.staff': ['patrol.read'] } })).toEqual(['patrol.read']);
    for (const l of LOCKED_PERMISSIONS) expect(positionDefaults('xabcdefghi.lead', ALL_PERMISSIONS)).not.toContain(l);
    // 部门名太长：岗位名截到 40 个字以内
    expect([...customPositionTitle('长'.repeat(40), 'lead')]).toHaveLength(40);
    setCustomDepartmentNames([]);
    expect(positionLabel('xabcdefghi.staff')).toBe('自建部门员工');
  });
});

test('算权限', async ({ step }) => {
  await step('总经办默认没有董事会看板权限，库内建议、岗位调整和个人授权均可单独授予每一项', () => {
    const gmo = { role: 'store_manager', position: 'gmo' } as const;
    const board: Permission[] = ['board.read', 'board.submit', 'board.review'];
    const granted = (perms: Permission[]) => board.filter((p) => perms.includes(p));
    expect(granted(positionDefaults('gmo', ALL_PERMISSIONS))).toEqual([]);
    expect(granted(permissionsOf(gmo))).toEqual([]);
    for (const p of board) {
      const adjust = { add: [p], remove: [] };
      expect(permissionsOf(gmo, { roles: {}, positions: {}, suggested: { gmo: [p] } }), `库内建议 ${p}`).toEqual([p]);
      expect(granted(permissionsOf(gmo, { roles: {}, positions: { gmo: adjust } })), `岗位调整 ${p}`).toEqual([p]);
      expect(granted(permissionsOf({ ...gmo, adjust })), `个人授权 ${p}`).toEqual([p]);
    }
  });
  await step('有岗位的按岗位模板，后台按岗位的调整与个人微调依次生效；店主专属的加不上', () => {
    const subject = { role: 'clerk' as const, duties: [], position: 'front.staff' as PositionKey };
    const base = permissionsOf(subject);
    expect(base).toEqual(positionDefaults('front.staff', ALL_PERMISSIONS));
    const tuned = permissionsOf(subject, { roles: {}, positions: { 'front.staff': { add: ['ledger.readHistory', 'settings.manage', 'staff.manage'], remove: ['recharge.create'] } } });
    expect(tuned).toContain('ledger.readHistory');
    expect(tuned).not.toContain('recharge.create');
    expect(tuned).not.toContain('settings.manage');
    // 8.2.44：「管理员工账号」不再只属于总裁（店主：人事要给员工账号管理），岗位上能加
    expect(tuned).toContain('staff.manage');
    const mine = permissionsOf(
      { ...subject, adjust: { add: ['recharge.create'], remove: ['ledger.readHistory'] } },
      { roles: {}, positions: { 'front.staff': { add: ['ledger.readHistory'], remove: ['recharge.create'] } } },
    );
    expect(mine).toContain('recharge.create');
    expect(mine).not.toContain('ledger.readHistory');
    // 旧岗位的调整不影响有岗位的人
    expect(permissionsOf(subject, { roles: { clerk: { add: ['ledger.export'], remove: [] } }, positions: {} })).not.toContain('ledger.export');
  });
  await step('总裁全部；没有岗位的老账号照旧按旧岗位', () => {
    expect(permissionsOf({ role: 'owner', position: 'president' })).toEqual(ALL_PERMISSIONS);
    expect(permissionsOf({ role: 'duty_manager', position: null })).toContain('ledger.readHistory');
    expect(permissionsOf({ role: 'duty_manager', position: null })).not.toContain('staff.dept');
  });
  await step('有财务职责的账号照旧看不到营销成本（HY14）：财务部负责人', () =>
    expect(permissionsOf({ role: 'backoffice', duties: ['payable', 'cost'], position: 'finance.lead', adjust: { add: ['marketing.cost'], remove: [] } })).not.toContain('marketing.cost'),
  );
  await step('跨部门批量开通员工账号（hr.importCrossDept）：默认只给人力行政部负责人，可按岗位或个人微调开关', () => {
    const defaultHolders = POSITIONS.filter((p) => !hasAllPermissions(p.key) && positionDefaults(p.key, ALL_PERMISSIONS).includes('hr.importCrossDept')).map((p) => p.key);
    expect(defaultHolders).toEqual(['hr.lead']);
    expect(LOCKED_PERMISSIONS).not.toContain('hr.importCrossDept');
    expect(permissionsOf({ role: 'backoffice', position: 'hr.lead', adjust: { add: [], remove: ['hr.importCrossDept'] } })).not.toContain('hr.importCrossDept');
    expect(permissionsOf({ role: 'backoffice', position: 'hr.staff', adjust: { add: ['hr.importCrossDept'], remove: [] } })).toContain('hr.importCrossDept');
    expect(permissionsOf({ role: 'backoffice', position: 'hr.staff' }, { roles: {}, positions: { 'hr.staff': { add: ['hr.importCrossDept'], remove: [] } } })).toContain('hr.importCrossDept');
  });
});

test('老账号自己选岗（GW7，店主定方案 B：按原来的岗位与职责限定部门）', async ({ step }) => {
  const keys = (role: Parameters<typeof selfSelectablePositions>[0], duties: Parameters<typeof selfSelectablePositions>[1] = []) => selfSelectablePositions(role, duties).map((p) => p.key);

  await step('前台店员只能选一线部门的员工；选不了财务部、外联部、大客户部，也选不了负责人（Codex 安全审查 02d66df）', () => {
    const clerk = keys('clerk');
    expect(clerk).toContain('front.staff');
    expect(clerk).toContain('wellness.staff');
    for (const k of ['finance.staff', 'outreach.staff', 'vip.staff', 'hr.staff', 'front.lead', 'gmo', 'president']) expect(clerk, k).not.toContain(k);
  });
  await step('财务、外联、大客户部要有对应的旧职责或岗位；财务部负责人谁也选不了', () => {
    expect(keys('backoffice', ['payable'])).toContain('finance.staff');
    // 物资经办（老账号）：店主 2026-12-16 起库存、入库归财务部的库管
    expect(keys('backoffice', ['stock'])).toEqual(expect.arrayContaining(['finance.keeper']));
    expect(keys('backoffice', ['purchase'])).toEqual(expect.arrayContaining(['outreach.staff']));
    expect(keys('backoffice', ['stock'])).not.toContain('finance.staff');
    expect(keys('backoffice', ['approve'])).toContain('outreach.lead');
    expect(keys('account_manager')).toEqual(['vip.staff']);
    expect(keys('backoffice', ['concierge_manager'])).toContain('vip.lead');
    for (const r of ['clerk', 'duty_manager', 'store_manager', 'backoffice', 'account_manager'] as const) {
      expect(keys(r), r).not.toContain('finance.staff');
      expect(keys(r, ['payable', 'cost']), r).not.toContain('finance.lead');
    }
  });
  await step('值班经理选一线部门的负责人或员工；店总还能选总经办，不能选财务部、外联部；店主不用选', () => {
    expect(keys('duty_manager')).toContain('front.lead');
    expect(keys('duty_manager')).not.toContain('gmo');
    expect(keys('duty_manager')).not.toContain('hr.lead');
    expect(keys('store_manager')).toContain('gmo');
    expect(keys('store_manager')).not.toContain('outreach.staff');
    expect(keys('owner')).toEqual([]);
    for (const r of ['clerk', 'duty_manager', 'store_manager', 'backoffice'] as const) expect(keys(r, ['approve', 'payable']), r).not.toContain('president');
  });
});

describe('店主点名给的例外（OWNER_GRANTS）', () => {
  it('导入菜品表与维护技师名册：按店主拍板归属指定负责人与总经办，其余基础数据照旧不开放', () => {
    expect(positionDefaults('kitchen.lead', ALL_PERMISSIONS)).toContain('dish.import');
    expect(positionDefaults('gmo', ALL_PERMISSIONS)).toContain('dish.import');
    expect(positionDefaults('kitchen.staff', ALL_PERMISSIONS)).not.toContain('dish.import');
    expect(positionDefaults('dining.lead', ALL_PERMISSIONS)).not.toContain('dish.import');
    // 店主 2026-12-22 断点 1 方案 A：维护技师名册与排班休假审批给保健部负责人与总经办
    expect(positionDefaults('wellness.lead', ALL_PERMISSIONS)).toContain('technician.manage');
    expect(positionDefaults('gmo', ALL_PERMISSIONS)).toContain('technician.manage');
    expect(positionDefaults('wellness.staff', ALL_PERMISSIONS)).not.toContain('technician.manage');
    expect(positionDefaults('dining.lead', ALL_PERMISSIONS)).not.toContain('technician.manage');
    // 店主 2026-12-25 DA3：财务维护分类表、采购建 SKU；部门档案只有总裁、技术支持部，总经办三项都不默认给
    const holders = (perm: Permission) => POSITIONS.filter((p) => !hasAllPermissions(p.key) && positionDefaults(p.key, ALL_PERMISSIONS).includes(perm)).map((p) => p.key);
    expect(holders('inventory.category')).toEqual(['finance.lead']);
    expect(holders('inventory.master').sort()).toEqual(['outreach.lead', 'outreach.staff']);
    expect(holders('inventory.department')).toEqual([]);
    // 店主 2026-12-30：水吧、果吧商品管理（含新建定价/改价，服务端按出品口隔离不含餐厅）下放给娱乐部负责人与员工
    expect(holders('dish.water').sort()).toEqual(['ent.lead', 'ent.staff']);
    expect(holders('dish.fruit').sort()).toEqual(['ent.lead', 'ent.staff']);
    expect(holders('dish.price').sort()).toEqual(['ent.lead', 'ent.staff']);
    expect(holders('dish.restaurant')).toEqual([]);
    expect(positionDefaults('ent.lead', ALL_PERMISSIONS)).toContain('dining.kitchen');
    expect(positionDefaults('ent.staff', ALL_PERMISSIONS)).toContain('dining.kitchen');
    // 例外只有店主点名的这几项：别的「基础数据 / 价格配置」照旧没有
    expect(Object.values(OWNER_GRANTS).flat().sort()).toEqual([
      'dish.fruit',
      'dish.fruit',
      'dish.import',
      'dish.import',
      'dish.price',
      'dish.price',
      'dish.water',
      'dish.water',
      'inventory.category',
      'inventory.master',
      'inventory.master',
      'technician.manage',
      'technician.manage',
    ]);
  });
});
