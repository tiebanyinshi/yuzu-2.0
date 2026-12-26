// 导入物品分类表（docs/DEPT_ASSETS.md 第 3.1 节）。认两种版式：
//   · 门店《SKU 录入》表里的「分类字典」（店主 2026-12-26，现在的规则）：大类写成「01 餐饮食材」一格，小类码、小类名称、常见物品、归类说明；
//     小类名称空着的是留着以后用的备用码，跳过；文件里前面还有「SKU录入」等别的表，按表头找到分类那张；
//   · 两行合并表头的（大类编码、大类名称、小类编码、小类名称、具体释义、包含内容）：也是下载模板的版式。
// 编码前常有不换行空格，数字格式的丢了前面的 0，大类只在第一行写、下面合并着，都认。
// 预览只读；写入时在锁里照同一份代码重算，摘要对不上回 IMPORT_CHANGED，一行都不用改回 IMPORT_NOTHING。按编码更新或新建，表里没有的不动，不删。
// 下载的模板就是现在的分类表（多一列「管法」），改完直接导回来。

import { createHash } from 'node:crypto';
import {
  CATEGORY_CODE_RE,
  CATEGORY_IMPORT_MAX_ROWS,
  DEFAULT_MANAGE_MODE,
  MANAGE_MODE_LABELS,
  MANAGE_MODES,
  majorCodeOf,
  type CategoryImportPreview,
  type CategoryImportRow,
  type ManageMode,
  type MaterialCategory,
} from '@shared/material-categories';
import type { Db } from '../../db';
import { unprocessable } from '../../lib/errors';
import { readSheet, type Sheet } from '../../lib/sheet-read';
import { buildWorkbook, type WbStyle } from '../../lib/xlsx';
import { listMaterialCategories } from './categories';
import { categoryTextProblem } from './category-write';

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

export interface CategoryWrite {
  id: number | null;
  code: string;
  majorName: string;
  name: string;
  definition: string;
  contents: string;
  manageMode: ManageMode;
}
export interface CategoryPlan {
  preview: Omit<CategoryImportPreview, 'fileName'>;
  /** 要写的：新建的 id 为空；大类改名连表里没有的那几行一起改 */
  writes: CategoryWrite[];
}

/** 有大类、小类列的那一行；同一份文件里一行一样东西的表（SKU 录入）也有这几列，不是分类表 */
const isHeader = (cells: string[]) =>
  cells.some((c) => fieldOf(c) === 'code' || fieldOf(c) === 'majorCode' || /^(存货)?[大小]类$/.test(squeeze(c))) && !cells.some((c) => /^(SKU编码|(商品|物品|物料)名称|品名)$/i.test(squeeze(c)));

