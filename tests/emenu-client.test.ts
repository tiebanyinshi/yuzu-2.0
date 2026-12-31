// 8.0.13 电子菜单整改（docs/EMENU.md 第 11 节）里页面这边的算术：键盘弹起时舞台怎么摆、翻页松手翻到哪、拖过头的阻尼，
// 以及切到英文时每样内容取哪一份（录了英文的用英文，没录的显示中文，单位、规格、常见忌口有内置的英文）。不开浏览器、不连数据库。

import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { homeIsEmenu } from '../src/client/lib/landing';
import { permissionsOf, type Permission } from '../src/shared/permissions';
import { dishMissingEnglish, emenuEnglishGaps, emenuOptionEn, emenuSpecLabelEn, emenuUnitEn, type EmenuCategoryAdmin, type EmenuDishAdmin } from '../src/shared/emenu';
import {
  blockLabel,
  both,
  bothText,
  dishAttrs,
  dishDescription,
  dishNames,
  dishTagline,
  dishUnit,
  errorEn,
  guestErrorEn,
  messages,
  namePair,
  optionLabel,
  specLabel,
} from '../src/client/features/emenu/i18n';
import {
  DETAIL_CARD_BOTTOM,
  DETAIL_CARD_H,
  detailPhotoStage,
  dragPosition,
  fitDetailPhoto,
  nextStable,
  rubberBand,
  settlePage,
  shouldAllowVerticalTouchScroll,
  STAGE_H,
  STAGE_W,
  stageLayout,
  ZERO_INSETS,
  type ViewportNow,
} from '../src/client/features/emenu/viewport';
import { EMENU_HEADER_BIG, EMENU_HEADER_TEMPLATE, EMENU_LANG_ICON, EMENU_LOGO_TO_ICON, slotDefault } from '../src/shared/studio';
import { BIG, HEADER_H } from '../src/client/features/emenu/stage';
import { LANG_ICON, LOGO_TO_ICON } from '../src/client/features/emenu/header';
import { editHeaderGap, headerGaps, neighborGaps, roundSpot } from '../src/client/features/studio/headerGaps';
import { cartRows, lineKeyOf, withLineNote } from '../src/client/features/emenu/cart';
import type { CartLine } from '../src/client/features/emenu/store';

const view = (patch: Partial<ViewportNow> = {}): ViewportNow => ({ width: 1280, height: 800, visibleTop: 0, visibleHeight: patch.height ?? 800, editing: false, ...patch });

test('键盘弹起时舞台怎么摆', async ({ step }) => {
  await step('稳定的窗口大小：正在输入时高度变小当作键盘，不认；宽度变了、高度变大、没在输入时变矮都认', () => {
    const start = nextStable(null, view());
    expect(start).toEqual({ w: 1280, h: 800 });
    // 安卓键盘把网页可用的高度压到 420：正在输入 → 还是原来的大小
    expect(nextStable(start, view({ height: 420, editing: true }))).toEqual({ w: 1280, h: 800 });
    // 没在输入时变矮（拖小了窗口）：认
    expect(nextStable(start, view({ height: 600 }))).toEqual({ w: 1280, h: 600 });
    // 旋转：宽度变了，正在输入也认
    expect(nextStable(start, view({ width: 800, height: 1280, editing: true }))).toEqual({ w: 800, h: 1280 });
    // 键盘收起：高度回来
    expect(nextStable({ w: 1280, h: 420 }, view({ height: 800, editing: true }))).toEqual({ w: 1280, h: 800 });
  });
  await step('缩放只按稳定的大小算：键盘弹起前后页面一样大、位置一样（搜索框在最上面，不用挪）', () => {
    const stable = { w: 1280, h: 800 };
    const before = stageLayout(stable, view(), null);
    expect(before.scale).toBeCloseTo(800 / STAGE_H, 6);
    expect(before.left).toBeCloseTo((1280 - STAGE_W * before.scale) / 2, 6);
    expect([before.top, before.shift, before.visible, before.keyboard]).toEqual([0, 0, STAGE_H, false]);
    // 键盘弹起（布局视口压到 420），输入框是顶上的搜索框（下沿 80）
    const kb = stageLayout(stable, view({ height: 420, editing: true }), 80);
    expect([kb.scale, kb.left, kb.top, kb.shift]).toEqual([before.scale, before.left, 0, 0]);
    expect(kb.keyboard).toBe(true);
    // 键盘上面看得见 420 屏幕像素 → 设计稿里的 403
    expect(kb.visible).toBeCloseTo(420 / before.scale, 6);
  });
  await step('输入框在键盘下面：整页往上挪到它露出来（留 12 设计像素），最多挪键盘那么高；键盘收起回到原位', () => {
    const stable = { w: 1024, h: 768 };
    // 备注抽屉的自定义备注：下沿 656；键盘盖到 420
    const kb = stageLayout(stable, view({ width: 1024, height: 420, editing: true }), 656);
    expect(kb.shift).toBe(656 + 12 - 420);
    expect(kb.top).toBe(-(656 + 12 - 420));
    // 输入框在最底下（下沿 760）、键盘只有 100 高：最多挪 100
    expect(stageLayout(stable, view({ width: 1024, height: 668, editing: true }), 760).shift).toBe(100);
    // 键盘盖在页面上的平板（iPad）：布局视口不变，只有看得见的那一块变小——一样处理
    const ipad = stageLayout(stable, view({ width: 1024, height: 768, visibleHeight: 420, editing: true }), 656);
    expect([ipad.scale, ipad.shift, ipad.keyboard]).toEqual([1, 248, true]);
    // 系统自己把页面往上推了 200（visualViewport.offsetTop）：只再补不够的 48
    expect(stageLayout(stable, view({ width: 1024, height: 768, visibleTop: 200, visibleHeight: 420, editing: true }), 656).shift).toBe(48);
    // 没在输入、或者只是地址栏收放的几十像素：不算键盘
    expect(stageLayout(stable, view({ width: 1024, height: 768, visibleHeight: 420 }), 656).keyboard).toBe(false);
    expect(stageLayout(stable, view({ width: 1024, height: 768, visibleHeight: 720, editing: true }), 760).shift).toBe(0);
  });
});

