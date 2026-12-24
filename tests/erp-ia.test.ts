// ERP 的信息架构（8.0.18，docs/IA_V8017.md 第 3.3 节）：导航分组、「ERP 设置」的页签、挪到后台的三个模块。
// 不碰数据库。
import { describe, expect } from 'vitest';
import { test } from './steps';
import { ADMIN_ENTRY_PERMISSIONS, ADMIN_GROUPS, ADMIN_SECTION_MODULES, ADMIN_SECTIONS, ADMIN_STANDALONE_SECTIONS } from '../src/shared/admin';
import { ERP_MODULE_KEYS, ERP_MODULES, ERP_NAV_GROUPS, ERP_SETTINGS_PATH, erpModuleOfApi, erpModuleOfPage } from '../src/shared/erp';
import type { Permission } from '../src/shared/permissions';
import { erpSettingsPath, erpSettingsTabs } from '../src/client/features/erp/settingsTabs';

test('ERP 导航分组', async ({ step }) => {
  await step('每个模块在且只在一个分组里', () => {
    const listed = ERP_NAV_GROUPS.flatMap((g) => g.modules);
    expect([...listed].sort()).toEqual([...ERP_MODULE_KEYS].sort());
    expect(new Set(listed).size).toBe(listed.length);
  });
  await step('审批单列；应付货款归财务；合同单独一组；分组名与模块上记的一致', () => {
    const groupOf = (k: string) => ERP_NAV_GROUPS.find((g) => (g.modules as readonly string[]).includes(k))!;
    expect(groupOf('approvals').modules).toEqual(['approvals']);
    expect(groupOf('payables').title).toBe('财务');
    expect(groupOf('contracts').title).toBe('合同');
    expect(groupOf('inventory').modules).toEqual(['shop', 'inventory', 'info', 'purchasing', 'requests', 'deptStock', 'deptCost', 'assets', 'linen', 'usage', 'costCards']);
    for (const g of ERP_NAV_GROUPS) {
      for (const k of g.modules) {
        if (g.key === 'moved') expect(ERP_MODULES[k].group).toBe('后台');
        else expect(ERP_MODULES[k].group).toBe(g.title);
      }
    }
  });
  await step('依赖的模块在注册表里排在前面（开关按注册顺序算一遍）', () => {
    for (const [i, k] of ERP_MODULE_KEYS.entries()) for (const r of ERP_MODULES[k].requires) expect(ERP_MODULE_KEYS.indexOf(r), `${k} 依赖 ${r}`).toBeLessThan(i);
  });
});

