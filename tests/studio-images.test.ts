// 品牌部《电子菜单工作台需求汇总》4（8.4.x，docs/STUDIO_IMAGES.md、docs/EMENU.md 第 23 节）：只测纯函数（不连数据库、不开浏览器）。
// 第 1 条：导入图片嵌进菜单页的某一页（垫在菜下面 / 盖在菜上面）、校验、后台没有了那一页时的处理、导入前的缩图算术；
// 第 2 条：切到英文不留中文——认汉字、版权行的英文、工作台文字没填英文时不显示。
import { describe, expect, it } from 'vitest';
import {
  checkStudioDoc,
  defaultStudioDoc,
  DocSchema,
  insertIndexFor,
  isPageImage,
  isUnderDishes,
  MENU_PAGES_BLOCK,
  pageImagesOf,
  PageKeySchema,
  placeAroundPages,
  stalePageImages,
  unpinImage,
  validateStudioDoc,
  type StudioDoc,
  type StudioEmenuCatalog,
  type StudioNode,
} from '@shared/studio';
import { emenuFooterEn, emenuHasZh, emenuStripZh } from '@shared/emenu';
import { catalogPageNames, fixPageImages, stalePageImageIds } from '../src/client/features/studio/menuSync';
import { ASSET_MAX_BYTES, assetName, formatBytes, MAX_SIDE, shrinkPlan } from '../src/client/features/studio/imagePrep';
import { optionalText } from '../src/client/features/emenu/i18n';
import { makeFrame } from '../src/client/features/studio/model';

const ASSET = 'a'.repeat(64);
const img = (id: string, page?: string, extra: Partial<StudioNode> = {}): StudioNode =>
  ({
    type: 'image',
    id,
    name: id,
    x: 0,
    y: 0,
    w: 100,
    h: 80,
    rotate: 0,
    opacity: 1,
    hidden: false,
    locked: false,
    asset: ASSET,
    fit: 'cover',
    radius: 0,
    fill: null,
    ...(page ? { page } : {}),
    ...extra,
  }) as StudioNode;
const pagesBlock = (): StudioNode =>
  ({ type: 'block', id: 'b-pages', name: '菜单页', x: 0, y: 0, w: 1024, h: 768, rotate: 0, opacity: 1, hidden: false, locked: false, block: MENU_PAGES_BLOCK, props: {} }) as StudioNode;
const header = (): StudioNode =>
  ({ type: 'block', id: 'b-head', name: '顶栏', x: 0, y: 0, w: 1024, h: 80, rotate: 0, opacity: 1, hidden: false, locked: false, block: 'menu.header', props: {} }) as StudioNode;
const ids = (list: readonly StudioNode[]) => list.map((n) => n.id);

/** 默认的平板菜单版面，菜单页这一屏换成给的几块 */
const withMenu = (nodes: StudioNode[]): StudioDoc => {
  const d = defaultStudioDoc('emenu');
  return { ...d, screens: { ...d.screens, menu: { ...d.screens.menu!, nodes } } };
};