test('iPad Pro 11 英寸（第一代）全面屏安全区与横竖屏视口自适应（DV10）', async ({ step }) => {
  await step('横屏无安全区（1194 × 834）：按高缩放 1.0859 倍，左右出血约 37.755，上下无出血', () => {
    const stable = { w: 1194, h: 834 };
    const lay = stageLayout(stable, view({ width: 1194, height: 834 }), null, ZERO_INSETS);
    expect(lay.portrait).toBe(false);
    expect(lay.scale).toBeCloseTo(834 / STAGE_H, 6);
    expect(lay.left).toBeCloseTo((1194 - STAGE_W * lay.scale) / 2, 6);
    expect(lay.top).toBe(0);
    expect(lay.bleedLeft).toBeCloseTo(37.755, 2);
    expect(lay.bleedRight).toBeCloseTo(37.755, 2);
    expect(lay.bleedTop).toBe(0);
    expect(lay.bleedBottom).toBe(0);
    expect((STAGE_W + lay.bleedLeft + lay.bleedRight) * lay.scale).toBeCloseTo(1194, 5);
    expect((STAGE_H + lay.bleedTop + lay.bleedBottom) * lay.scale).toBeCloseTo(834, 5);
  });
  await step('PWA 全屏横屏（1194 × 834）含顶部状态栏 24px 与底部 Home 指示条 20px：内容落在安全区内，四边出血精确铺满屏边', () => {
    const stable = { w: 1194, h: 834 };
    const safe = { top: 24, right: 0, bottom: 20, left: 0 };
    const lay = stageLayout(stable, view({ width: 1194, height: 834 }), null, safe);
    expect(lay.portrait).toBe(false);
    expect(lay.scale).toBeCloseTo(790 / STAGE_H, 6);
    expect(lay.top).toBeCloseTo(24, 6);
    expect(lay.top + STAGE_H * lay.scale).toBeCloseTo(814, 6);
    expect(lay.bleedTop).toBeCloseTo(24 / lay.scale, 6);
    expect(lay.bleedBottom).toBeCloseTo(20 / lay.scale, 6);
    expect(lay.bleedTop).toBeGreaterThan(lay.bleedBottom);
    expect((STAGE_W + lay.bleedLeft + lay.bleedRight) * lay.scale).toBeCloseTo(1194, 5);
    expect((STAGE_H + lay.bleedTop + lay.bleedBottom) * lay.scale).toBeCloseTo(834, 5);
  });
  await step('Safari 横屏矮视口（1194 × 760）含底部 Home 条 20px：内容让开底部 20px 且左右无缝铺满', () => {
    const stable = { w: 1194, h: 760 };
    const lay = stageLayout(stable, view({ width: 1194, height: 760 }), null, { top: 0, right: 0, bottom: 20, left: 0 });
    expect(lay.scale).toBeCloseTo(740 / STAGE_H, 6);
    expect(lay.top).toBe(0);
    expect(lay.top + STAGE_H * lay.scale).toBeCloseTo(740, 6);
    expect((STAGE_W + lay.bleedLeft + lay.bleedRight) * lay.scale).toBeCloseTo(1194, 5);
    expect((STAGE_H + lay.bleedTop + lay.bleedBottom) * lay.scale).toBeCloseTo(760, 5);
  });
  await step('竖屏拿持（834 × 1194）与异常超大安全区兜底：识别 portrait 且不出现负宽高', () => {
    const port = stageLayout({ w: 834, h: 1194 }, view({ width: 834, height: 1194 }), null, { top: 24, right: 0, bottom: 20, left: 0 });
    expect(port.portrait).toBe(true);
    expect(port.scale).toBeCloseTo(834 / STAGE_W, 6);
    expect(port.bleedTop).toBeGreaterThan(200);
    expect((STAGE_H + port.bleedTop + port.bleedBottom) * port.scale).toBeCloseTo(1194, 5);
    const bad = stageLayout({ w: 1194, h: 834 }, view({ width: 1194, height: 834 }), null, { top: 900, right: 0, bottom: 200, left: 0 });
    expect(bad.scale).toBeCloseTo(834 / STAGE_H, 6);
    expect(Number.isFinite(bad.bleedTop)).toBe(true);
  });
});

test('翻页的手感', async ({ step }) => {
  await step('拖过头有阻尼：越拖越走不动，永远到不了一整屏', () => {
    expect(rubberBand(0, STAGE_W)).toBe(0);
    expect(rubberBand(-5, STAGE_W)).toBe(0);
    const a = rubberBand(100, STAGE_W);
    const b = rubberBand(400, STAGE_W);
    const c = rubberBand(4000, STAGE_W);
    expect(a).toBeGreaterThan(40);
    expect(a).toBeLessThan(100);
    expect(b).toBeGreaterThan(a);
    expect(b - a).toBeLessThan(300 * 0.55);
    expect(c).toBeLessThan(STAGE_W);
  });
  await step('拖动时页面跟手；第一页往右、最后一页往左带阻尼', () => {
    // 5 页，停在第 2 页（1024）：往左拖 300 → 1324
    expect(dragPosition(1024, -300, 5)).toBe(1324);
    expect(dragPosition(1024, 300, 5)).toBe(724);
    // 第一页往右拖 200：往回走不到 200
    const first = dragPosition(0, 200, 5);
    expect(first).toBeLessThan(0);
    expect(first).toBeGreaterThan(-200);
    // 最后一页（4096）往左拖 200
    const last = dragPosition(4096, -200, 5);
    expect(last).toBeGreaterThan(4096);
    expect(last).toBeLessThan(4296);
    // 只有一页：两头都带阻尼
    expect(Math.abs(dragPosition(0, -200, 1))).toBeLessThan(200);
  });
  await step('松手：拖过五分之一屏或者甩得够快翻一页，一次最多一页，两头不出界', () => {
    expect(settlePage(2, 100, 0, 5)).toBe(2);
    expect(settlePage(2, 250, 0, 5)).toBe(3);
    expect(settlePage(2, -250, 0, 5)).toBe(1);
    // 只拖了一点、但甩得快
    expect(settlePage(2, 40, 0.6, 5)).toBe(3);
    expect(settlePage(2, -40, -0.6, 5)).toBe(1);
    // 拖了两屏也只翻一页
    expect(settlePage(2, 2200, 3, 5)).toBe(3);
    expect(settlePage(4, 500, 2, 5)).toBe(4);
    expect(settlePage(0, -500, -2, 5)).toBe(0);
    expect(settlePage(0, 500, 2, 1)).toBe(0);
  });
});

