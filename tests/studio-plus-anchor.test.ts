// 平板电子菜单「加号跟随价格（anchor: 'price'）」回归用例（不连数据库）：
// 防止设计师把加号拖到价格旁时因菜名长短、介绍行数变化或后台换菜/扩页导致加号悬空或压盖价格。
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EMENU_LAYOUTS, type EmenuDishView, type EmenuPageView } from '../src/shared/emenu';
import {
  addCustomLayout,
  checkStudioDoc,
  copyPicks,
  defaultStudioDoc,
  DocSchema,
  editSlot,
  effectiveOverride,
  emenuTemplate,
  findSlotDef,
  migrateAllPlusToPriceAnchor,
  pageKeyOf,
  partEdit,
  partMove,
  partOf,
  pastePicks,
  resolveSlot,
  setPlusAnchor,
  setPlusAnchorInDoc,
  validateStudioDoc,
  type StudioDoc,
} from '../src/shared/studio';
import { LangProvider } from '../src/client/features/emenu/i18n';
import { EmenuTemplatesProvider } from '../src/client/features/emenu/templates';
import { PageCanvas, pricePlusAnchorOffset } from '../src/client/features/emenu/pages';

const doc0 = (): StudioDoc => defaultStudioDoc('emenu');
const def = (layout: string, key: string) => findSlotDef(layout, key)!;
const plusOf = (d: StudioDoc, layout: string, key: string, big: boolean, page?: string, variant?: string) =>
  partOf(resolveSlot(def(layout, key), effectiveOverride(d, { layout, page, variant }, key)), 'plus', big);

