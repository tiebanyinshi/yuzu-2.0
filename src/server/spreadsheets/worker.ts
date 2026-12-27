// 只做表格计算。权限、查库、写审计和缓存都在主进程里。不把工作簿的整棵解析树送回去。
import type { BoardBreakdown } from '@shared/board-preview';
import { readImportSheet, readMaterialSheet, readPayrollSheet } from './import-sheets';
import { readCatalog, readCostCards } from './catalog-imports';
import { readTechnicians } from './technicians';
import { readCategories } from './inventory/category';
import { readLedger } from './inventory/ledger';
import { readOldStockTable } from './inventory/old-stock';
import { readSuppliers } from './inventory/suppliers';
import { readDrinkSheet, readTables, readDishSheet } from './dining';
import { readShopImages } from './shop-images';
import { readRoomPrices } from './room-prices';
import { readEquipment } from './equipment';
import { readStatement, readOrders } from './mapped-imports';
import { AppError } from '../lib/errors';
import { serveWorker } from '../lib/worker-process';
import { buildWorkbook, buildXlsx } from '../lib/xlsx';
import { XlsxReadError } from '../lib/xlsx-read';
import { previewBoard } from '../modules/board-preview';
import { parseMenuFile } from './canteen/menu-sheet';
import { trainingPreview } from './training-preview';
import { checkReadResult } from './result-limit';

// 每个操作只在这里登记一次。进程两边的参数、返回值都取自实际函数，新增读表也自动受回传上限保护。
const handlers = {
  write: buildXlsx,
  workbook: buildWorkbook,
  training: trainingPreview,
  payroll: readPayrollSheet,
  cost: readCostCards,
  catalog: readCatalog,
  technicians: readTechnicians,
  import: readImportSheet,
  categories: readCategories,
  ledger: readLedger,
  oldStock: readOldStockTable,
  suppliers: readSuppliers,
  drinks: readDrinkSheet,
  dishes: readDishSheet,
  tables: readTables,
  shopImages: readShopImages,
  roomPrices: readRoomPrices,
  equipment: readEquipment,
  statement: readStatement,
  orders: readOrders,
  material: readMaterialSheet,
  menu: parseMenuFile,
  board(file: Buffer, day: string, store: Parameters<typeof previewBoard>[2]) {
    let parts: BoardBreakdown | undefined;
    const summary = previewBoard(file, day, store, (p) => {
      parts = p;
    });
    return { summary, parts };
  },
};

type Kind = keyof typeof handlers;
type Input<K extends Kind> = Parameters<(typeof handlers)[K]>;
export type Result<K extends Kind> = ReturnType<(typeof handlers)[K]>;
export type SheetJob = { [K in Kind]: { kind: K; args: Input<K> } }[Kind];
export type SheetResult =
  | { kind: Kind; value: Result<Kind> }
  | { kind: 'invalid'; message: string }
  | { kind: 'error'; code: string; status: number; message: string; details?: Record<string, unknown> };

function execute<K extends Kind>(kind: K, args: Input<K>): Result<K> {
  const operations: { [P in Kind]: (...values: Input<P>) => Result<P> } = handlers;
  return operations[kind](...args);
}

function calculate({ kind, args }: SheetJob): SheetResult {
  try {
    const value = execute(kind, args);
    if (kind !== 'write' && kind !== 'workbook') checkReadResult(value);
    return { kind, value };
  } catch (e) {
    if (e instanceof XlsxReadError) return { kind: 'invalid', message: e.message };
    if (e instanceof AppError) return { kind: 'error', status: e.status, code: e.code, message: e.message, details: e.details };
    throw e;
  }
}

serveWorker<SheetJob, SheetResult>(async () => calculate);
