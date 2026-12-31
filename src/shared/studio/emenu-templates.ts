// 平板电子菜单 11 种版式的「卡片模板」（8.1.2，GZ13，docs/WORKBENCH_V811.md 第 7、13 节）：每一种版式里有哪几块（照片、
// 特写图、一道菜的文字、竖排小标题、封面标题、介绍、文字陈列的一行），各在哪、多大——数字照设计稿一处处量的
// （原来写在 features/emenu/pages.tsx 里，8.1.2 抽到这里，平板与编辑器都读这一份），放大一档另有一套。
//
// 设计师在工作台里挪、拉某一块，版面里只存改过的那几项（templates[版式][块][原样 / 放大]）；没改的照这里的数，
// 所以没改过的版面与以前逐屏一致。文字块的高跟着内容走，这里的 h 只是编辑器里画框用。

import { parseGridLayout, parseVariantLayout, type EmenuGridSpec, type EmenuLayout, type EmenuStdLayout } from '../emenu';
import type { StudioDishState, StudioDishStateStyle, StudioDoc, StudioPartOverride, StudioSlotOverride } from './format';

export type EmenuSlotKind = 'photo' | 'text' | 'title' | 'coverTitle' | 'intro' | 'row' | 'logo' | 'cats' | 'icon' | 'tag';

/**
 * 放大一档的位置：没写的沿用原样的；文字块写了 bottom 是「下沿贴在这条线上、往上长」。
 * 宽、高都是放大以后在平板上看到的大小（文字里面按放大的倍数缩回去排）。
 */
export interface EmenuBigSpot {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  bottom?: number;
  /** 介绍最多几行（默认 4） */
  lines?: number;
}

/**
 * 加号与菜名的间距（8.1.5，PP5）：按加号自己的大小算几倍。加号紧跟在菜名后面；地方不够时间距往下收（最少 1 倍），菜名不被挤断。
 * 8.1.14（品牌部《工作台需求汇总 1.2》第 2 条，PENDING_DECISIONS.md PC2）：「大图 + 文字」右边的六格与「文字陈列」的十行（text）
 * 2 倍，其余版式（photo：封面、单菜、两菜、三菜）3.5 倍——3.5 就是设计稿原来的间距（44.2 ÷ 12.6）。8.1.5 到 8.1.13 是 4.5 / 2.5
 */
export const EMENU_PLUS_GAP = { photo: 3.5, text: 2 } as const;
/** 加号改为「跟价格」时与价格右沿的默认间距（设计稿像素，对照品牌部现网原版 28px 视觉间距，放大一档随整块等比放大） */
export const EMENU_PLUS_PRICE_GAP = 28;
export type EmenuPlusKind = keyof typeof EMENU_PLUS_GAP;

export interface EmenuSlotDef {
  key: string;
  label: string;
  kind: EmenuSlotKind;
  /** 原样一档：位置与大小（文字块的 h 只用来在编辑器里画框） */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 放大一档另给的（没写的沿用原样的） */
  big?: EmenuBigSpot;
  /** 一道菜的文字：介绍怎么排（normal 正常、tight 紧、none 不要介绍）；加号与菜名的间距按哪一种算（默认带图片的） */
  desc?: 'normal' | 'tight' | 'none';
  plus?: EmenuPlusKind;
  /** 照片位：用菜品的哪张图（image 餐品图、detail 特写图）；tint 第二张浅一点的底色 */
  source?: 'image' | 'detail';
  /** 用特写图（详情大图）的照片位：菜品没有时用餐品图（自定义版式的第 2 张图，WP9）；不写时空着（灰底） */
  fallback?: boolean;
  tint?: boolean;
  /** 第几道菜（从 0 起） */
  dish?: number;
}

export interface EmenuTemplateDef {
  layout: EmenuLayout | typeof EMENU_HEADER_LAYOUT;
  slots: readonly EmenuSlotDef[];
}

const photo = (key: string, label: string, dish: number, x: number, y: number, w: number, h: number, more: Partial<EmenuSlotDef> = {}): EmenuSlotDef => ({
  key,
  label,
  kind: 'photo',
  dish,
  x,
  y,
  w,
  h,
  source: 'image',
  ...more,
});
const text = (key: string, label: string, dish: number, x: number, y: number, w: number, desc: EmenuSlotDef['desc'], big: EmenuBigSpot, more: Partial<EmenuSlotDef> = {}): EmenuSlotDef => ({
  key,
  label,
  kind: 'text',
  dish,
  x,
  y,
  w,
  h: desc === 'none' ? 56 : desc === 'tight' ? 104 : 120,
  desc,
  big,
  ...more,
});