test('菜品详情主图自适应：完整落在简介卡片上方且让开左右圆按钮', async ({ step }) => {
  await step('原样与放大两档的安全展示区都严格在简介卡片上方，且左右居中不碰 42px 圆按钮', () => {
    for (const large of [false, true]) {
      const stage = detailPhotoStage(HEADER_H, large);
      const cardTop = DETAIL_CARD_BOTTOM - HEADER_H - (large ? DETAIL_CARD_H.big : DETAIL_CARD_H.design);
      expect(stage.y).toBeGreaterThan(0);
      expect(stage.y + stage.h).toBeLessThan(cardTop);
      // 放大档左右圆按钮边界分别为 76 和 948
      expect(stage.x).toBeGreaterThan(76);
      expect(stage.x + stage.w).toBeLessThan(948);
      expect(stage.x + stage.w / 2).toBeCloseTo(STAGE_W / 2, 6);
    }
  });
  await step('竖图、方图、常规横图、超宽图与小图均按原比例完整适配，不裁切不越界', () => {
    const cases = [
      { label: '3:4 竖图', w: 900, h: 1200 },
      { label: '9:16 长竖图', w: 900, h: 1600 },
      { label: '1:1 方图', w: 1000, h: 1000 },
      { label: '4:3 横图', w: 1200, h: 900 },
      { label: '16:9 宽图', w: 1600, h: 900 },
      { label: '3:1 超宽图', w: 2400, h: 800 },
      { label: '低分辨率小图', w: 200, h: 150 },
    ];
    for (const large of [false, true]) {
      const stage = detailPhotoStage(HEADER_H, large);
      const cardTop = DETAIL_CARD_BOTTOM - HEADER_H - (large ? DETAIL_CARD_H.big : DETAIL_CARD_H.design);
      for (const c of cases) {
        const fitted = fitDetailPhoto(stage, c.w, c.h);
        expect(fitted.x, c.label).toBeGreaterThanOrEqual(stage.x - 1e-6);
        expect(fitted.y, c.label).toBeGreaterThanOrEqual(stage.y - 1e-6);
        expect(fitted.x + fitted.w, c.label).toBeLessThanOrEqual(stage.x + stage.w + 1e-6);
        expect(fitted.y + fitted.h, c.label).toBeLessThanOrEqual(stage.y + stage.h + 1e-6);
        expect(fitted.y + fitted.h, c.label).toBeLessThan(cardTop);
        // 保持原始宽高比，且至少贴合宽或高一边（小图也会等比放大填满）
        expect(fitted.w / fitted.h, c.label).toBeCloseTo(c.w / c.h, 5);
        expect(Math.abs(fitted.w - stage.w) < 1e-6 || Math.abs(fitted.h - stage.h) < 1e-6, c.label).toBe(true);
        expect(fitted.x + fitted.w / 2, c.label).toBeCloseTo(STAGE_W / 2, 5);
      }
      // 异常尺寸兜底退回整个安全区
      expect(fitDetailPhoto(stage, 0, 100)).toEqual(stage);
      expect(fitDetailPhoto(stage, 100, -1)).toEqual(stage);
    }
  });
});

test('平板电子菜单禁止整页上下滑动与露出底部空白，仅放行内部可滚动容器（2026-12-31）', async ({ step }) => {
  await step('主菜单画布、页边留白与未溢出的局部容器一律拦截竖向触控滚动', () => {
    expect(shouldAllowVerticalTouchScroll([])).toBe(false);
    expect(
      shouldAllowVerticalTouchScroll([
        { editable: false, scrollableY: false, scrollHeight: 768, clientHeight: 768 },
        { editable: false, scrollableY: false, scrollHeight: 834, clientHeight: 834 },
      ]),
    ).toBe(false);
    // 抽屉内仅有 1 道菜、没有纵向溢出时同样拦截，避免拖出底层空白
    expect(shouldAllowVerticalTouchScroll([{ editable: false, scrollableY: true, scrollHeight: 320, clientHeight: 480 }])).toBe(false);
  });
  await step('订单抽屉/搜索/选桌列表存在纵向溢出时放行内部滚动，输入框/选择框也放行', () => {
    expect(
      shouldAllowVerticalTouchScroll([
        { editable: false, scrollableY: false, scrollHeight: 40, clientHeight: 40 },
        { editable: false, scrollableY: true, scrollHeight: 920, clientHeight: 480 },
      ]),
    ).toBe(true);
    expect(shouldAllowVerticalTouchScroll([{ editable: true, scrollableY: false, scrollHeight: 36, clientHeight: 36 }])).toBe(true);
  });
  await step('样式表锁定根节点与翻页轨道禁止上下滑动（touch-action: none），仅保留局部 .emenu-scroll 竖向滚动', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync(new URL('../src/client/features/emenu/emenu.css', import.meta.url), 'utf8');
    expect(css).toContain('html.emenu-page-lock');
    expect(css).toMatch(/\.emenu-strip\s*\{[^}]*touch-action:\s*none/s);
    expect(css).not.toMatch(/\.emenu-strip\s*\{[^}]*touch-action:\s*pan-y/s);
    expect(css).toMatch(/\.emenu-scroll\s*\{[^}]*touch-action:\s*pan-y/s);
  });
});

