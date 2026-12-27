import { CATEGORY_CODE_RE, CATEGORY_IMPORT_MAX_ROWS, MANAGE_MODE_LABELS, MANAGE_MODES, majorCodeOf, type ManageMode } from '@shared/material-categories';
import { unprocessable } from '../../lib/errors';
import { readSheet, type Sheet } from '../../lib/sheet-read';
import type { ImportFile } from '../import-sheets';

type Field = 'majorCode' | 'majorName' | 'code' | 'name' | 'definition' | 'contents' | 'mode';

/** 去掉所有空白（含不换行空格、零宽空格） */
const squeeze = (s: string) => s.replace(/[\s\u00a0\u200b\ufeff]+/g, '');
const tidy = (s: string) => s.replace(/[\u00a0\u200b\ufeff]/g, ' ').trim();

function fieldOf(label: string): Field | null {
  const t = squeeze(label);
  // 表头上面的说明文字也会提到「大类」「编码」，长的不是列名
  if (t.length > 12) return null;
  const isCode = /编码|代码|编号|码$/.test(t);
  if (/大类/.test(t)) return isCode ? 'majorCode' : /名称/.test(t) || t.endsWith('大类') ? 'majorName' : null;
  if (/小类|子类/.test(t)) return isCode ? 'code' : /名称/.test(t) || /[小子]类$/.test(t) ? 'name' : null;
  if (/释义|定义|归类说明/.test(t)) return 'definition';
  if (/包含|内容|常见物品/.test(t)) return 'contents';
  if (/管法/.test(t)) return 'mode';
  return null;
}

/** 表头一行或两行（合并的上一行写「存货大类」、下一行写「编码」「名称」）：拼成每一列是什么 */
function columnsOf(sheet: Sheet): { col: Map<Field, number>; rows: Sheet['rows'] } {
  const collect = (labels: string[]) => {
    const col = new Map<Field, number>();
    labels.forEach((l, i) => {
      const f = fieldOf(l);
      if (f && !col.has(f)) col.set(f, i);
    });
    return col;
  };
  const complete = (col: Map<Field, number>) => col.has('code') && col.has('name');
  const one = collect(sheet.header);
  const second = sheet.rows[0];
  const isSecond = !!second && second.cells.some((c) => /编码|名称|编号|代码/.test(squeeze(c))) && !second.cells.some((c) => /^\d{1,4}$/.test(squeeze(c)));
  if (complete(one) && !isSecond) return { col: one, rows: sheet.rows };
  if (isSecond) {
    let group = '';
    const labels = second.cells.map((sub, i) => {
      const top = squeeze(sheet.header[i] ?? '');
      if (top) group = top;
      else if (!squeeze(sub)) return '';
      return squeeze(sub) ? `${group}${squeeze(sub)}` : top;
    });
    const two = collect(labels);
    if (complete(two)) return { col: two, rows: sheet.rows.slice(1) };
    if (complete(one)) return { col: one, rows: sheet.rows.slice(1) };
  }
  throw unprocessable('IMPORT_HEADER', '认不出表头：要有「小类编码」「小类名称」两列（还认大类编码、大类名称、具体释义、包含内容、管法）。可以先下载现在的分类表照着改');
}

interface Line {
  row: number;
  code: string;
  majorName: string;
  name: string;
  /** null = 表里没有这一列，已有的保持原样 */
  definition: string | null;
  contents: string | null;
  mode: ManageMode | null;
  problems: string[];
}

/** 大类编码和名称写在一格里的：「01 餐饮食材」 */
const MAJOR_IN_ONE = /^(\d{2})[\s、.．-]*(\D.*)$/;

function readLines(sheet: Sheet): { lines: Line[]; spare: number } {
  const { col, rows } = columnsOf(sheet);
  let major = '';
  let majorName = '';
  const out: Line[] = [];
  /** 只有编码、别的都空着的：留着以后用的备用码 */
  let spare = 0;
  for (const r of rows) {
    const cell = (f: Field) => (col.has(f) ? tidy(r.cells[col.get(f)!] ?? '') : '');
    const inOne = col.has('majorCode') ? null : MAJOR_IN_ONE.exec(cell('majorName'));
    const rawMajor = inOne ? inOne[1]! : squeeze(cell('majorCode'));
    // 换了大类：名称这一行没写就先空着，不沿用上一个大类的
    if (rawMajor && rawMajor.padStart(2, '0') !== major) {
      major = rawMajor.padStart(2, '0');
      majorName = '';
    }
    if (cell('majorName')) majorName = inOne ? inOne[2]!.trim() : cell('majorName');
    const rawCode = squeeze(cell('code'));
    const name = cell('name');
    // 表尾的备注、只写了大类的行：不是小类，不算
    if (!rawCode && !name) continue;
    if (!name && !cell('definition') && !cell('contents')) {
      spare += 1;
      continue;
    }
    const problems: string[] = [];
    // 0101 存成数字是 101；小类编码只写后两位的接在大类后面
    const code = /^\d{1,2}$/.test(rawCode) && major ? `${major}${rawCode.padStart(2, '0')}` : rawCode.padStart(4, '0');
    if (!rawCode) problems.push('小类编码空着');
    else if (!CATEGORY_CODE_RE.test(code)) problems.push(`小类编码「${rawCode}」要是 4 位数字`);
    else if (major && majorCodeOf(code) !== major) problems.push(`小类编码 ${code} 的前两位和大类编码 ${major} 对不上`);
    if (!name) problems.push('小类名称空着');
    if (name.includes('/') || majorName.includes('/')) problems.push('名称里不能有「/」');
    const definition = col.has('definition') ? cell('definition') : null;
    const contents = col.has('contents') ? cell('contents') : null;
    if ((definition?.length ?? 0) > 300) problems.push('具体释义最多 300 个字');
    if ((contents?.length ?? 0) > 500) problems.push('包含内容最多 500 个字');
    const modeText = squeeze(cell('mode'));
    const mode = modeText ? (MANAGE_MODES.find((m) => MANAGE_MODE_LABELS[m] === modeText) ?? null) : null;
    if (modeText && !mode) problems.push(`管法「${modeText}」只能写 ${MANAGE_MODES.map((m) => MANAGE_MODE_LABELS[m]).join('、')}`);
    out.push({ row: r.row, code, majorName, name, definition, contents, mode, problems });
  }
  return { lines: out, spare };
}

/** 有大类、小类列的那一行；同一份文件里一行一样东西的表（SKU 录入）也有这几列，不是分类表 */
const isHeader = (cells: string[]) =>
  cells.some((c) => fieldOf(c) === 'code' || fieldOf(c) === 'majorCode' || /^(存货)?[大小]类$/.test(squeeze(c))) && !cells.some((c) => /^(SKU编码|(商品|物品|物料)名称|品名)$/i.test(squeeze(c)));

export function readCategories(f: ImportFile) {
  const sheet = readSheet(f, { findHeader: isHeader, headerScan: 12, anySheet: true });
  const { lines, spare } = readLines(sheet);
  if (!lines.length) throw unprocessable('IMPORT_EMPTY', '文件里没有要导入的小类');
  if (lines.length > CATEGORY_IMPORT_MAX_ROWS) throw unprocessable('IMPORT_TOO_LARGE', `一份文件最多 ${CATEGORY_IMPORT_MAX_ROWS} 行`);
  return { lines, spare };
}