/** 图文列表（list_image）六格的位置：两列三行 */
const LIST_IMAGE_COLS = [636.9, 823.8] as const;
const LIST_IMAGE_ROWS = [257.7, 350.9, 443] as const;
const LIST_IMAGE_BIG_COLS = [566, 778] as const;
const LIST_IMAGE_BIG_ROWS = [256, 392, 528] as const;
/** 文字陈列（list_text）十行：两列五行，行距不是整数（设计稿量的 89.6–90） */
export const TEXT_ROWS = [174.6, 264.2, 354.1, 444, 534] as const;
const TRIO_MIXED = [
  { x: 40, w: 386.2, h: 281.6, textY: 447.6 },
  { x: 469.1, w: 300.4, h: 406.4, textY: 572.7 },
  { x: 812.4, w: 171.6, h: 234.4, textY: 401.6 },
] as const;

export const EMENU_TEMPLATES: Record<EmenuStdLayout, EmenuTemplateDef> = {
  cover: {
    layout: 'cover',
    slots: [
      // 封面标题：中文 48 号在 (37.4, 218.5)；英文为主时大标题在 (38.6, 222.5)、小字在 (40, 274)——一起挪
      { key: 'title', label: '分类大标题', kind: 'coverTitle', x: 37.4, y: 218.5, w: 480, h: 72 },
      text('text', '菜名、介绍、价格', 0, 40, 344, 420, 'normal', { bottom: 485, w: 429 }),
      photo('detail', '特写图', 0, 40, 509.1, 429.1, 218.9, { source: 'detail' }),
      photo('photo', '餐品图', 0, 555.5, 133.8, 428.5, 594.2),
    ],
  },
  list_image: {
    layout: 'list_image',
    slots: [
      photo('photo', '餐品图', 0, 40, 133.8, 428.5, 594.2),
      { key: 'title', label: '竖排小标题', kind: 'title', x: 577.4, y: 254, w: 40, h: 110, big: { x: 524, y: 252 } },
      // 这六格没有自己的图：加号与菜名的间距按纯文字的算（8.1.5，PP5；原来加号按列对齐）
      ...Array.from({ length: 6 }, (_, i) =>
        text(
          `d${i}`,
          `第 ${i + 1} 道`,
          i,
          LIST_IMAGE_COLS[i % 2]!,
          LIST_IMAGE_ROWS[Math.floor(i / 2)]!,
          170,
          'none',
          { x: LIST_IMAGE_BIG_COLS[i % 2]!, y: LIST_IMAGE_BIG_ROWS[Math.floor(i / 2)]!, w: 206 },
          { plus: 'text' },
        ),
      ),
    ],
  },
  single_wide: {
    layout: 'single_wide',
    slots: [
      photo('photo', '餐品图', 0, 40, 133.8, 944, 359.6),
      text('text', '菜名、价格', 0, 39.7, 525.8, 420, 'none', { y: 522, w: 440 }),
      // 介绍：原样 9 号、最多 5 行；放大一档绕 (512, 520) 放大 1.4 倍、最多 6 行（w 是放大以后看到的宽：337 × 1.4）
      { key: 'intro', label: '介绍', kind: 'intro', x: 512, y: 523.4, w: 392, h: 66, big: { y: 520, w: 471.8, h: 114 } },
    ],
  },
  single_left: {
    layout: 'single_left',
    slots: [
      photo('photo', '餐品图', 0, 40, 133.8, 428.5, 594.2),
      photo('detail', '特写图', 0, 812.4, 133.8, 171.6, 203.1, { source: 'detail' }),
      text('text', '菜名、介绍、价格', 0, 554.9, 464.5, 420, 'normal', { y: 440, w: 429 }),
    ],
  },
  single_right: {
    layout: 'single_right',
    slots: [
      text('text', '菜名、介绍、价格', 0, 210.9, 275.2, 330, 'normal', { x: 130, y: 250, w: 400 }),
      photo('detail', '特写图', 0, 40, 524.9, 171.6, 203.1, { source: 'detail' }),
      photo('photo', '餐品图', 0, 555.5, 133.8, 428.5, 594.2),
    ],
  },
  duo_stagger: {
    layout: 'duo_stagger',
    slots: [
      photo('a.photo', '第 1 道的图', 0, 40, 133.8, 429.1, 296.7),
      text('a.text', '第 1 道的文字', 0, 40, 464.6, 420, 'normal', { y: 458, w: 429 }),
      text('b.text', '第 2 道的文字', 1, 640.7, 182.9, 343, 'normal', { bottom: 313, lines: 3 }),
      photo('b.photo', '第 2 道的图', 1, 640.8, 337, 343.2, 391),
    ],
  },
  duo_row: {
    layout: 'duo_row',
    slots: [
      photo('a.photo', '第 1 道的图', 0, 40, 165.1, 386.2, 359.6),
      photo('b.photo', '第 2 道的图', 1, 426.2, 165.1, 557.8, 359.6, { tint: true }),
      text('a.text', '第 1 道的文字', 0, 39.7, 557.1, 370, 'none', { y: 552 }),
      text('b.text', '第 2 道的文字', 1, 426.2, 557.1, 420, 'none', { y: 552, w: 540 }),
    ],
  },
  duo_mixed: {
    layout: 'duo_mixed',
    slots: [
      text('a.text', '第 1 道的文字', 0, 40, 256.1, 420, 'tight', { bottom: 344, w: 540 }),
      photo('a.photo', '第 1 道的图', 0, 40, 368.4, 557.8, 359.6),
      photo('b.photo', '第 2 道的图', 1, 769.5, 133.8, 214.5, 265.6),
      text('b.text', '第 2 道的文字', 1, 769.5, 431.6, 214.5, 'tight', { y: 426 }),
    ],
  },
  trio_row: {
    layout: 'trio_row',
    slots: [125.8, 426.2, 726.5].flatMap((x, i) => [
      photo(`${'abc'[i]}.photo`, `第 ${i + 1} 道的图`, i, x, 165.1, 257.6, 343.9),
      text(`${'abc'[i]}.text`, `第 ${i + 1} 道的文字`, i, x, 542.1, 257.6, 'none', { y: 536 }),
    ]),
  },
  trio_mixed: {
    layout: 'trio_mixed',
    slots: TRIO_MIXED.flatMap((s, i) => [
      photo(`${'abc'[i]}.photo`, `第 ${i + 1} 道的图`, i, s.x, 133.8, s.w, s.h),
      text(`${'abc'[i]}.text`, `第 ${i + 1} 道的文字`, i, s.x, s.textY, s.w, 'none', { y: s.textY - 6 }),
    ]),
  },
  list_text: {
    layout: 'list_text',
    slots: [
      { key: 'title', label: '竖排小标题', kind: 'title', x: 307.8, y: 169.9, w: 40, h: 110, big: { x: 236, y: 156 } },
      ...Array.from(
        { length: 10 },
        (_, i): EmenuSlotDef => ({
          key: `r${i}`,
          label: `第 ${i + 1} 行`,
          kind: 'row',
          dish: i,
          x: i % 2 === 0 ? 403.7 : 755.1,
          y: TEXT_ROWS[Math.floor(i / 2)]!,
          w: 232,
          h: 74,
          big: { x: i % 2 === 0 ? 296 : 660, y: 150 + Math.floor(i / 2) * 112 },
        }),
      ),
    ],
  },
};

