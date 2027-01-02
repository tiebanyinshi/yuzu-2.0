// 水吧饮品的规格、温度、糖度与自定义标签（店主 2026-12-15，2027-01-02 扩展自定义规格组、制作标签与基础容量规格，docs/WATER_DRINKS.md）。
//
// 不另建规格表：温度、糖度与自定义规格组/制作标签全部落到现有的做法模型（dish_methods、dish_method_groups），
// 点单、出品单、杯贴、加价与服务端核对全走同一套（@shared/dishes 的 methodChoiceProblem）。
// 基础容量规格（如 550ml、330ml/瓶）单独存 service_items.dish_spec（迁移 1207），不与平板英文必填小字冲突。
// 纯规则，不连库：编辑弹窗、菜品表上传与服务端核对共用。

import { parseYuan } from './money';
import { MAX_DISH_METHOD_GROUP_LENGTH, MAX_DISH_METHOD_GROUPS, MAX_DISH_METHOD_LENGTH, MAX_DISH_METHOD_PRICE, MAX_DISH_METHODS, type DishMethodGroup, type DishMethodOption } from './dishes';

/** 两项固定主配置，固定这个先后（点单时先温度、后糖度，再自定义规格组与自定义制作标签） */
export const WATER_FIELDS = [
  { key: 'temp', group: '温度' },
  { key: 'sugar', group: '糖度' },
] as const;
export type WaterField = (typeof WATER_FIELDS)[number]['key'];
export const WATER_GROUP: Record<WaterField, string> = { temp: '温度', sugar: '糖度' };
const WATER_GROUP_NAMES: readonly string[] = WATER_FIELDS.map((f) => f.group);
export const isWaterGroup = (name: string): boolean => WATER_GROUP_NAMES.includes(name);

/** 一项最多几种（温度、糖度与自定义组各自；一道菜的做法一共最多 MAX_DISH_METHODS 种） */
export const MAX_WATER_CHOICES = 10;

/** 常用的基础规格/容量快捷胶囊（点一下填入 dish_spec） */
export const WATER_SPEC_PRESETS = ['350ml', '450ml', '500ml', '550ml', '650ml', '700ml', '330ml'] as const;

/** 温度、糖度常用的整组快捷写法（店里别的饮品用过的排在前面） */
export const WATER_PRESETS: Record<WaterField, readonly string[]> = {
  temp: ['正常冰/少冰/少少冰/去冰', '冰沙', '冷/热', '热', '冷'],
  sugar: ['正常糖/少糖/少少糖/无糖（不推荐）', '无糖'],
};

/** 温度、糖度单个选项快捷勾选胶囊（点一下加入或取消，例如仅热饮只点「热」） */
export const WATER_OPTION_CHIPS: Record<WaterField, readonly string[]> = {
  temp: ['正常冰', '少冰', '少少冰', '去冰', '常温', '热', '冰沙', '冷'],
  sugar: ['正常糖', '七分糖', '五分糖', '少糖', '少少糖', '无糖', '无糖（不推荐）'],
};

/** 常用的自定义单选规格组模板（弹窗一键添加，再按需增删选项或改加价） */
export const WATER_CUSTOM_GROUP_TEMPLATES: readonly { name: string; required: boolean; choices: string }[] = [
  { name: '杯型', required: true, choices: '中杯/大杯' },
  { name: '奶底', required: true, choices: '鲜奶/燕麦奶/椰乳' },
  { name: '茶底', required: true, choices: '乌龙/茉莉绿茶/红茶' },
  { name: '浓度', required: false, choices: '标准/浓一点/淡一点' },
  { name: '奶油顶', required: false, choices: '要奶油/去奶油' },
];

/** 常用的自定义制作标签（不分组，点单可多选，直接印在出品单与杯贴上） */
export const WATER_TAG_CHIPS = ['去奶盖', '少珍珠', '不要吸管', '分装', '双份浓缩', '不加糖浆'] as const;

/** 一种选法：名字与加价（分） */
export interface WaterChoice {
  name: string;
  price: number;
}

/** 隔开几种的写法：「/」（店主的表）、顿号、逗号、分号、竖线；换行与空格另算，见 splitChoices */
const SEPARATORS = /[/／、,，;；|｜]+/;
const PLUS_START = /^[+＋]/;
const PLUS_END = /[+＋]$/;

/**
 * 切成一种一段：「/」「、」这些一定隔开；空格也隔开，只是加号两边的不算（「热 + 2」「热+ ¥2」是一种）。
 * 逐段拼回、不用会回溯的正则（CodeQL：一长串空格时「\s*[+]\s*」要平方的时间）
 */
