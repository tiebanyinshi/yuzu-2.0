// 点餐系统 · 平板电子菜单（8.0.10，docs/EMENU.md）。前后端共用。
//
// 放在餐桌上的平板：客人翻菜单、把菜加进「未下单」，服务员过来输点单密码确认，菜挂到客人的手牌上、送进厨房。
// 下单走的是点单页同一条挂账路径（frontdesk/bills.ts 的 postChargesTx），这里只管菜单怎么排、怎么显示，以及点餐单这张记录。
// 没定的规则按默认（PENDING_DECISIONS.md「8.0.10」DC1–DC18，待确认），能调的在后台「电子菜单 → 设置」里改。

import { MAX_DISH_NOTE } from './dining';
import { MAX_ORDER_NOTE } from './dining-v8115';
import type { DishMethodGroup, DishMethodOption, DishSwapChoice } from './dishes';
import { normalizeTagCode, tagDigits } from './frontdesk';
import { EMENU_GRID_ARRANGE_HINTS, gridSpecLabel, isGridLayout, parseGridLayout, type EmenuGridLayout } from './emenu-grid';

export * from './emenu-grid';

// ───────────────────────── 设置 ─────────────────────────

export interface EmenuRules {
  /** 平板点餐：关闭时 /emenu 提示没有开启，其余与升级前一样（默认关） */
  enabled: boolean;
  /** 起始页的氛围大图（没传时是设计稿的浅灰底） */
  coverImageId: number | null;
  /** 起始页底部的版权行 */
  footerText: string;
  /** 版权行的英文（8.4.x，EE5）：切到 EN 时用；空着时用中文那一行去掉汉字（「汤崎」写成 TANGQI） */
  footerTextEn: string;
  /** 忌口（多选） */
  avoidOptions: string[];
  /** 起菜方式（单选，可以不选） */
  serveOptions: string[];
  /** 多少分钟没人动锁回选桌页（没下单的菜按桌留在平板上，MU23）；0 为不自动锁（DC12） */
  idleMinutes: number;
  /** 中英切换（8.0.13，EN9）：开着时起始页与顶栏有「中 | EN」开关（默认开）；关掉后页面只有中文 */
  langSwitch: boolean;
  /** 忌口、起菜方式各选项的英文（键是中文选项）。没填的用内置的常见译法，内置也没有就显示中文（EN5） */
  optionsEn: Record<string, string>;
  /** 动效（EN12）：true 丰富（默认），false 简洁（老平板卡的时候用）；系统「减少动态效果」时总是简洁 */
  motion: boolean;
  /**
   * 点单密码（8.0.15，EM1）：true 下单、重新提交、作废都要服务员输 6 位点单密码，经办人记这位服务员；
   * false 不要密码，核对手牌与桌号后直接下单，经办人记这台平板登录的账号。
   * 店主 2027-01-02（MX4）起默认要：平板打开就能选桌、填手牌，下单这一步是唯一的关口。
   * 清台、改人数、换手牌、看已下单、退出平板点餐不看这个开关，总是要密码（MX5）
   */
  requirePin: boolean;
  /**
   * 平板上的字与按钮（8.0.15，EM3）：large 放大（默认，字、加号、顶栏、抽屉、弹窗都大一档，位置重新排过）；
   * design 设计稿原样（设计师量的像素，字小）。
   */
  textSize: EmenuTextSize;
  // 自助餐（餐厅第 3 批的全店开关与勾的区域）菜单配置第 2 批起是分区上的开关（MC10，DiningZone.buffet），不再存在这里
}

export type EmenuTextSize = 'large' | 'design';

/**
 * 平板点餐的经营项（菜单配置第 1 批，店主 2026-12-10 MC23，docs/MENU_CONFIG.md 第 4.1 节）：在后台「餐饮 → 餐饮设置」里改，要「餐饮设置」权限；
 * 电子菜单里只留设计师用的（欢迎页、版面、中英、动效、字号……）。只有「电子菜单」权限的人改到这几项服务端拒绝
 */
export const EMENU_OPS_RULES = ['enabled', 'requirePin', 'avoidOptions', 'serveOptions'] as const satisfies readonly (keyof EmenuRules)[];
export type EmenuOpsRules = Pick<EmenuRules, (typeof EMENU_OPS_RULES)[number]>;

/** 后台「餐饮设置 → 平板点餐」读的那一份（不带菜单、版面） */
export interface DiningTabletAdmin {
  rules: EmenuOpsRules;
  /** 电子菜单设置的版本：和电子菜单那边同一个，谁先保存谁的算，后保存的被拒绝 */
  rulesRev: string;
  rulesUpdatedAt: string | null;
  rulesUpdatedBy: string | null;
  diningEnabled: boolean;
  tabletAccounts: number;
  pinHolders: number;
}

export const DEFAULT_EMENU_RULES: EmenuRules = {
  // 8.0.20：功能开关都默认开（店主 2026-11-14，docs/PENDING_DECISIONS.md KG1–KG4）；要关在设置页关
  enabled: true,
  coverImageId: null,
  footerText: 'COPYRIGHT©2026 汤崎 ALL RIGHTS RESERVED',
  footerTextEn: '',
  avoidOptions: ['不加香菜', '不加辣椒', '少辣', '不加洋葱', '不加香葱', '重辣'],
  serveOptions: ['即起', '慢起'],
  idleMinutes: 10,
  langSwitch: true,
  optionsEn: {},
  motion: true,
  requirePin: true,
  textSize: 'large',
};

