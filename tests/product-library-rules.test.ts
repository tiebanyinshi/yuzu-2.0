// 商品库的规则（不要数据库）：内置类目清单自己不打架、编码长什么样、各来源自动归到哪一格。
// 拦的缺陷：清单里两个一级撞前缀或撞计数行（会发出两个一样的编码）、内置二级占了留给门店的号、归类规则把东西归到不存在的类目。

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { PRICE_ITEM_CODE_PREFIX } from '@shared/price-catalog';
import {
  BUILTIN_PRODUCTS,
  CATEGORY_BUILTIN_RESERVED,
  CATEGORY_NAME_MAX,
  CATEGORY_OTHER_NO,
  categoryForCode,
  childCategoryCode,
  classifyProduct,
  counterKeyOf,
  matchesProduct,
  otherCategoryCode,
  PRODUCT_ROOTS,
  PRODUCT_RULES,
  SKU_CODE_RE,
  SKU_PREFIX_RE,
  SKU_RESERVED_PREFIXES,
  skuCode,
  skuPrefixOf,
  tierSkuCode,
  halfClockSkuCode,
  productCodeRows,
  type ProductFacts,
} from '@shared/product-library';

const ALL_CODES = new Set(PRODUCT_ROOTS.flatMap((r) => [r.prefix, ...r.children.map(([no]) => childCategoryCode(r.prefix, no))]));

