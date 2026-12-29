import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { docRequestHashes, normalizeReceipt, parseDocRequest } from '../src/server/modules/inventory/doc-request';

const line = { materialId: 7, deliveredMilli: 4000, acceptedMilli: 3000, rejectReason: '破损' };
const receipt = { clientKey: randomUUID(), docDate: '2026-01-01', docType: 'receipt', supplierId: 3, lines: [line] };
function request(patch: Record<string, unknown> = {}) {
  const { body, meta } = parseDocRequest({ ...receipt, ...patch });
  const normalized = normalizeReceipt(body);
  return { body: normalized, ...docRequestHashes(normalized, meta) };
}
test('收货去重后仅剩一张采购单，与旧版单选提交的两个重试摘要都一致', () => {
  const before = request({ purchaseOrderId: 8 });
  expect(request({ purchaseOrderIds: [8, 8] })).toEqual(before);
  expect(request({ purchaseOrderIds: [8, 9] }).requestHash).not.toEqual(before.requestHash);
  expect(() => request({ purchaseOrderId: 8, purchaseOrderIds: [9] })).toThrow('关联的采购单前后不一致');
});

test('收货重提兼容默认值，保留待判数量、票面价与操作意图的差异', () => {
  const before = request();
  expect(request({ lines: [{ ...line, holdMilli: 0, paperPriceCents: null }], photoImageIds: [], action: 'submit', approveNow: false })).toEqual(before);
  for (const patch of [{ lines: [{ ...line, holdMilli: 1000 }] }, { lines: [{ ...line, paperPriceCents: 900 }] }, { action: 'save' }, { approveNow: true }]) {
    const after = request(patch);
    expect(after.requestHash).not.toBe(before.requestHash);
    expect(after.legacy826Hash).not.toBe(before.legacy826Hash);
  }
});

test('同一目标仓归并到表头，不同目标仓保留分仓信息', () => {
  const a = { ...line, warehouseId: 91 };
  const b = { ...line, materialId: 8, warehouseId: 91 };
  const together = request({ lines: [a, b] });
  expect(together.body).toMatchObject({ warehouseId: 91 });
  expect(together).toEqual(request({ warehouseId: 91, lines: [a, b] }));
  const separate = request({ lines: [a, { ...b, warehouseId: 92 }] });
  expect(separate.body).toMatchObject({ warehouseId: null });
  expect(separate.requestHash).not.toBe(together.requestHash);
});
