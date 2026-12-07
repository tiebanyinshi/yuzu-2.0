// 工作台卡片模板的吸附、距离与对齐（8.4.x，《工作台元素自由编辑需求》需求六，docs/STUDIO_FREE_EDIT.md 第 5 节）
import { describe, expect, it } from 'vitest';
import { EMENU_HEADER_MID, EMENU_SAFE } from '@shared/studio';
import { alignMid, alignPlan, isSafeLine, ratioResize, ratioSize, safeOverflow, SAFE_BOX, sideGaps, spacingSnap } from '../src/client/features/studio/snapping';

const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

describe('安全边', () => {
  it('与检查里的安全边是同一条线', () => {
    expect(SAFE_BOX).toEqual({ x: EMENU_SAFE.left, y: EMENU_SAFE.top, w: EMENU_SAFE.right - EMENU_SAFE.left, h: EMENU_SAFE.bottom - EMENU_SAFE.top });
    expect(isSafeLine('x', 40)).toBe(true);
    expect(isSafeLine('x', 984)).toBe(true);
    expect(isSafeLine('y', 728)).toBe(true);
    expect(isSafeLine('x', 512)).toBe(false);
  });

  it('出了安全边说清哪个方向、多少；没出给 null', () => {
    expect(safeOverflow(box(100, 200, 300, 200))).toBeNull();
    expect(safeOverflow(box(700, 200, 328.5, 200))).toBe('右 44.5');
    expect(safeOverflow(box(30, 90, 100, 700))).toBe('左 10、上 12、下 62');
    // 半个像素以内不算（量出来的框有小数）
    expect(safeOverflow(box(39.6, 200, 100, 100))).toBeNull();
  });
});

describe('四边距离', () => {
  it('左右找上下有重叠的块、上下找左右有重叠的块，都没有就到安全边', () => {
    const me = box(400, 300, 100, 100);
    const others = [box(200, 320, 100, 50), box(600, 250, 80, 80), box(420, 150, 50, 60), box(100, 600, 50, 50)];
    const g = sideGaps(me, others);
    expect(g.left).toEqual({ from: 300, to: 400, kind: 'block' });
    expect(g.right).toEqual({ from: 500, to: 600, kind: 'block' });
    expect(g.top).toEqual({ from: 210, to: 300, kind: 'block' });
    expect(g.bottom).toEqual({ from: 400, to: 728, kind: 'safe' });
  });
});

describe('等距吸附', () => {
  it('左右两边空得差不多时挪成一样，标出两段', () => {
    const left = box(100, 100, 100, 100);
    const right = box(500, 100, 100, 100);
    // 左边空 98、右边空 102：挪 2 以后两边都是 100
    const r = spacingSnap(box(298, 100, 100, 100), [left, right], 5);
    expect(r.dx).toBeCloseTo(2);
    expect(r.dy).toBe(0);
    expect(r.marks).toEqual([
      { axis: 'x', from: 200, to: 300 },
      { axis: 'x', from: 400, to: 500 },
    ]);
  });

  it('差得多了不吸；只有一边有块不吸', () => {
    expect(spacingSnap(box(250, 100, 100, 100), [box(100, 100, 100, 100), box(500, 100, 100, 100)], 5).dx).toBe(0);
    expect(spacingSnap(box(298, 100, 100, 100), [box(100, 100, 100, 100)], 5).dx).toBe(0);
  });
});