test('中 / EN：每样内容取哪一份', async ({ step }) => {
  const dish = {
    name: '砂锅焗溪鳗',
    nameEn: 'Clay Pot Baked Stream Eel',
    tagline: '煎档',
    taglineEn: 'Pan-fried',
    description: '砂锅慢焗。',
    descriptionEn: 'Slow-baked.',
    attrs: ['产地：法国'],
    attrsEn: ['Origin: France'],
    unit: '份',
    unitEn: '',
  };
  const bare = { name: '小炒黑猪肉', nameEn: '', tagline: '例份', taglineEn: '', description: '现炒。', descriptionEn: '', attrs: ['微辣'], attrsEn: [], unit: '盅', unitEn: '' };

  await step('中文模式与 8.0.12 一样：中文为主、英文名是下面的小字', () => {
    expect(dishNames(dish, 'zh')).toEqual({ main: '砂锅焗溪鳗', sub: 'Clay Pot Baked Stream Eel', mainEn: false });
    expect(dishTagline(dish, 'zh')).toEqual({ text: '煎档', en: false });
    expect(dishDescription(dish, 'zh')).toEqual({ text: '砂锅慢焗。', en: false });
    expect(dishAttrs(dish, 'zh')).toEqual({ list: ['产地：法国'], en: false });
    expect(dishUnit(dish, 'zh')).toEqual({ text: '份', en: false });
    expect(specLabel({ label: '大份', labelEn: 'Big' }, 'zh')).toBe('大份');
    expect(optionLabel('不加香菜', 'zh', { 不加香菜: 'No coriander' })).toBe('不加香菜');
  });
  await step('切到英文：只有英文，下面不再带中文小字（8.4.x EE1）；介绍、小字、属性行、单位、规格用英文', () => {
    expect(dishNames(dish, 'en')).toEqual({ main: 'Clay Pot Baked Stream Eel', sub: '', mainEn: true });
    expect(dishTagline(dish, 'en')).toEqual({ text: 'Pan-fried', en: true });
    expect(dishDescription(dish, 'en')).toEqual({ text: 'Slow-baked.', en: true });
    expect(dishAttrs(dish, 'en')).toEqual({ list: ['Origin: France'], en: true });
    // 单位没填英文：用内置的
    expect(dishUnit(dish, 'en')).toEqual({ text: 'portion', en: true });
    expect(dishUnit({ unit: '份', unitEn: 'pot' }, 'en')).toEqual({ text: 'pot', en: true });
  });
  await step('没录英文：名字照旧显示中文（不能空着，EE2）；小字、介绍、属性行、没有英文的单位不显示（原来的 EN4 显示中文）', () => {
    expect(dishNames(bare, 'en')).toEqual({ main: '小炒黑猪肉', sub: '', mainEn: false });
    expect(dishTagline(bare, 'en')).toEqual({ text: '', en: true });
    expect(dishDescription(bare, 'en')).toEqual({ text: '', en: true });
    expect(dishAttrs(bare, 'en')).toEqual({ list: [], en: true });
    // 内置里有「盅」；没有的单位不显示（价格后面连斜杠一起不画）
    expect(dishUnit(bare, 'en')).toEqual({ text: 'cup', en: true });
    expect(dishUnit({ unit: '尾', unitEn: '' }, 'en')).toEqual({ text: '', en: true });
    expect(namePair('西式午餐', '  ', 'en')).toEqual({ main: '西式午餐', sub: '', mainEn: false });
    // 本来就没有汉字的照样显示（「BBQ」「XO」「500g」）
    expect(namePair('BBQ', '', 'en')).toEqual({ main: 'BBQ', sub: '', mainEn: true });
    expect(dishTagline({ tagline: 'XO', taglineEn: '' }, 'en')).toEqual({ text: 'XO', en: true });
    expect(dishAttrs({ attrs: ['500g', '产地：法国'], attrsEn: [] }, 'en')).toEqual({ list: ['500g'], en: true });
    // 切回中文与原来一样
    expect(dishTagline(bare, 'zh')).toEqual({ text: '例份', en: false });
    expect(namePair('西式午餐', 'Western Lunch', 'zh')).toEqual({ main: '西式午餐', sub: 'Western Lunch', mainEn: false });
  });
  await step('单位、规格、忌口：后台填的 → 内置的 → 中文', () => {
    expect(emenuUnitEn('瓶', '')).toBe('bottle');
    expect(emenuUnitEn('瓶', ' btl ')).toBe('btl');
    expect(emenuUnitEn('桌', '')).toBe('桌');
    expect(emenuSpecLabelEn('大份', '')).toBe('Large');
    expect(emenuSpecLabelEn('大份', 'For sharing')).toBe('For sharing');
    expect(emenuSpecLabelEn('鸳鸯', '')).toBe('鸳鸯');
    expect(specLabel({ label: '小份', labelEn: '' }, 'en')).toBe('Small');
    expect(emenuOptionEn('不加香菜', {})).toBe('No cilantro');
    expect(emenuOptionEn('不加香菜', { 不加香菜: 'No coriander' })).toBe('No coriander');
    expect(emenuOptionEn('不加折耳根', {})).toBe('不加折耳根');
    expect(optionLabel('慢起', 'en', {})).toBe('Serve later');
  });
  await step('售罄、下架、时段不可售按语言排主次；缺英文的判断', () => {
    expect(blockLabel('sold_out', 'zh')).toEqual({ main: '已售罄', sub: 'Sold Out', mainEn: false });
    expect(blockLabel('sold_out', 'en')).toEqual({ main: 'Sold Out', sub: '', mainEn: true });
    expect(blockLabel('closed', 'en').main).toBe('Not Available Now');
    // 不在 SKU 表出餐时间的（电子菜单第 E4 批，MU30）：写几点开卖；几个规格的取最早的
    const later = {
      specs: [
        { state: 'closed' as const, opensAt: 17 * 60 },
        { state: 'closed' as const, opensAt: 11 * 60 },
      ],
    };
    expect(blockLabel('closed', 'zh', later)).toEqual({ main: '11:00 开卖', sub: 'Available from 11:00', mainEn: false });
    expect(blockLabel('closed', 'en', later).main).toBe('Available from 11:00');
    expect(dishMissingEnglish(dish)).toBe(false);
    expect(dishMissingEnglish(bare)).toBe(true);
    // 有英文名、有中文介绍、没有英文介绍：也算缺
    expect(dishMissingEnglish({ nameEn: 'Pork', description: '现炒。', descriptionEn: '' })).toBe(true);
    // 本来就没有介绍的不算
    expect(dishMissingEnglish({ nameEn: 'Pork', description: '', descriptionEn: '' })).toBe(false);
  });
  await step('两种语言的词表一样全；门店系统的拒绝码有英文（8.1.6 起服务员那一步也有），没有对应英文的照门店系统给的', () => {
    const zh = messages('zh');
    const en = messages('en');
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort());
    for (const k of Object.keys(zh) as (keyof typeof zh)[]) {
      expect(typeof en[k], k).toBe(typeof zh[k]);
      if (typeof en[k] === 'string') expect(en[k] as string, k).not.toMatch(/[一-鿿]/);
    }
    expect(zh.cartEmpty).toBe('还没有点菜');
    expect(en.added('Eel', 'Large')).toBe('Eel (Large) added');
    expect(zh.added('溪鳗', '大份')).toBe('溪鳗（大份） 加进未下单了');
    expect(en.endCart(1)).toContain('1 item in your cart');
    expect(en.endCart(3)).toContain('3 items');
    expect(guestErrorEn('TAG_NOT_IN_STORE')).toMatch(/tag/i);
    expect(guestErrorEn('TABLE_NOT_FOUND')).toMatch(/table/i);
    // 8.1.6（QZ6）：服务员那一步的原因（密码不对、沽清、价格变了）也有英文；新加的拒绝码没有英文时返回 null
    expect(errorEn('PIN_INVALID')).toMatch(/PIN/);
    expect(errorEn('DISH_SOLD_OUT')).toMatch(/sold out/);
    expect(errorEn('PRICE_CHANGED')).toMatch(/price/i);
    expect(errorEn('SOMETHING_NEW')).toBeNull();
    for (const code of ['PIN_INVALID', 'DISH_SOLD_OUT', 'TAG_CHANGED', 'OFFLINE']) expect(errorEn(code), code).not.toMatch(/[一-鿿]/);
    // 服务员那一步的字两种语言各一份：中文时只有中文；英文时只有英文（8.4.x EE4，原来英文下面还有一行中文）
    const note = both((t, l) => t.stillPending(l === 'en' ? 'Wrong order PIN' : '点单密码不对'));
    expect(bothText(note, 'zh')).toBe('点单密码不对（原来那一单仍待确认）');
    expect(bothText(note, 'en')).toBe('Wrong order PIN (the earlier order is still unconfirmed)');
    expect(zh.pendingAmount(2, '88.00')).toBe('2 份 ¥88.00');
    expect(en.pendingAmount(1, '28.00')).toBe('1 item · ¥28.00');
    // 返回 / 退出（8.1.15）：英文那一份里没有中文；份数的单复数
    for (const text of [en.leaveKeyExit, en.leaveKeyBack, en.leaveHome, en.signOutFull, en.leaveStaffNote, en.leaveStaffNoteDevice, en.leaveHoldHint, en.leavePinHint, en.leaveWho('Lin')])
      expect(text).not.toMatch(/[一-鿿]/);
    expect(en.leaveWarnCart(1)).toBe('1 item not ordered yet — cleared when you leave');
    expect(en.leaveEndNote('A8060', 2)).toContain('2 items');
    expect(zh.leaveEndNote('A8060', 0)).toBe('手牌 A8060：已经下单的不受影响');
  });
});