// ───────────────────────── 顶栏（8.1.6，docs/EMENU.md 第 15.8 节，QZ8、QZ9） ─────────────────────────
// 平板每一屏最上面那一条：字标、分类、中英切换、搜索、订单、手牌各是一块，设计师在工作台里单独挪、改大小、调间距。
// 数字照 features/emenu/header.tsx 原来写死的（8.1.5 的位置）：没改过顶栏的版面与以前逐像素一致。
// 字标、图标、手牌只能等比缩放（存宽、高两个数）；分类那一块是分类页签排开的范围，只改宽（高跟着字）。

/** 顶栏在 templates 里的名字（与 11 种版式并列） */
export const EMENU_HEADER_LAYOUT = 'header';
/** 顶栏那一条有多高（设计稿） */
export const EMENU_HEADER_H = 102;
/** 顶栏右边几样（切换图标、搜索、订单、手牌）与字标的中线 */
export const EMENU_HEADER_MID = 55.45;
/** 放大一档顶栏右边几样放大多少（= 平板 stage.tsx 的 BIG.ui，用例核对两边一致） */
export const EMENU_HEADER_BIG = 1.3;
/** 中英切换图标的边长（与手牌色块一样高） */
export const EMENU_LANG_ICON = 22.3;
/**
 * 横排字标的宽高比、高是切换图标的几倍。2026-12-12 起字标换成品牌部给的原图 827 × 155（《品牌部工作台优化需求》第 1 条，
 * docs/EMENU_STUDIO_1212.md 第 2 节）；原来的矢量是 79.809 × 15.441（EMENU_LOGO_RATIO_V1：旧版面里拉过大小的字标读出来时照高重算宽，format.ts）
 */
export const EMENU_LOGO_RATIO = 827 / 155;
export const EMENU_LOGO_RATIO_V1 = 79.809 / 15.441;
export const EMENU_LOGO_TO_ICON = 0.7;
/** 手牌色块原来的最小宽（里面的字长了往外长） */
export const EMENU_TAG_W = 85.8;

const K = EMENU_HEADER_BIG;
const MID = EMENU_HEADER_MID;
const ICON = EMENU_LANG_ICON;
const logoH = ICON * EMENU_LOGO_TO_ICON;
/** 放大一档绕中心放大的一块：中心 (cx, cy)、原样的宽高 → 看到的左上角与大小 */
const zoomed = (cx: number, cy: number, w: number, h: number): EmenuBigSpot => ({ x: cx - (w * K) / 2, y: cy - (h * K) / 2, w: w * K, h: h * K });