function splitChoices(text: string): string[] {
  const parts: string[] = [];
  for (const chunk of text.split(SEPARATORS)) {
    const words = chunk.split(/\s+/).filter(Boolean);
    words.forEach((w, i) => {
      if (i > 0 && (PLUS_START.test(w) || PLUS_END.test(words[i - 1]!))) parts[parts.length - 1] += w;
      else parts.push(w);
    });
  }
  return parts;
}

/** 一种的写法：名字，后面可以跟「+2」「＋¥2.5」「+2元」（切好的一段里没有空格） */
const ONE = /^(.+?)(?:[+＋]¥?([0-9０-９]+(?:[.．][0-9０-９]{1,2})?)元?)?$/;
/** 名字里不能留的：冒号（表里分组的写法）与加号 */
const BAD_NAME = /[:：+＋]/;
/** 组名里不能留的：标点、括号、斜杠与空格（与服务端 GroupInput 一致） */
const BAD_GROUP_NAME = /[，,、;；/\s+＋:：（）()]/;

const yuanText = (cents: number) => (cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2));

/** 一格的标准写法：「正常冰/少冰/热+2」；没有为空 */
export const waterChoicesText = (list: readonly WaterChoice[]): string => list.map((c) => (c.price > 0 ? `${c.name}+${yuanText(c.price)}` : c.name)).join('/');

export type WaterParse = { ok: true; choices: WaterChoice[]; text: string } | { ok: false; message: string };

/**
 * 读一格：「正常冰/少冰/少少冰/去冰」「冷 / 热+2」。空着（或只写「无」「不设」）= 这杯不设这一项。
 * label 是这一项的名字（「温度」「糖度」或自定义组名），写进出错的话里
 */
export function parseWaterChoices(raw: string, label: string): WaterParse {
  const text = raw.trim();
  if (text === '' || ['无', '不设', '没有', '-', '—'].includes(text)) return { ok: true, choices: [], text: '' };
  const choices: WaterChoice[] = [];
  for (const part of splitChoices(text)) {
    const m = ONE.exec(part);
    const name = (m?.[1] ?? part).trim();
    if (!name || BAD_NAME.test(name)) return { ok: false, message: `${label}「${part}」看不懂：几种用「/」隔开，要加价的写「热+2」` };
    if (name.length > MAX_DISH_METHOD_LENGTH) return { ok: false, message: `${label}「${name}」太长了：一种最多 ${MAX_DISH_METHOD_LENGTH} 个字` };
    let price = 0;
    if (m?.[2] !== undefined) {
      const cents = parseYuan(m[2]);
      if (cents === null || cents > MAX_DISH_METHOD_PRICE) return { ok: false, message: `${label}「${part}」的加价不对（最多加 ¥${MAX_DISH_METHOD_PRICE / 100}）` };
      price = cents;
    }
    if (choices.some((c) => c.name === name)) return { ok: false, message: `${label}里「${name}」写了两次` };
    choices.push({ name, price });
  }
  if (choices.length > MAX_WATER_CHOICES) return { ok: false, message: `${label}最多 ${MAX_WATER_CHOICES} 种（写了 ${choices.length} 种）` };
  return { ok: true, choices, text: waterChoicesText(choices) };
}

/**
 * 切换一格里的单个选项（弹窗勾选胶囊用）：
 * 已有则去掉，没有则加到末尾；若当前框里的文字有语法错误返回 null（不破坏用户未输完的内容）。
 */
export function toggleWaterChoice(raw: string, name: string, label: string): string | null {
  const parsed = parseWaterChoices(raw, label);
  if (!parsed.ok) return null;
  const exists = parsed.choices.some((c) => c.name === name);
  const next = exists ? parsed.choices.filter((c) => c.name !== name) : [...parsed.choices, { name, price: 0 }];
  if (!exists && next.length > MAX_WATER_CHOICES) return null;
  return waterChoicesText(next);
}

/** 一杯饮品现在的做法拆开：温度、糖度两项，和别的自定义规格组 / 制作标签 */
export interface WaterSplit {
  temp: WaterChoice[];
  sugar: WaterChoice[];
  /** 温度、糖度以外的自定义规格组与不分组制作标签 */
  others: { options: DishMethodOption[]; groups: DishMethodGroup[] };
}

