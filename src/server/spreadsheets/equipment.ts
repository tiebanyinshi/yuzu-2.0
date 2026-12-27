// 设备统计与出单机配置都可以一份文件多张表。只回传每张的表名、表头、原行号与单元格。
import { isDeviceSheetHeader, MAX_DEVICE_SHEET_ROWS, type DeviceSheetInputSheet } from '@shared/device-sheet';
import { isPrinterConfigHeader, MAX_PRINTER_CONFIG_ROWS } from '@shared/printer-config';
import { unprocessable } from '../lib/errors';
import { readSheets } from '../lib/sheet-read';
import type { ImportFile } from './import-sheets';

function readDevices(f: ImportFile) {
  const sheets = readSheets(f, { findHeader: isDeviceSheetHeader });
  // 《出单机配置表》也有「设备名称」「型号」两列，不拦的话会当成统计表每行登记一台，IP、MAC、档口全丢（#874）
  if (sheets.some((s) => isPrinterConfigHeader(s.header))) {
    throw unprocessable('IMPORT_WRONG_SHEET', '这是《出单机配置表》：请在「设备 → 导入」的「出单机配置表」里导入。在这里导只会登记设备，不填 IP、不绑档口');
  }
  if (!sheets.some((s) => isDeviceSheetHeader(s.header))) {
    throw unprocessable('IMPORT_COLUMNS', '没找到表头：要有「设备名称」，还要有「台数」或「型号」（门店的《电子设备统计表》：序号、设备名称、设备类别、品牌、型号、台数……）');
  }
  const total = sheets.reduce((n, s) => n + s.rows.length, 0);
  if (total > MAX_DEVICE_SHEET_ROWS) throw unprocessable('IMPORT_TOO_MANY', `一次最多读 ${MAX_DEVICE_SHEET_ROWS} 行，这份有 ${total} 行，请分成几份`);
  return sheets;
}

function readPrinters(f: ImportFile) {
  // 如果没有出单机表头，要提示是否选成了设备统计表。找表头时一起认，避免把同一份文件解压两遍。
  let deviceHeader = false;
  const sheets = readSheets(f, {
    findHeader: (cells) => {
      deviceHeader ||= isDeviceSheetHeader(cells);
      return isPrinterConfigHeader(cells);
    },
  }).filter((s) => isPrinterConfigHeader(s.header));
  if (sheets.length === 0) {
    if (deviceHeader) throw unprocessable('IMPORT_WRONG_SHEET', '这是《电子设备统计表》：请在「按表格导入」里导入');
    throw unprocessable('IMPORT_COLUMNS', '没找到表头：要有「当前IP」，还要有「设备编号」「设备名称」「档口名称」之一，请照模板填');
  }
  const total = sheets.reduce((n, s) => n + s.rows.length, 0);
  if (total > MAX_PRINTER_CONFIG_ROWS) throw unprocessable('IMPORT_TOO_MANY', `一次最多读 ${MAX_PRINTER_CONFIG_ROWS} 行，这份有 ${total} 行，请分成几份`);
  return sheets;
}

export function readEquipment(f: ImportFile, layout: 'devices' | 'printers'): DeviceSheetInputSheet[] {
  const sheets = layout === 'devices' ? readDevices(f) : readPrinters(f);
  return sheets.map(({ name, header, rows }) => ({ name, header, rows: rows.map(({ row, cells }) => ({ row, cells })) }));
}
