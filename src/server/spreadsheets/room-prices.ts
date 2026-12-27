// 《房间价格表》和「单间设置」在同一份工作簿。只解压一次，透传行号和原始文件摘要，电子表格里没填的规则在锁内另算。
import { ROOM_SETTINGS_SHEET } from '@shared/room-groups';
import { isRoomPriceTableHeader } from '@shared/room-price-table';
import { openExcel, readSheet, type Sheet } from '../lib/sheet-read';
import type { ImportFile } from './import-sheets';

export function readRoomPrices(file: ImportFile): { prices: Sheet; settings: Sheet | null } {
  const options = { findHeader: isRoomPriceTableHeader, anySheet: true };
  if (file.csv !== undefined) return { prices: readSheet(file, options), settings: null };
  const excel = openExcel(file.xlsxBase64!);
  const prices = excel.first(options);
  const hasSettings = excel.names.includes(ROOM_SETTINGS_SHEET);
  const settings = hasSettings ? excel.first({ sheetName: ROOM_SETTINGS_SHEET, findHeader: (cells) => cells.includes('房号') && cells.includes('显示名'), headerScan: 5 }) : null;
  return { prices, settings };
}