test('挪到后台的三个模块', async ({ step }) => {
  await step('入口在后台，旧页面地址与接口仍按模块认（开关与接口拦截照旧）', () => {
    expect(ERP_MODULES.canteen.path).toBe(ADMIN_SECTIONS.canteen.path);
    expect(ERP_MODULES.patrol.path).toBe(ADMIN_SECTIONS.patrol.path);
    expect(ERP_MODULES.revenue.path).toBe(`${ADMIN_SECTIONS.dashboard.path}/revenue`);
    expect(erpModuleOfPage('/erp/canteen')).toBe('canteen');
    expect(erpModuleOfPage('/erp/patrol')).toBe('patrol');
    expect(erpModuleOfPage('/erp/revenue')).toBe('revenue');
    expect(erpModuleOfApi('/api/erp/canteen/overview')).toBe('canteen');
    expect(erpModuleOfApi('/api/erp/patrol/day')).toBe('patrol');
    expect(erpModuleOfApi('/api/erp/revenue?from=2026-01-01')).toBe('revenue');
    // ERP 设置自己不属于任何模块（谁都关不掉它）
    expect(erpModuleOfPage(ERP_SETTINGS_PATH)).toBeNull();
    expect(erpModuleOfPage(`${ERP_SETTINGS_PATH}/purchase`)).toBeNull();
  });
  await step('后台：柚子饭堂、安保巡场在「应用工作台」（8.2.42；8.0.18 起原在「人员与行政」），跟着 ERP 模块开关走；只有这几项权限的也进得了后台', () => {
    const staff = ADMIN_GROUPS.find((g) => g.key === 'staff')!;
    expect(staff.title).toBe('人员与行政');
    // OA-01：「组织架构」跟在「员工账号」后面；店主 2026-11-24（docs/BOARDS.md）：「门店与主体」归 ERP 板块
    expect(staff.items).toEqual(['staff', 'org', 'attendance', 'oaApprovals', 'payroll', 'training', 'academy', 'announcements', 'staffmp', 'permissions']);
    expect(ADMIN_GROUPS.find((g) => g.key === 'apps')).toMatchObject({ title: '应用工作台', board: 'wcp', items: ['apps', 'canteen', 'patrol', 'techMobile', 'csReviews'] });
    // 2026-11-25：「员工培训」「公司公告」跟在「工资条」后面（WCP 设置） 2026-11-27：「学堂」跟在「员工培训」后面（docs/ACADEMY.md）、「员工小程序」跟在「公司公告」后面（docs/STAFF_MP.md）
    expect(ADMIN_SECTION_MODULES).toEqual({ canteen: 'canteen', patrol: 'patrol' });
    // 8.1.1：设计师只有「工作台：编辑 / 发布」，也要进得了后台的「工作台」；OA-01：只有「组织架构与员工档案」的（人力行政部负责人）也进得了「组织架构」；OA-12：只有办公审批两项权限的也进得了「办公审批」
    expect(ADMIN_STANDALONE_SECTIONS).toEqual([
      'dashboard',
      'apps',
      'canteen',
      'patrol',
      'techMobile',
      'csReviews',
      'design',
      'library',
      'studio',
      'staff',
      'org',
      'attendance',
      'oaApprovals',
      'payroll',
      'training',
      'academy',
      'announcements',
      'staffmp',
      // 菜单配置第 1 批（MC23、MC24）：只有「餐饮设置」或菜品权限的进得了后台「餐饮」
      'dining',
      // 菜品理顺第 4b 批（LS2）：只有「导入菜品表」的进得了后台「价目与套餐」（里面只有全品类价目表的零点菜品）
      'catalog',
    ]);
    for (const p of [
      'canteen.manage',
      'patrol.read',
      'patrol.manage',
      'csReview.manage',
      'erp.revenue',
      'hr.org',
      'hr.attendance',
      'oa.templates',
      'oa.all',
      'payroll.manage',
      'training.manage',
      'oa.announce',
      'dining.settings',
      'dish.restaurant',
      'dish.water',
      'dish.fruit',
      'dish.price',
      'dish.import',
    ] as Permission[])
      expect(ADMIN_ENTRY_PERMISSIONS, p).toContain(p);
    // 权限没变：还是原来那几项
    expect(ADMIN_SECTIONS.canteen.perms).toEqual(ERP_MODULES.canteen.perms);
    expect(ADMIN_SECTIONS.patrol.perms).toEqual(ERP_MODULES.patrol.perms);
    expect(ADMIN_SECTIONS.dashboard.perms).toContain('erp.revenue');
  });
});

describe('「ERP 设置」的页签', () => {
  const all = [...ERP_MODULE_KEYS];
  const can =
    (...perms: Permission[]) =>
    (p: Permission) =>
      perms.includes(p);

  test('岗位可见范围与页签地址', async ({ step }) => {
    await step('店主：六个页签，顺序固定（各模块的规则 → 其他数值；模块开关页 2026-12-09 拿掉）', () => {
      const owner = () => true;
      expect(erpSettingsTabs(owner, all).map((t) => t.key)).toEqual(['purchase', 'inventory', 'approvals', 'payments', 'expenses', 'tunables']);
    });
    await step('物资经办（只有查看库存）：只看得到采购规则；模块关着的页签不显示', () => {
      expect(erpSettingsTabs(can('inventory.read'), all).map((t) => t.key)).toEqual(['purchase']);
      expect(
        erpSettingsTabs(
          can('inventory.read'),
          all.filter((k) => k !== 'purchasing'),
        ),
      ).toEqual([]);
      expect(erpSettingsTabs(() => true, ['inventory']).map((t) => t.key)).toEqual(['inventory', 'tunables']);
    });
    await step('对账付款：付款规则；审批人：审批规则与代理人；什么权限都没有：没有页签', () => {
      expect(erpSettingsTabs(can('payable.read'), all).map((t) => t.key)).toEqual(['payments']);
      expect(erpSettingsTabs(can('approval.act'), all).map((t) => t.key)).toEqual(['approvals']);
      expect(erpSettingsTabs(() => false, all)).toEqual([]);
    });
    await step('页签的地址', () => {
      expect(erpSettingsPath('purchase')).toBe('/erp/settings/purchase');
      for (const t of erpSettingsTabs(() => true, all)) expect(t.hint.length).toBeGreaterThan(4);
    });
  });
});
