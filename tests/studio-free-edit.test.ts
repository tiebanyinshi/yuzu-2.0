// 工作台元素自由编辑（8.4.x，品牌部《工作台元素自由编辑需求》，docs/STUDIO_FREE_EDIT.md）：只测格式与纯函数（不连数据库）。
// 单页覆盖与「应用到同版式的所有页」、两档联动（按比例、切换不跑位）、元素各自改、层级、排版检查（越界、重叠、没对齐、字号不统一）。
import { describe, expect, it } from 'vitest';
import {
  applyPageToLayout,
  autoHeight,
  autoPartHeight,
  checkStudioDoc,
  defaultStudioDoc,
  DocSchema,
  editSlot,
  effectiveOverride,
  EMENU_PARTS,
  EMENU_TEMPLATES,
  findSlotDef,
  layerOrder,
  moveSlotLayer,
  pageKeyOf,
  pagesChangedIn,
  partEdit,
  partMove,
  partOf,
  resetPage,
  resetSlotIn,
  resolveSlot,
  setPartFlags,
  slotSpot,
  slotZIndex,
  syncedGapEdit,
  syncedSpotEdit,
  validateStudioDoc,
  type StudioDoc,
} from '../src/shared/studio';

const doc0 = (): StudioDoc => defaultStudioDoc('emenu');
const def = (layout: string, key: string) => findSlotDef(layout, key)!;
const spot = (d: StudioDoc, layout: string, key: string, mode: 'design' | 'big', page?: string) => slotSpot(resolveSlot(def(layout, key), effectiveOverride(d, { layout, page }, key)), mode);
const errorsOf = (d: StudioDoc) => validateStudioDoc(d).map((i) => i.message);
const layoutWarnings = (d: StudioDoc) => checkStudioDoc(d).filter((i) => i.target);

describe('元素的登记（需求一）', () => {
  it('一道菜的文字拆成菜名、英文名、介绍、货币符号、价格、单位、加号七个；菜名、价格、加号藏不掉', () => {
    expect(EMENU_PARTS.text!.map((p) => p.key)).toEqual(['name', 'en', 'desc', 'cur', 'price', 'unit', 'plus']);
    expect(EMENU_PARTS.text!.filter((p) => !p.hide).map((p) => p.key)).toEqual(['name', 'price', 'plus']);
    expect(EMENU_PARTS.row!.map((p) => p.key)).toEqual(['name', 'en', 'attrs', 'cur', 'price', 'unit', 'plus']);
  });
});

