// 品牌部《电子菜单工作台需求汇总》三条（8.4.x，docs/STUDIO_DEVICE.md）：只测纯函数（不连数据库）。
// 目标设备 11 寸 2388 × 1668、264 ppi 的舞台算术与图片清晰度检查；左边「插入 → 文字」的现成样子；后台菜单与画布的核对。
import { describe, expect } from 'vitest';
import { test } from './steps';
import type { EmenuDishView, EmenuMenu } from '@shared/emenu';
import {
  checkStudioDoc,
  EMENU_TEMPLATES,
  resolveSlot,
  scalableSize,
  setSlotSpot,
  syncedSpotEdit,
  slotRatio,
  slotResizable,
  slotScale,
  slotScalable,
  slotSpot,
  validateStudioDoc,
  DEFAULT_EMENU_DEVICE,
  defaultStudioDoc,
  deviceStage,
  devicePx,
  emenuDevice,
  EMENU_DEVICES,
  ImageSchema,
  imageUpscale,
  type StudioDoc,
  type StudioEmenuCatalog,
} from '@shared/studio';
import { catalogTotals, dishGaps, dropPages, stalePages, viewTotals } from '../src/client/features/studio/menuSync';
import { makePresetText, patchTextNode, TEXT_PRESETS, textBoxFor } from '../src/client/features/studio/model';

test('目标设备', async ({ step }) => {
  await step('默认是 iPad Pro 11 英寸（第一代）2388 × 1668、264 ppi；不认识的编号回到默认', () => {
    expect(DEFAULT_EMENU_DEVICE).toMatchObject({ key: 'tab11', label: 'iPad Pro 11 英寸（第一代）', px: { w: 2388, h: 1668 }, ppi: 264, dpr: 2 });
    expect(emenuDevice('nope')).toBe(DEFAULT_EMENU_DEVICE);
    expect(emenuDevice('mi124').px).toEqual({ w: 3048, h: 2032 });
  });
  await step('11 寸：设计稿按高放 1.0859 倍，宽高比与屏幕一致，两边各出血 37.75，设计稿 1 像素 = 平板 2.171875 实际像素', () => {
    const st = deviceStage(DEFAULT_EMENU_DEVICE);
    expect(st.css).toEqual({ w: 1194, h: 834 });
    expect(st.scale).toBeCloseTo(834 / 768, 10);
    expect(st.bleed.y).toBe(0);
    expect(st.bleed.x).toBeCloseTo(37.755, 2);
    // 整块屏幕（设计稿 + 出血）的宽高比就是 2388 : 1668，不拉伸
    expect(st.frame.w / st.frame.h).toBeCloseTo(2388 / 1668, 10);
    expect(st.devicePerDesign).toBeCloseTo(1668 / 768, 10);
    // 整块屏幕放大以后正好是 2388 × 1668
    expect(st.frame.w * st.devicePerDesign).toBeCloseTo(2388, 6);
    expect(st.frame.h * st.devicePerDesign).toBeCloseTo(1668, 6);
  });
  await step('小米平板与 EMENU.md 第 15.1 节量的一样（左右各约 64）；4:3 没有出血', () => {
    expect(deviceStage(emenuDevice('mi124')).bleed.x).toBeCloseTo(64, 0);
    expect(deviceStage(emenuDevice('ipad43')).bleed).toEqual({ x: 0, y: 0 });
    for (const d of EMENU_DEVICES) {
      const st = deviceStage(d);
      expect(st.frame.w * st.devicePerDesign).toBeCloseTo(d.px.w, 6);
      expect(st.frame.h * st.devicePerDesign).toBeCloseTo(d.px.h, 6);
    }
  });
  await step('设计稿的框换成平板上的实际像素：从屏幕左边量（加上出血）', () => {
    expect(devicePx(DEFAULT_EMENU_DEVICE, { x: 0, y: 0, w: 1024, h: 768 })).toEqual({ x: 82, y: 0, w: 2224, h: 1668 });
    expect(devicePx(DEFAULT_EMENU_DEVICE, { x: 40, y: 102, w: 300, h: 80 })).toEqual({ x: 169, y: 222, w: 652, h: 174 });
  });
  await step('图片在平板上拉大几倍：cover 按放得多的一边、contain 按少的一边，裁切放大一起算', () => {
    const k = 1668 / 768;
    expect(imageUpscale(DEFAULT_EMENU_DEVICE, { w: 600, h: 600 }, { w: 300, h: 150 })).toBeCloseTo(0.5 * k, 6);
    expect(imageUpscale(DEFAULT_EMENU_DEVICE, { w: 600, h: 600 }, { w: 300, h: 150 }, 'contain')).toBeCloseTo(0.25 * k, 6);
    expect(imageUpscale(DEFAULT_EMENU_DEVICE, { w: 600, h: 600 }, { w: 300, h: 150 }, 'cover', 2)).toBeCloseTo(k, 6);
  });
});