export function splitWater(options: readonly DishMethodOption[], groups: readonly DishMethodGroup[]): WaterSplit {
  const of = (g: string) => options.filter((o) => o.group === g && groups.some((x) => x.name === g)).map((o) => ({ name: o.name, price: o.price }));
  const isWater = (o: DishMethodOption) => isWaterGroup(o.group) && groups.some((x) => x.name === o.group);
  return {
    temp: of(WATER_GROUP.temp),
    sugar: of(WATER_GROUP.sugar),
    // 组名叫温度、糖度却没有这一组的（不该有）当不分组
    others: { options: options.filter((o) => !isWater(o)).map((o) => (isWaterGroup(o.group) ? { ...o, group: '' } : o)), groups: groups.filter((g) => !isWaterGroup(g.name)) },
  };
}

/** 现在的温度、糖度写法（菜品表两格、编辑弹窗两栏） */
export const waterTextOf = (options: readonly DishMethodOption[], groups: readonly DishMethodGroup[]): Record<WaterField, string> => {
  const s = splitWater(options, groups);
  return { temp: waterChoicesText(s.temp), sugar: waterChoicesText(s.sugar) };
};

/**
 * 温度、糖度以外的自定义规格组与制作标签写成一格（水吧饮品表「自定义规格」列）：
 *   「杯型（必选）：中杯/大杯+4；奶底：鲜奶/燕麦奶+3；去奶盖/不要吸管」；没有为空
 */
export function waterExtraText(options: readonly DishMethodOption[], groups: readonly DishMethodGroup[]): string {
  const { others } = splitWater(options, groups);
  const segs: string[] = [];
  for (const g of others.groups) {
    const list = others.options.filter((o) => o.group === g.name);
    if (!list.length) continue;
    segs.push(`${g.name}${g.required ? '（必选）' : ''}：${waterChoicesText(list)}`);
  }
  const loose = others.options.filter((o) => !o.group || !others.groups.some((g) => g.name === o.group));
  if (loose.length) segs.push(waterChoicesText(loose));
  return segs.join('；');
}

export type WaterExtraParse = { ok: true; groups: DishMethodGroup[]; options: DishMethodOption[]; text: string } | { ok: false; message: string };

/**
 * 读「自定义规格」一格（水吧饮品表用）：
 *   · 多段用「；」「;」或换行隔开；
 *   · 带「：」「:」的是一组单选规格，组名后带「（必选）」「(必选)」为必选，如「杯型（必选）：中杯/大杯+4」；
 *   · 不带冒号的是可多选的自定义制作标签，如「去奶盖/不要吸管/双份浓缩+5」；
 *   · 空着、「无」「不设」「-」= 没有自定义规格与标签。
 */