test('内置类目清单', async ({ step }) => {
  await step('十个一级：前缀两位大写、互不相同、不用系统单号的字母；计数行互不相同，价目表的四个板块与餐饮出品沿用原来那一行', () => {
    expect(PRODUCT_ROOTS).toHaveLength(10);
    const prefixes = PRODUCT_ROOTS.map((r) => r.prefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    for (const p of prefixes) {
      expect(p).toMatch(SKU_PREFIX_RE);
      expect(SKU_RESERVED_PREFIXES).not.toContain(p);
    }
    const counters = PRODUCT_ROOTS.map((r) => r.counterKey);
    expect(new Set(counters).size).toBe(counters.length);
    // 价目表已经在发的前缀：计数行就是那个板块（同一个前缀只有一套计数）
    for (const [sheet, prefix] of Object.entries(PRICE_ITEM_CODE_PREFIX)) expect(PRODUCT_ROOTS.find((r) => r.prefix === prefix)?.counterKey).toBe(sheet);
    // 菜品 SKU 表第 3 批 3c：价目表不再管菜，餐饮出品照旧用发过 CP 编码的那一行计数（换一行会从头发、撞上已经发出去的号）
    // 2026-12-19：房间价格整合到「CRM 设置 → 房间 → 价格表」，房型 FX 同样沿用原来的 room 计数行
    expect(PRODUCT_ROOTS.find((r) => r.prefix === 'CP')?.counterKey).toBe('dish');
    expect(PRODUCT_ROOTS.find((r) => r.prefix === 'FX')?.counterKey).toBe('room');
    const kept = [...Object.values(PRICE_ITEM_CODE_PREFIX), 'CP', 'FX'];
    for (const r of PRODUCT_ROOTS.filter((x) => !kept.includes(x.prefix))) expect(r.counterKey).toBe(counterKeyOf(r.prefix));
  });
  await step('内置二级：序号在 01–20 里或是 99，同一个一级下面不重号不重名，每个一级都有「其他」那一格；名称放得下', () => {
    for (const r of PRODUCT_ROOTS) {
      const nos = r.children.map(([no]) => no);
      expect(new Set(nos).size, r.prefix).toBe(nos.length);
      expect(new Set(r.children.map(([, name]) => name)).size, r.prefix).toBe(nos.length);
      expect(nos, r.prefix).toContain(CATEGORY_OTHER_NO);
      for (const [no, name] of r.children) {
        expect(no === CATEGORY_OTHER_NO || (Number(no) >= 1 && Number(no) <= CATEGORY_BUILTIN_RESERVED), `${r.prefix}-${no}`).toBe(true);
        expect(name.length, name).toBeLessThanOrEqual(CATEGORY_NAME_MAX);
      }
      expect(r.name.length).toBeLessThanOrEqual(CATEGORY_NAME_MAX);
      expect(r.scope.length).toBeLessThanOrEqual(100);
    }
  });
  await step('系统收费各归到清单里有的类目，键不重复', () => {
    expect(new Set(BUILTIN_PRODUCTS.map((b) => b.key)).size).toBe(BUILTIN_PRODUCTS.length);
    for (const b of BUILTIN_PRODUCTS) expect(ALL_CODES.has(b.category), b.key).toBe(true);
  });
  await step('编码规则三段都在（页面、导出、文档写的是这一份）', () => {
    expect(PRODUCT_RULES.map((g) => g.title)).toEqual(['SKU 编码', '类目', '建档', '导入']);
    for (const g of PRODUCT_RULES) expect(g.lines.length).toBeGreaterThan(0);
  });
});

describe('文档与代码是同一份', () => {
  it('docs/PRODUCT_LIBRARY.md 里编码规则一条不落、类目表与清单一致（改了清单要同时改文档，发给门店的是文档里这一份）', () => {
    const doc = readFileSync(new URL('../docs/PRODUCT_LIBRARY.md', import.meta.url), 'utf8');
    for (const g of PRODUCT_RULES) for (const line of g.lines) expect(doc.includes(line), line).toBe(true);
    for (const r of PRODUCT_ROOTS) {
      expect(doc.includes(`| \`${r.prefix}\` | ${r.name}`), r.prefix).toBe(true);
      for (const [no, name] of r.children) expect(new RegExp(`\\| \`${childCategoryCode(r.prefix, no)}\` +\\| ${name} `).test(doc), `${r.prefix}-${no} ${name}`).toBe(true);
    }
    for (const b of BUILTIN_PRODUCTS) expect(new RegExp(`\\| ${b.name} +\\| \`${b.category}\``).test(doc), b.name).toBe(true);
  });
});

test('编码', async ({ step }) => {
  await step('前缀 + 至少四位顺序号，过了 9999 接着往上数；档位写成「编码-档位号」', () => {
    expect(skuCode('AM', 12)).toBe('AM0012');
    expect(skuCode('CP', 9999)).toBe('CP9999');
    expect(skuCode('CP', 10000)).toBe('CP10000');
    expect(skuCode('CP', 999_999)).toMatch(SKU_CODE_RE);
    expect(skuCode('CP', 1_000_000)).not.toMatch(SKU_CODE_RE);
    expect(skuPrefixOf('SP0003')).toBe('SP');
    expect(tierSkuCode('AM0012', 'professional')).toBe('AM0012-2');
    // 类目编码与 SKU 编码长得不一样，不会认混
    expect('AM-01').not.toMatch(SKU_CODE_RE);
    expect(childCategoryCode('AM-01', 2)).toBe('AM-01-02');
    expect(otherCategoryCode('SP')).toBe('SP-99');
  });
  await step('加单钟编码（店主 2026-12-15）：双钟项目专业 -4、资深 -5、只有标准价的 -6，价格按这一档的一半；单钟项目、非技师商品没有', () => {
    expect(halfClockSkuCode('AM0012', 'professional')).toBe('AM0012-4');
    expect(halfClockSkuCode('AM0012', 'premium')).toBe('AM0012-5');
    expect(halfClockSkuCode('AM0012', 'standard')).toBe('AM0012-6');
    const dual = [
      { tier: 'professional', label: '专业', cents: 69900 },
      { tier: 'premium', label: '资深', cents: 79900 },
    ];
    expect(productCodeRows({ skuCode: 'AM0012', prices: dual, clock: 'double' })).toEqual([
      { code: 'AM0012-2', label: '专业', cents: 69900, half: false },
      { code: 'AM0012-3', label: '资深', cents: 79900, half: false },
      { code: 'AM0012-4', label: '专业加单钟（半个项目）', cents: 34950, half: true },
      { code: 'AM0012-5', label: '资深加单钟（半个项目）', cents: 39950, half: true },
    ]);
    // 单钟项目只能整个项目加：只有 -2、-3
    expect(productCodeRows({ skuCode: 'AM0013', prices: dual, clock: 'single' }).map((r) => r.code)).toEqual(['AM0013-2', 'AM0013-3']);
    // 只有专业价的双钟项目：整个项目就是 SKU 编码本身，加单钟 -4；奇数分四舍五入（与加钟入账同一个算法）
    expect(productCodeRows({ skuCode: 'AM0014', prices: [{ tier: 'professional', label: '专业', cents: 120001 }], clock: 'double' })).toEqual([
      { code: 'AM0014', label: '专业', cents: 120001, half: false },
      { code: 'AM0014-4', label: '专业加单钟（半个项目）', cents: 60001, half: true },
    ]);
    // 只有「标准」价的双钟旧项目（店主 2026-12-15 补）：加单钟 -6，叫法按档写「标准」，不照「售价」
    expect(productCodeRows({ skuCode: 'AM0015', prices: [{ tier: 'standard', label: '售价', cents: 19800 }], clock: 'double' })).toEqual([
      { code: 'AM0015', label: '售价', cents: 19800, half: false },
      { code: 'AM0015-6', label: '标准加单钟（半个项目）', cents: 9900, half: true },
    ]);
    // 三档都有的双钟项目：每一档都能加单钟（加钟跟客人原来的档走），-4、-5、-6 都有
    const three = [{ tier: 'standard', label: '标准', cents: 9800 }, ...dual];
    expect(productCodeRows({ skuCode: 'AM0017', prices: three, clock: 'double' }).map((r) => [r.code, r.cents])).toEqual([
      ['AM0017-1', 9800],
      ['AM0017-2', 69900],
      ['AM0017-3', 79900],
      ['AM0017-4', 34950],
      ['AM0017-5', 39950],
      ['AM0017-6', 4900],
    ]);
    // 只有「标准」价的单钟项目、非技师的商品、还没编码的：不出半价编码
    expect(productCodeRows({ skuCode: 'AM0016', prices: [{ tier: 'standard', label: '售价', cents: 19800 }], clock: 'single' }).map((r) => r.code)).toEqual(['AM0016']);
    expect(productCodeRows({ skuCode: 'SP0001', prices: [{ tier: 'standard', label: '售价', cents: 3000 }], clock: null }).map((r) => r.code)).toEqual(['SP0001']);
    expect(productCodeRows({ skuCode: null, prices: dual, clock: 'double' })).toEqual([]);
  });
  await step('编码已经有了：类目留在同一个一级下面，规则归到别的一级的放回这个一级的「其他」', () => {
    expect(categoryForCode('AM0001', 'AM-02')).toBe('AM-02');
    expect(categoryForCode('AM0001', 'SP-01')).toBe('AM-99');
    expect(categoryForCode('MD0007', null)).toBe('MD-99');
  });
  await step('搜商品：编码（含以前用过的）、名称、规格，不分大小写、不管空格', () => {
    const p = { skuCode: 'QT0008', formerCodes: ['SP0002'], name: '打火机', spec: '一次性 · 个' };
    expect(matchesProduct(p, 'qt 0008')).toBe(true);
    expect(matchesProduct(p, 'sp0002')).toBe(true);
    expect(matchesProduct(p, '一次性')).toBe(true);
    expect(matchesProduct(p, '泳裤')).toBe(false);
    expect(matchesProduct({ ...p, skuCode: null }, '')).toBe(true);
  });
});

describe('自动归类', () => {
  const cases: [string, ProductFacts, string | null][] = [
    ['日间票', { kind: 'ticket_type', night: false }, 'MD-01'],
    ['夜间票', { kind: 'ticket_type', night: true }, 'MD-02'],
    ['餐段', { kind: 'meal_period' }, 'MD-03'],
    ['充值套餐', { kind: 'recharge_plan' }, 'HY-01'],
    ['次卡', { kind: 'count_card_type' }, 'HY-02'],
    ['管家套餐', { kind: 'group_package' }, 'TG-01'],
    ['代金券', { kind: 'coupon_template', couponKind: 'cash' }, 'YH-01'],
    ['折扣券', { kind: 'coupon_template', couponKind: 'discount' }, 'YH-02'],
    ['兑换券', { kind: 'coupon_template', couponKind: 'exchange' }, 'YH-03'],
    ['买一赠一券', { kind: 'coupon_template', couponKind: 'bogo' }, 'YH-05'],
    ['签赠', { kind: 'coupon_template', couponKind: 'exchange', gift: true }, 'YH-04'],
    ['没见过的券', { kind: 'coupon_template', couponKind: 'new_kind' }, 'YH-99'],
    ['系统收费', { kind: 'builtin', builtinCategory: 'QT-02' }, 'QT-02'],
    ['价目表：服务费', { kind: 'price_entry', priceKind: 'service_fee', priceSheet: 'store' }, 'MD-04'],
    ['价目表：房型', { kind: 'price_entry', priceKind: 'room_type', priceSheet: 'room' }, 'FX-01'],
    ['价目表：轰趴房', { kind: 'price_entry', priceKind: 'party_room', priceSheet: 'room' }, 'FX-03'],
    ['价目表：餐饮包房', { kind: 'price_entry', priceKind: 'dining_room', priceSheet: 'dish' }, 'FX-04'],
    ['价目表：畅玩券', { kind: 'price_entry', priceKind: 'play_pass', priceSheet: 'entertainment' }, 'YL-01'],
    ['价目表：别的条目放那个板块的「其他」', { kind: 'price_entry', priceKind: 'whatever', priceSheet: 'entertainment' }, 'YL-99'],
    ['价目表落下来的康美（第 3 段中医）', { kind: 'service_item', catalogCategoryCode: 'massage.03', technicianRequired: true }, 'AM-03'],
    ['价目表落下来的娱乐设施', { kind: 'service_item', catalogCategoryCode: 'ent.billiards' }, 'YL-02'],
    ['餐厅的菜', { kind: 'service_item', dish: true, diningOutlet: 'restaurant', diningGroup: '餐饮' }, 'CP-01'],
    ['餐厅的酒水', { kind: 'service_item', dish: true, diningOutlet: 'restaurant', diningGroup: '酒水' }, 'CP-02'],
    ['水吧', { kind: 'service_item', dish: true, diningOutlet: 'water', diningGroup: '手作饮料' }, 'CP-03'],
    ['果吧', { kind: 'service_item', dish: true, diningOutlet: 'fruit', diningGroup: '果吧' }, 'CP-04'],
    ['价目表的菜落到水吧：按出品口分', { kind: 'service_item', catalogCategoryCode: 'dish.1.abcd', dish: true, diningOutlet: 'water', diningGroup: '糖水' }, 'CP-03'],
    ['没分出品口的菜按分类里的字猜', { kind: 'service_item', dish: true, category: '鲜果切' }, 'CP-04'],
    ['要技师、分类写着 SPA', { kind: 'service_item', technicianRequired: true, category: 'SPA' }, 'AM-02'],
    ['要技师、分类认不出', { kind: 'service_item', technicianRequired: true, category: '新项目' }, 'AM-99'],
    ['零售', { kind: 'service_item', category: '零售' }, 'SP-01'],
    ['杂项', { kind: 'service_item', category: '杂项' }, 'SP-02'],
    ['泡池', { kind: 'service_item', category: '私汤泡池' }, 'AM-10'],
    ['认不出的进待建档', { kind: 'service_item', category: '限定周边' }, null],
    ['分类空着的进待建档', { kind: 'service_item', category: '' }, null],
  ];
  it.each(cases)('%s', (_name, facts, want) => {
    const got = classifyProduct(facts);
    expect(got).toBe(want);
    // 归到的类目清单里都有（没有的同步时会退到「其他」，这里直接拦住写错的）
    if (got !== null) expect(ALL_CODES.has(got), got).toBe(true);
  });
});
