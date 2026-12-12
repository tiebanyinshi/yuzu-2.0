// 品牌部工作台优化需求（店主 2026-12-12 转来，docs/EMENU_STUDIO_1212.md）：
//   1. 左上角汤崎字标换成品牌部给的原图，一比一比例、不变形；
//   2. 右边属性栏的「删除」删掉选中的全部元素，任何元素都能删（卡片模板里是藏起来；必需的功能块也是藏起来，版权行、待确认提示藏了照样起作用）。
// 纯函数与素材核对，不要数据库；平板上看得到的样子在 e2e/emenu-studio-logo-delete.spec.ts。

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkStudioDoc,
  DocSchema,
  defaultStudioDoc,
  EMENU_ALL_TEMPLATES,
  EMENU_HEADER_LAYOUT,
  EMENU_HEADER_TEMPLATE,
  EMENU_LOGO_RATIO,
  EMENU_LOGO_RATIO_V1,
  EMENU_PARTS,
  EMENU_SURFACE,
  editSlot,
  effectiveOverride,
  pageKeyOf,
  partDefs,
  resolveSlot,
  setPartFlags,
  slotDefault,
  STUDIO_SURFACE_DEFS,
  upgradeStudioDoc,
  validateStudioDoc,
  type StudioDoc,
} from '../src/shared/studio';
import { LOGO_ROW_RATIO } from '../src/client/features/emenu/logo';
import { templateDeletable } from '../src/client/features/studio/editActions';

const doc0 = (): StudioDoc => structuredClone(defaultStudioDoc('emenu'));
const errorsOf = (d: StudioDoc) =>
  validateStudioDoc(d)
    .filter((i) => i.level === 'error')
    .map((i) => i.message);
const warnsOf = (d: StudioDoc) =>
  checkStudioDoc(d, { assets: new Map(), langSwitch: true })
    .filter((i) => i.level === 'warn')
    .map((i) => i.message);
const redOf = (d: StudioDoc) =>
  checkStudioDoc(d, { assets: new Map(), langSwitch: true })
    .filter((i) => i.level === 'error')
    .map((i) => i.message);

describe('第 1 条：左上角字标换成品牌部给的原图', () => {
  const png = readFileSync(new URL('../src/client/features/emenu/assets/logo-row.png', import.meta.url));

  it('图是品牌部给的原图（摘要对得上、827 × 155），比例写的就是原图的', () => {
    expect(createHash('sha256').update(png).digest('hex')).toBe('7947f4e0b5462f443b37cf89620d9729c6157ce1680b8f7b5057a09c5405f8ac');
    // PNG 文件头：第 16–23 字节是宽、高
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([827, 155]);
    expect(EMENU_LOGO_RATIO).toBe(827 / 155);
    expect(LOGO_ROW_RATIO).toBe(EMENU_LOGO_RATIO);
  });

  it('顶栏「字标」那一块默认按原图的比例：高不变（切换图标的 0.7 倍）、宽按比例，两档都一样', () => {
    const def = EMENU_HEADER_TEMPLATE.slots.find((s) => s.key === 'logo')!;
    for (const mode of ['design', 'big'] as const) {
      const p = slotDefault(def, mode);
      expect(p.w / p.h).toBeCloseTo(827 / 155, 9);
      expect(p.x).toBe(40);
    }
    expect(slotDefault(def, 'design').h).toBeCloseTo(22.3 * 0.7, 9);
  });

  it('旧版面里拉过大小的字标（按原来 79.809 : 15.441 存的）：读出来照高重算宽，核对通过；读几遍都一样', () => {
    const old = doc0();
    old.templates = { [EMENU_HEADER_LAYOUT]: { logo: { design: { w: 31.2 * EMENU_LOGO_RATIO_V1, h: 31.2 }, big: { x: 60, w: 20 * EMENU_LOGO_RATIO_V1, h: 20 } } } };
    // 不重算的话新比例下核对不过（存不进、平板退回默认版面）
    expect(errorsOf(old)).toEqual(expect.arrayContaining([expect.stringContaining('「字标」只能等比缩放')]));
    const up = DocSchema.parse(upgradeStudioDoc(old));
    const logo = up.templates![EMENU_HEADER_LAYOUT]!.logo!;
    expect(logo.design).toEqual({ w: Math.round(31.2 * EMENU_LOGO_RATIO * 10) / 10, h: 31.2 });
    expect(logo.big).toEqual({ x: 60, w: Math.round(20 * EMENU_LOGO_RATIO * 10) / 10, h: 20 });
    expect(errorsOf(up)).toEqual([]);
    expect(upgradeStudioDoc(up)).toBe(up);
    // 没拉过大小（只挪了）、别的界面：原样
    const moved = doc0();
    moved.templates = { [EMENU_HEADER_LAYOUT]: { logo: { design: { x: 50 } } } };
    expect(upgradeStudioDoc(moved)).toBe(moved);
    const mp = defaultStudioDoc('mp');
    expect(upgradeStudioDoc(mp)).toBe(mp);
  });

  it('工作台起始页的「汤崎字标（横排）」默认大小也按原图的比例；以前按旧比例放的照常核对通过', () => {
    const b = EMENU_SURFACE.blocks['brand.logoRow']!;
    expect(b.size.w / b.size.h).toBeCloseTo(827 / 155, 3);
    const d = doc0();
    d.screens.start!.nodes.push({ type: 'block', id: 'lr', name: '', block: 'brand.logoRow', x: 40, y: 40, w: 79.81, h: 15.441, rotate: 0, opacity: 1, hidden: false, locked: false, props: {} });
    expect(errorsOf(d)).toEqual([]);
  });
});