describe('嵌在菜单页某一页里的图', () => {
  const nodes = [img('under-1', '7-0'), img('every'), pagesBlock(), img('over-1', '7-0'), img('other', '8-2'), img('hidden', '7-0', { hidden: true }), header()];

  it('按「菜单页」那一块分上下：前面的垫在菜下面、后面的盖在上面；别的页的、藏起来的不算', () => {
    const at = pageImagesOf(nodes, '7-0');
    expect(ids(at.under)).toEqual(['under-1']);
    expect(ids(at.over)).toEqual(['over-1']);
    expect(ids(pageImagesOf(nodes, '8-2').over)).toEqual(['other']);
    expect(pageImagesOf(nodes, null)).toEqual({ under: [], over: [] });
    expect(isPageImage(nodes[1]!)).toBe(false);
    expect(isPageImage(nodes[0]!)).toBe(true);
  });

  it('在菜上面还是下面：挪到紧挨着「菜单页」的那一边，别的不动；没有「菜单页」那一块的原样不动', () => {
    expect(isUnderDishes(nodes, 'under-1')).toBe(true);
    expect(isUnderDishes(nodes, 'over-1')).toBe(false);
    const down = placeAroundPages(nodes, 'over-1', true);
    expect(ids(down)).toEqual(['under-1', 'every', 'over-1', 'b-pages', 'other', 'hidden', 'b-head']);
    const up = placeAroundPages(nodes, 'under-1', false);
    expect(ids(up)).toEqual(['every', 'b-pages', 'under-1', 'over-1', 'other', 'hidden', 'b-head']);
    // 已经在那一边的、没有菜单页的：同一份
    expect(placeAroundPages(nodes, 'over-1', false)).toBe(nodes);
    const flat = [img('x'), header()];
    expect(placeAroundPages(flat, 'x', true)).toBe(flat);
    expect(isUnderDishes(flat, 'x')).toBe(false);
  });

  it('新加的图插在哪：垫在下面的插在「菜单页」前面，盖在上面的加到最上面', () => {
    expect(insertIndexFor(nodes, true)).toBe(2);
    expect(insertIndexFor(nodes, false)).toBeUndefined();
    expect(insertIndexFor([header()], true)).toBeUndefined();
  });

  it('后台已经没有的页上的图：列出来，可以改成每一页都有或者删掉', () => {
    expect(ids(stalePageImages(nodes, new Set(['7-0'])))).toEqual(['other']);
    const pinned = img('p', '7-0');
    const free = unpinImage(pinned);
    expect('page' in free).toBe(false);
    expect(unpinImage(img('q'))).toEqual(img('q'));

    const doc = withMenu(nodes);
    const catalog: StudioEmenuCatalog = {
      at: '2026-12-10T08:00:00.000Z',
      nowPeriod: { key: 'lunch', name: '午餐' },
      offHours: 'hide',
      categories: [{ id: 7, name: '中式午餐', nameEn: 'Chinese Lunch', periods: [], pages: [{ pageNo: 0, layout: 'list_image', title: '', dishes: 3 }] }],
    };
    expect(catalogPageNames(catalog).get('7-0')).toBe('中式午餐 第 1 页');
    // 藏起来的也算（显示出来时一样哪一页都不画）
    expect(stalePageImageIds(doc, catalog)).toEqual(['other']);
    const unpinned = fixPageImages(doc, ['other'], false);
    expect(unpinned.screens.menu!.nodes.find((n) => n.id === 'other')).not.toHaveProperty('page');
    expect(ids(fixPageImages(doc, ['other'], true).screens.menu!.nodes)).not.toContain('other');
    expect(fixPageImages(doc, [], true)).toBe(doc);
  });
});

describe('嵌在某一页的图：格式与校验', () => {
  it('页的编号是「分类编号-第几页」', () => {
    expect(PageKeySchema.safeParse('12-0').success).toBe(true);
    for (const bad of ['12', 'a-1', '1-2-3', '-1', '1-1000']) expect(PageKeySchema.safeParse(bad).success, bad).toBe(false);
  });

  it('平板菜单「菜单页」最外层的图可以嵌在某一页；版面存得进、读得回', () => {
    const doc = withMenu([...defaultStudioDoc('emenu').screens.menu!.nodes, img('i-1', '7-0')]);
    expect(validateStudioDoc(doc)).toEqual([]);
    const back = DocSchema.parse(JSON.parse(JSON.stringify(doc)));
    expect(back.screens.menu!.nodes.find((n) => n.id === 'i-1')).toMatchObject({ page: '7-0' });
  });

  it('起始页、框里、组件里、手机界面的图不能嵌在某一页', () => {
    const d = defaultStudioDoc('emenu');
    const onStart: StudioDoc = { ...d, screens: { ...d.screens, start: { ...d.screens.start!, nodes: [...d.screens.start!.nodes, img('s-1', '7-0')] } } };
    expect(validateStudioDoc(onStart).map((i) => i.message)).toContain('只有平板菜单「菜单页」上的图片能嵌在某一页里');

    const frame = { ...makeFrame(0, 0), children: [img('in-frame', '7-0')] } as StudioNode;
    const inFrame = withMenu([...d.screens.menu!.nodes, frame]);
    expect(validateStudioDoc(inFrame).map((i) => i.message)).toContain('嵌在某一页里的图片不能放进框里');

    const withComp: StudioDoc = { ...d, components: { 'c-1': { name: '角标', node: img('c-img', '7-0') } } } as StudioDoc;
    expect(validateStudioDoc(withComp).map((i) => i.message)).toContain('组件「角标」里的图片不能嵌在某一页里');
  });
});