test('离开电子菜单以后去哪（8.1.15，TC3）', async ({ step }) => {
  const canOf = (role: Parameters<typeof permissionsOf>[0]['role']) => {
    const set = new Set(permissionsOf({ position: null, role, duties: [] }));
    return (p: Permission) => set.has(p);
  };
  await step('「点餐平板」设备账号登录后只能进菜单：没有主系统可回，只有退出登录', () => expect(homeIsEmenu(canOf('tablet'))).toBe(true));
  await step('店主、店长、值班经理、店员、设计师有自己的首页：有「返回工作台」', () => {
    for (const role of ['owner', 'store_manager', 'duty_manager', 'clerk', 'designer'] as const) expect(homeIsEmenu(canOf(role)), role).toBe(false);
  });
});

describe('英文还缺哪些（8.1.6，docs/EMENU.md 第 15.6 节，QZ6）', () => {
  const page = (dishIds: (number | null)[], title = '', titleEn = '', layout: EmenuCategoryAdmin['pages'][number]['layout'] = 'list_image') => ({ layout, title, titleEn, dishIds });
  const dish = (id: number, name: string, nameEn: string, description = '', descriptionEn = '', active = true) => ({ id, name, nameEn, description, descriptionEn, active }) as EmenuDishAdmin;
  const cat = (id: number, name: string, nameEn: string, pages: EmenuCategoryAdmin['pages'], active = true) => ({ id, name, nameEn, sortOrder: id, active, version: 1, pages }) as EmenuCategoryAdmin;
  it('只算客人看得到的：启用的分类、排进了启用分类的启用的菜、有小标题的版式；原文没有汉字的不算缺', () => {
    const gaps = emenuEnglishGaps({
      categories: [
        cat(1, '中式午餐', '', [page([1, 2, null], '精品推荐', ''), page([3], '', '', 'cover')]),
        cat(2, 'BBQ', '', [page([4], '招牌', '')]),
        cat(3, '停用的分类', '', [page([5], '小标题', '')], false),
      ],
      dishes: [
        dish(1, '砂锅鱼', '', '慢火', ''),
        dish(2, '小炒肉', 'Stir-fried Pork', '香辣', 'Spicy'),
        dish(3, '广式猪脚姜', 'Pork Trotter', '猪脚姜。', ''),
        dish(4, 'Steak', ''),
        dish(5, '只在停用分类里的菜', ''),
        dish(6, '没排进菜单的菜', ''),
        dish(7, '停用的菜', '', '', '', false),
      ],
      rules: {
        avoidOptions: ['不加香菜', '少辣', '自定义忌口'],
        serveOptions: ['即起', 'Rare'],
        optionsEn: { 少辣: 'Mild' },
      },
    });
    expect(gaps.map((g) => `${g.kind}:${g.label}`)).toEqual([
      'category:中式午餐',
      'pageTitle:中式午餐 · 第 1 页「精品推荐」',
      'pageTitle:BBQ · 第 1 页「招牌」',
      'dishName:砂锅鱼',
      'dishIntro:砂锅鱼',
      'dishIntro:广式猪脚姜',
      // 「不加香菜」「即起」系统自带英文；「少辣」后台填了；Rare 本来就是英文
      'option:自定义忌口',
    ]);
    expect(gaps.find((g) => g.kind === 'pageTitle')).toMatchObject({ categoryId: 1, page: 0 });
    expect(gaps.find((g) => g.kind === 'option')).toMatchObject({ group: 'avoid' });
  });
});

