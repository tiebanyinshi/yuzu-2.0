// 店主 2026-12-19 转来的《工作台优化需求 222》（docs/EMENU_STUDIO_1219.md）：只测纯函数（不连数据库）。
// 第 2、3 条 段间距；第 4、5 条 版式里新增图片、文字、文案（钉在这一页 / 这一种版式）；第 6 条 复制粘贴（贴了没变的说清楚、
// 上沿 / 下沿不是一种时位置照目标、新增的图文贴出新的一份）。
import { describe, expect } from 'vitest';
import { test } from './steps';
import {
  addCustomLayout,
  addGridLayout,
  checkStudioDoc,
  cleanOverride,
  copyPicks,
  defaultStudioDoc,
  deleteCustomLayout,
  deleteGridLayout,
  DocSchema,
  dropLayoutNodes,
  editSlot,
  effectiveOverride,
  EMENU_PGAP,
  findSlotDef,
  isInPageNode,
  isLayoutNode,
  isPageNode,
  layoutPinOf,
  mergeOverride,
  pageNodesOf,
  pagePinOf,
  pastePicks,
  pgapEdit,
  pinNode,
  resolveSlot,
  setPageVariant,
  showsOnPage,
  slotHasPgap,
  slotSpot,
  unpinNode,
  validateStudioDoc,
  type EmenuScope,
  type StudioDoc,
  type StudioNode,
} from '../src/shared/studio';
import { gridLayoutKey } from '../src/shared/emenu-grid';
import { insertNode, makeImage, makeText, pasteNodes, resizeBox, screenOf } from '../src/client/features/studio/model';
import { copySpot, pinName, tplNodes, tplPin, tplShownPin } from '../src/client/features/studio/tplPins';

const L = 'duo_row';
const whole: EmenuScope = { layout: L, page: null };
const emenu = () => defaultStudioDoc('emenu');
const errorsOf = (d: StudioDoc) => validateStudioDoc(d).map((i) => i.message);
const text = (id: string, more: Partial<StudioNode> = {}): StudioNode => ({ ...makeText(100, 600, '文案'), id, ...more }) as StudioNode;
const withNodes = (d: StudioDoc, ...nodes: StudioNode[]) => nodes.reduce((acc, n) => insertNode(acc, 'menu', n), d);
const menuNodes = (d: StudioDoc) => screenOf(d, 'menu').nodes;

// ───────────────────────── 第 2、3 条 段间距 ─────────────────────────