describe('单页覆盖（需求四）', () => {
  const page = pageKeyOf(12, 0);
  it('默认只改这一页：版式不变，别的页看不到；「应用到同版式的所有页」以后写进版式、单独改的都去掉', () => {
    let d = editSlot(doc0(), { layout: 'cover', page }, 'photo', (o) => syncedSpotEdit(def('cover', 'photo'), o, 'design', { x: 520 }, true));
    expect(d.templates).toBeUndefined();
    expect(d.pages?.[page]).toEqual({ layout: 'cover', slots: { photo: { design: { x: 520 } } } });
    expect(spot(d, 'cover', 'photo', 'design', page).x).toBe(520);
    expect(spot(d, 'cover', 'photo', 'design', pageKeyOf(12, 3)).x).toBe(555.5);
    expect(spot(d, 'cover', 'photo', 'design').x).toBe(555.5);
    // 另一页也单独改过同一种版式：应用以后也变成这一页的样子
    d = editSlot(d, { layout: 'cover', page: pageKeyOf(13, 0) }, 'detail', (o) => syncedSpotEdit(def('cover', 'detail'), o, 'design', { y: 500 }, true));
    expect(pagesChangedIn(d, 'cover').sort()).toEqual([page, pageKeyOf(13, 0)].sort());
    const all = applyPageToLayout(d, page);
    expect(all.pages).toBeUndefined();
    expect(all.templates?.cover?.photo).toEqual({ design: { x: 520 } });
    expect(spot(all, 'cover', 'photo', 'design', pageKeyOf(13, 0)).x).toBe(520);
    expect(spot(all, 'cover', 'detail', 'design', pageKeyOf(13, 0)).y).toBe(509.1);
  });

  it('版式改过、这一页再改回去：存明确的值盖住版式；这一页恢复默认回到版式的样子；换了版式的页不再套用', () => {
    let d = editSlot(doc0(), { layout: 'cover' }, 'photo', (o) => syncedSpotEdit(def('cover', 'photo'), o, 'design', { x: 500 }, true));
    d = editSlot(d, { layout: 'cover', page }, 'photo', (o) => syncedSpotEdit(def('cover', 'photo'), o, 'design', { x: 555.5 }, true));
    expect(d.pages?.[page]?.slots.photo?.design).toEqual({ x: 555.5 });
    expect(spot(d, 'cover', 'photo', 'design', page).x).toBe(555.5);
    expect(spot(resetSlotIn(d, { layout: 'cover', page }, 'photo'), 'cover', 'photo', 'design', page).x).toBe(500);
    expect(resetPage(d, page).pages).toBeUndefined();
    // 这一页现在是别的版式：记着的封面改动不算
    expect(effectiveOverride(d, { layout: 'duo_row', page }, 'photo')).toBeUndefined();
  });

  it('藏起来：版式里藏了，这一页显示出来存「关」', () => {
    let d = editSlot(doc0(), { layout: 'cover' }, 'detail', (o) => ({ ...o, hidden: true }));
    d = editSlot(d, { layout: 'cover', page }, 'detail', (o) => ({ ...o, hidden: false }));
    expect(d.pages?.[page]?.slots.detail).toEqual({ hidden: false });
    expect(resolveSlot(def('cover', 'detail'), effectiveOverride(d, { layout: 'cover', page }, 'detail')).hidden).toBe(false);
    expect(DocSchema.safeParse(d).success).toBe(true);
  });
});