describe('图片清晰度检查', () => {
  const ASSET = 'a'.repeat(64);
  const withImage = (w: number, h: number): StudioDoc => {
    const doc = structuredClone(defaultStudioDoc('emenu'));
    doc.screens.start!.nodes.push(ImageSchema.parse({ type: 'image', id: 'pic', x: 100, y: 100, w, h, asset: ASSET }));
    return doc;
  };
  const blur = (doc: StudioDoc, dims: { w: number; h: number }) =>
    checkStudioDoc(doc, { assets: new Map([[ASSET, 1000]]), assetDims: new Map([[ASSET, dims]]), device: DEFAULT_EMENU_DEVICE }).filter((i) => i.nodeId === 'pic' && i.message.includes('发糊'));

  test('按图像尺寸与显示区域判断清晰度', async ({ step }) => {
    await step('图太小、框太大：在 iPad Pro 11 英寸（第一代）上会发糊，写清要多大的图', () => {
      const issues = blur(withImage(400, 300), { w: 400, h: 300 });
      expect(issues).toHaveLength(1);
      expect(issues[0]!.level).toBe('warn');
      expect(issues[0]!.message).toContain('iPad Pro 11 英寸（第一代）（2388 × 1668）');
      expect(issues[0]!.message).toContain('至少 869 × 652');
    });
    await step('图够大不报；不给设备或图的像素时不查', () => {
      expect(blur(withImage(400, 300), { w: 900, h: 700 })).toHaveLength(0);
      const doc = withImage(400, 300);
      expect(checkStudioDoc(doc, { assets: new Map([[ASSET, 1000]]) }).some((i) => i.message.includes('发糊'))).toBe(false);
    });
  });
});

test('插入文字的现成样子', async ({ step }) => {
  await step('五种样子：标题、副标题、正文、英文、价格；字体、字号、粗细配好，放在给的中心', () => {
    expect(TEXT_PRESETS.map((p) => p.label)).toEqual(['标题', '副标题', '正文', '英文', '价格']);
    const title = makePresetText('title', 512, 384);
    expect(title).toMatchObject({ type: 'text', name: '标题', font: 'zh', size: 32, weight: 700, text: { zh: '标题文字', en: 'Title' } });
    expect(title.x + title.w / 2).toBeCloseTo(512, 0);
    expect(title.y + title.h / 2).toBeCloseTo(384, 0);
    expect(makePresetText('price', 512, 384)).toMatchObject({ font: 'en', text: { zh: '¥ 38' } });
  });
  await step('输入框里打了字就用打的字（英文跟着给的，没给就空着），框按字的多少定宽', () => {
    const t = makePresetText('body', 512, 384, undefined, { zh: '今日推荐：冬笋炒腊肉', en: '' });
    expect(t).toMatchObject({ text: { zh: '今日推荐：冬笋炒腊肉', en: '' }, size: 16 });
    expect(t.w).toBeCloseTo(10 * 16 + 12, 0);
    // 手机界面缩到 2/3
    expect(makePresetText('title', 187, 300, undefined, { phone: true })).toMatchObject({ size: 21 });
  });
  await step('量字：汉字一个字号宽、字母半个多，几行按行高算高', () => {
    expect(textBoxFor('汉字汉字', 20, 1.5)).toEqual({ w: 92, h: 34 });
    expect(textBoxFor('ab\ncd', 20, 1.5).h).toBe(64);
    expect(textBoxFor('', 20, 1).w).toBe(60);
  });
});