describe('顶栏的位置与间距（8.1.6，QZ8、QZ9）', () => {
  const spot = (key: string, mode: 'design' | 'big') => slotDefault(EMENU_HEADER_TEMPLATE.slots.find((s) => s.key === key)!, mode);
  it('登记的默认位置就是原来顶栏写死的数（没改过顶栏的版面与以前一样）；放大的倍数与平板的一样', () => {
    expect(EMENU_HEADER_BIG).toBe(BIG.ui);
    expect(EMENU_LANG_ICON).toBe(LANG_ICON);
    expect(EMENU_LOGO_TO_ICON).toBe(LOGO_TO_ICON);
    expect(spot('lang', 'design')).toMatchObject({ x: 774 - 22.3, y: 55.45 - 11.15, w: 22.3, h: 22.3 });
    expect(spot('search', 'design')).toMatchObject({ x: 795.4, y: 45.4, w: 20.5 });
    expect(spot('order', 'design')).toMatchObject({ x: 837.5, y: 45.2, w: 17.9, h: 20.4 });
    expect(spot('tag', 'design')).toMatchObject({ x: 898.2, y: 44.3, h: 22.3 });
    // 放大一档：中英切换绕 (764.2 − 14.495, 中线) 放大 1.3 倍；手牌右边贴在 984；分类以 441 为中线、宽 498
    const lang = spot('lang', 'big');
    expect(lang.x + lang.w / 2).toBeCloseTo(764.2 - 11.15 * 1.3, 6);
    expect(lang.w).toBeCloseTo(22.3 * 1.3, 6);
    const tag = spot('tag', 'big');
    expect(tag.x + tag.w).toBeCloseTo(984, 6);
    const cats = spot('cats', 'big');
    expect(cats.x + cats.w / 2).toBe(441);
    expect(cats.w).toBe(498);
    // 2026-12-12 起字标是品牌部给的原图 827 × 155（docs/EMENU_STUDIO_1212.md 第 2 节；原来的矢量 79.809 × 15.441）
    expect(spot('logo', 'design').w).toBeCloseTo(22.3 * 0.7 * (827 / 155), 6);
    expect(spot('logo', 'design').h).toBeCloseTo(22.3 * 0.7, 6);
  });

  // 原样一档默认的六块（手牌里的字比最小宽多出一点：量到 89.4）
  const boxes = new Map([
    ['logo', { x: 40, y: 47.6, w: 80.7, h: 15.6 }],
    ['cats', { x: 177, y: 34, w: 528, h: 46 }],
    ['lang', { x: 751.7, y: 44.3, w: 22.3, h: 22.3 }],
    ['search', { x: 795.4, y: 45.4, w: 20.5, h: 20.5 }],
    ['order', { x: 837.5, y: 45.2, w: 17.9, h: 20.4 }],
    ['tag', { x: 898.2, y: 44.3, w: 89.4, h: 22.3 }],
  ]);
  const values = (b: typeof boxes) => headerGaps(b).map((g) => Math.round(g.value * 10) / 10);
  const apply = (b: typeof boxes, edit: NonNullable<ReturnType<typeof editHeaderGap>>) => {
    const next = new Map([...b].map(([k, v]) => [k, { ...v }]));
    for (const m of edit.moves) next.get(m.key)!.x += m.dx;
    if (edit.cats) {
      next.get('cats')!.x += edit.cats.dx;
      next.get('cats')!.w += edit.cats.dw;
    }
    return next;
  };
  test('块间距、溢出与拖动', async ({ step }) => {
    await step('间距：左页边、每两块之间、右页边；按框从左到右排', () => {
      expect(headerGaps(boxes).map((g) => [g.left, g.right])).toEqual([
        [null, 'logo'],
        ['logo', 'cats'],
        ['cats', 'lang'],
        ['lang', 'search'],
        ['search', 'order'],
        ['order', 'tag'],
        ['tag', null],
      ]);
      expect(values(boxes)).toEqual([40, 56.3, 46.7, 21.4, 21.6, 42.8, 36.4]);
    });
    await step('改一条间距只动那一条：右边一组靠右贴住、它左边的几块一起挪，分类那一块收放；左边改了分类的左边收放', () => {
      const right = editHeaderGap(boxes, 4, 30)!;
      expect(right.moves).toEqual([
        { key: 'lang', dx: expect.closeTo(-8.4, 6) },
        { key: 'search', dx: expect.closeTo(-8.4, 6) },
      ]);
      expect(values(apply(boxes, right))).toEqual([40, 56.3, 46.7, 21.4, 30, 42.8, 36.4]);
      const margin = editHeaderGap(boxes, 6, 40)!;
      expect(values(apply(boxes, margin))).toEqual([40, 56.3, 46.7, 21.4, 21.6, 42.8, 40]);
      const left = editHeaderGap(boxes, 0, 60)!;
      expect(left.moves).toEqual([{ key: 'logo', dx: 20 }]);
      expect(values(apply(boxes, left))).toEqual([60, 56.3, 46.7, 21.4, 21.6, 42.8, 36.4]);
      expect(editHeaderGap(boxes, 1, 20)!.moves).toEqual([]);
      expect(values(apply(boxes, editHeaderGap(boxes, 1, 20)!))).toEqual([40, 20, 46.7, 21.4, 21.6, 42.8, 36.4]);
      // 分类那一块会窄过 120：改不了
      expect(editHeaderGap(boxes, 2, 500)).toBeNull();
      expect(editHeaderGap(boxes, 3, 21.4)).toEqual({ moves: [], cats: null });
    });
    await step('填的间距原样显示：放大一档的默认位置不在 0.1 上、手牌左边跟着字宽走（填 30 不会变 29.9，2026-12-14 CI 上碰到）', () => {
      // 放大一档：订单绕 842 放大 1.3 倍（830.365），手牌右边贴住 984、往左长到字宽（字体决定，量到的是 1/64 像素的整数倍：每一种都试）
      const big = (tagW: number) =>
        new Map([
          ['logo', { x: 40, y: 40, w: 147.23, h: 37.18 }],
          ['cats', { x: 192, y: 27.1, w: 498, h: 59.8 }],
          ['lang', { x: 749.705, y: 42.6, w: 28.99, h: 28.99 }],
          ['search', { x: 782.675, y: 42.6, w: 26.65, h: 26.65 }],
          ['order', { x: 830.365, y: 43.5, w: 23.27, h: 26.52 }],
          ['tag', { x: 984 - tagW, y: 42.6, w: tagW, h: 28.99 }],
        ]);
      // 照工作台存位置：挪的几块存 round(原位置 + 挪的量)，分类存 round(左边)、round(宽)
      type Boxes = ReturnType<typeof big>;
      const store = (round: (v: number) => number, b: Boxes, edit: NonNullable<ReturnType<typeof editHeaderGap>>) => {
        const next = new Map([...b].map(([k, v]) => [k, { ...v }]));
        for (const m of edit.moves) next.get(m.key)!.x = round(next.get(m.key)!.x + m.dx);
        if (edit.cats) {
          const c = next.get('cats')!;
          next.set('cats', { ...c, x: round(c.x + edit.cats.dx), w: round(c.w + edit.cats.dw) });
        }
        return next;
      };
      const r1 = (v: number) => Math.round(v * 10) / 10;
      let oldWrong = 0;
      for (let k = 0; k < 64; k++) {
        const boxes = big(90 + k / 64);
        const before = headerGaps(boxes).map((g) => g.value);
        for (const index of [2, 3, 4, 5, 6]) {
          for (const value of [20, 25.5, 30, 33.3, 40]) {
            const edit = editHeaderGap(boxes, index, value);
            if (!edit) continue;
            const after = headerGaps(store(roundSpot, boxes, edit)).map((g) => g.value);
            expect(r1(after[index]!), `手牌宽 90+${k}/64，第 ${index} 条填 ${value}`).toBe(value);
            for (let i = 0; i < after.length; i++) if (i !== index) expect(Math.abs(after[i]! - before[i]!), `第 ${index} 条填 ${value} 时第 ${i} 条`).toBeLessThan(0.011);
            // 以前（挪的量与位置都取到 0.1）：有的组合显示出来差 0.1——这条用例拦得住
            const oldDelta = r1(value - before[index]!);
            const oldEdit = { moves: edit.moves.map((m) => ({ ...m, dx: -oldDelta })), cats: edit.cats && { dx: 0, dw: -oldDelta } };
            if (r1(headerGaps(store(r1, boxes, oldEdit)).map((g) => g.value)[index]!) !== value) oldWrong++;
          }
        }
      }
      expect(oldWrong).toBeGreaterThan(0);
    });
    await step('拖着一块时它左右两边的间距：最近的那一块（没有就是屏幕边）', () => {
      expect(neighborGaps(boxes, 'search')).toEqual({ left: { from: 774, to: 795.4, with: 'lang' }, right: { from: 815.9, to: 837.5, with: 'order' } });
      expect(neighborGaps(boxes, 'logo')!.left).toEqual({ from: 0, to: 40, with: null });
      expect(neighborGaps(boxes, 'tag')!.right.with).toBeNull();
    });
  });
});

