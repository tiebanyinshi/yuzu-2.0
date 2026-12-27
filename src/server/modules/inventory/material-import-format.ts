// 物料导入认哪几种表（8.3.60，店主 2026-12-05「导入需要支持我上面发的三种表格的导入识别」，docs/ERP_V11.md 第 4.3 节）：
//   · 原来的模板（编码、名称、库存单位……一行表头）；
//   · SCM 商品分类明细（标题、说明两行在上，表头「新物品编号、物资大类、物资子类、原物品编号、物品名称、单位、年采购单价……」）；
//   · 门店《SKU 录入》表（店主 2026-12-26，现在的模板）：有「建档小类」和「流水号」（或「领用单位」）的，按它的必填选填逐行核对（material-import-sku.ts）；
//   · 物资编码总表 / SKU 编码清单（标题在上、第一列空着，表头「SCM物品编号、物品名称、单位、采购状态、物资大类、物资子类、使用对象……」）。
// 表头按别名认（全角半角括号、斜杠、空格不计较），在每张工作表的前 12 行里找「编码 + 名称」都有的那一行；
// 有「物资大类 / 物资子类」的按 SCM 格式读：分类 = 大类/子类，备注拼上使用对象、采购状态、区域、用途，编码是数字（Excel 吃掉了前面的 0 就补回来）。
// 店主 2026-12-10（docs/ERP_SUPPLY_1209.md 第 14 节）：SKU 维护与物料档案合一，编码列的表头可能是 SCM 编码、商品编码、货号……都认；
// 表里有两列以上像编码的，列出来让导入的人定哪一列当 SKU 编码（就是物料编码）、哪一列记原编码或条形码、哪一列不导。
// 店主 2026-12-11（ES28「SKU 物料信息导入」）：表里还可以带供应商报价几列，同一行一并建报价（material-import.ts）。
// 只做纯函数，不碰数据库。

import type { MaterialCodeChoice, MaterialCodeColumn, MaterialCodeRole, MaterialSheetKind } from '@shared/inventory';
import type { ManageMode } from '@shared/material-categories';

/** 文件里一行能改到物料上的值；null = 文件里没写，建新物料按默认、更新已有的保持原样 */
export interface ImportPatch {
  category: string | null;
  specification: string | null;
  inventoryUnit: string | null;
  decimals: number | null;
  purchaseUnit: string | null;
  purchaseFactorMilli: number | null;
  refPriceCents: number | null;
  defaultSupplierId: number | null;
  lowStockMilli: number | null;
  expiryTracked: boolean | null;
  shelfLifeDays: number | null;
  location: string | null;
  barcode: string | null;
  note: string | null;
  // 下面几项只有《SKU 录入》表有
  brand: string | null;
  issueUnit: string | null;
  issueFactorMilli: number | null;
  categoryId: number | null;
  /** undefined = 没写；null = 写了、和小类的管法一样 */
  manageMode: ManageMode | null | undefined;
  active: boolean | null;
}
export interface ImportLine {
  row: number;
  code: string;
  oldCode: string;
  name: string;
  patch: ImportPatch;
  problems: string[];
  warnings: string[];
  /** 这一行写了报价（供应商、单价等任一格）：按规范名取格子；没写的为 null（ES28） */
  quoteCell: ((name: string) => string) | null;
  /** SCM 表「处理结果：待确认」、新编号还没定、先用原物品编号导入的行（店主 2026-12-11，ES35）：备注记「新编号待确认」 */
  pendingCode: boolean;
  /** 《SKU 录入》表的行：要新建、或已有的换了小类时，在哪个小类里接着编号（店主 2026-12-27，ES79、DA83）；没写小类、小类不对的、别的表是 null */
  numberIn: { id: number; code: string; name: string } | null;
}