describe('第 2 条：任何元素都能删（卡片模板里是藏起来）', () => {
  it('11 种版式与顶栏的每一块、每一块里的每个元素都能藏，核对都通过（菜名、价格、加号、顶栏的几块原来藏不掉）', () => {
    for (const [layout, t] of Object.entries(EMENU_ALL_TEMPLATES)) {
      for (const def of t.slots) {
        const whole = editSlot(doc0(), { layout }, def.key, (o) => ({ ...o, hidden: true }));
        expect(errorsOf(whole), `${layout}.${def.key}`).toEqual([]);
        for (const p of partDefs(def)) {
          const one = editSlot(doc0(), { layout }, def.key, (o) => setPartFlags(o, p.key, { hidden: true }));
          expect(errorsOf(one), `${layout}.${def.key}/${p.key}`).toEqual([]);
        }
      }
    }
    expect(EMENU_PARTS.text!.map((p) => p.key)).toEqual(['name', 'en', 'desc', 'cur', 'price', 'unit', 'plus']);
  });

  it('只改这一页时藏了也只在这一页', () => {
    const page = pageKeyOf(3, 1);
    const d = editSlot(doc0(), { layout: 'cover', page }, 'text', (o) => setPartFlags(o, 'price', { hidden: true }));
    const def = EMENU_ALL_TEMPLATES.cover!.slots.find((s) => s.key === 'text')!;
    expect(resolveSlot(def, effectiveOverride(d, { layout: 'cover', page }, 'text')).parts?.price?.hidden).toBe(true);
    expect(resolveSlot(def, effectiveOverride(d, { layout: 'cover' }, 'text')).parts).toBeUndefined();
    expect(errorsOf(d)).toEqual([]);
  });

  it('删掉了客人要用的：发布前检查黄的提醒一句（不拦发布），说清删了什么、客人会怎样；单独改的一页只报这一页自己删的', () => {
    let d = editSlot(doc0(), { layout: 'cover' }, 'text', (o) => setPartFlags(setPartFlags(o, 'name', { hidden: true }), 'plus', { hidden: true }));
    d = editSlot(d, { layout: 'list_text' }, 'r2', (o) => ({ ...o, hidden: true }));
    d = editSlot(d, { layout: EMENU_HEADER_LAYOUT }, 'order', (o) => ({ ...o, hidden: true }));
    d = editSlot(d, { layout: EMENU_HEADER_LAYOUT }, 'logo', (o) => ({ ...o, hidden: true }));
    d = editSlot(d, { layout: EMENU_HEADER_LAYOUT }, 'tag', (o) => setPartFlags(o, 'text', { hidden: true }));
    // 英文名、介绍这些删了不提醒
    d = editSlot(d, { layout: 'single_wide' }, 'text', (o) => setPartFlags(o, 'en', { hidden: true }));
    expect(redOf(d)).toEqual([]);
    const warns = warnsOf(d);
    expect(warns).toContain('「分类封面」「菜名、介绍、价格」的「菜名」「加号」删掉（藏起来）了：客人在这里看不到菜名、点不到加号');
    expect(warns.filter((m) => m.includes('删掉（藏起来）了'))).toHaveLength(4);
    expect(warns.some((m) => m.includes('「第 3 行」整块删掉（藏起来）了'))).toBe(true);
    expect(warns).toContain('顶栏「订单」删掉（藏起来）了：客人打不开订单、下不了单');
    expect(warns).toContain('顶栏「手牌」的「手牌字」删掉（藏起来）了：客人看不到手牌号');
    // 字标删了不用提醒（客人不用它）
    expect(warns.some((m) => m.includes('「字标」'))).toBe(false);
    // 版式里藏了，单独改过的一页没再藏：只报版式那一条
    const page = pageKeyOf(5, 0);
    const d2 = editSlot(d, { layout: 'cover', page }, 'text', (o) => ({ ...o, design: { x: 44 } }));
    expect(warnsOf(d2).filter((m) => m.includes('「菜名」「加号」删掉'))).toHaveLength(1);
  });

  it('属性栏「删除」：选中的几项（Ctrl / ⌘ 多选的）全部要藏，菜名、价格、加号、顶栏的块都算；已经藏了的去掉', () => {
    const tpl = { scope: { layout: 'duo_row' }, layout: 'duo_row' as const, slot: 'a.text', part: 'name', extra: ['b.text/price', 'b.text/plus', 'a.photo'] };
    expect(templateDeletable(doc0(), tpl)).toEqual(['a.text/name', 'b.text/price', 'b.text/plus', 'a.photo']);
    const d = editSlot(doc0(), { layout: 'duo_row' }, 'b.text', (o) => setPartFlags(o, 'price', { hidden: true }));
    expect(templateDeletable(d, tpl)).toEqual(['a.text/name', 'b.text/plus', 'a.photo']);
    // 整块藏了：里面的元素不用再藏
    const d2 = editSlot(doc0(), { layout: 'duo_row' }, 'a.text', (o) => ({ ...o, hidden: true }));
    expect(templateDeletable(d2, tpl)).toEqual(['b.text/price', 'b.text/plus', 'a.photo']);
    const head = { scope: { layout: EMENU_HEADER_LAYOUT }, layout: EMENU_HEADER_LAYOUT as typeof EMENU_HEADER_LAYOUT, slot: 'logo', part: null, extra: ['order', 'cats/main'] };
    expect(templateDeletable(doc0(), head)).toEqual(['logo', 'order', 'cats/main']);
  });
});

