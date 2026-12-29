import { describe, expect, it } from 'vitest';
import type { CouponTemplate } from '../src/shared/coupons';
import { buildBody, draftOf, type Draft } from '../src/client/features/admin/couponTemplateDraft';

const today = '2026-12-28';
const cash = (): Draft => ({ ...draftOf(null, today), name: ' 夜场券 ', faceValue: '12.34' });

function issuedCoupon(): CouponTemplate {
  return {
    ...buildBody(cash()).body,
    id: 12,
    issued: 1,
    active: false,
    version: 2,
    levels: [2, 3],
    timeFrom: 1380,
    timeTo: 0,
    storeIds: [2],
    createdAt: '2026-12-28T02:00:00Z',
    createdByName: '店主',
    summary: '代金券',
    giftOutText: null,
    gift: false,
    giftSegment: '',
    giftContent: '',
    giftRules: '',
  };
}

describe('后台券模板草稿', () => {
  it('固定日期预填营业日起的 30 天，金额按分提交，丢弃其他券种的输入', () => {
    const result = buildBody({ ...cash(), validity: 'fixed', threshold: '80', rate: '8.8', maxOff: '10' });
    expect(result).toMatchObject({
      problem: null,
      body: { name: '夜场券', faceValue: 1234, threshold: 8000, ratePercent: null, maxOff: null, validFrom: today, validTo: '2027-01-26', validDays: null },
    });
  });

  it('折扣券换算成百分数，只保留选中的适用范围', () => {
    const result = buildBody({ ...cash(), kind: 'discount', rate: '8.8', maxOff: '99.01', scope: 'items', scopeCategories: ['门票'], scopeItems: [12] });
    expect(result).toMatchObject({ problem: null, body: { faceValue: null, ratePercent: 88, maxOff: 9901, scope: 'items', scopeItems: [12], scopeCategories: [] } });
  });

  it('买一赠一按千分之一库存单位出库，忽略门槛、范围与点钟条件', () => {
    const result = buildBody({
      ...cash(),
      kind: 'bogo',
      buyItemId: 3,
      giftOut: true,
      giftMaterialId: 8,
      giftQty: '1.025',
      giftWarehouseId: 5,
      threshold: '88',
      scope: 'items',
      scopeItems: [9],
      designatedOnly: true,
    });
    expect(result).toMatchObject({
      problem: null,
      body: { buyItemId: 3, giftMaterialId: 8, giftQtyMilli: 1025, giftWarehouseId: 5, threshold: 0, scope: 'all', scopeItems: [], designatedOnly: false },
    });
  });

  it('换成兑换票种时丢弃旧的项目和赠品出库字段', () => {
    const result = buildBody({
      ...cash(),
      kind: 'exchange',
      exchangeTarget: 'ticket',
      exchangeTicketTypeId: 7,
      exchangeItemId: 6,
      buyItemId: 3,
      giftOut: true,
      giftMaterialId: 8,
      giftQty: '1.025',
      giftWarehouseId: 5,
    });
    expect(result).toMatchObject({
      problem: null,
      body: { exchangeTicketTypeId: 7, exchangeItemId: null, buyItemId: null, giftMaterialId: null, giftQtyMilli: null, giftWarehouseId: null },
    });
  });

  it('编辑已发券模板时保留原面额、有效期和档级，支持修改门槛、时段和门店', () => {
    const base = issuedCoupon();
    const draft = draftOf(base, today);
    expect(draft).toMatchObject({ active: false, faceValue: '12.34', timeFrom: '23:00', timeTo: '00:00' });
    const result = buildBody({ ...draft, faceValue: '90', validDays: '7', levels: [5], threshold: '88', timeTo: '02:15', storeIds: [4] }, base);
    expect(result).toMatchObject({
      problem: null,
      body: { faceValue: 1234, validDays: 30, levels: [2, 3], threshold: 8800, timeFrom: 1380, timeTo: 135, storeIds: [4] },
    });
  });

  it('复制停用模板默认启用，档级独立可改，允许设置新的面额', () => {
    const base = issuedCoupon();
    const copy = draftOf(base, today, true);
    copy.levels.push(4);
    const result = buildBody({ ...copy, faceValue: '20' });
    expect(base.levels).toEqual([2, 3]);
    expect(result).toMatchObject({ problem: null, body: { name: '夜场券（新）', active: true, faceValue: 2000, levels: [2, 3, 4], timeTo: 0 } });
  });

  it.each([
    [{ name: ' ', faceValue: '' }, '请填写券的名称'],
    [{ faceValue: '10000.01', validDays: '0' }, '面额最多 10,000 元'],
    [{ kind: 'discount', rate: '8.88' }, '几折请填 1 到 9.9（最多一位小数），例如 8.8'],
    [{ kind: 'bogo', buyItemId: 3, giftOut: true, giftMaterialId: 8, giftQty: '1.0001' }, '每份出库数量请填大于 0 的数（最多三位小数）'],
    [{ validity: 'fixed', validTo: '2026-12-27' }, '结束日期不能早于开始日期'],
  ] satisfies [Partial<Draft>, string][])('只提示第一个问题 %s', (patch, expected) => {
    expect(buildBody({ ...cash(), ...patch }).problem).toBe(expected);
  });
});