export const EMENU_HEADER_TEMPLATE: EmenuTemplateDef = {
  layout: EMENU_HEADER_LAYOUT,
  slots: [
    {
      key: 'logo',
      label: '字标',
      kind: 'logo',
      x: 40,
      y: MID - logoH / 2,
      w: logoH * EMENU_LOGO_RATIO,
      h: logoH,
      big: { x: 40, y: MID - (logoH * K) / 2, w: logoH * K * EMENU_LOGO_RATIO, h: logoH * K },
    },
    // 分类页签排开的范围：原来以 441 为中线、有中英切换时宽 528（放大一档 498）；按钮从 57 − 23 × 字的倍数开始、高 46 × 倍数
    { key: 'cats', label: '分类', kind: 'cats', x: 441 - 264, y: 34, w: 528, h: 46, big: { x: 441 - 249, y: 57 - 23 * K, w: 498, h: 46 * K } },
    // 中英切换：右边贴在 774（放大一档图标中心在 764.2 − 11.15 × 1.3）
    { key: 'lang', label: '中英切换', kind: 'icon', x: 774 - ICON, y: MID - ICON / 2, w: ICON, h: ICON, big: zoomed(764.2 - (ICON / 2) * K, MID, ICON, ICON) },
    // 搜索、订单：原样照设计稿的左上角；放大一档绕 (796, 中线) 与 (842, 中线) 放大
    { key: 'search', label: '搜索', kind: 'icon', x: 795.4, y: 45.4, w: 20.5, h: 20.5, big: zoomed(796, 45.4 + 20.5 / 2, 20.5, 20.5) },
    { key: 'order', label: '订单', kind: 'icon', x: 837.5, y: 45.2, w: 17.9, h: 20.4, big: zoomed(842, 45.2 + 20.4 / 2, 17.9, 20.4) },
    // 手牌：原样左边贴在 898.2、往右长；放大一档右边贴在 984、往左长（色块原来最小宽 85.8，里面的字长了往外长）
    { key: 'tag', label: '手牌', kind: 'tag', x: 898.2, y: 44.3, w: EMENU_TAG_W, h: ICON, big: { x: 984 - EMENU_TAG_W * K, y: MID - (ICON * K) / 2, w: EMENU_TAG_W * K, h: ICON * K } },
  ],
};

/** 平板菜单设计稿的 11 种与顶栏（自定义版式不在这里：按编号算，见 emenuTemplate） */
export const EMENU_ALL_TEMPLATES: Readonly<Record<string, EmenuTemplateDef>> = { ...EMENU_TEMPLATES, [EMENU_HEADER_LAYOUT]: EMENU_HEADER_TEMPLATE };

// ───────────────────────── 自定义版式（2026-12-16，docs/EMENU_STUDIO_1216.md 第 6 节） ─────────────────────────
// 几道菜、每道几张图、怎么排写在编号里（emenu-grid.ts）；各块默认在哪照下面算，平板、工作台、服务端算出来一样。
// 内容区与设计稿的版式一样：左右 40–984，上 133.8（顶栏下面）到下 728。文字块下面留的高放得下放大一档、菜名两行的文字。

const AREA = { x: 40, y: 133.8, w: 944, h: 594.2 } as const;
/** 图下沿到文字（原样 33，放大一档 27，与「三菜 · 等宽」一样）；文字块连同上面的空一共留多高 */
const TEXT_GAP = 33;
const TEXT_ROOM = 123;
/** 并排的几格之间、两排之间、左图右字的两列之间 */
const COL_GAP = 24;
const ROW_GAP = 24;
const SIDE_COL_GAP = 32;
/** 一道菜两张图时两张之间；格子宽过这个数两张左右并排（大的 62%），窄了上下叠（上面的 60%） */
const PAIR_GAP = 12;
const PAIR_SIDE_W = 360;
const DISH_KEYS = 'abcdefgh';

const r1 = (v: number) => Math.round(v * 10) / 10;

/** 一道菜的图：一张占满；两张按格子宽左右并排或上下叠。第 2 张用详情大图（没有时用餐品图） */
function dishPhotos(i: number, photos: 1 | 2, x: number, y: number, w: number, h: number): EmenuSlotDef[] {
  const k = DISH_KEYS[i]!;
  const n = i + 1;
  if (photos === 1) return [photo(`${k}.photo`, `第 ${n} 道的图`, i, r1(x), r1(y), r1(w), r1(h))];
  const second = { source: 'detail' as const, fallback: true, tint: true };
  if (w >= PAIR_SIDE_W) {
    const w1 = (w - PAIR_GAP) * 0.62;
    return [
      photo(`${k}.photo`, `第 ${n} 道的图`, i, r1(x), r1(y), r1(w1), r1(h)),
      photo(`${k}.detail`, `第 ${n} 道的第 2 张图`, i, r1(x + w1 + PAIR_GAP), r1(y), r1(w - w1 - PAIR_GAP), r1(h), second),
    ];
  }
  const h1 = (h - PAIR_GAP) * 0.6;
  return [photo(`${k}.photo`, `第 ${n} 道的图`, i, r1(x), r1(y), r1(w), r1(h1)), photo(`${k}.detail`, `第 ${n} 道的第 2 张图`, i, r1(x), r1(y + h1 + PAIR_GAP), r1(w), r1(h - h1 - PAIR_GAP), second)];
}

