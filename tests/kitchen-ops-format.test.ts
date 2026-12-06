// 后厨本机待重提记录只认哪几种请求（8.4.5，Codex 安全审查 #249）：封闭格式，带说明字段、地址或编号对不上的都不认。
import { describe, expect, it } from 'vitest';
import { kitchenOpLabel } from '../src/client/features/dining/kitchenOpsFormat';

const key = '0b6f1c1e-3a2d-4d8e-9a51-2f7f9b0c1d23';
const waste = (body: Record<string, unknown>, url = '/api/kitchen/waste') => kitchenOpLabel({ key, method: 'POST', url, body: { clientKey: key, ...body } });

describe('后厨本机待重提记录', () => {
  it('认得三种：记损耗、做好一批、用完 / 倒掉', () => {
    expect(waste({ reason: 'spoiled', subject: 'material', subjectId: 3, qtyMilli: 1500, warehouseId: 1 })).toBe('记损耗（变质）');
    expect(waste({ reason: 'leftover', subject: 'tray', subjectId: 2, qtyMilli: 3000, warehouseId: null })).toBe('记损耗（剩菜）');
    expect(kitchenOpLabel({ key, method: 'POST', url: '/api/kitchen/prep/7/batches', body: { clientKey: key } })).toBe('备菜做好一批');
    expect(kitchenOpLabel({ key, method: 'POST', url: '/api/kitchen/prep/batches/9/close', body: { clientKey: key, kind: 'discarded' } })).toBe('备菜这一批倒掉了');
  });

  it('带名字之类的说明字段、原因或种类不对、数量不是正整数、地址或方法不对、编号对不上的都不认', () => {
    expect(waste({ reason: 'spoiled', subject: 'material', subjectId: 3, qtyMilli: 1500, name: '假的名字' })).toBeNull();
    expect(waste({ reason: 'stolen', subject: 'material', subjectId: 3, qtyMilli: 1500 })).toBeNull();
    expect(waste({ reason: 'spoiled', subject: 'prep', subjectId: 3, qtyMilli: 1500 })).toBeNull();
    expect(waste({ reason: 'spoiled', subject: 'item', subjectId: 3, qtyMilli: 1.5 })).toBeNull();
    expect(waste({ reason: 'spoiled', subject: 'item', subjectId: 3, qtyMilli: 1000 }, '/api/kitchen/waste/1/void')).toBeNull();
    expect(kitchenOpLabel({ key, method: 'PUT', url: '/api/kitchen/waste', body: { clientKey: key, reason: 'spoiled', subject: 'item', subjectId: 3, qtyMilli: 1000 } })).toBeNull();
    expect(kitchenOpLabel({ key, method: 'POST', url: '/api/kitchen/prep/7/batches', body: { clientKey: 'another' } })).toBeNull();
    expect(kitchenOpLabel({ key, method: 'POST', url: '/api/kitchen/prep/batches/9/close', body: { clientKey: key, kind: 'eaten' } })).toBeNull();
    expect(kitchenOpLabel({ key: 'not-a-uuid', method: 'POST', url: '/api/kitchen/prep/7/batches', body: { clientKey: 'not-a-uuid' } })).toBeNull();
  });

  it('厨房单（餐厅第 1 批）：补打（可以带改打到哪台）、「不用打了」；别的字段、打印机编号不是正整数、地址不对的不认', () => {
    const op = (url: string, body: Record<string, unknown>) => kitchenOpLabel({ key, method: 'POST', url, body: { clientKey: key, ...body } });
    expect(op('/api/kitchen/tickets/12/reprint', {})).toBe('补打厨房单');
    expect(op('/api/kitchen/tickets/12/reprint', { deviceId: 3 })).toBe('补打厨房单');
    expect(op('/api/kitchen/tickets/12/dismiss', {})).toBe('厨房单不用打了');
    expect(op('/api/kitchen/tickets/12/reprint', { deviceId: 0 })).toBeNull();
    expect(op('/api/kitchen/tickets/12/reprint', { deviceId: '3' })).toBeNull();
    expect(op('/api/kitchen/tickets/12/reprint', { note: '假的说明' })).toBeNull();
    expect(op('/api/kitchen/tickets/12/dismiss', { deviceId: 3 })).toBeNull();
    expect(op('/api/kitchen/tickets/0/dismiss', {})).toBeNull();
    expect(op('/api/kitchen/tickets/12/print', {})).toBeNull();
  });
});