describe('对齐、等距均分', () => {
  const boxes = new Map([
    ['a', box(100, 100, 50, 40)],
    ['b', box(130, 180, 80, 20)],
    ['c', box(90, 300, 60, 60)],
  ]);

  it('左对齐、右对齐对到最左、最右的边', () => {
    expect(Object.fromEntries(alignPlan(boxes, 'left'))).toEqual({ a: { dx: -10, dy: 0 }, b: { dx: -40, dy: 0 } });
    expect(Object.fromEntries(alignPlan(boxes, 'right'))).toEqual({ a: { dx: 60, dy: 0 }, c: { dx: 60, dy: 0 } });
  });

  it('上下居中：几块对到合起来的中线，一块时对到给的中线（顶栏的中线）', () => {
    const row = new Map([
      ['a', box(0, 40, 20, 20)],
      ['b', box(50, 50, 20, 40)],
    ]);
    // 合起来 40..90，中线 65
    expect(Object.fromEntries(alignPlan(row, 'vcenter'))).toEqual({ a: { dx: 0, dy: 15 }, b: { dx: 0, dy: -5 } });
    expect(Object.fromEntries(alignPlan(new Map([['x', box(0, 40, 20, 20)]]), 'vcenter', alignMid(true)))).toEqual({ x: { dx: 0, dy: EMENU_HEADER_MID - 50 } });
  });

  it('等距：两头不动，中间的挪到间距一样；不到三块不动', () => {
    const icons = new Map([
      ['lang', box(800, 40, 20, 20)],
      ['search', box(830, 40, 20, 20)],
      ['order', box(900, 40, 20, 20)],
      ['tag', box(940, 40, 40, 20)],
    ]);
    const plan = alignPlan(icons, 'hspace');
    expect(plan.has('lang')).toBe(false);
    expect(plan.has('tag')).toBe(false);
    // 800..980 共 180，块宽合计 100，三段空各 80/3
    const gap = 80 / 3;
    expect(plan.get('search')!.dx).toBeCloseTo(820 + gap - 830);
    expect(plan.get('order')!.dx).toBeCloseTo(820 + gap + 20 + gap - 900);
    expect(alignPlan(new Map([...icons].slice(0, 2)), 'hspace').size).toBe(0);
    // 竖着排的一列（文字陈列）
    const rows = new Map([
      ['row1', box(40, 174.6, 400, 40)],
      ['row2', box(40, 260, 400, 40)],
      ['row3', box(40, 354.1, 400, 40)],
    ]);
    expect(alignPlan(rows, 'vspace').get('row2')!.dy).toBeCloseTo((174.6 + 354.1) / 2 - 260);
  });
});

describe('安全边：设计稿原来就压着一点的不算', () => {
  it('没比原来出得更多不报，出得更多才报', () => {
    const base = box(500, 200, 487.1, 40); // 原来就超出右边 3.1
    expect(safeOverflow(box(500, 260, 487.1, 40), SAFE_BOX, base)).toBeNull();
    expect(safeOverflow(box(520, 260, 487.1, 40), SAFE_BOX, base)).toBe('右 23.1');
  });
});

describe('字标上下拉伸、输宽高都等比（《工作台需求汇总 1.3》需求 2）', () => {
  const ratio = 5;
  const spot = { x: 40, y: 50, w: 100, h: 20 };
  const close = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => {
    for (const k of ['x', 'y', 'w', 'h'] as const) expect(a[k], k).toBeCloseTo(b[k], 6);
  };

  it('拉下边：只看竖着拉的量，宽按比例跟着，上沿与左边不动；横着晃不影响', () => {
    close(ratioResize(spot, 20, ratio, 's', 0, 10), { x: 40, y: 50, w: 150, h: 30 });
    close(ratioResize(spot, 20, ratio, 's', 80, 10), { x: 40, y: 50, w: 150, h: 30 });
  });

  it('拉上边：往上拉放大、往下拉缩小，下沿不动', () => {
    close(ratioResize(spot, 20, ratio, 'n', 0, -10), { x: 40, y: 40, w: 150, h: 30 });
    close(ratioResize(spot, 20, ratio, 'n', 0, 6), { x: 40, y: 56, w: 70, h: 14 });
  });

  it('拉角照旧：按拉得多的方向，对角不动；宽高比始终不变', () => {
    close(ratioResize(spot, 20, ratio, 'nw', -50, -2), { x: -10, y: 40, w: 150, h: 30 });
    for (const [h, dx, dy] of [
      ['se', 13, 7],
      ['n', 3, -9],
      ['sw', -40, 1],
    ] as const) {
      const r = ratioResize(spot, 20, ratio, h, dx, dy);
      expect(r.w / r.h).toBeCloseTo(ratio, 6);
    }
  });

  it('最小一半、最大两倍半', () => {
    expect(ratioResize(spot, 20, ratio, 's', 0, -100).h).toBe(10);
    expect(ratioResize(spot, 20, ratio, 'n', 0, -500).h).toBe(50);
  });

  it('面板输宽或高：另一边按比例跟着，同样限在 0.5–2.5 倍', () => {
    expect(ratioSize('h', 30, 20, ratio)).toEqual({ w: 150, h: 30 });
    expect(ratioSize('w', 120, 20, ratio)).toEqual({ w: 120, h: 24 });
    expect(ratioSize('h', 1, 20, ratio)).toEqual({ w: 50, h: 10 });
    expect(ratioSize('w', 9999, 20, ratio)).toEqual({ w: 250, h: 50 });
  });
});