/** 图在上、文字在下的一格：图的区域 (x, y, w, h)，文字跟在下面 */
function stackedCell(i: number, photos: 1 | 2, x: number, y: number, w: number, h: number): EmenuSlotDef[] {
  const ty = y + h + TEXT_GAP;
  return [...dishPhotos(i, photos, x, y, w, h), text(`${DISH_KEYS[i]}.text`, `第 ${i + 1} 道的文字`, i, r1(x), r1(ty), r1(w), 'none', { y: r1(ty - 6) })];
}

/** n 格等宽排在 width 里的格宽 */
const cellW = (n: number, width: number, gap: number) => (width - (n - 1) * gap) / n;

/** 一排：每格宽按道数分，图的高不超过宽的 4/3（两张上下叠时 2 倍）；整组在内容区里上下居中 */
function rowSlots(g: EmenuGridSpec): EmenuSlotDef[] {
  const w = cellW(g.dishes, AREA.w, COL_GAP);
  const tall = g.photos === 2 && w < PAIR_SIDE_W ? 2 : 4 / 3;
  const h = Math.min(AREA.h - TEXT_ROOM, w * tall);
  const y = AREA.y + (AREA.h - h - TEXT_ROOM) / 2;
  return Array.from({ length: g.dishes }, (_, i) => stackedCell(i, g.photos, AREA.x + i * (w + COL_GAP), y, w, h)).flat();
}

/** 两排：上排一半（单数多放一道），下排的格子与上排一样宽、左右居中 */
function rowsSlots(g: EmenuGridSpec): EmenuSlotDef[] {
  const top = Math.ceil(g.dishes / 2);
  const w = cellW(top, AREA.w, COL_GAP);
  const band = (AREA.h - ROW_GAP) / 2;
  const h = band - TEXT_ROOM;
  const out: EmenuSlotDef[] = [];
  for (let i = 0; i < g.dishes; i += 1) {
    const lower = i >= top;
    const col = lower ? i - top : i;
    const count = lower ? g.dishes - top : top;
    const left = AREA.x + (AREA.w - (count * w + (count - 1) * COL_GAP)) / 2;
    out.push(...stackedCell(i, g.photos, left + col * (w + COL_GAP), AREA.y + (lower ? band + ROW_GAP : 0), w, h));
  }
  return out;
}

/** 左图右字：三道以内一列，四道起两列；每张卡片图在左（不超过卡片宽的六成）、文字在右，卡片高够时带介绍 */
function sideSlots(g: EmenuGridSpec): EmenuSlotDef[] {
  const cols = g.dishes >= 4 ? 2 : 1;
  const rows = Math.ceil(g.dishes / cols);
  const cw = cellW(cols, AREA.w, SIDE_COL_GAP);
  const ch = cellW(rows, AREA.h, ROW_GAP);
  const pw = Math.min(ch * (g.photos === 2 ? 2.2 : 4 / 3), cw * 0.6);
  const desc: EmenuSlotDef['desc'] = ch >= 260 ? 'normal' : ch >= 160 ? 'tight' : 'none';
  const out: EmenuSlotDef[] = [];
  for (let i = 0; i < g.dishes; i += 1) {
    const x = AREA.x + (i % cols) * (cw + SIDE_COL_GAP);
    const y = AREA.y + Math.floor(i / cols) * (ch + ROW_GAP);
    out.push(...dishPhotos(i, g.photos, x, y, pw, ch));
    out.push(text(`${DISH_KEYS[i]}.text`, `第 ${i + 1} 道的文字`, i, r1(x + pw + COL_GAP), r1(y), r1(cw - pw - COL_GAP), desc, {}));
  }
  return out;
}

/** 按「几道、几张、怎么排」记算好的各块（最多 8 × 2 × 3 种；后缀不同的编号共用一份，块是同一组对象） */
const GRID_SLOTS = new Map<string, readonly EmenuSlotDef[]>();

/** 自定义版式各块默认在哪（照编号里的几道、几张、怎么排算）；不是自定义版式的编号给 undefined */
export function gridTemplate(layout: string): EmenuTemplateDef | undefined {
  const g = parseGridLayout(layout);
  if (!g) return undefined;
  const spec = `${g.dishes}.${g.photos}.${g.arrange}`;
  let slots = GRID_SLOTS.get(spec);
  if (!slots) {
    slots = g.arrange === 'row' ? rowSlots(g) : g.arrange === 'rows' ? rowsSlots(g) : sideSlots(g);
    GRID_SLOTS.set(spec, slots);
  }
  return { layout: layout as EmenuLayout, slots };
}

/** 一种版式（11 种、顶栏、自定义网格或基于 11 种的衍生版式）的卡片模板；认不出的给 undefined */
export const emenuTemplate = (layout: string): EmenuTemplateDef | undefined => {
  if (Object.hasOwn(EMENU_ALL_TEMPLATES, layout)) return EMENU_ALL_TEMPLATES[layout];
  const v = parseVariantLayout(layout);
  if (v) return { layout: layout as EmenuLayout, slots: EMENU_TEMPLATES[v.base].slots };
  return gridTemplate(layout);
};