describe('段间距（第 2、3 条）', () => {
  test('哪些块有、怎么存', async ({ step }) => {
    await step('菜名价格那一块、竖排小标题有；照片、顶栏里的没有', () => {
      expect(slotHasPgap(findSlotDef(L, 'a.text')!)).toBe(true);
      expect(slotHasPgap(findSlotDef('list_image', 'title')!)).toBe(true);
      expect(slotHasPgap(findSlotDef(L, 'a.photo')!)).toBe(false);
      expect(slotHasPgap(findSlotDef('header', 'logo')!)).toBe(false);
    });
    await step('改：四舍五入到 0.1，夹在上下限里；空的、不是数的当 0', () => {
      expect(pgapEdit({}, 12.34).pgap).toBe(12.3);
      expect(pgapEdit({}, 9999).pgap).toBe(EMENU_PGAP.max);
      expect(pgapEdit({}, -9999).pgap).toBe(EMENU_PGAP.min);
      expect(pgapEdit({ pgap: 20 }, null).pgap).toBe(0);
      expect(pgapEdit({ pgap: 20 }, Number.NaN).pgap).toBe(0);
      // 别的项不动
      expect(pgapEdit({ design: { w: 300 }, locked: true }, 8)).toEqual({ design: { w: 300 }, locked: true, pgap: 8 });
    });
    await step('画的时候：有才带上，0 当没有', () => {
      const def = findSlotDef(L, 'a.text')!;
      expect(resolveSlot(def, { pgap: 24 }).pgap).toBe(24);
      expect(resolveSlot(def, { pgap: 0 }).pgap).toBeUndefined();
      expect(resolveSlot(def, undefined).pgap).toBeUndefined();
    });
    await step('存的时候 0 不留；一页盖回版式的 0 要留（keepFalse）', () => {
      expect(cleanOverride({ pgap: 0 })).toEqual({});
      expect(cleanOverride({ pgap: 0 }, true)).toEqual({ pgap: 0 });
      expect(cleanOverride({ pgap: -6 })).toEqual({ pgap: -6 });
    });
  });

  test('一页与整种版式叠起来', async ({ step }) => {
    const page: EmenuScope = { layout: L, page: '7-0' };
    await step('整种版式设了 20，没单独改的页也是 20', () => {
      const d = editSlot(emenu(), whole, 'a.text', (o) => pgapEdit(o, 20));
      expect(d.templates?.[L]?.['a.text']).toEqual({ pgap: 20 });
      expect(effectiveOverride(d, page, 'a.text')?.pgap).toBe(20);
    });
    await step('这一页单独改成 36：只这一页 36，版式还是 20', () => {
      const d0 = editSlot(emenu(), whole, 'a.text', (o) => pgapEdit(o, 20));
      const d = editSlot(d0, page, 'a.text', (o) => pgapEdit(o, 36));
      expect(effectiveOverride(d, page, 'a.text')?.pgap).toBe(36);
      expect(effectiveOverride(d, { layout: L, page: '7-1' }, 'a.text')?.pgap).toBe(20);
      expect(d.pages?.['7-0']?.slots['a.text']).toEqual({ pgap: 36 });
    });
    await step('这一页改回 0（恢复默认）：盖住版式的 20', () => {
      const d0 = editSlot(emenu(), whole, 'a.text', (o) => pgapEdit(o, 20));
      const d = editSlot(d0, page, 'a.text', (o) => pgapEdit(o, 0));
      expect(resolveSlot(findSlotDef(L, 'a.text')!, effectiveOverride(d, page, 'a.text')).pgap).toBeUndefined();
      expect(d.pages?.['7-0']?.slots['a.text']).toEqual({ pgap: 0 });
    });
    await step('页的盖版式的；这一页改成与版式一样的数：这一页不重复存', () => {
      expect(mergeOverride({ pgap: 20 }, { pgap: 5 })?.pgap).toBe(5);
      expect(mergeOverride({ pgap: 20 }, { locked: true })?.pgap).toBe(20);
      const d0 = editSlot(emenu(), whole, 'a.text', (o) => pgapEdit(o, 20));
      const d = editSlot(d0, page, 'a.text', (o) => pgapEdit(o, 20));
      expect(d.pages?.['7-0']?.slots['a.text']).toBeUndefined();
      expect(effectiveOverride(d, page, 'a.text')?.pgap).toBe(20);
    });
  });

  test('格式与校验', async ({ step }) => {
    await step('超出上下限的读不进', () => {
      const d = emenu();
      const bad = { ...d, templates: { [L]: { 'a.text': { pgap: 999 } } } };
      expect(DocSchema.safeParse(bad).success).toBe(false);
      expect(DocSchema.safeParse({ ...d, templates: { [L]: { 'a.text': { pgap: 30 } } } }).success).toBe(true);
    });
    await step('照片写了段间距：报「没有段间距这一项」', () => {
      const d: StudioDoc = { ...emenu(), templates: { [L]: { 'a.photo': { pgap: 10 } } } };
      expect(errorsOf(d).some((m) => m.includes('没有「段间距」这一项'))).toBe(true);
      expect(errorsOf({ ...emenu(), templates: { [L]: { 'a.text': { pgap: 10 } } } })).toEqual([]);
    });
  });
});

// ───────────────────────── 第 4、5 条 版式里新增图片、文字、文案 ─────────────────────────

