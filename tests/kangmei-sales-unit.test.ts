// 康美部员工出单项目数据统计与多场景提成计算（店主 2026-12-19 确认方案）纯逻辑单元测试：
//   · 独立岗位权限（仅部门负责人及以上，普通员工 kangmei.staff 严禁授予）；
//   · 四种计算场景（指定项目/分类、项目价格区间、出单项目数阶梯、组合叠加与封顶）；
//   · 分段算（超额累进）与达标全提（全额跳档）精确整数分核验；
//   · 按项目数计数（不按钟数）、默认挂账原价忽略折扣、反结账冲回正负相抵不虚增阶梯、仅康美部员工入表；
//   · 规则连续性与冲突校验。

import { describe, expect, it } from 'vitest';
import { ALL_PERMISSIONS, can } from '@shared/permissions';
import { positionDefaults } from '@shared/positions';
import {
  allocateCheckoutLevelDiscounts,
  computeKangmeiSales,
  DEFAULT_KANGMEI_RULES,
  evaluateSingleOrder,
  formatRateBp,
  isOrderCountableForVolume,
  normalizeKangmeiRules,
  validateKangmeiRules,
  type KangmeiCommissionRules,
  type KangmeiStaffProfile,
  type RawKangmeiOrderLine,
} from '@shared/kangmei-sales';

const actor = (role: 'owner' | 'store_manager' | 'duty_manager' | 'clerk', duties: 'kangmei'[] = []) => ({
  role,
  duties,
});

const ROSTER: KangmeiStaffProfile[] = [
  { sellerKey: 'km01', sellerNo: 'KM01', name: '林小柚', title: '康美部负责人', active: true },
  { sellerKey: 'km02', sellerNo: 'KM02', name: '陈沐阳', title: '康美部员工', active: true },
];

const makeLine = (overrides: Partial<RawKangmeiOrderLine> = {}): RawKangmeiOrderLine => ({
  sign: 1,
  settled: true,
  checkoutId: 100,
  checkoutNo: 'CK100',
  checkoutAt: '2026-12-10T10:00:00.000Z',
  businessDate: '2026-12-10',
  lineId: 1,
  tagCode: 'A001',
  roomLabel: 'S01',
  sellerKey: 'km01',
  sellerNo: 'KM01',
  sellerName: '林小柚',
  source: 'room_open',
  itemId: 10,
  itemName: '瑞典式深度舒压SPA',
  category: 'SPA身体',
  tier: 'professional',
  unitPrice: 100_000,
  quantity: 1,
  listAmount: 100_000,
  netAmount: 80_000,
  postedAt: '2026-12-10T09:00:00.000Z',
  ruleVersionId: 1,
  rules: DEFAULT_KANGMEI_RULES,
  ...overrides,
});

describe('康美出单统计权限边界（仅部门负责人及以上）', () => {
  it('默认仅店主、店总、总经办、康美部负责人可见，绝不授予普通员工与普通职责', () => {
    expect(can(actor('owner'), 'kangmeiSales.read')).toBe(true);
    expect(can(actor('store_manager'), 'kangmeiSales.read')).toBe(true);
    expect(can(actor('duty_manager'), 'kangmeiSales.read')).toBe(false);
    expect(can(actor('clerk'), 'kangmeiSales.read')).toBe(false);
    // 带 kangmei 职责的普通老账号也不自动获得统计权限
    expect(can(actor('clerk', ['kangmei']), 'kangmeiSales.read')).toBe(false);

    expect(positionDefaults('kangmei.lead', ALL_PERMISSIONS)).toContain('kangmeiSales.read');
    expect(positionDefaults('gmo', ALL_PERMISSIONS)).toContain('kangmeiSales.read');
    expect(positionDefaults('kangmei.staff', ALL_PERMISSIONS)).not.toContain('kangmeiSales.read');
    expect(positionDefaults('front.staff', ALL_PERMISSIONS)).not.toContain('kangmeiSales.read');
  });

  it('规则配置权限 kangmeiSales.config 默认仅店主拥有', () => {
    expect(can(actor('owner'), 'kangmeiSales.config')).toBe(true);
    expect(can(actor('store_manager'), 'kangmeiSales.config')).toBe(false);
    expect(positionDefaults('kangmei.lead', ALL_PERMISSIONS)).not.toContain('kangmeiSales.config');
    expect(positionDefaults('kangmei.staff', ALL_PERMISSIONS)).not.toContain('kangmeiSales.config');
  });
});