/** 预览与写入用同一份：写入时在锁里再算一次 */
export async function planCategoryImport(db: Db, f: { csv?: string; xlsxBase64?: string }): Promise<CategoryPlan> {
  const sheet = readSheet(f, { findHeader: isHeader, headerScan: 12, anySheet: true });
  const { lines, spare } = readLines(sheet);
  if (!lines.length) throw unprocessable('IMPORT_EMPTY', '文件里没有要导入的小类');
  if (lines.length > CATEGORY_IMPORT_MAX_ROWS) throw unprocessable('IMPORT_TOO_LARGE', `一份文件最多 ${CATEGORY_IMPORT_MAX_ROWS} 行`);
  const existing = await listMaterialCategories(db, { withInactive: true });
  const byCode = new Map(existing.map((c) => [c.code, c]));
  const majorOf = new Map(existing.map((c) => [majorCodeOf(c.code), c.majorName]));
  // 大类的名字：表里写了的照表（同一个大类写了两个名字的，后面那行有问题），没写的照现在的
  const sheetMajor = new Map<string, { name: string; row: number }>();
  const seen = new Map<string, number>();
  for (const l of lines) {
    const major = majorCodeOf(l.code);
    // 编码写错的行不算：不然「大类 01、小类 0201」这样一行会把大类 02 改了名
    if (l.majorName && !l.problems.length) {
      const first = sheetMajor.get(major);
      if (!first) sheetMajor.set(major, { name: l.majorName, row: l.row });
      else if (first.name !== l.majorName) l.problems.push(`大类 ${major} 在第 ${first.row} 行叫「${first.name}」，这一行叫「${l.majorName}」`);
    }
    if (l.code && CATEGORY_CODE_RE.test(l.code)) {
      if (seen.has(l.code)) l.problems.push(`小类编码 ${l.code} 与第 ${seen.get(l.code)} 行重复`);
      else seen.set(l.code, l.row);
    }
  }
  const nameOfMajor = (code: string) => sheetMajor.get(majorCodeOf(code))?.name ?? majorOf.get(majorCodeOf(code)) ?? '';
  // 表里没写管法的新小类：跟同一个大类现在最多的那种，没有就按消耗
  const modeOfMajor = (code: string): ManageMode => {
    const same = existing.filter((c) => majorCodeOf(c.code) === majorCodeOf(code));
    const best = MANAGE_MODES.map((m) => ({ m, n: same.filter((c) => c.manageMode === m).length })).sort((a, b) => b.n - a.n)[0]!;
    return best.n ? best.m : DEFAULT_MANAGE_MODE;
  };
  const rows: CategoryImportRow[] = [];
  const issues: CategoryImportPreview['issues'] = [];
  const writes: CategoryWrite[] = [];
  const planned = new Set<string>();
  const notices: string[] = spare ? [`有 ${spare} 个小类码还没写名称（备用的），先跳过；要用时在表里写上名称再导，或点「新增小类」`] : [];
  const short = (s: string) => (s.length > 12 ? `${s.slice(0, 12)}…` : s || '空着');
  for (const l of lines) {
    const majorName = nameOfMajor(l.code);
    if (!majorName) l.problems.push('大类名称空着');
    const tooLong = majorName && l.name ? categoryTextProblem(majorName, l.name) : null;
    if (tooLong) l.problems.push(tooLong);
    if (l.problems.length) {
      issues.push({ row: l.row, label: [l.code, l.name].filter(Boolean).join(' '), message: l.problems.join('；') });
      continue;
    }
    planned.add(l.code);
    const cur = byCode.get(l.code);
    const next: CategoryWrite = {
      id: cur?.id ?? null,
      code: l.code,
      majorName,
      name: l.name,
      definition: l.definition ?? cur?.definition ?? '',
      contents: l.contents ?? cur?.contents ?? '',
      manageMode: l.mode ?? cur?.manageMode ?? modeOfMajor(l.code),
    };
    const changes = cur ? changesOf(cur, next, short) : [];
    rows.push({ row: l.row, code: l.code, majorName, name: l.name, manageMode: next.manageMode, action: cur ? (changes.length ? 'update' : 'unchanged') : 'create', changes });
    if (!cur || changes.length) writes.push(next);
    if (cur && !cur.active) notices.push(`${l.code} ${l.name} 现在是停用的，导入以后照旧停用`);
  }
  // 大类改了名：同一个大类里表上没有的小类也跟着改（一个大类只有一个名字）
  for (const [major, { name }] of sheetMajor) {
    const old = majorOf.get(major);
    if (!old || old === name) continue;
    const rest = existing.filter((c) => majorCodeOf(c.code) === major && !planned.has(c.code));
    notices.push(`大类 ${major} 从「${old}」改成「${name}」${rest.length ? `，表里没有的 ${rest.length} 个小类也跟着改` : ''}`);
    for (const c of rest) {
      const bad = categoryTextProblem(name, c.name);
      if (bad) throw unprocessable('CATEGORY_NAME_TOO_LONG', `大类 ${major} 改成「${name}」以后，「${c.code} ${c.name}」放不下：${bad}`);
      writes.push({ id: c.id, code: c.code, majorName: name, name: c.name, definition: c.definition, contents: c.contents, manageMode: c.manageMode });
    }
  }
  const renamed = writes
    .filter((w) => w.id !== null)
    .filter((w) => {
      const cur = byCode.get(w.code)!;
      return cur.name !== w.name || cur.majorName !== w.majorName;
    });
  const [n] = renamed.length ? await db<{ n: number }[]>`SELECT count(*)::int AS n FROM materials WHERE category_id = ANY(${renamed.map((w) => w.id!)}::bigint[])` : [{ n: 0 }];
  const digest = createHash('sha256').update(JSON.stringify({ writes, issues })).digest('hex');
  return {
    writes,
    preview: {
      rowCount: lines.length,
      rows,
      issues,
      notices,
      createCount: rows.filter((r) => r.action === 'create').length,
      updateCount: rows.filter((r) => r.action === 'update').length,
      unchangedCount: rows.filter((r) => r.action === 'unchanged').length,
      materialCount: Number(n!.n),
      digest,
    },
  };
}

function changesOf(cur: MaterialCategory, next: CategoryWrite, short: (s: string) => string): string[] {
  const out: string[] = [];
  if (cur.majorName !== next.majorName) out.push(`大类：${cur.majorName} → ${next.majorName}`);
  if (cur.name !== next.name) out.push(`名称：${cur.name} → ${next.name}`);
  if (cur.manageMode !== next.manageMode) out.push(`管法：${MANAGE_MODE_LABELS[cur.manageMode]} → ${MANAGE_MODE_LABELS[next.manageMode]}`);
  if (cur.definition !== next.definition) out.push(`释义：${short(next.definition)}`);
  if (cur.contents !== next.contents) out.push(`包含内容：${short(next.contents)}`);
  return out;
}

/** 现在的分类表（与门店那份同样的版式，多一列「管法」）：改完导回来 */
export function categoryWorkbook(list: readonly MaterialCategory[]): Buffer {
  const cell = (v: string, style: WbStyle) => ({ v, style });
  const merges = ['A1:G1', 'A2:B2', 'C2:D2', 'E2:E3', 'F2:F3', 'G2:G3'];
  return buildWorkbook([
    {
      name: '物品分类',
      widths: [10, 14, 10, 16, 40, 48, 10],
      freezeRows: 3,
      active: true,
      merges,
      rows: [
        { height: 24, cells: [cell('物品分类表', 'title')] },
        {
          cells: [cell('大类', 'required'), cell('', 'required'), cell('小类', 'required'), cell('', 'required'), cell('具体释义', 'optional'), cell('包含内容', 'optional'), cell('管法', 'optional')],
        },
        { cells: [cell('编码', 'required'), cell('名称', 'required'), cell('编码', 'required'), cell('名称', 'required'), cell('', 'optional'), cell('', 'optional'), cell('', 'optional')] },
        ...list.map((c) => ({ cells: [majorCodeOf(c.code), c.majorName, c.code, c.name, c.definition, c.contents, MANAGE_MODE_LABELS[c.manageMode]].map((v) => cell(v, 'body')) })),
      ],
    },
  ]);
}