describe('两档联动（需求五）', () => {
  it('放大一档跟着原样一档的项：同步时只改原样一档；不同步时放大一档定在原来的位置', () => {
    const o = syncedSpotEdit(def('cover', 'photo'), {}, 'design', { x: 565.5 }, true);
    expect(o).toEqual({ design: { x: 565.5 } });
    const off = syncedSpotEdit(def('cover', 'photo'), {}, 'design', { x: 565.5 }, false);
    const r = resolveSlot(def('cover', 'photo'), off);
    expect(slotSpot(r, 'design').x).toBe(565.5);
    expect(slotSpot(r, 'big').x).toBe(555.5);
  });

  it('放大一档另有位置的：挪多少跟着挪多少，宽按两档的宽比换算；切换两档不跑位（来回改不累积）', () => {
    const d6 = def('list_image', 'd0');
    let o = syncedSpotEdit(d6, {}, 'design', { x: 646.9, w: 190 }, true);
    let r = resolveSlot(d6, o);
    expect(slotSpot(r, 'design')).toMatchObject({ x: 646.9, w: 190 });
    expect(slotSpot(r, 'big')).toMatchObject({ x: 576, w: Math.round((206 + 20 * (206 / 170)) * 10) / 10 });
    // 在放大一档改回去：原样一档也回到原来
    o = syncedSpotEdit(d6, o, 'big', { x: 566 }, true);
    r = resolveSlot(d6, o);
    expect(slotSpot(r, 'design').x).toBe(636.9);
    expect(slotSpot(r, 'big').x).toBe(566);
    // 往上长的文字块：原样一档往下挪 10，放大一档的下沿也往下 10
    const cover = def('cover', 'text');
    const c = resolveSlot(cover, syncedSpotEdit(cover, {}, 'design', { y: 354 }, true));
    expect(slotSpot(c, 'big').bottom).toBe(495);
  });

  it('顶栏分类的间距：同步时另一档按分类那一块两档的宽换算', () => {
    const cats = def('header', 'cats');
    const o = syncedGapEdit(cats, {}, 'design', 132, true);
    expect(o.design?.gap).toBe(132);
    expect(o.big?.gap).toBe(Math.round(132 * (498 / 528) * 10) / 10);
  });

  it('元素的字号：同步时两档写同一个数（放大一档整块放大，看到的正好按比例）；不同步时放大一档定在原来的值', () => {
    const synced = partEdit({}, 'name', 'design', { size: 18 }, { sync: true });
    expect(partOf(resolveSlot(def('cover', 'text'), synced), 'name', true)?.size).toBe(18);
    const alone = partEdit({}, 'name', 'design', { size: 18 }, { sync: false, pin: { size: 16 } });
    expect(partOf(resolveSlot(def('cover', 'text'), alone), 'name', false)?.size).toBe(18);
    expect(partOf(resolveSlot(def('cover', 'text'), alone), 'name', true)?.size).toBe(16);
    // 只改放大一档
    const bigOnly = partEdit({}, 'price', 'big', { size: 12 }, { sync: false });
    expect(partOf(resolveSlot(def('cover', 'text'), bigOnly), 'price', false)?.size).toBeUndefined();
    expect(partOf(resolveSlot(def('cover', 'text'), bigOnly), 'price', true)?.size).toBe(12);
  });

  it('挪元素：同步时两档一起挪；不同步只挪这一档；挪回原位不留改动', () => {
    let o = partMove({}, 'desc', 'design', 6, -2, true);
    expect(o.parts?.desc).toEqual({ design: { dx: 6, dy: -2 }, big: {} });
    o = partMove(o, 'desc', 'big', 4, 0, false);
    expect(partOf(resolveSlot(def('cover', 'text'), o), 'desc', true)).toMatchObject({ dx: 10, dy: -2 });
    expect(partOf(resolveSlot(def('cover', 'text'), o), 'desc', false)).toMatchObject({ dx: 6, dy: -2 });
    const back = partMove(partMove({}, 'en', 'design', 3, 0, true), 'en', 'design', -3, 0, true);
    expect(validateStudioDoc({ ...doc0(), templates: { cover: { text: back } } })).toEqual([]);
  });
});

describe('层级（需求二）', () => {
  it('置顶、置底、上移、下移：整种版式按新的先后写层级；平板按它给 z-index（都没写时不给）', () => {
    const scope = { layout: 'duo_row' };
    expect(layerOrder(doc0(), scope)).toEqual(['a.photo', 'b.photo', 'a.text', 'b.text']);
    const d = moveSlotLayer(doc0(), scope, 'a.photo', 'top');
    expect(layerOrder(d, scope)).toEqual(['b.photo', 'a.text', 'b.text', 'a.photo']);
    expect(moveSlotLayer(d, scope, 'a.photo', 'top')).toBe(d);
    const slots = EMENU_TEMPLATES.duo_row.slots.map((s) => resolveSlot(s, d.templates?.duo_row?.[s.key]));
    expect(slotZIndex(slots)?.get('a.photo')).toBe(4);
    expect(slotZIndex(EMENU_TEMPLATES.duo_row.slots.map((s) => resolveSlot(s, undefined)))).toBeNull();
    expect(layerOrder(moveSlotLayer(d, scope, 'a.text', 'down'), scope)).toEqual(['a.text', 'b.photo', 'b.text', 'a.photo']);
  });
});