describe('版式里新增的图片、文字（第 4、5 条）', () => {
  test('钉在哪、画在哪一页', async ({ step }) => {
    await step('只这一页（page）与跟着一种版式（onLayout）只留一个，page 优先；钉不了的原样', () => {
      const t = text('t1');
      expect(pinNode(t, { page: '7-0' })).toMatchObject({ page: '7-0' });
      expect('onLayout' in pinNode(t, { page: '7-0' })).toBe(false);
      const onL = pinNode(t, { onLayout: L });
      expect(isLayoutNode(onL) && onL.onLayout).toBe(L);
      expect(isPageNode(onL)).toBe(false);
      expect(pinNode(onL, { page: '7-0', onLayout: L })).toMatchObject({ page: '7-0' });
      expect(isInPageNode(unpinNode(onL))).toBe(false);
      expect(isInPageNode(pinNode(onL, {}))).toBe(false);
      const btn = { type: 'button', id: 'b1', x: 0, y: 0, w: 10, h: 10 } as unknown as StudioNode;
      expect(pinNode(btn, { onLayout: L })).toBe(btn);
    });
    await step('一页跟着哪一种：用了新增版式的是它的编号，不然是这一页的版式', () => {
      const d0 = addCustomLayout(emenu(), 'uwide1', { name: '宽图', base: L, slots: {} });
      const d = setPageVariant(d0, '7-1', L, 'uwide1');
      expect(layoutPinOf(L, null)).toBe(L);
      expect(pagePinOf(d, '7-0', L)).toBe(L);
      expect(pagePinOf(d, '7-1', L)).toBe('uwide1');
    });
    await step('画在哪：这一页的、跟着这一页用的那一种的；别的页、别的版式的不画；藏起来的不画', () => {
      const nodes = [
        text('p0', { page: '7-0' } as Partial<StudioNode>),
        text('lay', { onLayout: L } as Partial<StudioNode>),
        text('other', { onLayout: 'cover' } as Partial<StudioNode>),
        text('free'),
      ];
      const all = (pageKey: string | null, pin: string | null) => {
        const r = pageNodesOf(nodes, pageKey, pin);
        return [...r.under, ...r.over].map((n) => n.id);
      };
      expect(all('7-0', L)).toEqual(['p0', 'lay']);
      expect(all('7-1', L)).toEqual(['lay']);
      expect(all('8-0', 'cover')).toEqual(['other']);
      // 「版式」里改整种版式：没有页，只画跟着它的
      expect(all(null, L)).toEqual(['lay']);
      expect(all(null, null)).toEqual([]);
      expect(showsOnPage(nodes[3]!, '7-0', L)).toBe(false);
      const hidden = [text('h', { onLayout: L, hidden: true } as Partial<StudioNode>)];
      expect(pageNodesOf(hidden, '7-0', L)).toEqual({ under: [], over: [] });
    });
    await step('垫在菜下面 / 盖在菜上面照图层的先后', () => {
      const d = emenu();
      const pagesAt = menuNodes(d).findIndex((n) => n.type === 'block' && n.block === 'menu.pages');
      expect(pagesAt).toBeGreaterThanOrEqual(0);
      const under = insertNode(d, 'menu', text('bg', { onLayout: L } as Partial<StudioNode>), pagesAt);
      const both = insertNode(under, 'menu', text('top', { onLayout: L } as Partial<StudioNode>));
      const r = pageNodesOf(menuNodes(both), '7-0', L);
      expect(r.under.map((n) => n.id)).toEqual(['bg']);
      expect(r.over.map((n) => n.id)).toEqual(['top']);
    });
  });

  test('「版式」里钉在正在改的地方', async ({ step }) => {
    await step('只改这一页钉在这一页；改整种版式钉在这一种；顶栏里不能加', () => {
      const d = emenu();
      expect(tplPin(d, { layout: L, page: '7-0' })).toEqual({ page: '7-0' });
      expect(tplPin(d, whole)).toEqual({ onLayout: L });
      expect(tplPin(d, { layout: 'header', page: null })).toBeNull();
      expect(tplShownPin(d, { layout: 'header', page: null })).toBeNull();
    });
    await step('新增的一种（在基础版式上改出来的）：钉在它自己的编号上，不落到基础版式', () => {
      const d = addCustomLayout(emenu(), 'uwide1', { name: '宽图', base: L, slots: {} });
      expect(tplPin(d, { layout: L, page: null, variant: 'uwide1' })).toEqual({ onLayout: 'uwide1' });
      expect(tplShownPin(d, { layout: L, page: null, variant: 'uwide1' })).toBe('uwide1');
      // 一页用了它：画布上这一页画的是跟着它的
      const used = setPageVariant(d, '7-1', L, 'uwide1');
      expect(tplShownPin(used, { layout: L, page: '7-1', variant: 'uwide1' })).toBe('uwide1');
      expect(tplShownPin(used, { layout: L, page: '7-0' })).toBe(L);
    });
    await step('画布上有哪些：这一页的与跟着这一种的（藏起来的也列着），别的不算', () => {
      const d = withNodes(
        emenu(),
        text('p0', { page: '7-0' } as Partial<StudioNode>),
        text('lay', { onLayout: L, hidden: true } as Partial<StudioNode>),
        text('other', { onLayout: 'cover' } as Partial<StudioNode>),
        text('free'),
      );
      expect(tplNodes(d, { layout: L, page: '7-0' }).map((n) => n.id)).toEqual(['p0', 'lay']);
      expect(tplNodes(d, whole).map((n) => n.id)).toEqual(['lay']);
      expect(tplNodes(d, { layout: 'header', page: null })).toEqual([]);
    });
    await step('版式的名字：内置的、新增的、自定义的；删掉了的给空', () => {
      const g = gridLayoutKey({ dishes: 4, photos: 1, arrange: 'row' }, 'abc');
      const d = addGridLayout(addCustomLayout(emenu(), 'uwide1', { name: '宽图', base: L, slots: {} }), g, '四菜 · 等宽');
      expect(pinName(d, L)).toBe('两菜 · 并排');
      expect(pinName(d, 'uwide1')).toBe('宽图');
      expect(pinName(d, g)).toBe('四菜 · 等宽');
      expect(pinName(emenu(), g)).toBeNull();
      expect(pinName(emenu(), 'ugone1')).toBeNull();
    });
  });

  test('「编辑文案」默认放在菜的下面', async ({ step }) => {
    const area = { x: 40, y: 133.8, w: 944, h: 594.2 };
    const size = { w: 120, h: 26 };
    const slots = [
      { dish: 0, box: { x: 40, y: 165, w: 386, h: 360 } },
      { dish: 0, box: { x: 40, y: 557, w: 370, h: 56 } },
      { dish: 1, box: { x: 426, y: 165, w: 558, h: 360 } },
      { dish: 1, box: { x: 426, y: 557, w: 420, h: 56 } },
      // 不按菜分的块（小标题）不算
      { box: { x: 900, y: 140, w: 40, h: 110 } },
    ];
    await step('第 1 道菜那一组最下面的一块下面 12、左边对齐', () => {
      expect(copySpot(slots, [], size, area)).toEqual({ x: 40, y: 625 });
    });
    await step('那里已经有了：放到第 2 道菜的下面', () => {
      expect(copySpot(slots, [{ x: 40, y: 625, w: 120, h: 26 }], size, area)).toEqual({ x: 426, y: 625 });
    });
    await step('每道菜下面都有了、或没有按菜分的块：页面内容区的左下角，往上错开', () => {
      const taken = [
        { x: 40, y: 625, w: 120, h: 26 },
        { x: 426, y: 625, w: 120, h: 26 },
      ];
      expect(copySpot(slots, taken, size, area)).toEqual({ x: 40, y: 702 });
      expect(copySpot([], [], size, area)).toEqual({ x: 40, y: 702 });
      expect(copySpot([], [{ x: 40, y: 702, w: 120, h: 26 }], size, area)).toEqual({ x: 40, y: 670 });
    });
    await step('菜一直排到页面底下：不放到安全边外面', () => {
      const tall = [{ dish: 0, box: { x: 40, y: 134, w: 400, h: 594 } }];
      const at = copySpot(tall, [], size, area);
      expect(at.y + size.h).toBeLessThanOrEqual(area.y + area.h);
    });
  });

  test('格式与校验', async ({ step }) => {
    await step('跟着版式的图、字读得进；编号不像版式的读不进', () => {
      const d = withNodes(emenu(), text('t1', { onLayout: L } as Partial<StudioNode>), { ...makeImage(10, 10, 'a'.repeat(64), 200, 100), id: 'i1', onLayout: 'uwide1' } as StudioNode);
      const parsed = DocSchema.safeParse(d);
      expect(parsed.success).toBe(true);
      expect(DocSchema.safeParse(withNodes(emenu(), text('t2', { onLayout: 'Bad Key!' } as Partial<StudioNode>))).success).toBe(false);
    });
    await step('旧版本不认识的 onLayout 是多出来的一项：回滚以后读的时候去掉，别的照旧', () => {
      const d = withNodes(emenu(), text('t1', { onLayout: L } as Partial<StudioNode>));
      const { onLayout: _drop, ...old } = menuNodes(d).find((n) => n.id === 't1') as StudioNode & { onLayout?: string };
      expect(DocSchema.safeParse(withNodes(emenu(), old as StudioNode)).success).toBe(true);
    });
    await step('只在这一页与跟着版式只能选一个', () => {
      const d = withNodes(emenu(), text('t1', { page: '7-0', onLayout: L } as Partial<StudioNode>));
      expect(errorsOf(d).some((m) => m.includes('只能选一个'))).toBe(true);
    });
    await step('起始页上的、框里的、组件里的不能跟着版式', () => {
      const onStart = insertNode(emenu(), 'start', text('t1', { onLayout: L } as Partial<StudioNode>));
      expect(errorsOf(onStart).some((m) => m.includes('能跟着版式'))).toBe(true);
      const comp: StudioDoc = { ...emenu(), components: { 'c-1': { name: '角标', node: text('t2', { onLayout: L } as Partial<StudioNode>) } } };
      expect(errorsOf(comp)).toContain('组件「角标」里的文字不能跟着版式');
    });
    await step('跟着的那一种版式没有了：发布前的检查提醒（黄字），不拦着存', () => {
      const d = withNodes(emenu(), text('t1', { onLayout: 'ugone1' } as Partial<StudioNode>));
      expect(errorsOf(d)).toEqual([]);
      const gone = (doc: StudioDoc) => checkStudioDoc(doc, { assets: new Map(), langSwitch: true }).filter((i) => i.nodeId === 't1' && i.message.includes('跟着的那种版式已经删掉了'));
      expect(gone(d).map((i) => i.level)).toEqual(['warn']);
      const fine = withNodes(emenu(), text('t1', { onLayout: L } as Partial<StudioNode>));
      expect(gone(fine)).toEqual([]);
    });
  });

  test('删掉一种版式：跟着它的图、字一起去掉', async ({ step }) => {
    await step('新增的一种', () => {
      const d0 = addCustomLayout(emenu(), 'uwide1', { name: '宽图', base: L, slots: {} });
      const d = withNodes(d0, text('mine', { onLayout: 'uwide1' } as Partial<StudioNode>), text('base', { onLayout: L } as Partial<StudioNode>), text('free'));
      const next = deleteCustomLayout(d, 'uwide1');
      const ids = menuNodes(next).map((n) => n.id);
      expect(ids).not.toContain('mine');
      expect(ids).toContain('base');
      expect(ids).toContain('free');
    });
    await step('自定义的一种（连同在它上面改出来的新增版式）', () => {
      const g = gridLayoutKey({ dishes: 4, photos: 1, arrange: 'row' }, 'abc');
      const d0 = addCustomLayout(addGridLayout(emenu(), g, '四菜 · 等宽'), 'ufour1', { name: '四菜宽', base: g, slots: {} });
      const d = withNodes(
        d0,
        text('on-grid', { onLayout: g } as Partial<StudioNode>),
        text('on-variant', { onLayout: 'ufour1' } as Partial<StudioNode>),
        text('keep', { onLayout: L } as Partial<StudioNode>),
      );
      const ids = menuNodes(deleteGridLayout(d, g)).map((n) => n.id);
      expect(ids).not.toContain('on-grid');
      expect(ids).not.toContain('on-variant');
      expect(ids).toContain('keep');
    });
    await step('没有跟着它的：节点那一列原样（不白白换一份）', () => {
      const nodes = [text('a'), text('b', { onLayout: L } as Partial<StudioNode>)];
      expect(dropLayoutNodes(nodes, 'cover')).toBe(nodes);
      expect(dropLayoutNodes(nodes, L).map((n) => n.id)).toEqual(['a']);
    });
  });
});