describe('后台菜单与画布核对', () => {
  const dish = (id: number, more: Partial<EmenuDishView> = {}): EmenuDishView => ({
    id,
    name: `菜${id}`,
    nameEn: `Dish ${id}`,
    tagline: '',
    description: '',
    attrs: [],
    unit: '份',
    taglineEn: '',
    descriptionEn: '',
    attrsEn: [],
    unitEn: '',
    imageUrl: '/x.jpg',
    detailUrl: null,
    specs: [{ itemId: id, label: '', labelEn: '', price: 1800, state: 'ok', remaining: null }],
    ...more,
  });
  const catalog: StudioEmenuCatalog = {
    at: '2026-12-09T07:00:00.000Z',
    categories: [
      {
        id: 1,
        name: '早餐',
        nameEn: 'Breakfast',
        pages: Array.from({ length: 11 }, (_, i) => ({ pageNo: i, layout: i === 0 ? 'cover' : 'duo_row', title: '', dishes: i === 0 ? 1 : 10 })),
      },
      { id: 2, name: '饮品', nameEn: 'Drinks', pages: [] },
      { id: 3, name: '午市', nameEn: 'Lunch', pages: [{ pageNo: 0, layout: 'trio_row', title: '', dishes: 3 }] },
    ],
  };
  const menu = (cats: { id: number; name: string; pages: (EmenuDishView | null)[][] }[]) =>
    ({
      categories: cats.map((c) => ({
        id: c.id,
        name: c.name,
        nameEn: '',
        open: true,
        pages: c.pages.map((dishes) => ({ layout: 'duo_row', title: '', titleEn: '', dishes })),
      })),
    }) as unknown as EmenuMenu;

  test('页面数量、缺项与单页变更', async ({ step }) => {
    await step('后台一共几类几页几道菜（早餐 11 页、101 道），还没排页的分类单列', () => expect(catalogTotals(catalog)).toEqual({ categories: 2, pages: 12, dishes: 104, empty: ['饮品'] }));

    await step('画布上的数按画出来的算（这一份菜单的全部分类；电子菜单第 E4 批起不再按时段藏分类）', () => {
      const lunch = menu([{ id: 3, name: '午市', pages: [[dish(1), dish(2), null]] }]);
      expect(viewTotals(lunch)).toEqual({ categories: 1, pages: 1, dishes: 2 });
    });
    await step('缺图、缺英文、缺价格的菜列出来，记在第一次出现的那一页', () => {
      const m = menu([
        { id: 1, name: '早餐', pages: [[dish(1)], [dish(2, { imageUrl: null }), dish(3, { nameEn: ' ', specs: [] })]] },
        { id: 3, name: '午市', pages: [[dish(2, { imageUrl: null })]] },
      ]);
      expect(dishGaps(m)).toEqual([
        { index: 1, where: '早餐 第 2 页', name: '菜2', missing: ['图'] },
        { index: 1, where: '早餐 第 2 页', name: '菜3', missing: ['英文', '价格'] },
      ]);
    });
    await step('单独改过的页：后台没有了、换了版式的认出来，清掉只去这几页', () => {
      const doc = structuredClone(defaultStudioDoc('emenu'));
      doc.pages = { '1-1': { layout: 'duo_row', slots: {} }, '1-0': { layout: 'duo_row', slots: {} }, '1-20': { layout: 'duo_row', slots: {} }, '9-0': { layout: 'cover', slots: {} } };
      expect(stalePages(doc, catalog).sort()).toEqual(['1-0', '1-20', '9-0']);
      const next = dropPages(doc, stalePages(doc, catalog));
      expect(Object.keys(next.pages ?? {})).toEqual(['1-1']);
      expect(dropPages(next, ['1-1']).pages).toBeUndefined();
    });
  });
});