/** 点单密码：6 位数字（设计稿「密码 ******」） */
export const EMENU_PIN_LENGTH = 6;
/** 自定义备注最多 30 个字（DC7） */
export const EMENU_MAX_CUSTOM_NOTE = 30;
/** 拼好的整单备注最多 60 个字（与 kitchen_items.order_note 的 MAX_ORDER_NOTE 一致） */
export const EMENU_MAX_NOTE = MAX_ORDER_NOTE;
/** 平板单道菜的备注最多 40 个字（与点单页 MAX_DISH_NOTE 一致） */
export const EMENU_MAX_DISH_NOTE = MAX_DISH_NOTE;
/** 一单最多 30 行（与点单页相同，DC18） */
export const EMENU_MAX_LINES = 30;
export const EMENU_MAX_AVOID_OPTIONS = 12;
export const EMENU_MAX_SERVE_OPTIONS = 4;
/** 忌口、起菜方式的一个选项最多 6 个字 */
export const EMENU_MAX_OPTION_LENGTH = 6;
export const EMENU_MAX_FOOTER = 60;
export const EMENU_MAX_IDLE_MINUTES = 120;
/** 一个分类最多 60 页 */
export const EMENU_MAX_PAGES = 60;

export const EMENU_MAX_GUESTS = 99;
/** 忌口、起菜方式一个选项的英文最多 24 个字符 */
export const EMENU_MAX_OPTION_EN = 24;

// ───────────────────────── 中 / EN（8.0.13，docs/EMENU.md 第 11.1 节） ─────────────────────────

export type EmenuLang = 'zh' | 'en';

/** 单位常见的英文（后台没填「单位的英文」时用；这里也没有就显示中文） */
export const EMENU_UNIT_EN: Readonly<Record<string, string>> = {
  份: 'portion',
  例: 'serving',
  客: 'serving',
  位: 'person',
  人: 'person',
  只: 'pc',
  个: 'pc',
  件: 'pc',
  块: 'pc',
  条: 'pc',
  颗: 'pc',
  粒: 'pc',
  片: 'slice',
  串: 'skewer',
  瓶: 'bottle',
  支: 'bottle',
  杯: 'glass',
  壶: 'pot',
  扎: 'jug',
  听: 'can',
  罐: 'can',
  碗: 'bowl',
  盅: 'cup',
  盘: 'plate',
  碟: 'plate',
  锅: 'pot',
  煲: 'pot',
  笼: 'basket',
  桶: 'bucket',
  盒: 'box',
  包: 'pack',
  套: 'set',
  打: 'dozen',
  半打: 'half dozen',
  斤: '500g',
  两: '50g',
  克: 'g',
};

/** 规格常见的英文（后台没填「规格的英文」时用） */
export const EMENU_SPEC_EN: Readonly<Record<string, string>> = {
  大份: 'Large',
  中份: 'Medium',
  小份: 'Small',
  例份: 'Regular',
  标准: 'Regular',
  加大: 'Extra large',
  半份: 'Half',
  整份: 'Full',
  大: 'Large',
  中: 'Medium',
  小: 'Small',
  整只: 'Whole',
  半只: 'Half',
  整条: 'Whole',
  半条: 'Half',
  单人: 'For 1',
  双人: 'For 2',
  大杯: 'Large',
  中杯: 'Medium',
  小杯: 'Small',
  大瓶: 'Large bottle',
  小瓶: 'Small bottle',
  整瓶: 'Bottle',
  单杯: 'Glass',
  一打: 'Dozen',
  半打: 'Half dozen',
  冷: 'Iced',
  冰: 'Iced',
  热: 'Hot',
  常温: 'Room temp',
};

/** 忌口、起菜方式常见选项的英文（后台「设置」里没填时用） */
export const EMENU_OPTION_EN: Readonly<Record<string, string>> = {
  不加香菜: 'No cilantro',
  不加辣椒: 'No chili',
  不加洋葱: 'No onion',
  不加香葱: 'No scallion',
  不加葱: 'No scallion',
  不加蒜: 'No garlic',
  不加姜: 'No ginger',
  不加花生: 'No peanuts',
  不加味精: 'No MSG',
  不加糖: 'No sugar',
  不加冰: 'No ice',
  免葱: 'No scallion',
  免蒜: 'No garlic',
  免辣: 'Not spicy',
  去冰: 'No ice',
  少冰: 'Less ice',
  少盐: 'Less salt',
  少油: 'Less oil',
  少糖: 'Less sugar',
  不辣: 'Not spicy',
  微辣: 'Mild',
  少辣: 'Mild',
  中辣: 'Medium spicy',
  重辣: 'Extra spicy',
  特辣: 'Extra spicy',
  素食: 'Vegetarian',
  即起: 'Serve now',
  慢起: 'Serve later',
  叫起: 'Serve on call',
};

/**
 * 英文页面不留中文（8.4.x，品牌部《电子菜单工作台需求汇总》4 第 2 条，docs/EMENU.md 第 23 节，EE1–EE7）：
 * 有没有汉字——连同中文标点与全角字符（「」，。（）这些在英文页面上一样是「中文残留」）
 */
const ZH_CHARS = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff01-\uff60]/;
const ZH_RUNS = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff01-\uff60]+/g;
export const emenuHasZh = (text: string): boolean => ZH_CHARS.test(text);
/** 去掉汉字（连同中文标点），留下的空格并成一个 */
export const emenuStripZh = (text: string): string => text.replace(ZH_RUNS, ' ').replace(/\s+/g, ' ').trim();
/** 品牌名的英文：版权行没填英文时替换用 */
const BRAND_EN: Readonly<Record<string, string>> = { 汤崎: 'TANGQI' };
/** 版权行切到 EN 时显示什么：后台填的英文 → 中文那一行把品牌名换成英文、去掉其余汉字 */
export function emenuFooterEn(footerText: string, footerTextEn: string): string {
  if (footerTextEn.trim()) return footerTextEn.trim();
  const named = Object.entries(BRAND_EN).reduce((t, [zh, en]) => t.split(zh).join(en), footerText);
  return emenuStripZh(named);
}

