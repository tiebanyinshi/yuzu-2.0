// 品牌部《电子菜单工作台需求汇总》（店主 2026-12-11，docs/EMENU_STUDIO_1211.md）：只测纯函数（不连数据库）。
// 第 1 条 多选按参考对齐；第 2 条 返回上一版找哪一版；第 5 条 后台每页图片裁切的收拾。
import { describe, expect, it } from 'vitest';
import { defaultStudioDoc, editSlot, effectiveOverride, setPartFlags, type StudioDoc, type StudioVersionView } from '../src/shared/studio';
import { cleanCrops, CropSchema, cropSlots, cropsWithoutDish, hasCrops } from '../src/shared/emenu-crops';
import { alignPlan } from '../src/client/features/studio/snapping';
import { alignPicks, picksOf } from '../src/client/features/studio/pickAlign';
import { pickId, splitPick, type PartBox } from '../src/client/features/studio/tplEditor';
import { previousVersion } from '../src/client/features/studio/previousVersion';

const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

describe('按参考对齐（第 1 条）', () => {
  const boxes = new Map([
    ['b', box(130, 180, 80, 20)],
    ['a', box(100, 100, 50, 40)],
    ['c', box(90, 300, 60, 60)],
  ]);

  it('给了参考：左、右、左右居中、上下居中都对到参考，参考自己不动', () => {
    expect(Object.fromEntries(alignPlan(boxes, 'left', undefined, 'b'))).toEqual({ a: { dx: 30, dy: 0 }, c: { dx: 40, dy: 0 } });
    expect(Object.fromEntries(alignPlan(boxes, 'right', undefined, 'b'))).toEqual({ a: { dx: 60, dy: 0 }, c: { dx: 60, dy: 0 } });
    // 参考 b 的中线 170
    expect(Object.fromEntries(alignPlan(boxes, 'hcenter', undefined, 'b'))).toEqual({ a: { dx: 45, dy: 0 }, c: { dx: 50, dy: 0 } });
    // 参考 b 的上下中线 190；给了顶栏中线也按参考
    expect(Object.fromEntries(alignPlan(boxes, 'vcenter', 400, 'b'))).toEqual({ a: { dx: 0, dy: 70 }, c: { dx: 0, dy: -140 } });
  });

  it('不给参考照原来的：左右居中对到合起来的中线', () => {
    // 合起来 90..210，中线 150
    expect(Object.fromEntries(alignPlan(boxes, 'hcenter'))).toEqual({ b: { dx: -20, dy: 0 }, a: { dx: 25, dy: 0 }, c: { dx: 30, dy: 0 } });
    // 参考不在里面也照原来的
    expect(alignPlan(boxes, 'left', undefined, 'zz')).toEqual(alignPlan(boxes, 'left'));
  });

  it('选中的一项写成「块」或「块/元素」；第一项是先选中的（参考）', () => {
    expect(pickId('a.text', 'name')).toBe('a.text/name');
    expect(pickId('a.photo')).toBe('a.photo');
    expect(splitPick('b.text/price')).toEqual({ slot: 'b.text', part: 'price' });
    expect(splitPick('b.photo')).toEqual({ slot: 'b.photo', part: null });
    expect(picksOf({ slot: 'a.text', part: 'name', extra: ['b.text/name'] })).toEqual(['a.text/name', 'b.text/name']);
    expect(picksOf({ slot: null, part: null, extra: [] })).toEqual([]);
  });

  describe('不同菜的元素一起对齐（两道菜的菜名）', () => {
    const tpl = { scope: { layout: 'duo_row', page: null }, layout: 'duo_row' } as const;
    // 第 2 道的块里面放大了 2 倍：屏上挪 10，块里面挪 5
    const parts = new Map<string, PartBox>([
      ['a.text/name', { box: box(40, 560, 100, 20), k: 1 }],
      ['b.text/name', { box: box(430, 570, 120, 20), k: 2 }],
    ]);
    const nameOf = (d: StudioDoc, slot: string) => effectiveOverride(d, tpl.scope, slot)?.parts?.name;

    it('对到先选中的那个；后选中的挪，按块里面的放大倍数换算；两档联动时放大一档挪同样的距离', () => {
      const d = alignPicks(defaultStudioDoc('emenu'), tpl, ['a.text/name', 'b.text/name'], null, parts, 'vcenter', 'design', true);
      expect(nameOf(d, 'a.text')).toBeUndefined();
      expect(nameOf(d, 'b.text')?.design).toEqual({ dy: -5 });
      // 反过来先选第 2 道：第 1 道往下挪 10
      const r = alignPicks(defaultStudioDoc('emenu'), tpl, ['b.text/name', 'a.text/name'], null, parts, 'vcenter', 'design', true);
      expect(nameOf(r, 'b.text')).toBeUndefined();
      expect(nameOf(r, 'a.text')?.design).toEqual({ dy: 10 });
    });

    it('锁了的不挪', () => {
      const locked = editSlot(defaultStudioDoc('emenu'), tpl.scope, 'b.text', (o) => setPartFlags(o, 'name', { locked: true }));
      const d = alignPicks(locked, tpl, ['a.text/name', 'b.text/name'], null, parts, 'left', 'design', true);
      expect(nameOf(d, 'b.text')?.design).toBeUndefined();
    });

    it('只选了一项不动', () => {
      const d0 = defaultStudioDoc('emenu');
      expect(alignPicks(d0, tpl, ['a.text/name'], null, parts, 'left', 'design', true)).toBe(d0);
    });
  });
});