test('右侧改字时框跟着长（核对时发现：字号调到 48 号后「暖」字被裁掉）', async ({ step }) => {
  const node = { type: 'text', x: 376, y: 160, w: 140, h: 45.6, size: 32, lineHeight: 1.3, letterSpacing: 0.04, text: { zh: '冬季限定·暖', en: 'Winter' } };
  await step('改字号、字距、文字：框按字长宽、长高；只长不缩', () => {
    const big = patchTextNode(node, { size: 48 }, 1024, false);
    // 6 个字（「·」在中文字体里是全角）、每字加 0.04 的字距：48 × 6.24 + 12
    expect(big.w).toBeCloseTo(311.5, 0);
    expect(big.h).toBeGreaterThanOrEqual(48 * 1.3);
    expect(patchTextNode(big, { size: 20 }, 1024, false)).toMatchObject({ w: big.w, h: big.h });
    expect(patchTextNode(node, { letterSpacing: 0.5 }, 1024, false).w).toBeGreaterThan(node.w);
    expect(patchTextNode(node, { text: { zh: '冬季限定·暖暖暖暖', en: '' } }, 1024, false).w).toBeGreaterThan(node.w);
  });
  await step('只改颜色、对齐不动框；自动排列里的不动（大小由排列定）；最宽到页面右边', () => {
    expect(patchTextNode(node, { color: '#000000' } as never, 1024, false)).toMatchObject({ w: 140, h: 45.6 });
    expect(patchTextNode(node, { size: 48 }, 1024, true)).toMatchObject({ w: 140, h: 45.6 });
    expect(patchTextNode({ ...node, x: 900 }, { size: 48 }, 1024, false).w).toBe(140);
  });
  await step('字距、中点算进宽度', () => {
    expect(textBoxFor('··', 40, 1).w).toBe(92);
    expect(textBoxFor('汉字', 40, 1, 0.1).w).toBe(round(2.2 * 40 + 12));
  });
});

test('菜单页的行、竖排小标题、封面大标题能整块等比缩放（需求 3(6)）', async ({ step }) => {
  const def = (layout: keyof typeof EMENU_TEMPLATES, key: string) => EMENU_TEMPLATES[layout].slots.find((s) => s.key === key)!;
  const errorsOf = (d: StudioDoc) => validateStudioDoc(d).map((i) => i.message);
  await step('三种块都能等比缩放（宽高一起），照片、文字照旧', () => {
    for (const [layout, key] of [
      ['list_text', 'r0'],
      ['list_text', 'title'],
      ['cover', 'title'],
    ] as const) {
      const d = def(layout, key);
      expect(slotScalable(d)).toBe(true);
      expect(slotRatio(d)).toBeCloseTo(d.w / d.h, 6);
      expect(slotResizable(d)).toEqual({ w: true, h: true });
    }
    expect(slotScalable(def('cover', 'photo'))).toBe(false);
    expect(slotResizable(def('cover', 'text'))).toEqual({ w: true, h: false });
  });
  await step('没改过放大倍数是 1（平板与原来逐像素一样）；改了宽高按「现在的宽 ÷ 登记的宽」放大，放大一档没改时跟着', () => {
    const r0 = def('list_text', 'r0');
    expect(slotScale(resolveSlot(r0, undefined), 'design')).toBe(1);
    expect(slotScale(resolveSlot(r0, undefined), 'big')).toBe(1);
    const d = setSlotSpot(defaultStudioDoc('emenu'), 'list_text', 'r0', 'design', { w: 348, h: 111 });
    const s = resolveSlot(r0, d.templates!.list_text!.r0);
    expect(slotScale(s, 'design')).toBeCloseTo(1.5, 6);
    expect(slotScale(s, 'big')).toBeCloseTo(1.5, 6);
    expect(slotScale(resolveSlot(def('cover', 'photo'), { design: { w: 600 } }), 'design')).toBe(1);
    expect(errorsOf(d)).toEqual([]);
  });
  await step('核对拦下：不按比例、比一半小或比两倍半大', () => {
    const d0 = defaultStudioDoc('emenu');
    expect(errorsOf(setSlotSpot(d0, 'list_text', 'r0', 'design', { w: 300 }))).toEqual(expect.arrayContaining([expect.stringContaining('「第 1 行」只能等比缩放')]));
    expect(errorsOf(setSlotSpot(d0, 'cover', 'title', 'design', { w: 1440, h: 216 }))).toEqual(expect.arrayContaining([expect.stringContaining('「分类大标题」最小缩到一半、最大放到两倍半')]));
    expect(errorsOf(setSlotSpot(d0, 'list_text', 'title', 'big', { w: 20, h: 55 }))).toEqual([]);
  });
});

