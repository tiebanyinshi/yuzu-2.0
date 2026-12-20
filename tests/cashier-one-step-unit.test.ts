// 房间价格表 5e-4a：收银台结账请求里一步「退房并结账」（JG45）、「结束并结账」的部分——只带核对给了 due 的客房、轰趴房，金额照核对的原样带上。
import { describe, expect, it } from 'vitest';
import type { CheckoutPreview } from '../src/shared/checkout';
import { oneStepCheckouts } from '../src/client/features/frontline/cashierDeskActions';

const preview = (p: Partial<CheckoutPreview>) => p as CheckoutPreview;

describe('oneStepCheckouts', () => {
  it('开关关着（没有 due）：什么都不带，摘要不加前缀', () => {
    const r = oneStepCheckouts(
      preview({ rooms: [{ stayId: 1, tagCode: 'A1', roomNo: 'K701', stayNo: 'RZ1' }], usages: [{ usageId: 9, usageNo: 'U9', tagCode: 'A1', spaceCode: 'P301', spaceName: '轰趴', priced: true }] }),
    );
    expect(r).toEqual({ body: {}, summary: '' });
  });
  it('有 due 的客房、轰趴房各带上看到的金额；due 为 null（有押金、不能一步的）不带', () => {
    const r = oneStepCheckouts(
      preview({
        rooms: [
          { stayId: 1, tagCode: 'A1', roomNo: 'K701', stayNo: 'RZ1', due: 9900, blocked: null },
          { stayId: 2, tagCode: 'A2', roomNo: 'K702', stayNo: 'RZ2', due: null, blocked: '有押金' },
        ],
        usages: [
          { usageId: 9, usageNo: 'U9', tagCode: 'A1', spaceCode: 'P301', spaceName: '轰趴', priced: true, due: 159900 },
          { usageId: 10, usageNo: 'U10', tagCode: 'A1', spaceCode: 'P302', spaceName: '轰趴', priced: true, due: null },
        ],
      }),
    );
    expect(r).toEqual({ body: { roomCheckouts: [{ stayId: 1, expectedDue: 9900 }], usageCheckouts: [{ usageId: 9, expectedFee: 159900 }] }, summary: '退房 1 间并结束 P301 并' });
  });
});