/** 顶栏里只能等比缩放的块（字标、图标、手牌）：宽高比 */
export const headerSlotRatio = (def: EmenuSlotDef): number | null => (def.kind === 'logo' || def.kind === 'icon' || def.kind === 'tag' ? def.w / def.h : null);

/**
 * 整块等比缩放的文字块（8.4.x，品牌部《电子菜单工作台需求汇总》需求 3(6)「所有元素都能调整大小」）：文字陈列的一行、
 * 竖排小标题、封面大标题。里面的字是排好的一组，拉大小就是整块按比例放大缩小（像顶栏的字标），宽、高按登记的比例一起存；
 * 平板上按「现在的宽 ÷ 登记的宽」整块放大（slotScale）。最小一半、最大两倍半，与顶栏一样。
 */
export const slotScalable = (def: EmenuSlotDef): boolean => def.kind === 'row' || def.kind === 'title' || def.kind === 'coverTitle';

/** 只能等比缩放的块的宽高比（顶栏的字标、图标、手牌，菜单页的行、竖排小标题、封面大标题）；其余给 null */
export const slotRatio = (def: EmenuSlotDef): number | null => headerSlotRatio(def) ?? (slotScalable(def) ? def.w / def.h : null);

export type EmenuSlotMode = 'design' | 'big';

/** 一块在一档里的位置；bottom 是放大一档里「下沿贴线、往上长」的文字块（这时 y 不算数） */
export interface EmenuSlotSpot {
  x: number;
  y: number;
  w: number;
  h: number;
  bottom?: number;
}

/**
 * 一块叠上改动以后：原样一档的位置，放大一档另给的（没写的沿用原样的），藏没藏。
 * 8.4.x（元素自由编辑，docs/STUDIO_FREE_EDIT.md）：里面各元素的改动、层级、锁定、固定高、照片的裁切；分类页签的间距（gap，两档各自）
 */
export interface ResolvedSlot {
  def: EmenuSlotDef;
  x: number;
  y: number;
  w: number;
  h: number;
  big?: EmenuBigSpot;
  hidden: boolean;
  parts?: Record<string, StudioPartOverride>;
  z?: number;
  locked: boolean;
  fixedH: boolean;
  focus?: { x: number; y: number };
  zoom?: number;
  gap?: { design?: number; big?: number };
  /** 段间距多（少）多少（2026-12-19，块里面的像素，两档一起）；没改是没有这一项 */
  pgap?: number;
}

/** 段间距（2026-12-19）能改多少：最少收 40、最多放 200（块里面的像素） */
export const EMENU_PGAP = { min: -40, max: 200 } as const;
/** 有「段间距」的块：菜名价格（菜名、介绍、价格几段之间）、竖排小标题（中文、英文两列之间） */
export const slotHasPgap = (def: EmenuSlotDef): boolean => def.kind === 'text' || def.kind === 'title';

/** 一块叠上版面里的改动（templates[版式][块]）以后在哪：放大一档改了 y 的不再往上长，改了下沿的照旧往上长 */
export function resolveSlot(def: EmenuSlotDef, o: StudioSlotOverride | undefined): ResolvedSlot {
  const d = o?.design;
  let big = def.big;
  if (o?.big) {
    const b = o.big;
    big = { ...def.big };
    if (b.x !== undefined) big.x = b.x;
    if (b.y !== undefined) {
      big.y = b.y;
      delete big.bottom;
    }
    if (b.bottom !== undefined) {
      big.bottom = b.bottom;
      delete big.y;
    }
    if (b.w !== undefined) big.w = b.w;
    if (b.h !== undefined) big.h = b.h;
  }
  // 照片的圆角（8.1.2 加的 radius）从 8.1.8 起不生效：品牌部要求图片一律直角（PENDING_DECISIONS.md PB3），这里不再带出
  const out: ResolvedSlot = { def, x: d?.x ?? def.x, y: d?.y ?? def.y, w: d?.w ?? def.w, h: d?.h ?? def.h, big, hidden: !!o?.hidden, locked: !!o?.locked, fixedH: !!o?.fixedH };
  if (o?.parts && Object.keys(o.parts).length) out.parts = o.parts;
  if (o?.z !== undefined) out.z = o.z;
  if (o?.focus) out.focus = o.focus;
  if (o?.zoom !== undefined && o.zoom !== 1) out.zoom = o.zoom;
  if (o?.design?.gap !== undefined || o?.big?.gap !== undefined) out.gap = { design: o.design?.gap, big: o.big?.gap };
  if (o?.pgap) out.pgap = o.pgap;
  return out;
}

/** 一块在一档里的位置（放大一档没写的沿用原样一档的，原样一档改了也跟着） */
export function slotSpot(s: ResolvedSlot, mode: EmenuSlotMode): EmenuSlotSpot {
  if (mode === 'design' || !s.big) return { x: s.x, y: s.y, w: s.w, h: s.h };
  const b = s.big;
  return { x: b.x ?? s.x, y: b.y ?? s.y, w: b.w ?? s.w, h: b.h ?? s.h, ...(b.bottom !== undefined ? { bottom: b.bottom } : {}) };
}

