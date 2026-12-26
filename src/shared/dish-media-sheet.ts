// 电子菜单第 E1 批「菜品图文」（店主 2026-12-14 确认，docs/EMENU_MENUS.md 第 4、5 节，MU3、MU4、MU13–MU17、MU27、MU28）：
// 页面与服务端共用的几条规则——
//   · 英文齐的标准（MU14）：英文名必填；平板菜名、小字、介绍、口味标签写了中文的就要有对应的英文；单位用系统自带的英文，不用填；
//   · 长菜名（MU16、MU17）：平板上最多两行，按最窄的「文字陈列」一行约 10 个字算，两行放不下的标红、提醒写「平板上的菜名」；
//   · 图文表的列（导出与上传同一份）、照片文件名怎么对（MU15：SKU 编码或中文菜名，加「-大图」是详情大图）。

import type { DishCopy } from './dishes';

/** 图文表的列：第一列 SKU 编码、第二列菜名（只看，改菜名去菜品管理），后面是中英对照 */
export const DISH_MEDIA_SHEET_COLUMNS = ['SKU 编码', '菜名', '平板上的菜名', '英文名', '菜名后的小字', '小字英文', '介绍', '介绍英文', '口味标签', '口味标签英文', '单位英文'] as const;
export type DishMediaSheetColumn = (typeof DISH_MEDIA_SHEET_COLUMNS)[number];

/** 表里能改的那几列 → 图文里的哪一项 */
export const DISH_MEDIA_SHEET_FIELDS = {
  平板上的菜名: 'menuName',
  英文名: 'nameEn',
  菜名后的小字: 'tagline',
  小字英文: 'taglineEn',
  介绍: 'intro',
  介绍英文: 'introEn',
  口味标签: 'attrs',
  口味标签英文: 'attrsEn',
  单位英文: 'unitEn',
} as const satisfies Partial<Record<DishMediaSheetColumn, string>>;

