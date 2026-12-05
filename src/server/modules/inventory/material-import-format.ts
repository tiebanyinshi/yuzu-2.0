// 物料导入认哪几种表（8.3.60，店主 2026-12-05「导入需要支持我上面发的三种表格的导入识别」，docs/ERP_V11.md 第 4.3 节）：
//   · 原来的模板（编码、名称、库存单位……一行表头）；
//   · SCM 商品分类明细（标题、说明两行在上，表头「新物品编号、物资大类、物资子类、原物品编号、物品名称、单位、年采购单价……」）；
//   · 物资编码总表 / SKU 编码清单（标题在上、第一列空着，表头「SCM物品编号、物品名称、单位、采购状态、物资大类、物资子类、使用对象……」）。
// 表头按别名认（全角半角括号、斜杠、空格不计较），在每张工作表的前 12 行里找「编码 + 名称」都有的那一行；
// 有「物资大类 / 物资子类」的按 SCM 格式读：分类 = 大类/子类，备注拼上使用对象、采购状态、区域、用途，编码是 10 位数字（Excel 吃掉了前面的 0 就补回来）。
// 只做纯函数，不碰数据库。

/** 规范名 → 表头里可能的写法 */
const ALIASES: Record<string, string[]> = {
  编码: ['编码', '新物品编号', 'SCM物品编号', '物品编号', '物料编码', 'SCM编码'],
  原编码: ['原物品编号', '原编码', '原物料编码'],
  名称: ['名称', '物品名称', '物料名称', '商品名称'],
  库存单位: ['库存单位', '单位'],
  '参考价（元）': ['参考价（元）', '参考价', '年采购单价', '采购单价', '单价'],
  大类: ['物资大类', '大类'],
  子类: ['物资子类', '子类'],
  使用对象: ['使用对象'],
  采购状态: ['采购状态'],
  区域: ['区域／项目', '区域', '项目'],
  用途: ['用途及复核事项', '用途'],
  处理结果: ['处理结果', '编码处理'],
  分类: ['分类'],
  规格: ['规格'],
  小数位: ['小数位'],
  采购单位: ['采购单位'],
  换算: ['换算'],
  默认供应商编码: ['默认供应商编码'],
  低库存提醒: ['低库存提醒'],
  条形码: ['条形码'],
  库位: ['库位'],
  管效期: ['管效期'],
  保质期天数: ['保质期天数'],
  备注: ['备注'],
};

/** 表头规范化：去空格、全角括号与斜杠换半角、去掉必填的星号 */
export const normHeader = (s: string) =>
  s
    .replace(/[\s*＊]/g, '')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/／/g, '/')
    .toUpperCase();

const NORM_ALIASES = Object.fromEntries(Object.entries(ALIASES).map(([k, v]) => [k, v.map(normHeader)]));

/** 这一行是不是表头：编码、名称两列都认得出 */
export const isMaterialHeader = (cells: string[]) => {
  const set = new Set(cells.map(normHeader));
  return NORM_ALIASES['编码']!.some((a) => set.has(a)) && NORM_ALIASES['名称']!.some((a) => set.has(a));
};

export interface MaterialSheetFormat {
  /** scm：带物资大类 / 子类的三种表；plain：原来的模板 */
  kind: 'scm' | 'plain';
  /** 规范名 → 列号（没有的不在里面） */
  col: Map<string, number>;
  /** 这一列在文件里有没有 */
  has: (name: string) => boolean;
}

/** 认表头：每个规范名取别名表里最靠前、文件里有的那一列（「新物品编号」比「原物品编号」先认作编码） */
export function materialFormat(header: string[]): MaterialSheetFormat {
  const normed = header.map(normHeader);
  const col = new Map<string, number>();
  for (const [name, aliases] of Object.entries(NORM_ALIASES)) {
    for (const a of aliases) {
      const i = normed.indexOf(a);
      if (i >= 0) {
        col.set(name, i);
        break;
      }
    }
  }
  const kind = col.has('大类') || col.has('子类') ? 'scm' : 'plain';
  // SCM 明细表的「分类」列写的是 B / C（员工用 / 顾客用），不是物料分类
  if (kind === 'scm' && !col.has('使用对象') && col.has('分类')) col.set('使用对象', col.get('分类')!);
  if (kind === 'scm') col.delete('分类');
  return { kind, col, has: (name) => col.has(name) };
}

/** SCM 编码是 10 位数字：Excel 当成数字存、吃掉了前面的 0 的补回来 */
export const scmCode = (code: string) => (/^\d{1,9}$/.test(code) ? code.padStart(10, '0') : code);

/** 年采购单价这类带很多位小数的元，四舍五入到分（只用整数算，不用浮点数）；不是数返回 undefined */
export function roundYuanToCents(text: string): number | undefined {
  const t = text.replace(/[¥￥元,，\s]/g, '');
  const m = /^(\d+)(?:\.(\d*))?$/.exec(t);
  if (!m) return undefined;
  const frac = (m[2] ?? '').padEnd(3, '0');
  const cents = Number(m[1]) * 100 + Number(frac.slice(0, 2)) + (Number(frac[2]) >= 5 ? 1 : 0);
  return Number.isSafeInteger(cents) ? cents : undefined;
}

const USER_LABEL: Record<string, string> = { B: '员工用', C: '顾客用' };

/** SCM 格式的分类：大类/子类 */
export const scmCategory = (major: string, minor: string) => [major, minor].filter(Boolean).join('/');

/** SCM 格式的备注：使用对象、采购状态、区域、用途、备注，用「；」连起来，最多 200 字 */
export function scmNote(parts: { user: string; status: string; area: string; purpose: string; note: string }): string {
  const user = USER_LABEL[parts.user.toUpperCase()] ?? parts.user;
  const out = [user, parts.status, parts.area && `区域：${parts.area}`, parts.purpose, parts.note].filter(Boolean).join('；');
  return out.length > 200 ? `${out.slice(0, 199)}…` : out;
}