/** 单位的英文：后台填的 → 内置的 → 中文 */
export const emenuUnitEn = (unit: string, unitEn: string): string => unitEn.trim() || EMENU_UNIT_EN[unit.trim()] || unit;
/** 规格名的英文：后台填的 → 内置的 → 中文 */
export const emenuSpecLabelEn = (label: string, labelEn: string): string => labelEn.trim() || EMENU_SPEC_EN[label.trim()] || label;
/** 忌口、起菜方式一个选项的英文：设置里填的 → 内置的 → 中文 */
export const emenuOptionEn = (option: string, optionsEn: Readonly<Record<string, string>>): string => optionsEn[option]?.trim() || EMENU_OPTION_EN[option] || option;

/** 这道菜切到英文时还缺什么：没有英文名，或有中文介绍、没有英文介绍（后台打「缺英文」标记用） */
export function dishMissingEnglish(d: { nameEn: string; description: string; descriptionEn: string }): boolean {
  return !d.nameEn.trim() || (!!d.description.trim() && !d.descriptionEn.trim());
}

/**
 * 平板切到英文时还缺英文的地方（8.1.6，docs/EMENU.md 第 15.6 节，QZ6）：后台「电子菜单」顶上列出、点一处跳到那里补。
 * 只算客人看得到的：启用的分类（英文名、填了小标题的页的英文小标题）、排进了启用的分类的启用的菜（英文名；有中文介绍的英文介绍）、
 * 忌口与起菜方式的选项（后台填的或系统自带的英文都没有）。门店没录英文的地方平板上照旧显示中文（不机翻）
 */
export type EmenuEnglishGap =
  | { kind: 'category'; categoryId: number; label: string }
  | { kind: 'pageTitle'; categoryId: number; page: number; label: string }
  | { kind: 'dishName'; dishId: number; label: string }
  | { kind: 'dishIntro'; dishId: number; label: string }
  | { kind: 'option'; group: 'avoid' | 'serve'; label: string };

export function emenuEnglishGaps(data: {
  categories: readonly EmenuCategoryAdmin[];
  dishes: readonly EmenuDishAdmin[];
  rules: Pick<EmenuRules, 'avoidOptions' | 'serveOptions' | 'optionsEn'>;
}): EmenuEnglishGap[] {
  // 中文那一项本来就没有汉字（如「BBQ」）：切到英文时显示的就是它，不算缺
  const zh = emenuHasZh;
  const out: EmenuEnglishGap[] = [];
  const shown = new Set<number>();
  for (const c of data.categories) {
    if (!c.active) continue;
    if (!c.nameEn.trim() && zh(c.name)) out.push({ kind: 'category', categoryId: c.id, label: c.name });
    c.pages.forEach((p, i) => {
      if (emenuLayoutInfo(p.layout).titled && p.title.trim() && !p.titleEn.trim() && zh(p.title))
        out.push({ kind: 'pageTitle', categoryId: c.id, page: i, label: `${c.name} · 第 ${i + 1} 页「${p.title}」` });
      for (const id of p.dishIds) if (id !== null) shown.add(id);
    });
  }
  for (const d of data.dishes) {
    if (!d.active || !shown.has(d.id)) continue;
    if (!d.nameEn.trim() && zh(d.name)) out.push({ kind: 'dishName', dishId: d.id, label: d.name });
    if (d.description.trim() && !d.descriptionEn.trim() && zh(d.description)) out.push({ kind: 'dishIntro', dishId: d.id, label: d.name });
  }
  for (const [group, list] of [
    ['avoid', data.rules.avoidOptions],
    ['serve', data.rules.serveOptions],
  ] as const) {
    for (const o of list) if (emenuOptionEn(o, data.rules.optionsEn) === o && zh(o)) out.push({ kind: 'option', group, label: o });
  }
  return out;
}

/** 整单备注拼成一句：忌口、起菜方式、自定义，用「，」隔开（写到这一单每道菜的口味备注上） */
export function composeEmenuNote(avoid: readonly string[], serve: string | null, custom: string): string {
  return [...avoid, ...(serve ? [serve] : []), ...(custom.trim() ? [custom.trim()] : [])].join('，');
}

/** 选项全选上、再写满自定义备注时拼出来有多长（保存设置时核对放得进口味备注） */
export function emenuNoteWorstCase(avoidOptions: readonly string[], serveOptions: readonly string[]): number {
  const longestServe = serveOptions.reduce((m, s) => Math.max(m, s.length), 0);
  const parts = avoidOptions.length + (longestServe ? 1 : 0) + 1;
  return avoidOptions.reduce((s, o) => s + o.length, 0) + longestServe + EMENU_MAX_CUSTOM_NOTE + Math.max(0, parts - 1);
}

// ───────────────────────── 版面 ─────────────────────────

