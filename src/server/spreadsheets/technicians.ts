import { csvToTable } from '@shared/csv-read';
import { parseGradeMap, parseTechnicianTableLoose } from '@shared/technician-import';
import { unprocessable } from '../lib/errors';
import { readXlsx, XlsxReadError } from '../lib/xlsx-read';
import type { ImportFile } from './import-sheets';

/** 上传的文件 → 每行的单元格文字（Excel 取第一张工作表） */
function tableOf(f: { csv?: string; xlsxBase64?: string }): string[][] {
  if (f.csv !== undefined) {
    try {
      return csvToTable(f.csv.replace(/^﻿/, ''));
    } catch (error) {
      throw unprocessable('IMPORT_FILE_INVALID', error instanceof Error ? error.message : '文件读不出来');
    }
  }
  let book;
  try {
    book = readXlsx(Buffer.from(f.xlsxBase64!, 'base64'), { maxRow: 5000 });
  } catch (error) {
    if (error instanceof XlsxReadError) throw unprocessable('IMPORT_FILE_INVALID', error.message);
    throw error;
  }
  const sheet = book.sheets[0];
  if (!sheet) throw unprocessable('IMPORT_EMPTY', 'Excel 文件里没有工作表');
  const last = Math.max(0, ...sheet.rows.keys());
  const out: string[][] = [];
  for (let r = 1; r <= last; r += 1) {
    const cells = sheet.rows.get(r);
    const width = cells ? Math.max(0, ...cells.keys()) + 1 : 0;
    out.push(Array.from({ length: width }, (_, c) => cells?.get(c)?.value ?? ''));
  }
  return out;
}

export function readTechnicians(f: ImportFile & { gradeMap: string }) {
  const gradeMap = f.gradeMap ? parseGradeMap(f.gradeMap) : {};
  if (typeof gradeMap === 'string') throw unprocessable('IMPORT_GRADE_MAP', gradeMap);
  return parseTechnicianTableLoose(tableOf(f), { gradeMap });
}