describe('核对：元素、单页、裁切只给能改的', () => {
  it('菜名藏不掉；介绍块里的字跟着整块挪；文字块没有裁切；页的版式要有', () => {
    const withText = (o: NonNullable<StudioDoc['templates']>[string][string]): StudioDoc => ({ ...doc0(), templates: { cover: { text: o } } });
    expect(errorsOf(withText(setPartFlags({}, 'name', { hidden: true })))).toEqual(['「菜名、介绍、价格」的「菜名」不能藏起来（客人要看得到、点得到）']);
    expect(errorsOf(withText(setPartFlags({}, 'en', { hidden: true })))).toEqual([]);
    expect(errorsOf(withText({ parts: { zz: {} } }))).toEqual(['「菜名、介绍、价格」里没有「zz」这个元素']);
    expect(errorsOf(withText({ focus: { x: 20, y: 20 } }))).toEqual(['「菜名、介绍、价格」不是图片，没有裁切这一项']);
    expect(errorsOf({ ...doc0(), templates: { single_wide: { intro: { parts: { text: { design: { dx: 4 } } } } } } })).toEqual(['「介绍」的「介绍」跟着整块挪，不能单独挪']);
    expect(errorsOf({ ...doc0(), pages: { '1-0': { layout: 'header', slots: {} } } })).toEqual(['单独改过的一页（1-0）没有「header」这种版式']);
    expect(DocSchema.safeParse({ ...doc0(), pages: { 'x-0': { layout: 'cover', slots: {} } } }).success).toBe(false);
    expect(errorsOf({ ...doc0(), templates: { cover: { photo: { focus: { x: 30, y: 70 }, zoom: 1.5 } } } })).toEqual([]);
  });
});

describe('改完草稿照样存得上（Codex #262 第 1 轮）', () => {
  const withText = (o: NonNullable<StudioDoc['templates']>[string][string]): StudioDoc => ({ ...doc0(), templates: { cover: { text: o } } });
  it('文字块从「固定高」回到「高跟随内容」：两档写过的高一起去掉，核对照样过', () => {
    const text = def('cover', 'text');
    const fixed = { ...syncedSpotEdit(text, {}, 'big', { h: 140 }, true), fixedH: true };
    expect(fixed.design?.h ?? fixed.big?.h).toBeDefined();
    expect(errorsOf(withText(fixed))).toEqual([]);
    const auto = autoHeight(fixed);
    expect([auto.fixedH, auto.design?.h, auto.big?.h]).toEqual([false, undefined, undefined]);
    expect(errorsOf(withText(auto))).toEqual([]);
    // 只关固定高、留着高（以前的做法）核对不过
    expect(errorsOf(withText({ ...fixed, fixedH: false }))).not.toEqual([]);
  });
  it('元素回到「高跟随内容」：两档的高去掉，宽留着', () => {
    const fixed = setPartFlags(partEdit({}, 'name', 'design', { h: 30, w: 200 }, { sync: false, pin: { h: 28, w: 190 } }), 'name', { fixedH: true });
    const auto = autoPartHeight(fixed, 'name');
    expect(auto.parts?.name).toMatchObject({ fixedH: false, design: { w: 200 }, big: { w: 190 } });
    expect([auto.parts?.name?.design?.h, auto.parts?.name?.big?.h]).toEqual([undefined, undefined]);
    expect(errorsOf(withText(auto))).toEqual([]);
  });
  it('加号改大小存成 size（平板按 size 画）；写宽高核对不过', () => {
    expect(errorsOf(withText(partEdit({}, 'plus', 'design', { size: 24 }, { sync: true })))).toEqual([]);
    expect(errorsOf(withText(partEdit({}, 'plus', 'design', { w: 24, h: 24 }, { sync: true })))).toEqual(['「菜名、介绍、价格」的「加号」不能改宽高']);
  });
});