/** 规范名 → 表头里可能的写法 */
const ALIASES: Record<string, string[]> = {
  编码: ['编码', '新物品编号', 'SCM物品编号', 'SCM编码', 'SCM编号', '物品编号', '物品编码', '物料编码', '物料编号', 'SKU编码', 'SKU编号', '商品编码', '商品编号', '存货编码', '存货编号', '货号'],
  原编码: ['原物品编号', '原编码', '原物料编码', '旧编码', '旧物品编号'],
  名称: ['名称', '物品名称', '物料名称', '商品名称', 'SKU名称', '存货名称', '品名'],
  库存单位: ['库存单位', '单位'],
  '参考价（元）': ['参考价（元）', '参考价', '年采购单价', '采购单价', '参考采购价', '单价'],
  大类: ['物资大类', '大类'],
  子类: ['物资子类', '子类'],
  使用对象: ['使用对象'],
  采购状态: ['采购状态'],
  区域: ['区域／项目', '区域', '项目'],
  用途: ['用途及复核事项', '用途'],
  处理结果: ['处理结果', '编码处理'],
  分类: ['分类', '建档小类'],
  // 门店《SKU 录入》表（material-import-sku.ts）
  建档大类: ['建档大类'],
  建档小类: ['建档小类'],
  流水号: ['流水号'],
  领用单位: ['领用单位'],
  领用换算: ['领用换算'],
  品牌: ['品牌'],
  管理类型: ['管理类型'],
  启用状态: ['启用状态'],
  默认供应商: ['默认供应商'],
  常用部门: ['常用部门'],
  默认仓库: ['默认仓库'],
  是否可售: ['是否可售'],
  库存上限: ['库存上限'],
  '采购周期（天）': ['采购周期（天）', '采购周期'],
  最小采购量: ['最小采购量'],
  会计科目: ['会计科目'],
  调整大类: ['调整大类'],
  调整小类: ['调整小类'],
  规格: ['规格', '规格型号'],
  小数位: ['小数位'],
  采购单位: ['采购单位'],
  换算: ['换算', '采购换算'],
  默认供应商编码: ['默认供应商编码'],
  低库存提醒: ['低库存提醒', '安全库存'],
  条形码: ['条形码', '条码', '商品条码', '条码号'],
  库位: ['库位'],
  管效期: ['管效期', '管理效期'],
  保质期天数: ['保质期天数', '保质期（天）'],
  备注: ['备注'],
  // SKU 物料信息导入（店主 2026-12-11，ES28）：同一行带这一家供应商的报价，列名同商城 SKU 导入模板（shop-quote-row.ts 按这些规范名读）。
  // 「单价」「采购单价」照旧是参考价；报价的单价要写「未税单价」
  供应商编码: ['供应商编码', '供应商编号', '报价供应商编码'],
  供应商名称: ['供应商名称', '报价供应商'],
  '未税单价（元）': ['未税单价（元）', '未税单价', '报价（元）', '报价单价', '供应商报价'],
  '税率（%）': ['税率（%）', '税率'],
  起订量: ['起订量', '最小起订量'],
  '交期（天）': ['交期（天）', '交期'],
  '运费（元）': ['运费（元）', '运费'],
  价格有效期至: ['价格有效期至', '报价有效期至', '有效期至'],
  适用门店: ['适用门店'],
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

/** 这一行是不是表头：名称和编码（或建档小类）两列都认得出 */
export const isMaterialHeader = (cells: string[]) => {
  const set = new Set(cells.map(normHeader));
  const has = (name: string) => NORM_ALIASES[name]!.some((a) => set.has(a));
  // 《SKU 录入》表的编码由系统编，没有编码那一列也认
  return has('名称') && (has('编码') || has('建档小类'));
};

export interface MaterialSheetFormat {
  /** sku：门店《SKU 录入》表；scm：带物资大类 / 子类的三种表；plain：原来的模板 */
  kind: MaterialSheetKind;
  /** 规范名 → 列号（没有的不在里面） */
  col: Map<string, number>;
  /** 这一列在文件里有没有 */
  has: (name: string) => boolean;
}

/** 编码列的三种用途对应的规范名 */
const ROLE_NAME: Record<MaterialCodeRole, string> = { code: '编码', oldCode: '原编码', barcode: '条形码' };

/** 表头里像编码的列：按名字猜用途（SKU 编码、原编码、条形码），按列的先后排 */
export function codeColumns(header: string[], rows: { cells: string[] }[] = []): MaterialCodeColumn[] {
  const out: MaterialCodeColumn[] = [];
  header.forEach((h, index) => {
    const n = normHeader(h);
    const suggested = (Object.keys(ROLE_NAME) as MaterialCodeRole[]).find((role) => NORM_ALIASES[ROLE_NAME[role]]!.includes(n));
    if (!suggested) return;
    const samples = rows
      .map((r) => (r.cells[index] ?? '').trim())
      .filter(Boolean)
      .slice(0, 3);
    out.push({ index, header: h.trim(), samples, suggested });
  });
  return out;
}

/** 两列以上都像 SKU 编码：要导入的人选（「新物品编号 + 原物品编号」这种按名字分得清的不算） */
export const codeChoiceNeeded = (cols: MaterialCodeColumn[]) => cols.filter((c) => c.suggested === 'code').length > 1;

/** 按名字猜的用途：SKU 编码取第一列像编码的，原编码、条形码各取第一列 */
export function suggestedChoice(cols: MaterialCodeColumn[]): MaterialCodeChoice | null {
  const first = (role: MaterialCodeRole) => cols.find((c) => c.suggested === role)?.index ?? null;
  const code = first('code');
  return code === null ? null : { code, oldCode: first('oldCode'), barcode: first('barcode') };
}

/** 导入的人选的用途核一遍：都要是表里像编码的列、一列只能一种用途；不对返回原因 */
export function choiceProblem(cols: MaterialCodeColumn[], choice: MaterialCodeChoice): string | null {
  const ok = new Set(cols.map((c) => c.index));
  const picked = [choice.code, choice.oldCode, choice.barcode].filter((i): i is number => i !== null);
  if (picked.some((i) => !ok.has(i))) return '选的列不是表里的编码列，请重新预览';
  if (new Set(picked).size !== picked.length) return '同一列只能选一种用途';
  return null;
}

/**
 * 认表头：每个规范名取别名表里最靠前、文件里有的那一列（「新物品编号」比「原物品编号」先认作编码）；
 * 给了 choice（导入的人选的编码列用途）的，编码、原编码、条形码三列照它，没选的那两种不导
 */
export function materialFormat(header: string[], choice?: MaterialCodeChoice | null): MaterialSheetFormat {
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
  if (choice) {
    for (const role of Object.keys(ROLE_NAME) as MaterialCodeRole[]) {
      const i = choice[role];
      if (i === null) col.delete(ROLE_NAME[role]);
      else col.set(ROLE_NAME[role], i);
    }
  }
  const kind = col.has('建档小类') && (col.has('流水号') || col.has('领用单位')) ? 'sku' : col.has('大类') || col.has('子类') ? 'scm' : 'plain';
  // SCM 明细表的「分类」列写的是 B / C（员工用 / 顾客用），不是物料分类
  if (kind === 'scm' && !col.has('使用对象') && col.has('分类')) col.set('使用对象', col.get('分类')!);
  if (kind === 'scm') col.delete('分类');
  return { kind, col, has: (name) => col.has(name) };
}

/**
 * Excel 当成数字存、吃掉了前面的 0 的补回来：现在的编码 8 位（7 位的补成 8 位），原来 SCM 表的 10 位（9 位和更短的补成 10 位）。
 * 大类从 01 起，两种都只会少一个 0，分得清
 */
export const scmCode = (code: string) => (/^\d{7,8}$/.test(code) ? code.padStart(8, '0') : /^\d{1,9}$/.test(code) ? code.padStart(10, '0') : code);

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