/** 设计稿的 11 种版式 */
export const EMENU_LAYOUTS = ['cover', 'list_image', 'single_wide', 'single_left', 'single_right', 'duo_stagger', 'duo_row', 'duo_mixed', 'trio_row', 'trio_mixed', 'list_text'] as const;
export type EmenuStdLayout = (typeof EMENU_LAYOUTS)[number];
/** 基于内置 11 种复制/上传得到的自定义版式编号：var_<基础版式>_<u编号>（2026-12-22 统一入口，迁移 1079 约束认同一写法） */
export type EmenuVariantLayout = `var_${EmenuStdLayout}_u${string}`;
export const EMENU_VARIANT_KEY_PATTERN = '^var_(cover|list_image|single_wide|single_left|single_right|duo_stagger|duo_row|duo_mixed|trio_row|trio_mixed|list_text)_u[a-z0-9]{3,15}$';
const VARIANT_KEY_RE = /^var_(cover|list_image|single_wide|single_left|single_right|duo_stagger|duo_row|duo_mixed|trio_row|trio_mixed|list_text)_(u[a-z0-9]{3,15})$/;

/** 一页的版式：11 种里的一种、工作台新建的网格自定义版式（2026-12-16），或基于 11 种复制/上传的衍生版式（2026-12-22） */
export type EmenuLayout = EmenuStdLayout | EmenuGridLayout | EmenuVariantLayout;
/** 工作台自建的版式编号（新建网格或基于 11 种复制/上传） */
export type EmenuCustomLayoutKey = EmenuGridLayout | EmenuVariantLayout;

export const isStdLayout = (layout: string): layout is EmenuStdLayout => (EMENU_LAYOUTS as readonly string[]).includes(layout);
export function parseVariantLayout(layout: string): { base: EmenuStdLayout; id: string } | null {
  const m = VARIANT_KEY_RE.exec(layout);
  return m ? { base: m[1] as EmenuStdLayout, id: m[2]! } : null;
}
export const isVariantLayout = (layout: string): layout is EmenuVariantLayout => VARIANT_KEY_RE.test(layout);
export function variantLayoutKey(base: EmenuStdLayout, id: string): EmenuVariantLayout {
  if (!isStdLayout(base) || !/^u[a-z0-9]{3,15}$/.test(id)) throw new Error('衍生版式的基础版式或编号不对');
  return `var_${base}_${id}` as EmenuVariantLayout;
}
/** 这一页按内置 11 种里的哪一种排法画：内置 11 种是它自己，基于 11 种的衍生版式是它的基础版式，网格自定义给 null */
export const stdBaseLayout = (layout: string): EmenuStdLayout | null => (isStdLayout(layout) ? layout : (parseVariantLayout(layout)?.base ?? null));
/** 是不是工作台自建版式（新建网格或基于 11 种复制/上传） */
export const isCustomEmenuLayout = (layout: string): layout is EmenuCustomLayoutKey => isGridLayout(layout) || isVariantLayout(layout);
/** 一页能用的版式：11 种、写法对的自定义网格版式，或基于 11 种的衍生版式 */
export const isEmenuLayout = (layout: string): layout is EmenuLayout => isStdLayout(layout) || isGridLayout(layout) || isVariantLayout(layout);

export interface EmenuLayoutInfo {
  label: string;
  /** 设计稿里叫什么 */
  design: string;
  /** 这一页最多放几道菜 */
  slots: number;
  /** 有竖排小标题（精品推荐 BEST SELLERS / 酒水 BEVERAGE） */
  titled: boolean;
  hint: string;
}

export const EMENU_LAYOUT_INFO: Record<EmenuStdLayout, EmenuLayoutInfo> = {
  cover: { label: '分类封面', design: '分类启始页', slots: 1, titled: false, hint: '分类大标题 + 一道主推菜的文字、特写图、大图' },
  list_image: { label: '大图 + 文字', design: '部分菜不展示图', slots: 6, titled: true, hint: '左边是第一道菜的大图，右边竖排小标题与两列菜名' },
  single_wide: { label: '单菜 · 横幅', design: '单个菜——大图', slots: 1, titled: false, hint: '横幅大图，下面左菜名、右介绍' },
  single_left: { label: '单菜 · 左图', design: '单个菜——大图加特写', slots: 1, titled: false, hint: '大图在左，特写在右上，文字在右' },
  single_right: { label: '单菜 · 右图', design: '单个菜——大图加特写', slots: 1, titled: false, hint: '文字在左，特写在左下，大图在右' },
  duo_stagger: { label: '两菜 · 错落', design: '两个菜', slots: 2, titled: false, hint: '左：图在上、文字在下；右：文字在上、图在下' },
  duo_row: { label: '两菜 · 并排', design: '两个菜', slots: 2, titled: false, hint: '两张图并排（一窄一宽），文字在下' },
  duo_mixed: { label: '两菜 · 一大一小', design: '两个菜', slots: 2, titled: false, hint: '左：文字在上、大图在下；右：小图在上、文字在下' },
  trio_row: { label: '三菜 · 等宽', design: '三个菜', slots: 3, titled: false, hint: '三张竖图等宽，文字在下' },
  trio_mixed: { label: '三菜 · 错落', design: '三个菜', slots: 3, titled: false, hint: '三张图大小不一，文字在下' },
  list_text: { label: '文字陈列', design: '无图——文字陈列', slots: 10, titled: true, hint: '竖排小标题，两列各 5 行：名称、英文名、属性行、价格' },
};

/** 认不出的版式（写法不对的自定义版式编号）：一道菜也放不下，平板上画空页 */
const UNKNOWN_LAYOUT: EmenuLayoutInfo = { label: '认不出的版式', design: '', slots: 0, titled: false, hint: '' };

/**
 * 一种版式的名字、几道菜、有没有竖排小标题。自定义版式照编号算（名字是「自定义 · 4 道 · 每道 2 张图 · 一排」，
 * 设计师起的名字在版面的 grids 里，要的地方自己换上）
 */