describe('加号跟随价格（anchor: price）模型与继承', () => {
  it('切换为跟价格时清空旧基准的 dx/dy，保留大小、隐藏与锁定；切回跟菜名在模板层自动还原为空', () => {
    let o = partEdit(partMove({}, 'plus', 'design', -136.4, 87.9, true), 'plus', 'design', { size: 15 }, { sync: true });
    o = setPlusAnchor(o, 'price');
    expect(o.parts?.plus).toEqual({ anchor: 'price', design: { size: 15 } });

    const d = editSlot(doc0(), { layout: 'duo_mixed' }, 'b.text', () => o);
    expect(DocSchema.safeParse(d).success).toBe(true);
    expect(validateStudioDoc(d)).toEqual([]);
    const pD = plusOf(d, 'duo_mixed', 'b.text', false);
    const pB = plusOf(d, 'duo_mixed', 'b.text', true);
    expect(pD).toMatchObject({ anchor: 'price', size: 15 });
    expect([pD?.dx, pD?.dy]).toEqual([undefined, undefined]);
    expect(pB).toMatchObject({ anchor: 'price', size: 15 });
    expect([pB?.dx, pB?.dy]).toEqual([undefined, undefined]);

    const back = setPlusAnchorInDoc(d, { layout: 'duo_mixed' }, 'b.text', 'name');
    expect(back.templates?.duo_mixed?.['b.text']?.parts?.plus).toEqual({ design: { size: 15 } });
    expect(plusOf(back, 'duo_mixed', 'b.text', false)?.anchor).toBeUndefined();
  });

  it('单页单独切换基准时不继承模板里旧基准的极端 dx/dy，也能覆盖回跟菜名', () => {
    const page = pageKeyOf(87, 4);
    // 模板还是旧的跟菜名 + 大偏移（如生产 v29）
    let d = editSlot(doc0(), { layout: 'duo_mixed' }, 'b.text', (o) => partEdit(partMove(o, 'plus', 'design', -41.4, 87.9, true), 'plus', 'design', { size: 15 }, { sync: true }));
    // 仅这一页切到「跟价格」：不能把模板里的 -41.4 / 87.9 带过来
    d = setPlusAnchorInDoc(d, { layout: 'duo_mixed', page }, 'b.text', 'price');
    const switched = plusOf(d, 'duo_mixed', 'b.text', false, page);
    expect(switched).toMatchObject({ anchor: 'price', size: 15 });
    expect([switched?.dx, switched?.dy]).toEqual([undefined, undefined]);
    // 这一页再相对价格微调 +4 / -1
    d = editSlot(d, { layout: 'duo_mixed', page }, 'b.text', (o) => partMove(o, 'plus', 'design', 4, -1, true));
    expect(plusOf(d, 'duo_mixed', 'b.text', false, page)).toMatchObject({ anchor: 'price', size: 15, dx: 4, dy: -1 });
    // 别的页不受影响
    expect(plusOf(d, 'duo_mixed', 'b.text', false, pageKeyOf(87, 5))).toMatchObject({ dx: -41.4, dy: 87.9, size: 15 });

    // 模板为跟价格时，单页可切回跟菜名且不带模板价格微调
    let d2 = editSlot(doc0(), { layout: 'duo_mixed' }, 'a.text', (o) => partMove(setPlusAnchor(o, 'price'), 'plus', 'design', 6, 0, true));
    d2 = setPlusAnchorInDoc(d2, { layout: 'duo_mixed', page }, 'a.text', 'name');
    expect(d2.pages?.[page]?.slots['a.text']?.parts?.plus?.anchor).toBe('name');
    const backPage = plusOf(d2, 'duo_mixed', 'a.text', false, page);
    expect(backPage?.anchor).toBe('name');
    expect([backPage?.dx, backPage?.dy]).toEqual([undefined, undefined]);
  });

  it('整种版式切为跟价格时，自动清掉同版式各单页遗留的按菜名偏移，同时保留单页上的其余排版改动', () => {
    const p3 = pageKeyOf(87, 3);
    const p4 = pageKeyOf(87, 4);
    let d = editSlot(doc0(), { layout: 'duo_mixed' }, 'b.text', (o) => partEdit(partMove(o, 'plus', 'design', -41.4, 87.9, true), 'plus', 'design', { size: 15 }, { sync: true }));
    // 模拟线上 87-4：同时有宽度微调和极端 plus 偏移 dx:-136.4, dy:87.9
    d = editSlot(d, { layout: 'duo_mixed', page: p4 }, 'b.text', (o) => ({
      ...partMove(o, 'plus', 'design', -95, 0, true),
      design: { ...o.design, w: 215.5 },
    }));
    expect(plusOf(d, 'duo_mixed', 'b.text', false, p4)?.dx).toBe(-136.4);

    // 切整种版式 duo_mixed.b.text 为「跟价格」
    d = setPlusAnchorInDoc(d, { layout: 'duo_mixed' }, 'b.text', 'price');
    const cleanedP4 = plusOf(d, 'duo_mixed', 'b.text', false, p4);
    expect(cleanedP4).toMatchObject({ anchor: 'price', size: 15 });
    expect([cleanedP4?.dx, cleanedP4?.dy]).toEqual([undefined, undefined]);
    // 单页上的宽度微调完整保留
    expect(d.pages?.[p4]?.slots['b.text']?.design?.w).toBe(215.5);
    // 其他版式的单页不受影响
    expect(d.pages?.[p3]).toBeUndefined();
    expect(validateStudioDoc(d)).toEqual([]);
  });

  it('全版面一键改为跟价格覆盖全部内置版式、衍生版式并清掉所有单页遗留 plus 偏移', () => {
    let d = addCustomLayout(doc0(), 'u2bp3vg10', {
      name: '分类封面3',
      base: 'cover',
      slots: { text: { parts: { plus: { design: { dx: -50.4, dy: 85.1, size: 15 } } } } },
    });
    d = editSlot(d, { layout: 'duo_stagger', page: pageKeyOf(87, 3) }, 'a.text', (o) => partEdit(partMove(o, 'plus', 'design', -104.9, 72.1, true), 'plus', 'design', { size: 15 }, { sync: true }));
    d = editSlot(d, { layout: 'duo_mixed', page: pageKeyOf(87, 4) }, 'b.text', (o) => ({
      ...partMove(o, 'plus', 'design', -136.4, 87.9, true),
      design: { w: 215.5 },
    }));

    const upgraded = migrateAllPlusToPriceAnchor(d);
    expect(DocSchema.safeParse(upgraded).success).toBe(true);
    expect(validateStudioDoc(upgraded)).toEqual([]);
    // 所有 11 种内置版式里的 text / row 槽位都切到 price
    for (const layout of EMENU_LAYOUTS) {
      for (const s of emenuTemplate(layout)!.slots) {
        if (s.kind !== 'text' && s.kind !== 'row') continue;
        expect(plusOf(upgraded, layout, s.key, false)?.anchor).toBe('price');
      }
    }
    // 衍生版式保留 size:15，清除旧偏移并切到 price
    expect(upgraded.layouts?.u2bp3vg10?.slots.text?.parts?.plus).toEqual({ anchor: 'price', design: { size: 15 } });
    // 单页遗留的 -104.9 / -136.4 偏移全部清空，其他单页微调保留
    const up3 = plusOf(upgraded, 'duo_stagger', 'a.text', false, pageKeyOf(87, 3));
    const up4 = plusOf(upgraded, 'duo_mixed', 'b.text', false, pageKeyOf(87, 4));
    expect(up3).toMatchObject({ anchor: 'price', size: 15 });
    expect([up3?.dx, up3?.dy]).toEqual([undefined, undefined]);
    expect(up4?.anchor).toBe('price');
    expect([up4?.dx, up4?.dy]).toEqual([undefined, undefined]);
    expect(upgraded.pages?.[pageKeyOf(87, 4)]?.slots['b.text']?.design?.w).toBe(215.5);
    // 升级后不再触发大幅手拖加号告警
    expect(checkStudioDoc(upgraded).filter((i) => i.message.includes('相对菜名偏移较大'))).toEqual([]);
  });

  it('校验拦截非加号元素写 anchor，并对旧版大幅手拖加号发出提醒', () => {
    const bad: StudioDoc = {
      ...doc0(),
      templates: { cover: { text: { parts: { name: { anchor: 'price' } } } } },
    };
    expect(validateStudioDoc(bad).map((i) => i.message)).toContain('「菜名、介绍、价格」的「菜名」没有「跟随位置」这一项');

    const drifted = editSlot(doc0(), { layout: 'duo_mixed' }, 'b.text', (o) => partMove(o, 'plus', 'design', -136.4, 87.9, true));
    const warns = checkStudioDoc(drifted).filter((i) => i.target?.part === 'plus');
    expect(warns).toHaveLength(1);
    expect(warns[0]!.message).toContain('改用「跟价格」');

    // 复制粘贴加号时保留 anchor
    const src = setPlusAnchorInDoc(doc0(), { layout: 'duo_row' }, 'a.text', 'price');
    const clip = copyPicks(src, { layout: 'duo_row' }, ['a.text/plus']);
    const pasted = pastePicks(src, { layout: 'duo_row' }, clip!, ['b.text/plus']);
    expect(plusOf(pasted.doc, 'duo_row', 'b.text', false)?.anchor).toBe('price');
  });
});