describe('第 2 条：必需的功能块删除就是藏起来（店主 2026-12-12 选的做法）', () => {
  const hide = (d: StudioDoc, screen: string, block: string) => {
    const n = d.screens[screen]!.nodes.find((x) => x.type === 'block' && x.block === block)!;
    n.hidden = true;
    return d;
  };

  it('版权行、待确认提示藏起来照样起作用：不算错，发布前不拦', () => {
    expect(EMENU_SURFACE.blocks['start.footer']!.hiddenStill).toBe('invisible');
    expect(EMENU_SURFACE.blocks['start.pending']!.hiddenStill).toBe('popup');
    const d = hide(hide(doc0(), 'start', 'start.footer'), 'start', 'start.pending');
    expect(errorsOf(d)).toEqual([]);
    expect(redOf(d)).toEqual([]);
  });

  it('菜单页、顶栏这两块（与小程序的必需块）藏起来存得进草稿，发布前拦下', () => {
    const d = hide(hide(doc0(), 'menu', 'menu.pages'), 'menu', 'menu.header');
    expect(errorsOf(d)).toEqual([]);
    expect(redOf(d)).toEqual(['菜单页的「菜单页」被隐藏了：客人看不到、点不到', '菜单页的「顶栏」被隐藏了：客人看不到、点不到']);
    // 只有平板起始页这两块藏了照样起作用
    const still = Object.values(STUDIO_SURFACE_DEFS).flatMap((s) =>
      Object.values(s.blocks)
        .filter((b) => b.hiddenStill)
        .map((b) => b.key),
    );
    expect(still.sort()).toEqual(['start.footer', 'start.pending']);
  });
});