export function parseWaterExtraSpecs(raw: string): WaterExtraParse {
  const text = raw.trim();
  if (text === '' || ['无', '不设', '没有', '-', '—'].includes(text)) return { ok: true, groups: [], options: [], text: '' };
  const groups: DishMethodGroup[] = [];
  const options: DishMethodOption[] = [];
  const seenOpts = new Map<string, string>();
  const segments = text
    .split(/[;；\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const seg of segments) {
    const colon = seg.search(/[:：]/);
    if (colon >= 0) {
      const head = seg.slice(0, colon).trim();
      const body = seg.slice(colon + 1).trim();
      const reqMatch = /^(.+?)(?:（必选）|\(必选\))$/.exec(head);
      const groupName = (reqMatch ? reqMatch[1]! : head).trim();
      const required = Boolean(reqMatch);
      if (!groupName) return { ok: false, message: `自定义规格「${seg}」缺少组名` };
      if (isWaterGroup(groupName)) return { ok: false, message: `「${groupName}」请填在前面的「${groupName}」列里，不要写在「自定义规格」` };
      if (groupName.length > MAX_DISH_METHOD_GROUP_LENGTH) return { ok: false, message: `规格组「${groupName}」太长了：组名最多 ${MAX_DISH_METHOD_GROUP_LENGTH} 个字` };
      if (BAD_GROUP_NAME.test(groupName)) return { ok: false, message: `规格组「${groupName}」里不要带标点、括号或空格` };
      if (groups.some((g) => g.name === groupName)) return { ok: false, message: `自定义规格里「${groupName}」组写了两次` };
      const parsed = parseWaterChoices(body, groupName);
      if (!parsed.ok) return parsed;
      if (parsed.choices.length === 0) return { ok: false, message: `规格组「${groupName}」后面至少写一个选项` };
      groups.push({ name: groupName, required });
      for (const c of parsed.choices) {
        const dup = seenOpts.get(c.name);
        if (dup !== undefined) return { ok: false, message: dup === groupName ? `「${c.name}」写了两次` : `「${c.name}」在${dup}和${groupName}里都有：一种只能写在一处` };
        seenOpts.set(c.name, groupName);
        options.push({ name: c.name, group: groupName, price: c.price });
      }
    } else {
      const parsed = parseWaterChoices(seg, '自定义标签');
      if (!parsed.ok) return parsed;
      for (const c of parsed.choices) {
        const dup = seenOpts.get(c.name);
        if (dup !== undefined) return { ok: false, message: dup === '自定义标签' ? `自定义标签里「${c.name}」写了两次` : `「${c.name}」在${dup}和自定义标签里都有：一种只能写在一处` };
        seenOpts.set(c.name, '自定义标签');
        options.push({ name: c.name, group: '', price: c.price });
      }
    }
  }
  if (groups.length > MAX_DISH_METHOD_GROUPS) return { ok: false, message: `做法与规格最多分 ${MAX_DISH_METHOD_GROUPS} 组` };
  if (options.length > MAX_DISH_METHODS) return { ok: false, message: `自定义规格和标签加起来最多 ${MAX_DISH_METHODS} 种（现在 ${options.length} 种）` };
  return { ok: true, groups, options, text: waterExtraText(options, groups) };
}

export type WaterMerge = { ok: true; options: DishMethodOption[]; groups: DishMethodGroup[] } | { ok: false; message: string };

/**
 * 换上新的温度、糖度（以及可选的自定义规格/标签 others；没给的项照原样）。
 * 温度、糖度排在前面且填了的一律必选（点单页、吧台默认选第一个）；别的规格组与自定义标签接在后面。
 * 一道菜的做法最多 MAX_DISH_METHODS 种、做法组最多 MAX_DISH_METHOD_GROUPS 组，同一个名字只能在一处。
 */
export function mergeWater(
  current: { options: readonly DishMethodOption[]; groups: readonly DishMethodGroup[] },
  next: Partial<Record<WaterField, readonly WaterChoice[]>> & { others?: { options: readonly DishMethodOption[]; groups: readonly DishMethodGroup[] } },
): WaterMerge {
  const now = splitWater(current.options, current.groups);
  const options: DishMethodOption[] = [];
  const groups: DishMethodGroup[] = [];
  for (const f of WATER_FIELDS) {
    const list = next[f.key] ?? now[f.key];
    if (list.length === 0) continue;
    // 没换的那一项照原来的必选设置（老饮品在通用编辑框里设过「不必选」的不动）；换了的一律必选
    const was = current.groups.find((g) => g.name === f.group);
    groups.push({ name: f.group, required: next[f.key] === undefined && was ? was.required : true });
    options.push(...list.map((c) => ({ name: c.name, group: f.group, price: c.price })));
  }
  const rest = next.others ?? now.others;
  for (const g of rest.groups) {
    if (isWaterGroup(g.name)) return { ok: false, message: `自定义规格不能叫「${g.name}」：请直接填在上面的「${g.name}」栏里` };
    if (groups.some((x) => x.name === g.name)) return { ok: false, message: `规格组「${g.name}」重复了` };
    const list = rest.options.filter((o) => o.group === g.name);
    if (list.length === 0) return { ok: false, message: `规格组「${g.name}」里还没有选项：请至少写一个，或者去掉这一组` };
    groups.push({ name: g.name, required: g.required });
    options.push(...list.map((o) => ({ name: o.name, group: g.name, price: o.price })));
  }
  for (const o of rest.options) {
    if (!o.group) options.push({ name: o.name, group: '', price: o.price });
  }
  const seen = new Map<string, string>();
  for (const o of options) {
    const where = o.group || '其他做法';
    const dup = seen.get(o.name);
    if (dup !== undefined) return { ok: false, message: dup === where ? `「${o.name}」写了两次` : `「${o.name}」在${dup}和${where}里都有：一种只能写在一处` };
    seen.set(o.name, where);
  }
  if (options.length > MAX_DISH_METHODS) return { ok: false, message: `一杯饮品的温度、糖度和别的做法加起来最多 ${MAX_DISH_METHODS} 种（现在 ${options.length} 种）` };
  if (groups.length > MAX_DISH_METHOD_GROUPS) return { ok: false, message: `做法最多分 ${MAX_DISH_METHOD_GROUPS} 组` };
  return { ok: true, options, groups };
}

/** 编辑弹窗里「常用」那几个：店里别的饮品用过的（用得多的在前），再接上 WATER_PRESETS 里没出现过的；最多 limit 个 */
export function waterPresetsOf(used: readonly string[], field: WaterField, limit = 5): string[] {
  const counts = new Map<string, number>();
  for (const t of used) if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
  const fromShop = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  return [...new Set([...fromShop, ...WATER_PRESETS[field]])].slice(0, limit);
}