export function emenuLayoutInfo(layout: string): EmenuLayoutInfo {
  if (isStdLayout(layout)) return EMENU_LAYOUT_INFO[layout];
  const v = parseVariantLayout(layout);
  if (v) {
    const base = EMENU_LAYOUT_INFO[v.base];
    return { ...base, label: `自定义 · ${base.label}`, design: `自定义版式（基于${base.label}）` };
  }
  const g = parseGridLayout(layout);
  if (!g) return UNKNOWN_LAYOUT;
  return {
    label: `自定义 · ${gridSpecLabel(g)}`,
    design: '自定义版式',
    slots: g.dishes,
    titled: false,
    hint: `${EMENU_GRID_ARRANGE_HINTS[g.arrange]}${g.photos === 2 ? '；第 2 张图用菜品的详情大图，没有时用餐品图' : ''}`,
  };
}

// ───────────────────────── 平板上看到的菜单 ─────────────────────────

/**
 * 一个规格现在能不能点。unavailable（8.1.17 BW3）：这台平板的岗位不能在这道菜的出品口下单（后台「岗位权限」里给「点餐平板」去掉了），
 * 平板上写「请找服务员点」，门店系统也拒绝
 */
/**
 * 规格现在能不能点：ok 能点；sold_out 沽清；off 下架；unavailable 这台平板点不了；
 * closed 现在不在 SKU 表的出餐时间（电子菜单第 E4 批，MU30：灰显、写「11:00 开卖」，带 opensAt）
 */
export type EmenuSpecState = 'ok' | 'sold_out' | 'off' | 'unavailable' | 'closed';

/** 一个规格（价目项目）的做法与加料（8.1.17 BW9，docs/DISHES_V8117.md 第 5 节）：有做法或加料的才带 */
export interface EmenuSpecOptions {
  methods: DishMethodOption[];
  groups: DishMethodGroup[];
  /**
   * 加料：另外的菜，加进未下单时另起一行、挂在这道菜上（不一定排在电子菜单上）。
   * extraCharge：这样加料自己是要另收费的酒水。自助桌上主菜是自助菜品的，不能这样配，要单独点（MX10）
   */
  addons: { itemId: number; name: string; price: number; state: EmenuSpecState; remaining: number | null; extraCharge?: true }[];
  /** 套餐里可换的几样（8.1.17 BW7）；没有可换的套餐不带 */
  swaps?: EmenuComboSwapPart[];
}

/** 套餐里可换的一样（8.1.17 BW7）：原来是哪一样（今天还够不够）、每份套餐几份、能换成哪几样（每份补的差价、能不能点） */
export interface EmenuComboSwapPart {
  itemId: number;
  name: string;
  quantity: number;
  state: 'ok' | 'sold_out';
  choices: { itemId: number; name: string; priceDiff: number; state: 'ok' | 'sold_out' | 'off' }[];
}

export interface EmenuSpecView {
  /** 价目表里的项目（下单用它） */
  itemId: number;
  /** 规格名（大份、小份）；只有一个规格的为空 */
  label: string;
  /** 规格名的英文（后台填的；空着时页面用内置的常见译法） */
  labelEn: string;
  /** 默认价格档的单价（分） */
  price: number;
  state: EmenuSpecState;
  /** 今天还剩几份（厨房沽清）；null 为不限量 */
  remaining: number | null;
  /** 做法与加料（8.1.17）：有的才带 */
  options?: EmenuSpecOptions;
  /** state 为 closed 时：下一次开卖是一天里第几分钟（「11:00 开卖」） */
  opensAt?: number;
  /**
   * 自助桌上要另收费的酒水（店主 2027-01-02 MX6）。选好的桌在收费区的不带（都要收钱，不用标）；
   * 还没选桌的照带，断网时靠它认出点不了的酒水。页面只在自助桌上标「另收费」
   */
  extraCharge?: true;
}

/** 菜名、单位、介绍这些文字（中英文） */
interface EmenuDishText {
  id: number;
  name: string;
  nameEn: string;
  tagline: string;
  description: string;
  attrs: string[];
  unit: string;
  /** 英文（8.0.13）：没填的为空，页面上显示中文 */
  taglineEn: string;
  descriptionEn: string;
  attrsEn: string[];
  unitEn: string;
}

export interface EmenuDishView extends EmenuDishText {
  imageUrl: string | null;
  detailUrl: string | null;
  specs: EmenuSpecView[];
  /** 时价的菜（点的时候才定价）：价格的位置写「时价」，不写价目表上那个数；称重的单位由服务端换成「斤」（试营业前排查，2026-12-31） */
  marketPrice?: true;
  /** 每个规格都另收费（specs 的 extraCharge 都有）：菜单卡上标「另收费」 */
  extraCharge?: true;
}

export interface EmenuPageView {
  /** 这一页放的菜（按位置；空位为 null） */
  layout: EmenuLayout;
  title: string;
  titleEn: string;
  dishes: (EmenuDishView | null)[];
  /** 这一页各个图片位置的裁切（店主 2026-12-11，后台「分类与版面」点图片裁切）：有的照它画，比工作台里的优先；没裁过的页不带 */
  crops?: import('./emenu-crops').EmenuCrops;
}

export interface EmenuCategoryView {
  id: number;
  name: string;
  nameEn: string;
  /**
   * 能不能点（旧平板认这一项）：电子菜单第 E4 批删了分类自己的供应时段以后总是 true；
   * 菜现在能不能点看 SKU 表的出餐时间（规格的 closed，MU30）
   */
  open: boolean;
  pages: EmenuPageView[];
}