describe('多场景提成规则引擎', () => {
  it('模式 A（指定项目/分类）：优先级为 指定项目 > 项目分类 > 默认比例', () => {
    const rules: KangmeiCommissionRules = {
      ...DEFAULT_KANGMEI_RULES,
      mode: 'item',
      defaultRateBp: 200,
      itemRules: [{ itemId: 101, rateBp: 1000, countForVolume: true }],
      categoryRules: [{ category: 'SPA面护', rateBp: 700, countForVolume: true }],
    };
    const hitItem = evaluateSingleOrder(rules, { itemId: 101, itemName: '法尔曼胶原', category: 'SPA面护', unitPrice: 280_000, listAmount: 280_000, netAmount: 280_000, volumeRank: 1 });
    expect(hitItem).toMatchObject({ baseMatch: 'item', effectiveRateBp: 1000, totalCommission: 28_000 });

    const hitCat = evaluateSingleOrder(rules, { itemId: 102, itemName: '海蓝之谜清洁', category: 'SPA面护', unitPrice: 80_000, listAmount: 80_000, netAmount: 80_000, volumeRank: 1 });
    expect(hitCat).toMatchObject({ baseMatch: 'category', effectiveRateBp: 700, totalCommission: 5_600 });

    const hitDefault = evaluateSingleOrder(rules, { itemId: 201, itemName: '古法中式', category: '康养', unitPrice: 49_900, listAmount: 49_900, netAmount: 49_900, volumeRank: 1 });
    expect(hitDefault).toMatchObject({ baseMatch: 'default', effectiveRateBp: 200, totalCommission: 998 });
  });

  it('模式 B（项目价格区间）：按挂账单价左闭右开落档', () => {
    const rules: KangmeiCommissionRules = { ...DEFAULT_KANGMEI_RULES, mode: 'price' };
    expect(evaluateSingleOrder(rules, { itemId: 1, itemName: '古法中式', category: '康养', unitPrice: 49_900, listAmount: 49_900, netAmount: 49_900, volumeRank: 1 }).effectiveRateBp).toBe(250);
    expect(evaluateSingleOrder(rules, { itemId: 2, itemName: '瑞典SPA', category: 'SPA身体', unitPrice: 50_000, listAmount: 50_000, netAmount: 50_000, volumeRank: 1 }).effectiveRateBp).toBe(400);
    expect(evaluateSingleOrder(rules, { itemId: 3, itemName: '颂钵SPA', category: 'SPA身体', unitPrice: 100_000, listAmount: 100_000, netAmount: 100_000, volumeRank: 1 }).effectiveRateBp).toBe(600);
    expect(evaluateSingleOrder(rules, { itemId: 4, itemName: '海蓝之谜抗衰', category: 'SPA面护', unitPrice: 200_000, listAmount: 200_000, netAmount: 200_000, volumeRank: 1 }).effectiveRateBp).toBe(
      800,
    );
  });

  it('模式 C（出单量阶梯）：25 单 × ¥1,000 验证「分段算 = ¥850」与「达标全提 = ¥1,250」', () => {
    const baseVolumeRules: KangmeiCommissionRules = {
      ...DEFAULT_KANGMEI_RULES,
      mode: 'volume',
      volumePeriod: 'month',
      volumeTiers: [
        { minCount: 1, maxCount: 20, rateBp: 300, label: 'L0 基础' },
        { minCount: 21, maxCount: null, rateBp: 500, label: 'L1 达标' },
      ],
    };
    const make25 = (rules: KangmeiCommissionRules) =>
      Array.from({ length: 25 }, (_, i) =>
        makeLine({
          checkoutId: 200 + i,
          lineId: 200 + i,
          checkoutAt: `2026-12-10T${String(Math.floor(i / 6) + 10).padStart(2, '0')}:${String((i % 6) * 10).padStart(2, '0')}:00.000Z`,
          unitPrice: 100_000,
          listAmount: 100_000,
          netAmount: 100_000,
          quantity: 2, // 双钟/多份仍按 1 个项目计，不按钟数
          rules,
        }),
      );

    // 分段算（默认）：前 20 单 × 3% = ¥600 + 后 5 单 × 5% = ¥250 = ¥850（85000 分）
    const progRules: KangmeiCommissionRules = { ...baseVolumeRules, volumeCalc: 'progressive' };
    const prog = computeKangmeiSales({ from: '2026-12-01', to: '2026-12-19', roster: ROSTER, settledLines: make25(progRules), unsettledLines: [], activeRules: progRules, ruleVersionId: 1 });
    const km01Prog = prog.summary.staffRows.find((r) => r.sellerKey === 'km01')!;
    expect(km01Prog.orderCount).toBe(25);
    expect(km01Prog.totalCommission).toBe(85_000);

    // 达标全提：全部 25 单 × 5% = ¥1,250（125000 分）
    const jumpRules: KangmeiCommissionRules = { ...baseVolumeRules, volumeCalc: 'jump' };
    const jump = computeKangmeiSales({ from: '2026-12-01', to: '2026-12-19', roster: ROSTER, settledLines: make25(jumpRules), unsettledLines: [], activeRules: jumpRules, ruleVersionId: 1 });
    const km01Jump = jump.summary.staffRows.find((r) => r.sellerKey === 'km01')!;
    expect(km01Jump.orderCount).toBe(25);
    expect(km01Jump.totalCommission).toBe(125_000);
  });

  it('模式 D（组合规则）：指定项目 8% + L3 分段加成 2.5% = 10.5%，且受 maxRateBp 封顶', () => {
    const rules: KangmeiCommissionRules = {
      ...DEFAULT_KANGMEI_RULES,
      mode: 'combined',
      maxRateBp: 1200,
      itemRules: [
        { itemId: 101, rateBp: 800, countForVolume: true },
        { itemId: 102, rateBp: 1100, countForVolume: true },
      ],
    };
    const r1 = evaluateSingleOrder(rules, { itemId: 101, itemName: '海蓝之谜抗衰', category: 'SPA面护', unitPrice: 200_000, listAmount: 200_000, netAmount: 200_000, volumeRank: 62 });
    expect(r1).toMatchObject({ baseRateBp: 800, bonusRateBp: 250, effectiveRateBp: 1050, baseCommission: 16_000, bonusCommission: 5_000, totalCommission: 21_000 });

    // 11% + 2.5% = 13.5% → 封顶 12%
    const r2 = evaluateSingleOrder(rules, { itemId: 102, itemName: '法尔曼胶原', category: 'SPA面护', unitPrice: 280_000, listAmount: 280_000, netAmount: 280_000, volumeRank: 62 });
    expect(r2).toMatchObject({ effectiveRateBp: 1200, totalCommission: 33_600 });
  });

  it('挂账原价 vs 折后实收、反结账冲回正负相抵、仅康美部入表、在店待结单列', () => {
    const listRules: KangmeiCommissionRules = { ...DEFAULT_KANGMEI_RULES, mode: 'price', baseKind: 'list' };
    const netRules: KangmeiCommissionRules = { ...DEFAULT_KANGMEI_RULES, mode: 'price', baseKind: 'net' };

    const lines: RawKangmeiOrderLine[] = [
      makeLine({ checkoutId: 1, lineId: 1, unitPrice: 100_000, listAmount: 100_000, netAmount: 80_000, rules: listRules }),
      // 同结账单反结账冲回：正负完全相抵
      makeLine({ checkoutId: 2, lineId: 2, sign: 1, unitPrice: 100_000, listAmount: 100_000, netAmount: 100_000, rules: listRules }),
      makeLine({ checkoutId: 2, lineId: 2, sign: -1, unitPrice: 100_000, listAmount: 100_000, netAmount: 100_000, rules: listRules }),
      // 非康美部开单员：应被忽略
      makeLine({ checkoutId: 3, lineId: 3, sellerKey: 'other01', sellerNo: 'OTHER01', sellerName: '其他部门', rules: listRules }),
    ];
    const unsettled: RawKangmeiOrderLine[] = [makeLine({ settled: false, checkoutId: null, lineId: 99, unitPrice: 200_000, listAmount: 200_000, netAmount: 200_000, rules: listRules })];

    const resList = computeKangmeiSales({ from: '2026-12-01', to: '2026-12-19', roster: ROSTER, settledLines: lines, unsettledLines: unsettled, activeRules: listRules, ruleVersionId: 1 });
    const km01 = resList.summary.staffRows.find((r) => r.sellerKey === 'km01')!;
    // 1 条净有效单（原价 100000 × 6% = 6000 分）；反结账那笔正负完全相抵
    expect(km01.orderCount).toBe(1);
    expect(km01.amount).toBe(100_000);
    expect(km01.totalCommission).toBe(6_000);
    // 在店待结单列，不混入正式字段
    expect(km01.unsettled).toMatchObject({ orderCount: 1, amount: 200_000, totalCommission: 16_000 });
    // 非康美部不在名单中
    expect(resList.summary.staffRows.some((r) => r.sellerKey === 'other01')).toBe(false);

    // 切折后实收口径：80000 × 6% = 4800 分
    const resNet = computeKangmeiSales({
      from: '2026-12-01',
      to: '2026-12-19',
      roster: ROSTER,
      settledLines: lines,
      unsettledLines: [],
      activeRules: netRules,
      ruleVersionId: 1,
      overrideRules: netRules,
    });
    expect(resNet.summary.staffRows.find((r) => r.sellerKey === 'km01')!.totalCommission).toBe(4_800);
  });

  it('规则校验拦截价格区间重叠、出单阶梯重叠与重复指定项目', () => {
    expect(validateKangmeiRules(DEFAULT_KANGMEI_RULES)).toBeNull();
    expect(
      validateKangmeiRules({
        ...DEFAULT_KANGMEI_RULES,
        priceTiers: [
          { minCents: 0, maxCents: 60_000, rateBp: 250 },
          { minCents: 50_000, maxCents: null, rateBp: 400 },
        ],
      }),
    ).toContain('重叠');
    expect(
      validateKangmeiRules({
        ...DEFAULT_KANGMEI_RULES,
        volumeTiers: [
          { minCount: 1, maxCount: 20, rateBp: 0, label: 'L0' },
          { minCount: 20, maxCount: null, rateBp: 100, label: 'L1' },
        ],
      }),
    ).toContain('重叠');
    expect(
      validateKangmeiRules({
        ...DEFAULT_KANGMEI_RULES,
        itemRules: [
          { itemId: 1, rateBp: 500, countForVolume: true },
          { itemId: 1, rateBp: 800, countForVolume: true },
        ],
      }),
    ).toContain('重复');
    expect(formatRateBp(650)).toBe('6.5%');
    expect(formatRateBp(1000)).toBe('10%');
  });

  it('结账单级优惠分摊（整单免单 / 整单折扣 / 会员折扣）与折后实收口径一致', () => {
    // 1. 整单免单：¥1,000 项目全额优惠后净额归零
    const fullWaiver = allocateCheckoutLevelDiscounts([{ lineId: 1, listAmount: 100_000, afterLineDiscount: 100_000 }], [{ method: 'discount', amount: 100_000, lineIds: null }]);
    expect(fullWaiver.get(1)).toBe(0);

    // 2. 多行比例分摊 + 会员折扣按 coupon_lines 限定 + 最大余数无尾差丢失
    const multi = allocateCheckoutLevelDiscounts(
      [
        { lineId: 10, listAmount: 200_000, afterLineDiscount: 200_000 },
        { lineId: 11, listAmount: 100_000, afterLineDiscount: 100_000 },
      ],
      [
        { method: 'member_discount', amount: 20_000, lineIds: [10] },
        { method: 'discount', amount: 28_000, lineIds: null },
      ],
    );
    // 扣会员折扣后：line 10 = 180_000，line 11 = 100_000，合计 280_000；整单 28_000 按 18:10 分摊 → 18_000 与 10_000
    expect(multi.get(10)).toBe(162_000);
    expect(multi.get(11)).toBe(90_000);

    // 3. isOrderCountableForVolume 同时校验单价门槛与项目/分类 countForVolume
    const exclRules: KangmeiCommissionRules = {
      ...DEFAULT_KANGMEI_RULES,
      volumeMinUnitPrice: 30_000,
      itemRules: [{ itemId: 101, rateBp: 800, countForVolume: false }],
      categoryRules: [{ category: '特价体验', rateBp: 200, countForVolume: false }],
    };
    expect(isOrderCountableForVolume(exclRules, { itemId: 101, category: 'SPA面护', unitPrice: 200_000 })).toBe(false);
    expect(isOrderCountableForVolume(exclRules, { itemId: 202, category: '特价体验', unitPrice: 50_000 })).toBe(false);
    expect(isOrderCountableForVolume(exclRules, { itemId: 202, category: 'SPA身体', unitPrice: 20_000 })).toBe(false);
    expect(isOrderCountableForVolume(exclRules, { itemId: 202, category: 'SPA身体', unitPrice: 60_000 })).toBe(true);
  });

  it('跨期反结账冲回：按原单快照原额冲回阶梯加成并带符号扣减当期桶计数', () => {
    const rules = DEFAULT_KANGMEI_RULES; // 1-20 单 +0%，21-50 单 +0.8%；¥1,000 价格档 6%
    // 模拟 12 月第 21 单（原赚 ¥68 = 6800 分，含基础 6000 + 阶梯 800）在 1 月 1 日反结账冲回
    const origEval = evaluateSingleOrder(rules, {
      itemId: 10,
      itemName: '深度抗衰SPA',
      category: 'SPA面护',
      unitPrice: 100_000,
      listAmount: 100_000,
      netAmount: 100_000,
      volumeRank: 21,
      versionLabel: 'v1',
    });
    expect(origEval.totalCommission).toBe(6_800);

    // 1 月发生 1 笔跨月冲回 + 21 笔新单（净有效单数 = 20 单，不应提前进 21 单档位；第 22 笔新单净第 21 单才进档）
    const janLines: RawKangmeiOrderLine[] = [
      makeLine({
        sign: -1,
        checkoutId: 900,
        lineId: 900,
        businessDate: '2027-01-01',
        unitPrice: 100_000,
        listAmount: 100_000,
        netAmount: 100_000,
        rules,
        reversalOf: { ...origEval, orderRank: 21 },
      }),
      ...Array.from({ length: 21 }, (_, idx) =>
        makeLine({
          sign: 1,
          checkoutId: 1000 + idx,
          lineId: 1000 + idx,
          businessDate: `2027-01-${String(idx + 2).padStart(2, '0')}`,
          unitPrice: 100_000,
          listAmount: 100_000,
          netAmount: 100_000,
          rules,
        }),
      ),
    ];
    const res = computeKangmeiSales({
      from: '2027-01-01',
      to: '2027-01-31',
      roster: ROSTER,
      settledLines: janLines,
      unsettledLines: [],
      activeRules: rules,
      ruleVersionId: 1,
    });
    const km01 = res.summary.staffRows.find((r) => r.sellerKey === 'km01')!;
    const revLine = res.linesBySeller.get('km01')!.find((l) => l.sign === -1)!;
    // 冲回行严格原额扣除 -6800 分（基础 -6000，阶梯 -800），绝非仅扣 -6000 分
    expect(revLine.baseCommission).toBe(-6_000);
    expect(revLine.bonusCommission).toBe(-800);
    expect(revLine.totalCommission).toBe(-6_800);
    // 21 笔新单 - 1 笔冲回 = 净 20 单，21 笔新单全部落在 L0（基础 6000 × 21 = 126000，加成 0）
    expect(km01.orderCount).toBe(20);
    expect(km01.baseCommission).toBe(21 * 6_000 - 6_000);
    expect(km01.bonusCommission).toBe(-800);
    expect(km01.totalCommission).toBe(21 * 6_000 - 6_800);
  });

  it('提成计算总开关关闭（commissionEnabled=false）：仅统计出单数与金额，全量提成归零且不要求阶梯必填', () => {
    // 兼容旧版 JSON：缺省为 true，显式 false 保留
    expect(normalizeKangmeiRules({ mode: 'combined' }).commissionEnabled).toBe(true);
    expect(normalizeKangmeiRules({ mode: 'combined', commissionEnabled: false }).commissionEnabled).toBe(false);

    // 关闭提成时允许不配价格档/出单量阶梯直接保存
    const offRules: KangmeiCommissionRules = {
      ...DEFAULT_KANGMEI_RULES,
      commissionEnabled: false,
      priceTiers: [],
      volumeTiers: [],
    };
    expect(validateKangmeiRules(offRules)).toBeNull();

    // 单笔试算返回 0 提成、保留基数金额
    const ev = evaluateSingleOrder(offRules, {
      itemId: 101,
      itemName: '海蓝之谜抗衰面部护理',
      category: 'SPA面护',
      unitPrice: 200_000,
      listAmount: 200_000,
      netAmount: 180_000,
      volumeRank: 65,
    });
    expect(ev.baseAmount).toBe(200_000);
    expect(ev.baseRateBp).toBe(0);
    expect(ev.bonusRateBp).toBe(0);
    expect(ev.effectiveRateBp).toBe(0);
    expect(ev.totalCommission).toBe(0);
    expect(ev.tierLabel).toBeNull();

    // 整张看板处于纯统计模式时：历史已结账、跨期冲回、在店待结全部只计出单数与金额，不计提成
    const origEval = evaluateSingleOrder(DEFAULT_KANGMEI_RULES, {
      itemId: 101,
      itemName: '海蓝之谜抗衰面部护理',
      category: 'SPA面护',
      unitPrice: 200_000,
      listAmount: 200_000,
      netAmount: 200_000,
      volumeRank: 25,
    });
    const res = computeKangmeiSales({
      from: '2026-12-01',
      to: '2026-12-19',
      roster: ROSTER,
      settledLines: [
        makeLine({ checkoutId: 1, lineId: 1, unitPrice: 200_000, listAmount: 200_000, netAmount: 200_000, rules: DEFAULT_KANGMEI_RULES }),
        makeLine({ checkoutId: 2, lineId: 2, sign: -1, unitPrice: 60_000, listAmount: 60_000, netAmount: 60_000, rules: DEFAULT_KANGMEI_RULES, reversalOf: { ...origEval, orderRank: 25 } }),
      ],
      unsettledLines: [makeLine({ settled: false, checkoutId: null, lineId: 3, unitPrice: 100_000, listAmount: 100_000, netAmount: 100_000, rules: offRules })],
      activeRules: offRules,
      ruleVersionId: 2,
    });
    const km01 = res.summary.staffRows.find((r) => r.sellerKey === 'km01')!;
    expect(res.summary.activeRules.commissionEnabled).toBe(false);
    expect(res.summary.totals.orderCount).toBe(0);
    expect(res.summary.totals.amount).toBe(140_000);
    expect(res.summary.totals.totalCommission).toBe(0);
    expect(res.summary.totals.tieredStaffCount).toBe(0);
    expect(res.summary.totals.unsettledOrderCount).toBe(1);
    expect(res.summary.totals.unsettledAmount).toBe(100_000);
    expect(res.summary.totals.unsettledCommission).toBe(0);
    expect(km01.tierLabel).toBeNull();
    expect(km01.totalCommission).toBe(0);
    expect(km01.unsettled.amount).toBe(100_000);
    expect(km01.unsettled.totalCommission).toBe(0);
  });
});
