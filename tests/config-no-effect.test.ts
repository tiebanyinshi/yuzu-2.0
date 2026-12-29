// 不参与业务的旧参数保留存取兼容性，后台不再提供编辑。若业务开始使用，需同步恢复入口和行为测试。
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const files = readdirSync(join(ROOT, 'src'), { recursive: true, encoding: 'utf8' })
  .map((f) => `src/${f.replaceAll('\\', '/')}`)
  .filter((f) => /\.tsx?$/.test(f) && !/\/(demo|seed)/.test(f));
const text = new Map(files.map((f) => [f, readFileSync(join(ROOT, f), 'utf8')]));

interface Dead {
  what: string;
  /** 代码里的字段名（驼峰、下划线都写） */
  field: RegExp;
  /** 只存、取、显示配置的地方 */
  storage: string[];
}

const ROOM_PLAN = [
  'src/shared/room-fees.ts',
  'src/shared/room-groups.ts',
  'src/server/modules/room-fee-plans.ts',
  'src/server/modules/room-price-table.ts',
  'src/client/features/admin/roomFeePlanDraft.ts',
];
const DICTIONARIES = ['src/shared/custom-fields.ts', 'src/client/features/admin/DictionariesSection.tsx'];

const DEAD: Dead[] = [
  {
    what: '前台规则「超时加收：每超 1 小时」',
    field: /overtimeSurchargeHourlyCents/,
    storage: ['src/shared/frontdesk.ts', 'src/server/modules/frontdesk/routes.ts'],
  },
  { what: '房型「开房时问不问计费」', field: /openAsk|open_ask/, storage: ROOM_PLAN },
  { what: '房型「做按摩开的房免房费」', field: /freeForService|free_for_service/, storage: ROOM_PLAN },
  { what: '房型「超人数拦住」', field: /capacityBlock|capacity_block/, storage: ROOM_PLAN },
  {
    what: '字典「撤销接待的原因」',
    field: /['"]cancelReasons['"]/,
    storage: DICTIONARIES,
  },
  { what: '字典「超时加收的原因」', field: /['"]surchargeReasons['"]/, storage: DICTIONARIES },
  {
    what: '技师「身高」「体重」',
    field: /heightCm|weightKg|height_cm|weight_kg/,
    storage: [
      'src/shared/technicians.ts',
      'src/shared/technician-import.ts',
      'src/server/modules/technicians.ts',
      'src/server/modules/technician-import.ts',
      'src/server/modules/technician-import-web.ts',
      'src/client/features/technicians/TechnicianDialog.tsx',
    ],
  },
];

describe('后台填了不起作用的格子', () => {
  it.each(DEAD)('$what：只存取旧值，不参与业务', ({ field, storage }) => {
    const readers = [...text].filter(([f, s]) => field.test(s) && !storage.includes(f)).map(([f]) => f);
    expect(readers).toEqual([]);
  });

  it('技师身高和体重仍可录入，标明用途', () => {
    expect(text.get('src/client/features/technicians/TechnicianDialog.tsx')).toContain('只作记录，别处不显示');
  });

  it('充值套餐的赠金：入账只取套餐的名称、金额、启用与有效期，页面写清楚按档位比例送', () => {
    for (const f of ['src/server/modules/wallet.ts', 'src/server/modules/wallet-online.ts']) {
      const picks = [...text.get(f)!.matchAll(/SELECT ([^`]*?)FROM recharge_plans/g)].map((m) => m[1]!);
      expect(picks.length, f).toBeGreaterThan(0);
      for (const p of picks) expect(p, f).not.toContain('bonus_amount');
    }
    const page = text.get('src/client/features/admin/CatalogTab.tsx')!;
    expect(page).toContain('赠金按充值后的会员档位计算');
    expect(page).not.toContain('c-bonus');
    // 发券规则里选套餐：不再把不生效的赠金写成「送 ¥…」
    expect(text.get('src/client/features/admin/CouponsSection.tsx')).not.toContain('p.bonusAmount');
  });

  it('急采上限：保存接口不使用，不提供无效输入框', () => {
    const master = text.get('src/server/modules/inventory/master.ts')!;
    expect(master.match(/urgentCapCents/g), '保存接口开始使用时需配套更新前端').toHaveLength(1);
    expect(text.get('src/client/features/admin/RulesTab.tsx')).not.toContain('i-urgent-cap');
  });
});