/** 这一块在设计稿原样 / 放大一档里的位置（照登记的，没加改动） */
export function slotDefault(def: EmenuSlotDef, mode: EmenuSlotMode): EmenuSlotSpot {
  return slotSpot(resolveSlot(def, undefined), mode);
}

/**
 * 整块等比缩放的块按高定大小：高夹在登记的一半到两倍半，宽按登记的比例从高算（不从上一次存的宽乘，
 * 宽高各舍到 0.1 也不会一次次累积出比例误差、越过一半 / 两倍半的线；Antigravity #351 第 2 轮）
 */
export function scalableSize(def: EmenuSlotDef, mode: EmenuSlotMode, h: number): { w: number; h: number } {
  const base = slotDefault(def, mode);
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const hh = r1(Math.min(base.h * 2.5, Math.max(base.h * 0.5, h)));
  return { w: r1((hh * base.w) / base.h), h: hh };
}

/** 整块等比缩放的块在一档里放大了几倍（现在的宽 ÷ 登记的宽；没改过是 1）；别的块都是 1 */
export function slotScale(s: ResolvedSlot, mode: EmenuSlotMode): number {
  if (!slotScalable(s.def)) return 1;
  const base = slotDefault(s.def, mode).w;
  const k = base > 0 ? slotSpot(s, mode).w / base : 1;
  return Math.abs(k - 1) < 0.0005 ? 1 : k;
}

export const findSlotDef = (layout: string, key: string): EmenuSlotDef | undefined => emenuTemplate(layout)?.slots.find((s) => s.key === key);

type Templates = NonNullable<StudioDoc['templates']>;

const nonEmpty = <T extends object>(o: T | undefined): T | undefined => (o && Object.values(o).some((v) => v !== undefined) ? o : undefined);
const dropUndefined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/**
 * 一块的改动去掉空的项：空了的一档、元素去掉，开关只留开着的（keepFalse：单独改过的一页里「关」也要存，盖住版式里开着的）。
 * 以前存的照片圆角（radius）去掉（8.1.8 起照片一律直角）：改过的那一块存下来就干净了。
 */
export function cleanOverride(o: StudioSlotOverride, keepFalse = false): StudioSlotOverride {
  const clean: StudioSlotOverride = {};
  const flag = (v: boolean | undefined) => (v || (keepFalse && v === false) ? v : undefined);
  for (const mode of ['design', 'big'] as const) {
    const p = o[mode] && nonEmpty(dropUndefined(o[mode]!));
    if (p) clean[mode] = p;
  }
  if (flag(o.hidden) !== undefined) clean.hidden = o.hidden;
  const parts: Record<string, StudioPartOverride> = {};
  for (const [k, part] of Object.entries(o.parts ?? {})) {
    const c: StudioPartOverride = {};
    for (const mode of ['design', 'big'] as const) {
      const p = part[mode] && nonEmpty(dropUndefined(part[mode]!));
      if (p) c[mode] = p;
    }
    for (const f of ['hidden', 'locked', 'fixedH'] as const) if (flag(part[f]) !== undefined) c[f] = part[f];
    if (part.anchor === 'price' || (keepFalse && part.anchor === 'name')) c.anchor = part.anchor;
    if (Object.keys(c).length) parts[k] = c;
  }
  if (Object.keys(parts).length) clean.parts = parts;
  if (o.z !== undefined) clean.z = o.z;
  for (const f of ['locked', 'fixedH'] as const) if (flag(o[f]) !== undefined) clean[f] = o[f];
  if (o.focus) clean.focus = o.focus;
  if (o.zoom !== undefined && (o.zoom !== 1 || keepFalse)) clean.zoom = o.zoom;
  if (o.pgap !== undefined && (o.pgap !== 0 || keepFalse)) clean.pgap = o.pgap;
  return clean;
}

/** 把一块的改动写回版面（templates）：空了的一块、一种版式都去掉（全恢复默认时版面里没有 templates 这一项，与没改过一样） */
export function writeTemplateSlot(doc: StudioDoc, layout: string, key: string, o: StudioSlotOverride): StudioDoc {
  const clean = cleanOverride(o);
  const all: Templates = { ...doc.templates };
  const slots = { ...all[layout] };
  if (Object.keys(clean).length) slots[key] = clean;
  else delete slots[key];
  if (Object.keys(slots).length) all[layout] = slots;
  else delete all[layout];
  const next: StudioDoc = { ...doc, templates: all };
  if (!Object.keys(all).length) delete next.templates;
  return next;
}

/**
 * 把一块在一档里挪到 / 改成 next：只存与「这一档没改时」不一样的项（放大一档没改时跟着原样一档）。
 * 写了 y 的改成从上往下排（去掉下沿），写了 bottom 的照旧往上长（去掉 y）。
 */
