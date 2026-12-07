// 库存入库优化（店主 2026-12-07，docs/INBOUND.md）的纯函数：入库时从物料档案查物品（名称 / 编号模糊、条码精确），
// 扫码枪按键盘输入的识别（IB11）。不连数据库。

import { describe, expect, it } from 'vitest';
import type { Material } from '../src/shared/inventory';
import { feedScanKey, searchMaterials, SCAN_GAP_MS, SCAN_MIN_LENGTH, shelfLabel, type ScanBurst } from '../src/shared/inbound';

const mat = (over: Partial<Material>): Material =>
  ({
    id: 1,
    code: 'M001',
    barcode: null,
    name: '矿泉水',
    specification: '550ml×24',
    category: '饮品',
    location: '',
    tracked: true,
    active: true,
    ...over,
  }) as Material;

const list = [
  mat({ id: 1, code: 'M001', name: '矿泉水', barcode: '6901234567890' }),
  mat({ id: 2, code: 'M002', name: '苏打水', specification: '330ml', barcode: '6909999000011' }),
  mat({ id: 3, code: 'M003', name: '矿泉水（大桶）', specification: '18.9L' }),
  mat({ id: 4, code: 'M004', name: '停用的矿泉水', active: false }),
  mat({ id: 5, code: 'M005', name: '不受管的矿泉水', tracked: false }),
];

describe('searchMaterials（P01）', () => {
  it('按名称模糊查：只查受管、在用的', () => {
    const r = searchMaterials(list, '矿泉');
    expect(r.list.map((m) => m.id)).toEqual([1, 3]);
    expect(r.exact).toEqual([]);
  });

  it('条形码精确命中排在最前，只有一条（扫码直接带入）', () => {
    const r = searchMaterials(list, '6901234567890');
    expect(r.exact.map((m) => m.id)).toEqual([1]);
    expect(r.list[0]!.id).toBe(1);
  });

  it('编号精确命中（不分大小写），并带上模糊命中的', () => {
    const r = searchMaterials(list, 'm002');
    expect(r.exact.map((m) => m.id)).toEqual([2]);
    expect(r.list.map((m) => m.id)).toEqual([2]);
  });

  it('多段关键字都要命中（名称 + 规格）', () => {
    expect(searchMaterials(list, '矿泉 18.9').list.map((m) => m.id)).toEqual([3]);
  });

  it('查不到时列表为空（页面提示「物品未建档」）', () => {
    const r = searchMaterials(list, '可乐');
    expect(r.list).toEqual([]);
    expect(r.exact).toEqual([]);
  });

  it('停用的物料用条码也查不到', () => {
    const r = searchMaterials([mat({ id: 9, barcode: '1111222233334', active: false })], '1111222233334');
    expect(r.exact).toEqual([]);
    expect(r.list).toEqual([]);
  });
});

describe('feedScanKey（扫码枪识别，IB11）', () => {
  const type = (text: string, gap: number, start = 1000) => {
    let burst: ScanBurst | null = null;
    let at = start;
    for (const ch of text) {
      burst = feedScanKey(burst, ch, at).burst;
      at += gap;
    }
    return feedScanKey(burst, 'Enter', at - gap + Math.min(gap, SCAN_GAP_MS));
  };

  it('连续快速输入 + 回车 = 扫码', () => {
    expect(type('6901234567890', 10).code).toBe('6901234567890');
  });

  it('人手打字（间隔长）不算扫码', () => {
    expect(type('6901234567890', 120).code).toBeNull();
  });

  it('太短的一串不算扫码', () => {
    expect(type('12', 10).code).toBeNull();
    expect('1234'.length).toBe(SCAN_MIN_LENGTH);
    expect(type('1234', 10).code).toBe('1234');
  });

  it('中间停顿后重新开始一串：只认停顿之后连续扫进来的', () => {
    let burst: ScanBurst | null = null;
    burst = feedScanKey(burst, 'x', 0).burst;
    burst = feedScanKey(burst, 'y', 500).burst;
    let at = 500;
    for (const ch of '12345') burst = feedScanKey(burst, ch, (at += 8)).burst;
    expect(feedScanKey(burst, 'Enter', at + 8).code).toBe('y12345');
  });

  it('方向键等非字符键打断一串', () => {
    let burst: ScanBurst | null = feedScanKey(null, '1', 0).burst;
    burst = feedScanKey(burst, '2', 5).burst;
    expect(feedScanKey(burst, 'ArrowDown', 10).burst).toBeNull();
  });

  it('回车与最后一个字隔太久不算扫码', () => {
    let burst: ScanBurst | null = null;
    let at = 0;
    for (const ch of '123456') burst = feedScanKey(burst, ch, (at += 8)).burst;
    expect(feedScanKey(burst, 'Enter', at + 1000).code).toBeNull();
  });
});

describe('shelfLabel', () => {
  it('有说明时带上说明', () => {
    expect(shelfLabel({ code: 'J-1', name: '' })).toBe('J-1');
    expect(shelfLabel({ code: 'J-1', name: '干货区' })).toBe('J-1 · 干货区');
  });
});