export interface EmenuMenu {
  serverTime: string;
  businessDate: string;
  /** 平板点餐与餐饮功能都开着 */
  enabled: boolean;
  rules: Pick<EmenuRules, 'footerText' | 'avoidOptions' | 'serveOptions' | 'idleMinutes' | 'langSwitch' | 'optionsEn' | 'motion' | 'requirePin' | 'textSize'> & {
    coverUrl: string | null;
    /** 版权行的英文（8.4.x，EE5；8.4.x 以前存在平板上的菜单没有这一项，当空：按中文那一行去掉汉字） */
    footerTextEn?: string;
    /** 现在生效的自助餐区（餐厅第 3 批）：开关关着、桌台点单下架时为空（没有这一项当空）。这几个区域的桌手牌可以不填 */
    buffetAreas?: string[];
  };
  /** 显示的分类（按排序） */
  categories: EmenuCategoryView[];
  /** 启用的桌台（空 = 店里没建桌台，桌号照输入的记） */
  tables: { name: string; area: string }[];
  /** 第 E3 批（MU10）：平板上的「这一餐」（餐饮设置的餐段，两段之间算下一段）；一段都没有为 null。旧服务端不带 */
  meal?: 'breakfast' | 'lunch' | 'dinner' | 'supper' | null;
  /** UI 工作台（8.1.1）：这家店现在用哪一版版面（没发布过为空，用内置的默认版面）；inherited = 用的是本店的 */
  studio?: { id: number; version: number; inherited: boolean } | null;
  /**
   * 这一份是哪份菜单（店主 2026-12-16 每份菜单的氛围大图，docs/EMENU_STUDIO_1216.md 第 3 节）：欢迎页按它取版面里这份菜单的氛围大图，
   * 没单独设的用 rules.coverUrl。一份菜单都没有时为 null；旧服务端不带（当 null）
   */
  menuId?: number | null;
}

/**
 * 一道菜整体的状态：有一个规格能点就算能点；都不能点时，全是下架算下架，没有售罄的、有这台平板点不了的（8.1.17）算点不了，否则算售罄
 */
export function dishState(dish: Pick<EmenuDishView, 'specs'>): EmenuSpecState {
  if (dish.specs.some((s) => s.state === 'ok')) return 'ok';
  if (dish.specs.every((s) => s.state === 'off')) return 'off';
  // 不在出餐时间的（MU30）先说几点开卖：到点就能点，比「售罄」「请找服务员」有用
  if (dish.specs.some((s) => s.state === 'closed')) return 'closed';
  return dish.specs.some((s) => s.state === 'sold_out') ? 'sold_out' : 'unavailable';
}

/** 这道菜最早几点开卖（一天里第几分钟）：不在出餐时间的规格里最早的那个；没有为 null */
export function dishOpensAt(dish: { specs: readonly Pick<EmenuSpecView, 'state' | 'opensAt'>[] }): number | null {
  const at = dish.specs.filter((s) => s.state === 'closed' && s.opensAt !== undefined).map((s) => s.opensAt!);
  return at.length ? Math.min(...at) : null;
}

export type EmenuBlock = 'closed' | 'off' | 'sold_out' | 'unavailable';

/** 这道菜在这个分类里为什么不能点（能点返回 null）：分类不在时段 → 下架 → 这台平板点不了 → 售罄 */
export function dishBlock(dish: Pick<EmenuDishView, 'specs'>, categoryOpen: boolean): EmenuBlock | null {
  const state = dishState(dish);
  if (state === 'off') return 'off';
  if (state === 'unavailable') return 'unavailable';
  if (state === 'closed' || !categoryOpen) return 'closed';
  return state === 'sold_out' ? 'sold_out' : null;
}

export const EMENU_BLOCK_LABELS: Record<EmenuBlock, { zh: string; en: string }> = {
  off: { zh: '已下架', en: 'Discontinued' },
  closed: { zh: '当前时段不可售', en: 'Not Available Now' },
  sold_out: { zh: '已售罄', en: 'Sold Out' },
  unavailable: { zh: '请找服务员点', en: 'Please Ask Staff' },
};

// ───────────────────────── 手牌、桌号的输入 ─────────────────────────

/**
 * 键盘只有数字（DC4）：输入与牌号完全相同算对上；输入全是数字时，数字部分相同也算（8060 → A8060）。
 * 返回对上的那几个（调用方：一个直接用，几个让客人点选）
 */
export function matchByDigits<T extends { code: string }>(candidates: readonly T[], input: string): T[] {
  const q = normalizeTagCode(input);
  if (!q) return [];
  const exact = candidates.filter((c) => normalizeTagCode(c.code) === q);
  if (exact.length) return exact;
  if (!/^[0-9]+$/.test(q)) return [];
  return candidates.filter((c) => tagDigits(normalizeTagCode(c.code)) === q);
}

/** 桌号（DC5）：与桌台名称相同（不分大小写、不看空格），或输入全是数字时与名称里的数字相同（去掉前面的 0：1 = 01 = A01） */
export function matchTable<T extends { name: string }>(tables: readonly T[], input: string): T[] {
  const norm = (s: string) => s.replace(/\s+/g, '').toUpperCase();
  const q = norm(input);
  if (!q) return [];
  const exact = tables.filter((t) => norm(t.name) === q);
  if (exact.length) return exact;
  if (!/^[0-9]+$/.test(q)) return [];
  const digits = (s: string) => s.replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, '');
  return tables.filter((t) => digits(t.name) !== '' && digits(t.name) === digits(q));
}

// ───────────────────────── 客人（手牌）与已下单 ─────────────────────────

export interface EmenuOrderedLine {
  lineId: number;
  itemId: number | null;
  name: string;
  nameEn: string;
  quantity: number;
  /** 照价的金额（分） */
  amount: number;
  /** 要付的（分）：自助菜品是 0，水吧赠饮这类折过的是折完的数 */
  due: number;
}