/** 一格里写几个口味标签时用「/」隔开（中英一样） */
export const DISH_ATTRS_SEPARATOR = '/';
export const splitAttrs = (cell: string): string[] =>
  cell
    .split(/[/／\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
export const joinAttrs = (attrs: readonly string[]): string => attrs.join(DISH_ATTRS_SEPARATOR);

/** 图文里会改的文字（不含图片） */
export interface DishMediaText extends DishCopy {
  nameEn: string;
}

export const DISH_MEDIA_TEXT_LABELS: Record<keyof DishMediaText, string> = {
  menuName: '平板上的菜名',
  nameEn: '英文名',
  tagline: '菜名后的小字',
  taglineEn: '小字英文',
  intro: '介绍',
  introEn: '介绍英文',
  attrs: '口味标签',
  attrsEn: '口味标签英文',
  unitEn: '单位英文',
};

/**
 * 英文还缺哪几项（MU14）：空的是齐了。英文名必填；平板菜名、小字、介绍写了中文的要有英文；口味标签每一个都要有对应的英文。
 * 平板菜名的英文就是英文名（平板菜名只是中文的短名），所以只看英文名。
 */
export function dishEnglishGaps(m: Pick<DishMediaText, 'nameEn' | 'tagline' | 'taglineEn' | 'intro' | 'introEn' | 'attrs' | 'attrsEn'>): string[] {
  const gaps: string[] = [];
  if (!m.nameEn.trim()) gaps.push('英文名');
  if (m.tagline.trim() && !m.taglineEn.trim()) gaps.push('小字英文');
  if (m.intro.trim() && !m.introEn.trim()) gaps.push('介绍英文');
  if (m.attrs.length > m.attrsEn.filter((a) => a.trim()).length) gaps.push('口味标签英文');
  return gaps;
}

// ───────────────────────── 长菜名（MU16、MU17） ─────────────────────────

/** 最窄的版式（文字陈列）一行大约放几个汉字宽 */
export const MENU_NAME_LINE_WIDTH = 10;
export const MENU_NAME_MAX_LINES = 2;

/** 一个字占几个汉字宽：汉字、全角 1，英文字母、数字、半角标点约一半 */
const charWidth = (ch: string) => (/[\u0000-ÿ]/.test(ch) ? 0.55 : 1);
const widthOf = (s: string) => [...s].reduce((w, ch) => w + charWidth(ch), 0);

/**
 * 这段菜名在最窄的版式里占几行（估算）：汉字逐字折行；英文按词折行，一个词比一行还长的照字拆。
 * 只用来提醒「两行放不下」，平板上照样按真实的宽度折行。
 */
export function menuNameLines(text: string, lineWidth = MENU_NAME_LINE_WIDTH): number {
  const t = text.trim();
  if (!t) return 0;
  // 半角的一个词（连同后面的空格）整块放；汉字一个一块
  const tokens = t.match(/[\u0021-\u00ff]+\s*|\s+|[^\u0000-\u00ff]/gu) ?? [t];
  let lines = 1;
  let used = 0;
  for (const tok of tokens) {
    const w = widthOf(tok.trimEnd());
    const full = widthOf(tok);
    if (used > 0 && used + w > lineWidth) {
      lines += 1;
      used = 0;
    }
    if (w > lineWidth) {
      // 一个词比一行还长：照宽度拆
      const more = Math.ceil(w / lineWidth) - 1;
      lines += more;
      used = w - more * lineWidth + (full - w);
      continue;
    }
    used += full;
  }
  return lines;
}

/** 平板上显示的中文名（平板菜名空着用 SKU 菜名） */
export const tabletNameOf = (name: string, menuName: string): string => menuName.trim() || name;

/** 两行放不下的（MU17）：中文看平板上显示的名字，英文看英文名；空的是放得下 */
export function longNameIssues(d: { name: string; menuName: string; nameEn: string }): string[] {
  const out: string[] = [];
  if (menuNameLines(tabletNameOf(d.name, d.menuName)) > MENU_NAME_MAX_LINES) out.push('中文名两行放不下');
  if (menuNameLines(d.nameEn) > MENU_NAME_MAX_LINES) out.push('英文名两行放不下');
  return out;
}

// ───────────────────────── 照片文件名（MU15） ─────────────────────────

export const DETAIL_PHOTO_SUFFIX = '-大图';
export const DISH_PHOTO_EXTENSIONS = /\.(jpe?g|png|webp)$/i;

/** 照片文件名拆成「对哪道菜」（编码或菜名）与「主图还是详情大图」；不是图片的为 null */
export function parsePhotoName(fileName: string): { key: string; slot: 'image' | 'detail' } | null {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  if (!DISH_PHOTO_EXTENSIONS.test(base)) return null;
  const stem = base.replace(DISH_PHOTO_EXTENSIONS, '').trim();
  for (const suffix of [DETAIL_PHOTO_SUFFIX, '－大图', '_大图', ' 大图']) {
    if (stem.endsWith(suffix)) {
      const key = stem.slice(0, -suffix.length).trim();
      return key ? { key, slot: 'detail' } : null;
    }
  }
  return stem ? { key: stem, slot: 'image' } : null;
}

/** 照片太小、平板上会糊（只提示，照样能用）：主图短边不到 480，详情大图短边不到 900 */
export const PHOTO_MIN_EDGE = { image: 480, detail: 900 } as const;

// ───────────────────────── 批量上传（预览 / 生效） ─────────────────────────

/** 一次最多传多少行、多少张照片 */
export const DISH_MEDIA_SHEET_MAX_ROWS = 1000;
export const DISH_MEDIA_MAX_PHOTOS = 300;

export interface DishMediaPhotoInput {
  fileName: string;
  imageId: number;
}

export interface DishMediaChange {
  itemId: number;
  code: string;
  name: string;
  /** 改了哪几项（中文名），含「主图」「详情大图」 */
  fields: string[];
  /** 改完以后英文还缺的（MU14）、名字两行放不下的（MU17）：只提醒 */
  englishGaps: string[];
  longName: string[];
}

export interface DishMediaReject {
  /** 表里第几行；照片为 null */
  row: number | null;
  /** 照片的文件名；表里的行为 null */
  fileName: string | null;
  /** 表里写的编码、菜名（照片是文件名里的那段） */
  key: string;
  message: string;
}

export interface DishMediaSheetPlan {
  changes: DishMediaChange[];
  /** 对不上、整行不收的（MU4：绝不新建 SKU） */
  rejects: DishMediaReject[];
  /** 对上了、但一样没变的道数 */
  unchanged: number;
  /** 预览算出来的摘要：生效时带回来，在锁里重算一遍对不上就拒绝（IMPORT_CHANGED） */
  planHash: string;
}

export interface DishMediaSheetResult {
  changed: number;
  rejected: number;
  replayed: boolean;
}