// 8.1.14（品牌部《工作台需求汇总 1.2》第 3 条，PC3）：封面标题右下角的手绘圆环是一份矢量路径（coverRing.ts）
describe('封面标题右下角的手绘圆环', async () => {
  const { COVER_RING_PATH, COVER_RING_VIEWBOX } = await import('../src/client/features/emenu/coverRing');
  const subpaths = COVER_RING_PATH.split('M').filter(Boolean);
  const points = (d: string) => {
    const n = (d.match(/-?\d*\.?\d+/g) ?? []).map(Number);
    return n.flatMap((x, i) => (i % 2 === 0 ? [[x, n[i + 1]!] as const] : []));
  };

  test('笔画、边界与线宽', async ({ step }) => {
    await step('两笔：一个留着缺口的环（不闭合成同心的两圈）加缺口处的一个墨点；每一笔都收口', () => {
      expect(subpaths).toHaveLength(2);
      for (const sub of subpaths) expect(sub.endsWith('Z')).toBe(true);
      // 环是几百段曲线，墨点只有几段
      const curves = subpaths.map((sub) => (sub.match(/C/g) ?? []).length);
      expect(curves[0]).toBeGreaterThan(100);
      expect(curves[1]).toBeLessThan(10);
      // 只有 M、C、L、Z 四种命令（脚本生成的，没有相对坐标、弧线）
      expect(COVER_RING_PATH.replace(/[-\d. ]/g, '').replace(/[MCLZ]/g, '')).toBe('');
    });
    await step('画满那一格、不出格：路径上的点都在外框里，上下左右都贴到边（差不到 1%）', () => {
      const [x, y, w, h] = COVER_RING_VIEWBOX.split(' ').map(Number) as [number, number, number, number];
      expect(w).toBeCloseTo(h, 5);
      const pts = points(COVER_RING_PATH);
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      // 控制点可以比曲线本身略出去一点（最多 0.5%）
      for (const v of xs) expect(v >= x - w * 0.005 && v <= x + w * 1.005).toBe(true);
      for (const v of ys) expect(v >= y - h * 0.005 && v <= y + h * 1.005).toBe(true);
      expect(Math.min(...xs) - x).toBeLessThan(w * 0.01);
      expect(x + w - Math.max(...xs)).toBeLessThan(w * 0.01);
      expect(Math.min(...ys) - y).toBeLessThan(h * 0.01);
      expect(y + h - Math.max(...ys)).toBeLessThan(h * 0.01);
    });
    await step('不是正圆、有粗有细：环上的点离中心最近与最远差一成以上；墨点在右上角', () => {
      const [x, y, w, h] = COVER_RING_VIEWBOX.split(' ').map(Number) as [number, number, number, number];
      const cx = x + w / 2;
      const cy = y + h / 2;
      const r = points(subpaths[0]!).map((p) => Math.hypot(p[0] - cx, p[1] - cy));
      expect(Math.max(...r) / Math.min(...r)).toBeGreaterThan(1.1);
      const dot = points(subpaths[1]!);
      for (const p of dot) {
        expect(p[0]).toBeGreaterThan(cx);
        expect(p[1]).toBeLessThan(cy);
      }
    });
  });
});