/** 按手牌找到的在店客人：只给点餐要的（不含会员姓名、手机号、余额与别的消费） */
export interface EmenuGuest {
  /** 0：自助桌只填桌号、没填手牌（餐厅第 3 批），这一单记在这张桌的这次开台上（见 table） */
  visitId: number;
  /** 只填桌号的为空 */
  tagCode: string;
  /** 入场时刻（1205-13：平板上也看得到入场时间与在场时长） */
  checkedInAt: string;
  /** 这张手牌这次来访全部有效的餐饮明细（别的渠道点的也在，DC11） */
  ordered: EmenuOrderedLine[];
  /** 餐饮明细的合计（分） */
  orderedTotal: number;
  /** 自助桌只填桌号（餐厅第 3 批）：这张桌与这次开台（还没开台的为 null，下第一单时自动开）；填手牌的没有这一项 */
  table?: { name: string; sessionNo: string | null };
}

/**
 * 平板核对桌号的答复（/api/emenu/table）：桌台的名称；这张桌能只填桌号（自助餐区、没开着收费台，餐厅第 3 批）时
 * 另带 buffet 与这张桌这次开台已经点了的（还没开台的是空单）——不能的与升级前的答复完全一样
 */
export interface EmenuTableCheck {
  tableName: string;
  buffet?: true;
  guest?: EmenuGuest;
  /** 能只填桌号时：核对的那一刻（门店系统的钟，ISO）；平板只填桌号下单时原样带回 seenAt（#332）。升级前的没有 */
  checkedAt?: string;
  /** 只填桌号时，标记核对时已结束的开台和换入、换出记录。原样随 seenAt 传回，不依赖平板时钟。 */
  tableRevision?: string;
}

// ───────────────────────── 下单 ─────────────────────────

export interface EmenuOrderLineInput {
  itemId: number;
  quantity: number;
  /** 8.1.17（BW9）：选的做法（名字）；加料挂在哪一行主菜上（同一单里主菜的下标，主菜在前）。都不带的与以前一样 */
  methods?: string[];
  addonOf?: number;
  /** 8.1.17（BW7）：套餐换菜（套餐里的哪一样换成哪一样） */
  swaps?: DishSwapChoice[];
  /** 单道菜的口味/忌口备注（只印在这道菜下面；整单备注走 avoid/serve/customNote，不复制到每道菜） */
  note?: string;
}

/** 下单的内容（不含点单密码）：结果待确认时本机保存的就是这一份，重提时原样再发 */
export interface EmenuOrderBody {
  clientKey: string;
  /** 0：自助桌只填桌号（餐厅第 3 批），这时 tagCode 为空 */
  visitId: number;
  /** 页面上显示的手牌号：锁住来访后核对还是这张牌 */
  tagCode: string;
  tableName: string;
  guests: number;
  lines: EmenuOrderLineInput[];
  avoid: string[];
  serve: string | null;
  customNote: string;
  /** 页面上看到的合计（分）：与门店系统按现在的价格算的不一样时拒绝 */
  expectedTotal: number;
  /**
   * 自助桌：页面上写的「另收费酒水」合计（分，店主 2027-01-02 MX6），没有酒水的带 0。门店系统按自己认的酒水与现价重算，
   * 不一样整单拒绝——页面写 ¥0 的不会变成收钱，写收多少就记多少。收费区的桌不带
   */
  expectedPaid?: number;
  /** 断网时存在平板上、网通后补发的单（餐厅第 3b 批）：平板上点「下单」的那一刻（ISO）；当场发的不带 */
  queuedAt?: string;
  /** 只填桌号、当场发的单：核对桌号时门店系统答的 checkedAt；这之后清过台、换过台的拒绝（TABLE_TURNED_OVER，#332） */
  seenAt?: string;
  /** 同次核对返回的桌台版本。旧平板只带 seenAt。 */
  tableRevision?: string;
  /** 第 E3 批（MU10）：服务员这一餐选的菜单、这张桌交给客人的那一刻；旧平板不带 */
  menuId?: number;
  menuSince?: string;
}

export interface EmenuOrderResult {
  orderNo: string | null;
  tableName: string;
  guests: number;
  total: number;
  quantity: number;
  waiterName: string;
  /** 同一个操作编号已经下过：这是第一次的结果 */
  replayed: boolean;
  guest: EmenuGuest;
  /** 自助桌带手牌的单：拆成的两张账（店主 2027-01-02 MX7）。别的单没有 */
  split?: EmenuOrderSplit;
}

/** 自助桌的一单拆成的两张账：自助菜品记桌台、¥0；另收费的酒水记客人手牌 */
export interface EmenuOrderSplit {
  /** 自助菜品几份（加料跟着主菜，不另算份数） */
  freeQuantity: number;
  /** 另收费的酒水几份 */
  paidQuantity: number;
  /** 另收费的合计（分） */
  paidTotal: number;
  /** 酒水那张出品单号（与自助菜品的不是同一个）；没点酒水的为 null */
  drinksOrderNo: string | null;
}

/** 结果待确认时按操作编号查回 / 确认作废的答复 */
export type EmenuOpLookup = { found: true; order: EmenuOrderResult } | { found: false; abandoned: boolean };

// ───────────────────────── 后台 ─────────────────────────