describe('排版检查（需求八）', () => {
  it('设计稿原来的版面一条都不报', () => {
    expect(layoutWarnings(doc0())).toEqual([]);
  });

  it('拖出安全边：报是哪一块、哪个方向、多少', () => {
    const d = editSlot(doc0(), { layout: 'cover' }, 'photo', (o) => syncedSpotEdit(def('cover', 'photo'), o, 'design', { x: 600 }, true));
    const w = layoutWarnings(d);
    const hit = w.find((i) => i.message.startsWith('「分类封面」「餐品图」超出页面安全边'));
    expect(hit?.message).toMatch(/：右 44\.5$/);
    expect(hit?.target).toMatchObject({ layout: 'cover', slot: 'photo', page: undefined });
    // 两档出得一样时只报一条（两档联动挪的）
    expect(w.filter((i) => i.target?.slot === 'photo').length).toBe(1);
    // 设计稿原来就压着安全边一点的块（文字陈列的一行）：只往下挪不报越界，往右挪出更多才报
    const row = def('list_text', 'r1');
    const down = editSlot(doc0(), { layout: 'list_text' }, 'r1', (o) => syncedSpotEdit(row, o, 'design', { y: row.y + 12 }, true));
    expect(layoutWarnings(down).filter((i) => i.message.includes('安全边'))).toEqual([]);
    const right = editSlot(doc0(), { layout: 'list_text' }, 'r1', (o) => syncedSpotEdit(row, o, 'design', { x: row.x + 30 }, true));
    expect(layoutWarnings(right).some((i) => i.message.includes('「第 2 行」') && i.message.includes('超出页面安全边'))).toBe(true);
  });

  it('重叠、没对齐、同层级字号不统一，指到具体的块与元素；单独改过的一页也查', () => {
    const page = pageKeyOf(7, 1);
    let d = editSlot(doc0(), { layout: 'duo_row', page }, 'a.text', (o) => syncedSpotEdit(def('duo_row', 'a.text'), o, 'design', { y: 558.6 }, true));
    expect(layoutWarnings(d).map((i) => i.message)).toContain('「两菜 · 并排」单独改过的一页（分类 7 · 第 2 页）「第 1 道的文字」与「第 2 道的文字」上沿差 1.5，没对齐');
    // 工作台给了页的名字时用名字
    expect(checkStudioDoc(d, { pageNames: { [page]: '热菜 第 2 页' } }).map((i) => i.message)).toContain(
      '「两菜 · 并排」单独改过的一页（热菜 第 2 页）「第 1 道的文字」与「第 2 道的文字」上沿差 1.5，没对齐',
    );
    d = editSlot(doc0(), { layout: 'duo_row' }, 'a.photo', (o) => syncedSpotEdit(def('duo_row', 'a.photo'), o, 'design', { x: 300 }, false));
    expect(layoutWarnings(d).some((i) => i.message.startsWith('「两菜 · 并排」「第 1 道的图」与「第 2 道的图」重叠了'))).toBe(true);
    d = editSlot(doc0(), { layout: 'duo_row' }, 'b.text', (o) => partEdit(o, 'name', 'design', { size: 18 }, { sync: true }));
    const size = layoutWarnings(d).find((i) => i.message.includes('字号不统一'));
    expect(size?.message).toBe('「两菜 · 并排」几道菜的「菜名」字号不统一（默认 / 18）');
    expect(size?.target).toMatchObject({ layout: 'duo_row', slot: 'b.text', part: 'name' });
    // 两档一样只报一条；单独改过的一页没动菜名的字号时不再重复报版式里的
    expect(layoutWarnings(d).filter((i) => i.message.includes('字号不统一')).length).toBe(1);
    d = editSlot(d, { layout: 'duo_row', page }, 'a.text', (o) => syncedSpotEdit(def('duo_row', 'a.text'), o, 'design', { x: 45 }, true));
    expect(layoutWarnings(d).filter((i) => i.message.includes('字号不统一')).length).toBe(1);
    d = editSlot(d, { layout: 'duo_row', page }, 'a.text', (o) => partEdit(o, 'name', 'design', { size: 20 }, { sync: true }));
    expect(
      layoutWarnings(d)
        .filter((i) => i.message.includes('字号不统一'))
        .map((i) => i.message),
    ).toContain('「两菜 · 并排」单独改过的一页（分类 7 · 第 2 页）几道菜的「菜名」字号不统一（20 / 18）');
  });
});