describe('价格视觉右沿与竖直中心换算（pricePlusAnchorOffset）', () => {
  it('默认未改价格时位移为 (0, 0)', () => {
    expect(pricePlusAnchorOffset({ hasUnit: true, digitsLen: 3 })).toEqual({ x: 0, y: 0 });
  });

  it('适配线上 v29 cover / single / duo_stagger（价格放大到 18 并上移）', () => {
    expect(
      pricePlusAnchorOffset({
        curOv: { dy: -15.4, size: 9 },
        priceOv: { dx: -0.7, dy: -17.5, size: 18 },
        unitOv: { dx: 5.3, dy: -15 },
        hasUnit: true,
        digitsLen: 3,
      }),
    ).toEqual({ x: 5.3, y: -15.5 });
  });

  it('适配线上 v29 duo_mixed 与 list_text（价格大幅挪位至左下）', () => {
    expect(
      pricePlusAnchorOffset({
        curOv: { dy: 4.6, size: 9 },
        priceOv: { dx: -0.7, dy: 2.5, size: 18 },
        unitOv: { dx: 5.3, dy: 4 },
        hasUnit: true,
        digitsLen: 3,
      }),
    ).toEqual({ x: 5.3, y: 4.5 });

    expect(
      pricePlusAnchorOffset({
        curOv: { dx: -196.2, dy: 62, size: 9 },
        priceOv: { dx: -196, dy: 59.8, size: 18 },
        unitOv: { dx: -190.3, dy: 61.3 },
        hasUnit: true,
        digitsLen: 3,
      }),
    ).toEqual({ x: -190.3, y: 61.8 });
  });

  it('无单位（英文版或隐藏单位）且价格放大时按数字位数自动留出额外宽度', () => {
    const off = pricePlusAnchorOffset({
      priceOv: { dx: -0.7, dy: -17.5, size: 18 },
      hasUnit: false,
      digitsLen: 3,
    });
    expect(off.y).toBe(-15.5);
    expect(off.x).toBeGreaterThan(5);
  });

  it('英文长单位（如 portion）单独放大字号时自动累加单位扩宽量，防止加号压盖英文单位', () => {
    const normal = pricePlusAnchorOffset({
      priceOv: { dx: -0.7, dy: -17.5, size: 18 },
      unitOv: { dx: 5.3, dy: -15 },
      hasUnit: true,
      digitsLen: 3,
      unitLen: 'portion'.length,
      unitEn: true,
    });
    const enlarged = pricePlusAnchorOffset({
      priceOv: { dx: -0.7, dy: -17.5, size: 18 },
      unitOv: { dx: 5.3, dy: -15, size: 12 },
      hasUnit: true,
      digitsLen: 3,
      unitLen: 'portion'.length,
      unitEn: true,
    });
    expect(normal).toEqual({ x: 5.3, y: -15.5 });
    expect(enlarged.x).toBeGreaterThan(normal.x + 12);
    expect(enlarged.y).toBe(-15.5);
  });
});