describe('返回上一版找哪一版（第 2 条）', () => {
  const v = (version: number, more: Partial<StudioVersionView> = {}): StudioVersionView => ({
    id: version,
    version,
    kind: 'publish',
    rollbackOf: null,
    note: '',
    screensChanged: [],
    publishedAt: '2026-12-01T00:00:00Z',
    publishedBy: '店主',
    effectiveAt: null,
    cancelledAt: null,
    cancelledBy: null,
    ...more,
  });
  const now = Date.parse('2026-12-11T00:00:00Z');

  it('现在用的那一版之前、真的用过的最近一版：撤销了的、还没到点的不算', () => {
    const list = [v(6, { effectiveAt: '2026-12-20T00:00:00Z' }), v(5, { current: true }), v(4, { cancelledAt: '2026-12-02T00:00:00Z', effectiveAt: '2026-12-03T00:00:00Z' }), v(3), v(2)];
    const found = previousVersion(list, now);
    expect(found?.current.version).toBe(5);
    expect(found?.previous?.version).toBe(3);
  });

  it('只发布过一版：上一版是内置的默认版面（previous 为 null）；没发布过：null', () => {
    expect(previousVersion([v(1, { current: true })], now)).toEqual({ current: expect.objectContaining({ version: 1 }), previous: null });
    expect(previousVersion([], now)).toBeNull();
  });
});

describe('后台每页的图片裁切（第 5 条）', () => {
  it('图片位置：封面两张、两道并排各一张、纯文字的没有', () => {
    expect(cropSlots('cover').map((s) => s.key)).toEqual(['detail', 'photo']);
    expect(cropSlots('duo_row').map((s) => s.key)).toEqual(['a.photo', 'b.photo']);
    expect(cropSlots('list_text')).toEqual([]);
  });

  it('存之前收拾：只留这种版面的图片位置，留一位小数', () => {
    expect(cleanCrops('duo_row', { 'a.photo': { x: 33.333, y: 50, zoom: 1.25 }, 'a.text': { x: 1, y: 1, zoom: 1 }, photo: { x: 1, y: 1, zoom: 1 } })).toEqual({
      'a.photo': { x: 33.3, y: 50, zoom: 1.3 },
    });
    expect(cleanCrops('list_text', { photo: { x: 1, y: 1, zoom: 1 } })).toEqual({});
    expect(cleanCrops('cover', undefined)).toEqual({});
  });

  it('换了某个位置上的菜：那道菜的图片裁切丢掉，别的留着', () => {
    const crops = { 'a.photo': { x: 10, y: 20, zoom: 2 }, 'b.photo': { x: 30, y: 40, zoom: 1 } };
    expect(cropsWithoutDish('duo_row', crops, 1)).toEqual({ 'a.photo': { x: 10, y: 20, zoom: 2 } });
    expect(cropsWithoutDish('duo_row', crops, 0)).toEqual({ 'b.photo': { x: 30, y: 40, zoom: 1 } });
    expect(crops).toHaveProperty('b.photo');
    expect(hasCrops({})).toBe(false);
    expect(hasCrops(undefined)).toBe(false);
    expect(hasCrops(crops)).toBe(true);
  });

  it('焦点 0–100、放大 1–4，出了范围拒绝', () => {
    expect(CropSchema.safeParse({ x: 0, y: 100, zoom: 4 }).success).toBe(true);
    expect(CropSchema.safeParse({ x: -1, y: 50, zoom: 1 }).success).toBe(false);
    expect(CropSchema.safeParse({ x: 50, y: 50, zoom: 0.5 }).success).toBe(false);
    expect(CropSchema.safeParse({ x: 50, y: 50, zoom: 5 }).success).toBe(false);
    expect(CropSchema.safeParse({ x: Number.NaN, y: 50, zoom: 1 }).success).toBe(false);
  });
});
