// 标准成本卡模板（店主 2026-12-14「成本卡第四次优化」第三条：「导入成本卡表」里内置一套通用标准成本卡模板，加「下载模板」，
// 各部门按模板填好再导入，减少格式错误和返工；docs/COST_CARDS.md 第 13 节）。
// 两个工作表：「成本卡」（标题、说明、表头，几行示例，下面空着填）与「填写说明」。列定义与导入认表同一份（shared/cost-card-import.ts）；
// 示例的菜品名称以「示例」开头，导入时跳过，忘了删也不会导进去。只写表格，不带图片、不连数据库。

import { COST_TEMPLATE_COLUMNS, COST_TEMPLATE_SAMPLE, COST_TEMPLATE_SHEET, COST_TEMPLATE_UNITS } from '@shared/cost-card-import';
import { MAX_CARD_LINES, MAX_CARD_NAME, MAX_ITEM_NAME } from '@shared/cost-cards';
import { colName, type WbCell, type WbSheet } from '../../lib/xlsx';
import { writeWorkbook } from '../../spreadsheets/run';

/** 表头在第几行（1 起）：上面是标题与一行说明 */
const HEADER_ROW = 3;
/** 留给填写的行数（下拉、提示作用到这里） */
const FILL_ROWS = 500;

/** 几行示例（菜品名称以「示例」开头，不导入）：按件、按斤买按克用、按升买按毫升用、按瓶买按毫升用 */
const SAMPLES: (string | number | null)[][] = [
  [`${COST_TEMPLATE_SAMPLE}·番茄炒蛋`, '鸡蛋', 30, '个', 26, 3, '个', '一板 30 个 26 元，用 3 个'],
  [null, '番茄', 1, '斤', 4, 250, '克', '按斤买、按克用；菜品名称空着跟上一行'],
  [null, '食用油', 5, '升', 75, 20, '毫升', '一桶 5 升 75 元'],
  [null, '白糖', 500, '克', 4.5, 10, null, '用量单位空着就跟单位一样（克）'],
  [`${COST_TEMPLATE_SAMPLE}·蜂蜜柠檬茶`, '柠檬', 1, '斤', 8, 50, '克', null],
  [null, '蜂蜜', 500, '瓶', 38, 15, '毫升', '按瓶买、按毫升用：规格填一瓶多少毫升，单位填瓶'],
  [null, '红茶包', 100, '包', 30, 1, '包', null],
];

const NOTES = [
  '一、一行填一样原料。同一道菜的几样原料，菜品名称写成一样的；也可以只在第一行写，下面几行空着，跟着上一行。',
  '二、规格 + 单位：买进来的一份有多少，如 500 克、1 斤、5 升、30 个。规格只填数字，单位从下拉里选。',
  '三、单价（元）：这一份规格的价钱，如 500 克 30 元就填 30。不知道价钱的空着，导入后由外联部在「填单换价」补，以后的成本卡跟着变。',
  '四、用量 + 用量单位：做这道菜用多少。用量单位空着就跟单位一样；克、斤、两、公斤之间，毫升、升之间自动换算。',
  '五、按瓶、包、袋买而按毫升、克用的：规格填一瓶（一包）多少毫升（克），单位填瓶（包），用量单位填毫升（克）。',
  '六、重量、体积、按件不能混着写：单位是克，用量单位就不能写个。',
  `七、菜品名称最多 ${MAX_CARD_NAME} 个字，原料名称最多 ${MAX_ITEM_NAME} 个字，一道菜最多 ${MAX_CARD_LINES} 样原料。原料名称、规格、单价都一样的算同一样原料；同名不同价的，导入时在名字后面加上价钱区分。`,
  `八、菜品名称以「${COST_TEMPLATE_SAMPLE}」开头的行是示例，不会导入，照着填完可以删掉。`,
  '九、填好后在成本卡系统顶栏「导入成本卡表」里选这个文件：先选导到哪个板块、哪个部门，预览核对无误再确认导入。导成那个部门的快捷成本卡，原料建在那个板块。',
  '十、表里有一处不对（规格不是数字、没写单位……）整份不导入，预览里会列出是哪一行，改好后重新选文件。',
];

export function costCardTemplate(): Promise<Buffer> {
  const width = COST_TEMPLATE_COLUMNS.length;
  const last = colName(width - 1);
  const header: WbCell[] = COST_TEMPLATE_COLUMNS.map((c) => ({ v: c.header, style: c.required ? 'required' : 'optional' }));
  const colOf = (key: (typeof COST_TEMPLATE_COLUMNS)[number]['key']) => colName(COST_TEMPLATE_COLUMNS.findIndex((c) => c.key === key));
  const range = (key: (typeof COST_TEMPLATE_COLUMNS)[number]['key']) => `${colOf(key)}${HEADER_ROW + 1}:${colOf(key)}${HEADER_ROW + FILL_ROWS}`;
  const tipOf = (key: (typeof COST_TEMPLATE_COLUMNS)[number]['key']) => COST_TEMPLATE_COLUMNS.find((c) => c.key === key)!;
  const sheet: WbSheet = {
    name: COST_TEMPLATE_SHEET,
    widths: COST_TEMPLATE_COLUMNS.map((c) => c.width),
    rows: [
      { cells: [{ v: '成本卡导入模板', style: 'title' }], height: 30 },
      {
        cells: [{ v: `橙色列必填（单价不知道可以空着），灰色列选填。一行一样原料；菜品名称以「${COST_TEMPLATE_SAMPLE}」开头的是示例，不会导入。详细写法看「填写说明」。`, style: 'note' }],
        height: 32,
      },
      { cells: header, height: 24 },
      ...SAMPLES.map((cells) => ({ cells: cells.map((v): WbCell => ({ v, style: 'body' })) })),
    ],
    merges: [`A1:${last}1`, `A2:${last}2`],
    freezeRows: HEADER_ROW,
    active: true,
    validations: [
      ...(['unit', 'qtyUnit'] as const).map((k) => ({
        sqref: range(k),
        list: [...COST_TEMPLATE_UNITS],
        promptTitle: tipOf(k).header,
        prompt: tipOf(k).tip,
        error: '请从下拉里选单位；按件的东西没有合适的就选「个」或「份」',
      })),
      ...(['dish', 'item', 'size', 'price', 'qty'] as const).map((k) => ({ sqref: range(k), promptTitle: tipOf(k).header, prompt: tipOf(k).tip })),
    ],
  };
  const notes: WbSheet = {
    name: '填写说明',
    widths: [110],
    rows: [{ cells: [{ v: '成本卡导入模板 · 填写说明', style: 'title' }], height: 30 }, ...NOTES.map((v) => ({ cells: [{ v, style: 'body' as const }], height: 34 }))],
  };
  return writeWorkbook([sheet, notes]);
}