describe('英文版沿用中文版面排版（不改中文像素）', () => {
  const dish: EmenuDishView = {
    id: 42,
    name: '青芒油柑',
    nameEn: 'Green Mango & Indian Gooseberry',
    tagline: '',
    taglineEn: '',
    description: '清甜爽口，层次丰富。',
    descriptionEn: 'Crisp green mango balanced with refreshing Indian gooseberry.',
    attrs: [],
    attrsEn: [],
    unit: '份',
    unitEn: 'portion',
    imageUrl: null,
    detailUrl: null,
    specs: [{ itemId: 1001, label: '', labelEn: '', price: 2600, state: 'ok', remaining: null }],
  };

  it('工作台设置 name.size=16 且跟价格锚定时：中文基准 16px/16px 不变，英文基准统一为 16px/18px（杜绝 14px 占位与 16px 显字错行碰撞）', () => {
    const templates: NonNullable<StudioDoc['templates']> = {
      duo_mixed: {
        'b.text': {
          parts: {
            name: { design: { size: 16 } },
            price: { design: { dx: -0.7, dy: 2.5, size: 18 } },
            unit: { design: { dx: 5.3, dy: 4 } },
            plus: { anchor: 'price', design: { size: 15 } },
          },
        },
      },
    };
    const page: EmenuPageView = { layout: 'duo_mixed', title: '', titleEn: '', dishes: [null, dish] };
    const render = (lang: 'zh' | 'en') =>
      renderToStaticMarkup(
        createElement(
          LangProvider,
          { value: lang },
          createElement(EmenuTemplatesProvider, { templates }, createElement(PageCanvas, { page, ctx: { categoryName: '鲜味', categoryNameEn: 'Seafood', open: true } })),
        ),
      );

    const zhHtml = render('zh');
    const enHtml = render('en');
    // 中文保持原有 16px/16px 与双行结构不变
    expect(zhHtml).toContain('font-size:16px;line-height:16px');
    expect(zhHtml).toContain('data-studio-plus-anchor="price"');
    // 英文基准与显字统一 16px/18px，不再出现 14px 占位与 18.29px 虚高行高
    expect(enHtml).toContain('font-size:16px;line-height:18px');
    expect(enHtml).not.toContain('font-size:14px;line-height:16px');
    expect(enHtml).not.toContain('line-height:18.29px');
    expect(enHtml).toContain('data-studio-plus-anchor="price"');
  });

  it('文字陈列（list_text）价格下移且加号跟价格时：中文保持 188px 原样，英文展宽至 232px 并使用 em-clamp 且不渲染空副标题', () => {
    const templates: NonNullable<StudioDoc['templates']> = {
      list_text: {
        r0: {
          parts: {
            name: { design: { dy: -1, size: 16 } },
            cur: { design: { dx: -196.2, dy: 62, size: 9 } },
            price: { design: { dx: -196, dy: 59.8, size: 18 } },
            unit: { design: { dx: -190.3, dy: 61.3 } },
            plus: { anchor: 'price', design: { size: 15 } },
          },
        },
      },
    };
    const page: EmenuPageView = { layout: 'list_text', title: '鲜果茶', titleEn: 'FRUIT TEA', dishes: [dish] };
    const render = (lang: 'zh' | 'en') =>
      renderToStaticMarkup(
        createElement(
          LangProvider,
          { value: lang },
          createElement(EmenuTemplatesProvider, { templates }, createElement(PageCanvas, { page, ctx: { categoryName: '鲜果茶', categoryNameEn: 'Fruit Tea', open: true } })),
        ),
      );

    const zhHtml = render('zh');
    const enHtml = render('en');
    // 中文保持 188px 菜名行与 16px/16px 行高不动
    expect(zhHtml).toContain('width:188px');
    expect(zhHtml).toContain('font-size:16px;line-height:16px');
    // 英文占满 232px、带 em-clamp、统一 16px/18px（无 13px 占位 / 18.46px 虚高）、不渲染空的 r0/en 占位
    expect(enHtml).toContain('width:232px');
    expect(enHtml).toContain('max-width:232px');
    expect(enHtml).toContain('em-clamp em-en');
    expect(enHtml).toContain('font-size:16px;line-height:18px');
    expect(enHtml).not.toContain('line-height:18.46px');
    expect(enHtml).not.toContain('data-studio-part="r0/en"');
    expect(enHtml).toContain('data-studio-plus-anchor="price"');
  });
});
