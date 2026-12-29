import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { blankForm, blankLine } from '../src/client/features/inventory/docDraft';
import { docDraftKey, openDocDraft } from '../src/client/features/inventory/docDraftStorage';
import { changeWarehouse } from '../src/client/features/inventory/receiptWarehouse';

const values = new Map<string, string>();
const storage = {
  getItem: (k: string) => values.get(k) ?? null,
  setItem: (k: string, v: string) => values.set(k, v),
  removeItem: (k: string) => values.delete(k),
};
beforeEach(() => {
  values.clear();
  vi.stubGlobal('localStorage', storage);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const owner = { instance: 'test' as const, store: { id: 1 }, staff: { id: 3 } };
const scope = { kind: 'central' as const, dept: null };
const key = docDraftKey(owner, 'receipt', scope);
const form = { ...blankForm('2026-12-28'), lines: [blankLine(7, { shelf: '旧库位' })] };
const body = { clientKey: form.clientKey, docType: 'receipt', lines: [{ materialId: 7, acceptedMilli: 1000 }], action: 'submit', approveNow: false };
it('区分实例、门店、员工、入口、部门和单据类型', () => {
  const keys = [
    key,
    docDraftKey({ ...owner, store: { id: 2 } }, 'receipt', scope),
    docDraftKey({ ...owner, staff: { id: 4 } }, 'receipt', scope),
    docDraftKey({ ...owner, instance: 'demo' }, 'receipt', scope),
    docDraftKey(owner, 'receipt', { ...scope, kind: 'direct' }),
    docDraftKey(owner, 'receipt', { ...scope, kind: 'urgent' }),
    docDraftKey(owner, 'opening', scope),
    ...[1, 2].map((id) => docDraftKey(owner, 'opening', { kind: 'dept', dept: { id, name: '部门', warehouseId: id + 10 } })),
  ];
  expect(new Set(keys).size).toBe(keys.length);
});
it('另一页改了草稿，过期页面不能覆盖、清除或改成待确认', () => {
  const tab = openDocDraft(key, 'receipt');
  expect(tab.save({ form })).toBe(true);
  const stale = openDocDraft(key, 'receipt');
  expect(tab.save({ form, pending: { body } })).toBe(true);
  expect(stale.save({ form })).toBe(false);
  expect(stale.save(null)).toBe(false);
  expect(stale.save({ form, pending: { body: { ...body, approveNow: true } } })).toBe(false);
  expect(openDocDraft(key, 'receipt').initial).toEqual({ form, pending: { body } });
});
it('读不到、内容损坏、编号不符都不能覆盖原始记录，写入读回不符不放行', () => {
  for (const raw of ['{', '{}', JSON.stringify({ form, pending: { body: { ...body, clientKey: crypto.randomUUID() } } })]) {
    values.set(key, raw);
    expect(openDocDraft(key, 'receipt').save({ form })).toBe(false);
    expect(values.get(key)).toBe(raw);
  }
  values.clear();
  vi.spyOn(storage, 'getItem').mockImplementationOnce(() => {
    throw new Error('blocked');
  });
  expect(openDocDraft(key, 'receipt').save({ form })).toBe(false);
  vi.spyOn(storage, 'setItem').mockImplementationOnce(() => values);
  expect(openDocDraft(key, 'receipt').save({ form, pending: { body } })).toBe(false);
});
it('逐行转整单按每行原仓处理，手填和手动清空均不跟默认库位走', () => {
  const materials = new Map([[7, { location: 'A1' }]]);
  const initial = {
    ...form,
    perLineWarehouse: true,
    lines: [
      blankLine(7, { warehouseId: 1, shelf: 'A1' }),
      blankLine(7, { warehouseId: 3, shelf: '' }),
      blankLine(7, { warehouseId: 3, shelf: '', shelfTouched: true }),
      blankLine(7, { warehouseId: 1, shelf: 'A1', shelfTouched: true }),
    ],
  };
  const all = changeWarehouse(initial, 4, materials);
  expect(all.lines.map((l) => l.shelf)).toEqual(['', '', '', 'A1']);
  expect(all.lines.map((l) => l.warehouseId)).toEqual([null, null, null, null]);
  const central = changeWarehouse(all, 1, materials);
  expect(central.lines.map((l) => l.shelf)).toEqual(['A1', 'A1', '', 'A1']);
  const one = changeWarehouse(central, 3, materials, central.lines[0]!.key);
  expect(one.lines.map((l) => [l.warehouseId, l.shelf])).toEqual([
    [3, ''],
    [1, 'A1'],
    [1, ''],
    [1, 'A1'],
  ]);
});