describe('导入前的缩图算术', () => {
  it('素材库原样收的、不大的不动；别的格式、超过 5 MB、长边超过 2560 的重新编码并按比例缩', () => {
    expect(shrinkPlan(1600, 1200, 900_000, 'image/jpeg')).toEqual({ redo: false, w: 1600, h: 1200 });
    expect(shrinkPlan(1600, 1200, 900_000, 'image/gif')).toEqual({ redo: true, w: 1600, h: 1200 });
    expect(shrinkPlan(1600, 1200, ASSET_MAX_BYTES + 1, 'image/png')).toEqual({ redo: true, w: 1600, h: 1200 });
    expect(shrinkPlan(6000, 4000, 900_000, 'image/jpeg')).toEqual({ redo: true, w: MAX_SIDE, h: 1707 });
    expect(shrinkPlan(3000, 5120, 900_000, 'image/webp')).toEqual({ redo: true, w: 1500, h: MAX_SIDE });
  });

  it('名字：换了格式换扩展名，最长 80；粘贴的没有名字', () => {
    expect(assetName('海报.HEIC', 'jpg')).toBe('海报.jpg');
    expect(assetName('角标.png')).toBe('角标.png');
    expect(assetName('', 'png')).toBe('粘贴的图片.png');
    const long = assetName(`${'图'.repeat(100)}.bmp`, 'webp');
    expect(long.length).toBe(80);
    expect(long.endsWith('.webp')).toBe(true);
    expect(formatBytes(512)).toBe('1 KB');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB');
  });
});

describe('切到英文不留中文（EE1–EE6）', () => {
  it('认汉字：连同中文标点、全角字符；英文、数字、© 不算', () => {
    expect(emenuHasZh('当前时段不可售')).toBe(true);
    expect(emenuHasZh('Pan-fried（煎）')).toBe(true);
    expect(emenuHasZh('，')).toBe(true);
    expect(emenuHasZh('COPYRIGHT©2026 ALL RIGHTS RESERVED')).toBe(false);
    expect(emenuHasZh('500g · XO')).toBe(false);
    expect(emenuStripZh('A 汤崎 B，C')).toBe('A B C');
  });

  it('版权行：填了英文用英文；没填的把「汤崎」写成 TANGQI、去掉其余汉字', () => {
    expect(emenuFooterEn('COPYRIGHT©2026 汤崎 ALL RIGHTS RESERVED', '')).toBe('COPYRIGHT©2026 TANGQI ALL RIGHTS RESERVED');
    expect(emenuFooterEn('版权所有 汤崎', '  ')).toBe('TANGQI');
    expect(emenuFooterEn('随便写', ' © Tangqi ')).toBe('© Tangqi');
    expect(emenuHasZh(emenuFooterEn('©2026 汤崎·温泉 保留所有权利', ''))).toBe(false);
  });

  it('可有可无的一段字：中文时照旧；英文时有英文用英文，没英文、有汉字的不显示', () => {
    expect(optionalText('砂锅慢焗。', 'Slow-baked.', 'zh')).toEqual({ text: '砂锅慢焗。', en: false });
    expect(optionalText('砂锅慢焗。', 'Slow-baked.', 'en')).toEqual({ text: 'Slow-baked.', en: true });
    expect(optionalText('砂锅慢焗。', ' ', 'en')).toEqual({ text: '', en: true });
    expect(optionalText('M9 Wagyu', '', 'en')).toEqual({ text: 'M9 Wagyu', en: true });
  });

  it('工作台的检查：平板菜单的字没填英文时说切到 EN 不显示；本来没有汉字的不报', () => {
    const d = defaultStudioDoc('emenu');
    const text = {
      type: 'text',
      id: 't-zh',
      name: '只有中文',
      x: 10,
      y: 10,
      w: 200,
      h: 30,
      rotate: 0,
      opacity: 1,
      hidden: false,
      locked: false,
      text: { zh: '今日推荐', en: '' },
      font: 'zh',
      size: 16,
      weight: 400,
      color: '$ink',
      align: 'left',
      valign: 'top',
      lineHeight: 1.4,
      letterSpacing: 0,
      italic: false,
      underline: false,
      fill: null,
    } as StudioNode;
    const plain = { ...text, id: 't-plain', name: '', text: { zh: '¥88', en: '' } } as StudioNode;
    const doc: StudioDoc = { ...d, screens: { ...d.screens, start: { ...d.screens.start!, nodes: [...d.screens.start!.nodes, text, plain] } } };
    const warns = checkStudioDoc(doc, { assets: new Map(), langSwitch: true }).filter((i) => i.message.includes('没填英文'));
    expect(warns.map((i) => i.message)).toEqual(['「只有中文」没填英文：切到 EN 时不显示（英文页面不留中文）']);
  });
});