/** 能放进电子菜单的价目项目：在售、挂在启用的出品档口上、不需要技师 */
export interface EmenuItemOption {
  id: number;
  name: string;
  category: string;
  price: number;
  stationName: string;
  /** 已经放进哪道菜（一个项目只能在一道菜里） */
  dishId: number | null;
  /** 商品库的 SKU 编码（版面选菜按它也搜得到；还没建档的为空，菜品理顺第 2 批） */
  code: string;
  /** 菜品的图（选菜时的小图；没传的为 null） */
  imageUrl: string | null;
  /**
   * 菜品管理里卖的餐段（店主 2026-12-13《品牌部菜单需求》：版面里选菜默认按这一页的餐段筛，docs/EMENU_DISH_POOL_1213.md）：
   * null 为没按餐段卖（看 saleWindows）；['all'] 为全天
   */
  salePeriods: import('./menu-rules').SalePeriod[] | null;
  /** 没按餐段卖时的售卖时段（空为全天） */
  saleWindows: import('./dining-v8139').DishWindow[];
  /** 英文还缺哪几项（MU14，dishEnglishGaps）：不齐的不能选进版面（MU13、MU44）；升级前的服务端没有这一项 */
  englishGaps?: string[];
}

export interface EmenuDishAdmin extends EmenuDishText {
  imageId: number | null;
  detailImageId: number | null;
  active: boolean;
  version: number;
  specs: { itemId: number; label: string; labelEn: string; itemName: string; price: number; orderable: boolean }[];
  /** 放在哪几个分类里（提示用） */
  usedIn: string[];
  /**
   * 对应的菜都在菜品管理里删掉了（菜品理顺 LS6，店主 2026-12-13）：菜品图文、选菜的下拉都不再列它，
   * 已经排在某一页的照旧显示名字（平板上本来就不出现删掉的菜）
   */
  gone?: boolean;
}

export interface EmenuPageAdmin {
  layout: EmenuLayout;
  title: string;
  titleEn: string;
  /** 每个位置放哪道菜（没放为 null；长度不超过这种版面的位置数） */
  dishIds: (number | null)[];
  /** 这一页各个图片位置的裁切（店主 2026-12-11）：位置键 → 焦点与放大；没裁过的为空对象 */
  crops?: import('./emenu-crops').EmenuCrops;
}

export interface EmenuCategoryAdmin {
  id: number;
  /** 属于哪一份菜单（电子菜单第 E2 批，迁移 897）；升级前的服务端没有这一项 */
  menuId?: number;
  name: string;
  nameEn: string;
  sortOrder: number;
  active: boolean;
  version: number;
  pages: EmenuPageAdmin[];
}

export interface EmenuAdmin {
  rules: EmenuRules;
  /** 设置的版本（保存时带回，别人先改过会被拒绝） */
  rulesRev: string;
  rulesUpdatedAt: string | null;
  rulesUpdatedBy: string | null;
  /** 餐饮功能开没开（没开时平板点餐开了也用不了） */
  diningEnabled: boolean;
  categories: EmenuCategoryAdmin[];
  dishes: EmenuDishAdmin[];
  items: EmenuItemOption[];
  tables: { name: string; area: string }[];
  /** 有「点餐平板」岗位的在职账号数、已有点单密码的在职员工数（提示用） */
  tabletAccounts: number;
  pinHolders: number;
  /** 卡片模板（8.1.2）：现在发布的版面里改过的那几块（版面预览照它画；没发布过、没改过为空） */
  templates?: import('./studio').StudioDoc['templates'] | null;
  /** 菜的几种样子（8.1.2 变体）：现在发布的版面里改过的 */
  dishStates?: import('./studio').StudioDoc['dishStates'] | null;
  /** 单独改过的页（8.4.x 元素自由编辑）：现在发布的版面里的 */
  pages?: import('./studio').StudioDoc['pages'] | null;
  /** 新增的版式（2026-12-15）：用它的页照它画 */
  layouts?: import('./studio').StudioDoc['layouts'] | null;
  /** 排页时能选的自定义版式（2026-12-16）：工作台草稿与发布的版面里的；升级前的服务端没有这一项 */
  grids?: EmenuGridChoice[];
}

/** 排页下拉里的一种自定义版式（新建网格或基于 11 种复制/上传）：编号、设计师起的名字、发布了没有（没发布的平板上照编号算的默认样子画） */
export interface EmenuGridChoice {
  key: EmenuCustomLayoutKey;
  name: string;
  published: boolean;
}

/** 电子菜单与菜品图片单张上限（10 MB，迁移 1092 放宽以原样直传高清原图，历史旧图不动） */
export const EMENU_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** 单张图片 Base64 最大字符数（10 MB 经 Base64 编码后约 13.98 MB，留少量余量） */
export const EMENU_IMAGE_BASE64_MAX = Math.ceil((EMENU_MAX_IMAGE_BYTES * 4) / 3) + 64;
/** 电子菜单与菜品图片上传接口的请求体上限（JSON 包装 + Base64） */
export const EMENU_IMAGE_BODY_LIMIT = 15_000_000;
/** 单边最大像素与总像素上限（防止超大解压炸弹撑爆平板内存，同时放行高清相机原图） */
export const EMENU_IMAGE_MAX_SIDE = 16_384;
export const EMENU_IMAGE_MAX_PIXELS = 50_000_000;
/** 电子菜单图片接口原样接收的图片格式 */
export const EMENU_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type EmenuImageMime = (typeof EMENU_IMAGE_MIMES)[number];

/** 图片地址（要登录、要能打开平板点餐或维护电子菜单） */
export const emenuImageUrl = (id: number | null | undefined) => (id ? `/api/emenu/images/${id}` : null);

/** 员工的点单密码状态（不含密码本身） */
export interface OrderPinStatus {
  has: boolean;
  setAt: string | null;
}