export function setSlotSpot(doc: StudioDoc, layout: string, key: string, mode: EmenuSlotMode, next: Partial<EmenuSlotSpot>): StudioDoc {
  const def = findSlotDef(layout, key);
  if (!def) return doc;
  return writeTemplateSlot(doc, layout, key, spotEdit(def, doc.templates?.[layout]?.[key] ?? {}, mode, next));
}

/** setSlotSpot 的纯函数部分：一块的改动 o 在一档里挪到 / 改成 next 以后的改动（单独改一页时也用它，见 emenu-edit.ts） */
export function spotEdit(def: EmenuSlotDef, o: StudioSlotOverride, mode: EmenuSlotMode, next: Partial<EmenuSlotSpot>): StudioSlotOverride {
  const base = slotSpot(resolveSlot(def, { ...o, [mode]: undefined }), mode);
  const patch: NonNullable<StudioSlotOverride['design']> = { ...o[mode] };
  for (const f of ['x', 'w', 'h'] as const) {
    const v = next[f];
    if (v === undefined) continue;
    if (v === base[f]) delete patch[f];
    else patch[f] = v;
  }
  if (next.y !== undefined) {
    delete patch.bottom;
    if (next.y === base.y && base.bottom === undefined) delete patch.y;
    else patch.y = next.y;
  }
  if (next.bottom !== undefined) {
    delete patch.y;
    if (next.bottom === base.bottom) delete patch.bottom;
    else patch.bottom = next.bottom;
  }
  return { ...o, [mode]: patch };
}

/** 藏起来 / 显示（两档一起）。照片的圆角 8.1.8 起不再有（PB3） */
export function setSlotFlags(doc: StudioDoc, layout: string, key: string, flags: { hidden?: boolean }): StudioDoc {
  if (!findSlotDef(layout, key)) return doc;
  const o = { ...doc.templates?.[layout]?.[key] };
  if (flags.hidden !== undefined) o.hidden = flags.hidden;
  return writeTemplateSlot(doc, layout, key, o);
}

/** 恢复默认：一块的一档（mode）或整块（不给 mode：两档、藏都去掉） */
export function resetSlot(doc: StudioDoc, layout: string, key: string, mode?: EmenuSlotMode): StudioDoc {
  const o = doc.templates?.[layout]?.[key];
  if (!o) return doc;
  return writeTemplateSlot(doc, layout, key, mode ? { ...o, [mode]: undefined } : {});
}

/** 一种版式整个恢复默认 */
export function resetLayoutTemplate(doc: StudioDoc, layout: string): StudioDoc {
  if (!doc.templates?.[layout]) return doc;
  const all = { ...doc.templates };
  delete all[layout];
  const next: StudioDoc = { ...doc, templates: all };
  if (!Object.keys(all).length) delete next.templates;
  return next;
}

/** 能改宽的块：照片、文字、介绍；能等比缩放的（宽高一起）：顶栏的字标、图标、手牌，菜单页的行、竖排小标题、封面大标题（8.4.x 起） */
export const slotResizable = (def: EmenuSlotDef): { w: boolean; h: boolean } => {
  // 顶栏（8.1.6）：字标、图标、手牌等比缩放（宽高一起），分类那一块只改宽
  if (slotRatio(def) !== null) return { w: true, h: true };
  if (def.kind === 'cats') return { w: true, h: false };
  return { w: def.kind === 'photo' || def.kind === 'text' || def.kind === 'intro', h: def.kind === 'photo' };
};

// ───────────────────────── 菜的几种状态（变体） ─────────────────────────

/** 设计稿里三种状态的样子：照片压暗 55% 的黑、浅色字居中两行；没有图的文字变浅一半 */
export const DISH_STATE_DEFAULT: Required<StudioDishStateStyle> = { style: 'center', shade: '#000000', shadeOpacity: 0.55, textColor: '#F4F3F2', textOpacity: 0.5, grayscale: false };

export const DISH_STATE_LABELS: Record<StudioDishState, string> = { sold_out: '已售罄', closed: '当前时段不可售', off: '已下架' };

/** 一种状态叠上改动以后的样子 */
export function dishStateStyle(states: StudioDoc['dishStates'] | null | undefined, state: StudioDishState): Required<StudioDishStateStyle> {
  return { ...DISH_STATE_DEFAULT, ...states?.[state] };
}

/** 改一种状态的样子：与设计稿一样的项去掉，全去掉时版面里没有 dishStates */
export function setDishState(doc: StudioDoc, state: StudioDishState, patch: StudioDishStateStyle): StudioDoc {
  const cur: StudioDishStateStyle = { ...doc.dishStates?.[state], ...patch };
  for (const k of Object.keys(cur) as (keyof StudioDishStateStyle)[]) if (cur[k] === undefined || cur[k] === DISH_STATE_DEFAULT[k]) delete cur[k];
  const all = { ...doc.dishStates };
  if (Object.keys(cur).length) all[state] = cur;
  else delete all[state];
  const next: StudioDoc = { ...doc, dishStates: all };
  if (!Object.keys(all).length) delete next.dishStates;
  return next;
}