// ───────────────────────── 第 6 条 复制粘贴 ─────────────────────────

describe('复制粘贴（第 6 条）', () => {
  test('版式里的块：贴了没有变化的不算贴上了', async ({ step }) => {
    await step('复制完没换目标就贴（贴回它自己）：记在 same 里，版面不动', () => {
      const d = editSlot(emenu(), whole, 'a.photo', () => ({ design: { w: 300 } }));
      const r = pastePicks(d, whole, copyPicks(d, whole, ['a.photo'])!, ['a.photo']);
      expect(r.pasted).toEqual([]);
      expect(r.same).toEqual(['a.photo']);
      expect(r.doc).toBe(d);
    });
    await step('没选中、贴到同一编号（还是它自己）：一样', () => {
      const d = emenu();
      const r = pastePicks(d, whole, copyPicks(d, whole, ['a.text'])!, []);
      expect(r.pasted).toEqual([]);
      expect(r.same).toEqual(['a.text']);
    });
    await step('贴到另一块、样子真变了：算贴上了', () => {
      const d = editSlot(emenu(), whole, 'a.photo', () => ({ design: { w: 300 } }));
      const r = pastePicks(d, whole, copyPicks(d, whole, ['a.photo'])!, ['b.photo']);
      expect(r.pasted).toEqual(['b.photo']);
      expect(r.same).toEqual([]);
    });
    await step('一次贴几块：变了的算贴上，没变的记 same', () => {
      const d = editSlot(emenu(), whole, 'a.photo', () => ({ design: { w: 300 } }));
      const r = pastePicks(d, whole, copyPicks(d, whole, ['a.photo'])!, ['a.photo', 'b.photo']);
      expect(r.pasted).toEqual(['b.photo']);
      expect(r.same).toEqual(['a.photo']);
    });
    await step('段间距是样子的一部分：跟着贴过去', () => {
      const d = editSlot(emenu(), whole, 'a.text', (o) => pgapEdit(o, 30));
      const r = pastePicks(d, whole, copyPicks(d, whole, ['a.text'])!, ['b.text']);
      expect(r.pasted).toEqual(['b.text']);
      expect(effectiveOverride(r.doc, whole, 'b.text')?.pgap).toBe(30);
    });
  });

  test('贴到别的编号上：上下的位置照目标原来的', async ({ step }) => {
    // 「两菜 · 错落」：第 1 道的文字按上沿放；第 2 道的文字放大一档按下沿往上长（下沿 313，在照片上面）
    const S = 'duo_stagger';
    const scope: EmenuScope = { layout: S, page: null };
    const def = findSlotDef(S, 'b.text')!;
    await step('放大一档：第 2 道的文字还按原来的下沿放（原来掉到照片上面去了）', () => {
      const d = emenu();
      const before = slotSpot(resolveSlot(def, effectiveOverride(d, scope, 'b.text')), 'big');
      expect(before.bottom).toBe(313);
      const r = pastePicks(d, scope, copyPicks(d, scope, ['a.text'])!, ['b.text']);
      const after = slotSpot(resolveSlot(def, effectiveOverride(r.doc, scope, 'b.text')), 'big');
      expect(after.bottom).toBe(313);
      expect(after.x).toBe(before.x);
      // 大小照复制的（第 1 道的宽）
      expect(after.w).toBe(429);
    });
    await step('原样一档：左上角照第 2 道原来的，宽照第 1 道的', () => {
      const d = emenu();
      const before = slotSpot(resolveSlot(def, effectiveOverride(d, scope, 'b.text')), 'design');
      const r = pastePicks(d, scope, copyPicks(d, scope, ['a.text'])!, ['b.text']);
      const after = slotSpot(resolveSlot(def, effectiveOverride(r.doc, scope, 'b.text')), 'design');
      expect({ x: after.x, y: after.y }).toEqual({ x: before.x, y: before.y });
      expect(after.w).toBe(420);
    });
    await step('反过来（按下沿的贴到按上沿的）：也照目标原来的上沿', () => {
      const d = emenu();
      const a = findSlotDef(S, 'a.text')!;
      const before = slotSpot(resolveSlot(a, effectiveOverride(d, scope, 'a.text')), 'big');
      expect(before.bottom).toBeUndefined();
      const r = pastePicks(d, scope, copyPicks(d, scope, ['b.text'])!, ['a.text']);
      const after = slotSpot(resolveSlot(a, effectiveOverride(r.doc, scope, 'a.text')), 'big');
      expect(after.bottom).toBeUndefined();
      expect(after.y).toBe(before.y);
    });
  });

  test('新增的图片、文字：贴出新的一份', async ({ step }) => {
    const src = [text('t1', { onLayout: L } as Partial<StudioNode>)];
    await step('「版式」里贴：钉在正在改的这一页 / 这一种版式，换编号，往右下错开', () => {
      const d = withNodes(emenu(), ...src);
      const onPage = pasteNodes(d, 'menu', src, { offset: 16, pageKey: null, pin: { page: '7-0' } });
      const a = menuNodes(onPage.doc).find((n) => n.id === onPage.ids[0])!;
      expect(a.id).not.toBe('t1');
      expect(a).toMatchObject({ page: '7-0', x: 116, y: 616 });
      expect(isLayoutNode(a)).toBe(false);
      const onLayout = pasteNodes(d, 'menu', src, { offset: 16, pageKey: null, pin: { onLayout: 'cover' } });
      const b = menuNodes(onLayout.doc).find((n) => n.id === onLayout.ids[0])!;
      expect(isLayoutNode(b) && b.onLayout).toBe('cover');
    });
    await step('普通画布的菜单页上贴：跟着版式的照旧跟着那一种', () => {
      const d = withNodes(emenu(), ...src);
      const r = pasteNodes(d, 'menu', src, { offset: 16, pageKey: '7-0' });
      const n = menuNodes(r.doc).find((x) => x.id === r.ids[0])!;
      expect(isLayoutNode(n) && n.onLayout).toBe(L);
    });
    await step('贴到别的屏：不跟着版式（只有菜单页能跟）', () => {
      const r = pasteNodes(emenu(), 'start', src, { offset: 0, pageKey: null });
      const n = screenOf(r.doc, 'start').nodes.find((x) => x.id === r.ids[0])!;
      expect(isInPageNode(n)).toBe(false);
      expect(errorsOf(r.doc)).toEqual([]);
    });
    await step('锁着的复制出来不锁（好接着挪）', () => {
      const locked = [text('t9', { onLayout: L, locked: true } as Partial<StudioNode>)];
      const r = pasteNodes(emenu(), 'menu', locked, { offset: 16, pageKey: null, pin: { onLayout: L } });
      expect(menuNodes(r.doc).find((x) => x.id === r.ids[0])!.locked).toBe(false);
    });
  });

  test('拉手柄改大小（普通画布与「版式」里新增的图文同一套算术）', async ({ step }) => {
    const b = { x: 100, y: 100, w: 200, h: 100 };
    await step('右下角：左上不动', () => {
      expect(resizeBox(b, 'se', 40, 20, false)).toEqual({ x: 100, y: 100, w: 240, h: 120 });
    });
    await step('左上角：右下不动', () => {
      expect(resizeBox(b, 'nw', 40, 20, false)).toEqual({ x: 140, y: 120, w: 160, h: 80 });
    });
    await step('等比（图片、按住 Shift）：高跟着宽', () => {
      expect(resizeBox(b, 'se', 100, 0, true)).toEqual({ x: 100, y: 100, w: 300, h: 150 });
      // 只拉上边：宽跟着高，左右居中
      expect(resizeBox(b, 'n', 0, -50, true)).toEqual({ x: 50, y: 50, w: 300, h: 150 });
    });
    await step('拉过头：最小 4', () => {
      const r = resizeBox(b, 'e', -500, 0, false);
      expect(r.w).toBe(4);
    });
  });
});