test('等比缩放拉到一半 / 两倍半不越线（Antigravity #351 第 2 轮 P1）', async ({ step }) => {
  const def = (layout: keyof typeof EMENU_TEMPLATES, key: string) => EMENU_TEMPLATES[layout].slots.find((s) => s.key === key)!;
  const errorsOf = (d: StudioDoc) => validateStudioDoc(d).map((i) => i.message);
  const withSpot = (layout: string, key: string, mode: 'design' | 'big', size: { w: number; h: number }) => setSlotSpot(defaultStudioDoc('emenu'), layout, key, mode, size);
  await step('先缩到 53%、52%（宽高舍到 0.1，比例已有零头）再拉到最小、最大：宽按登记的比例从高算，正好一半、两倍半，核对不报错', () => {
    for (const [layout, key] of [
      ['cover', 'title'],
      ['list_text', 'r0'],
      ['list_text', 'title'],
    ] as const) {
      const d = def(layout, key);
      for (const pct of [51, 52, 53, 108]) {
        const start = scalableSize(d, 'design', (d.h * pct) / 100);
        for (const toward of [0, 1e6]) {
          // 画布上拉角：放大的倍数按画布上的框算，乘回存的高；拉过了头由 scalableSize 夹住
          const size = scalableSize(d, 'design', start.h * (toward / start.h || 0.01));
          expect(size.w / d.w).toBeGreaterThanOrEqual(0.5);
          expect(size.w / d.w).toBeLessThanOrEqual(2.5);
          expect(errorsOf(withSpot(layout, key, 'design', size))).toEqual([]);
        }
      }
    }
    expect(scalableSize(def('cover', 'title'), 'design', 0)).toEqual({ w: 240, h: 36 });
    expect(scalableSize(def('cover', 'title'), 'design', 1e6)).toEqual({ w: 1200, h: 180 });
  });
  await step('两档联动：另一档按比例跟着放大，也夹在两倍半以内、照样等比', () => {
    const d = def('cover', 'title');
    // 放大一档已经是两倍，原样一档拉到两倍半：放大一档按比例要到五倍，夹在两倍半
    const o = syncedSpotEdit(d, { big: { w: 960, h: 144 } }, 'design', { w: 1200, h: 180 }, true);
    expect(slotSpot(resolveSlot(d, o), 'big')).toMatchObject({ w: 1200, h: 180 });
    const doc = defaultStudioDoc('emenu');
    expect(errorsOf({ ...doc, templates: { cover: { title: o } } })).toEqual([]);
  });
});

function round(v: number) {
  return Math.round(v * 10) / 10;
}