// 2026-12-24 品牌部工作台与平板电子菜单优化（BQ1–BQ3）：
//   · BQ1：10 MB 内 JPG/PNG/WebP 原图直传（不降分辨率、不二次有损编码）；
//   · BQ2：取消点击菜品图片放大菜品详情（保留点菜名查看详情）；
//   · BQ3：按品牌部原图替换加号矢量（150×150 安全边距 + 单一闭合实心路径），并避免固定高文字块裁切加号顶部。
describe('品牌部工作台与平板电子菜单优化（BQ1–BQ3）', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { EMENU_IMAGE_MAX_PIXELS, EMENU_IMAGE_MAX_SIDE, EMENU_MAX_IMAGE_BYTES } = await import('../src/shared/emenu');
  const { dishImagePayload, fitDishImageDims, shouldPassThroughDishImage, sniffImageBytes } = await import('../src/client/features/emenu/dishImagePrep');
  const { PLUS_DOT_PATH, PLUS_DOT_VIEWBOX, PlusDot } = await import('../src/client/features/emenu/icons');
  const { DishText, Photo } = await import('../src/client/features/emenu/pages');

  test('BQ1：菜品图片魔数识别、10 MB 内原图逐字节直传与超大像素保护', async ({ step }) => {
    await step('按文件头识别 JPEG / PNG / WebP，拒绝未知格式', () => {
      expect(sniffImageBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
      expect(sniffImageBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png');
      expect(sniffImageBytes(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe('image/webp');
      expect(sniffImageBytes(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBeNull();
    });
    await step('10 MB 边界判断准确', () => {
      expect(EMENU_MAX_IMAGE_BYTES).toBe(10 * 1024 * 1024);
      expect(shouldPassThroughDishImage('image/jpeg', 1)).toBe(true);
      expect(shouldPassThroughDishImage('image/png', EMENU_MAX_IMAGE_BYTES)).toBe(true);
      expect(shouldPassThroughDishImage('image/webp', EMENU_MAX_IMAGE_BYTES + 1)).toBe(false);
      expect(shouldPassThroughDishImage('image/jpeg', 0)).toBe(false);
      expect(shouldPassThroughDishImage(null, 1024)).toBe(false);
    });
    await step('大于 1 MB 且不超过 10 MB 的高清 PNG 原图逐字节直传，不被二次压缩', async () => {
      // 构造 2.4 MB 合法 PNG 头部数据（高于旧 1 MB 限制，低于新 10 MB 上限）
      const raw = new Uint8Array(2_400_000);
      raw.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x0f, 0x00, 0x00, 0x00, 0x0a, 0x00], 0);
      raw.fill(0x5a, 24);
      const file = new File([raw], 'hero-4k.png', { type: 'image/png' });
      const payload = await dishImagePayload(file);
      expect(payload.mime).toBe('image/png');
      const decoded = Buffer.from(payload.data, 'base64');
      expect(decoded.length).toBe(raw.length);
      expect(decoded.equals(Buffer.from(raw))).toBe(true);
    });
    await step('正常 4K / 8K 相机原图不缩分辨率，仅超大解压炸弹才收敛', () => {
      expect(fitDishImageDims(4000, 3000)).toEqual({ w: 4000, h: 3000 });
      expect(fitDishImageDims(7680, 4320)).toEqual({ w: 7680, h: 4320 });
      const capped = fitDishImageDims(30_000, 30_000);
      expect(capped.w).toBeLessThanOrEqual(EMENU_IMAGE_MAX_SIDE);
      expect(capped.h).toBeLessThanOrEqual(EMENU_IMAGE_MAX_SIDE);
      expect(capped.w * capped.h).toBeLessThanOrEqual(EMENU_IMAGE_MAX_PIXELS);
    });
  });

  test('BQ2：菜品图片不带点击详情交互与浮起类，菜名保留点击查看详情', async ({ step }) => {
    const sampleDish = {
      id: 11,
      name: '香煎鹅肝',
      nameEn: 'Pan-Seared Foie Gras',
      tagline: '',
      taglineEn: '',
      description: '外酥里嫩',
      descriptionEn: '',
      attrs: [],
      attrsEn: [],
      unit: '份',
      unitEn: 'portion',
      imageUrl: '/api/emenu/images/1',
      detailUrl: '/api/emenu/images/2',
      specs: [{ itemId: 101, label: '', labelEn: '', price: 9800, state: 'ok' as const, remaining: null }],
    };
    const ctx = { categoryName: '西式', open: true, onOpen: () => {}, onAdd: () => {} };
    await step('Photo 组件不再输出 role="button"、em-lift 与 pointer 手型', () => {
      const html = renderToStaticMarkup(createElement(Photo, { url: sampleDish.imageUrl, x: 40, y: 133.8, w: 428.5, h: 594.2, dish: sampleDish, ctx, label: '餐品展示' }));
      expect(html).toContain('data-testid="emenu-photo-11"');
      expect(html).not.toContain('role="button"');
      expect(html).not.toContain('em-lift');
      expect(html).not.toContain('cursor:pointer');
    });
    await step('DishText 菜名仍保留点击打开详情，且 fixedH 用 em-fixed-h 类而非内联 overflow:hidden', () => {
      const cfg = {
        def: { key: 'd0', label: '第 1 道', kind: 'text' as const, dish: 0, x: 636.9, y: 257.7, w: 170, h: 56, desc: 'none' as const, plus: 'text' as const },
        x: 636.9,
        y: 257.7,
        w: 170,
        h: 56,
        hidden: false,
        locked: false,
        fixedH: true,
      };
      const html = renderToStaticMarkup(createElement(DishText, { dish: sampleDish, x: 636.9, y: 257.7, w: 170, ctx, cfg }));
      expect(html).toContain('data-testid="emenu-name-11"');
      expect(html).toContain('role="button"');
      expect(html).toContain('class="em-fixed-h"');
      expect(html).not.toContain('overflow:hidden');
    });
  });

  test('BQ3：加号矢量按品牌部原图绘制（150×150 安全边距 + 单一实心闭合十字，无细描边）', async ({ step }) => {
    await step('viewBox 与几何留白确保分数倍缩放不裁切圆边，十字实心闭合不割裂', () => {
      expect(PLUS_DOT_VIEWBOX).toBe('0 0 150 150');
      expect(PLUS_DOT_PATH.endsWith('Z')).toBe(true);
      const html = renderToStaticMarkup(createElement(PlusDot, { size: 12.6 }));
      expect(html).toContain('viewBox="0 0 150 150"');
      expect(html).toContain('preserveAspectRatio="xMidYMid meet"');
      expect(html).toContain('shape-rendering="geometricPrecision"');
      expect(html).toContain('overflow:visible');
      expect(html).toContain('<circle cx="75" cy="75" r="69" fill="var(--em-tan)"></circle>');
      expect(html).toContain(`<path d="${PLUS_DOT_PATH}" fill="var(--em-light)"></path>`);
      expect(html).not.toContain('stroke-width');
    });
  });

  test('平板单品备注（店主 2026-12-31）：只挂在对应菜下，不同备注独立一行、清空相同自动合并', async ({ step }) => {
    const m = messages('zh');
    const hitOf = (itemId: number) => ({
      dish: { name: itemId === 10 ? '碳烤肥肠' : '宫保虾球', nameEn: itemId === 10 ? 'Pork Intestine' : 'Kung Pao Shrimp', tagline: '', taglineEn: '' },
      spec: { label: '', labelEn: '', price: 6800, state: 'ok' as const, remaining: null, options: undefined, opensAt: undefined },
      open: true,
    });
    await step('给其中一道菜加备注不影响另一道，并改写行键以便再加同菜不串行', () => {
      const start: CartLine[] = [
        { itemId: 10, dishId: 1, quantity: 3 },
        { itemId: 20, dishId: 2, quantity: 1 },
      ];
      const noted = withLineNote(start, '10', '不要辣');
      expect(noted[0]).toMatchObject({ itemId: 10, quantity: 3, key: lineKeyOf(10, { note: '不要辣' }), note: '不要辣' });
      expect(noted[1]).toEqual({ itemId: 20, dishId: 2, quantity: 1 });
      const rows = cartRows(noted, hitOf, 'zh', m);
      expect(rows[0]!.detail).toBe('不要辣');
      expect(rows[1]!.detail).toBeUndefined();
    });
    await step('同菜已有无备注行时，把有备注行清空会自动合并份数并同步修正加料归属', () => {
      const notedKey = lineKeyOf(10, { note: '不要辣' });
      const start: CartLine[] = [
        { key: notedKey, itemId: 10, dishId: 1, quantity: 3, note: '不要辣' },
        { key: `99@${notedKey}`, itemId: 99, dishId: 1, quantity: 1, addonOf: notedKey },
        { itemId: 10, dishId: 1, quantity: 2 },
      ];
      const merged = withLineNote(start, notedKey, '');
      expect(merged).toEqual([
        { itemId: 10, dishId: 1, quantity: 5 },
        { key: '99@10', itemId: 99, dishId: 1, quantity: 1, addonOf: '10' },
      ]);
    });
  });
});
