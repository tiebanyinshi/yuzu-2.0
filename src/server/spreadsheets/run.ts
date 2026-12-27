// 各入口共用一个进程，避免多人同时导表把整台机的内存吃光。只传数据，不传回调、数据库连接或登录信息。
import type { FastifyReply } from 'fastify';
import type { OldStockWay } from '@shared/old-stock';
import type { ColumnMap } from '@shared/bank';
import type { OtaColumnMap } from '@shared/ota';
import { AppError } from '../lib/errors';
import { workerCommand, WorkerError, WorkerProcess } from '../lib/worker-process';
import type { WbName, WbSheet, XlsxSheet } from '../lib/xlsx';
import { XlsxReadError } from '../lib/xlsx-read';
import type { ImportFile, ImportLayout } from './import-sheets';
import type { Result, SheetJob, SheetResult } from './worker';

const worker = new WorkerProcess<SheetJob, SheetResult>({
  label: '表格',
  command: workerCommand(import.meta.url, 'spreadsheet-worker.js'),
  heapMb: 1024,
  loadTimeoutMs: 20_000,
  runTimeoutMs: 45_000,
  idleMs: 60_000,
  queueMax: 3,
  // 客户端普通请求默认 15 秒超时，给后面的处理和回包留时间。
  queueTimeoutMs: 10_000,
});

async function run<T extends SheetJob>(job: T, signal?: AbortSignal): Promise<Result<T['kind']>> {
  let reply: SheetResult;
  try {
    reply = await worker.run(job, signal);
  } catch (e) {
    if (!(e instanceof WorkerError)) throw e;
    // 不把子进程 stderr 返回给员工，也不能把暂时失败当作文件损坏缓存。
    if (e.why === 'busy') throw new AppError(503, 'SHEET_BUSY', '同时处理的表格太多，请稍后再试');
    throw new AppError(503, 'SHEET_UNAVAILABLE', '表格处理没有完成，请稍后重试或分成小表');
  }
  if (reply.kind === 'invalid') throw new XlsxReadError(reply.message);
  if (reply.kind === 'error') throw new AppError(reply.status, reply.code, reply.message, reply.details);
  if (reply.kind !== job.kind) throw new Error('表格处理结果类型不符');
  return reply.value as Result<T['kind']>;
}

/** 仅用于只读下载。请求体收完不代表下载已结束，听回复一侧的断开。未处理的下载可撤，不能用来取消写入。 */
export function downloadSignal(reply: Pick<FastifyReply, 'raw'>): AbortSignal {
  const ctl = new AbortController();
  const gone = () => {
    if (!reply.raw.writableFinished) ctl.abort(new AppError(499, 'CLIENT_CLOSED', '请求已取消'));
  };
  if (reply.raw.destroyed) gone();
  else reply.raw.once('close', gone);
  return ctl.signal;
}

export const writeXlsx = (sheet: XlsxSheet, signal?: AbortSignal) => run({ kind: 'write', args: [sheet] }, signal);
export const writeWorkbook = (sheets: WbSheet[], names: WbName[] = [], signal?: AbortSignal) => run({ kind: 'workbook', args: [sheets, names] }, signal);
export const previewTrainingFile = (file: Buffer) => run({ kind: 'training', args: [file] });
export const previewBoardFile = (file: Buffer, day: string, { id, name, code }: { id: number; name: string; code: string }) => run({ kind: 'board', args: [file, day, { id, name, code }] });
export const readMenuFile = ({ fileName, csv, xlsxBase64 }: { fileName: string; csv?: string; xlsxBase64?: string }, timeZone: string, firstDate?: string) =>
  run({
    kind: 'menu',
    args: [
      { fileName, csv, xlsxBase64 },
      { timeZone, firstDate, now: new Date() },
    ],
  });
export const readPayrollFile = (xlsxBase64: string) => run({ kind: 'payroll', args: [{ xlsxBase64 }] });
export const readMaterialFile = ({ csv, xlsxBase64, mediaKey }: { csv?: string; xlsxBase64?: string; mediaKey?: string }) => run({ kind: 'material', args: [{ csv, xlsxBase64, mediaKey }] });
export const readImportFile = ({ csv, xlsxBase64 }: ImportFile, layout: ImportLayout = {}) => run({ kind: 'import', args: [{ csv, xlsxBase64 }, layout] });

type ReaderInput<K extends 'catalog' | 'cost' | 'technicians'> = Extract<SheetJob, { kind: K }>['args'][0];

export const readCostFile = ({ fileName, xlsxBase64 }: ReaderInput<'cost'>) => run({ kind: 'cost', args: [{ fileName, xlsxBase64 }] });
export const readCatalogFile = ({ fileName, xlsxBase64, mode, sheet }: ReaderInput<'catalog'>) => run({ kind: 'catalog', args: [{ fileName, xlsxBase64, mode, sheet }] });
export const readTechnicianFile = ({ csv, xlsxBase64, gradeMap }: ReaderInput<'technicians'>) => run({ kind: 'technicians', args: [{ csv, xlsxBase64, gradeMap }] });
export const readCategoryFile = ({ csv, xlsxBase64 }: ImportFile) => run({ kind: 'categories', args: [{ csv, xlsxBase64 }] });
export const readLedgerFile = ({ csv, xlsxBase64 }: ImportFile) => run({ kind: 'ledger', args: [{ csv, xlsxBase64 }] });
export const readOldStockFile = ({ csv, xlsxBase64 }: ImportFile, way: OldStockWay) => run({ kind: 'oldStock', args: [{ csv, xlsxBase64 }, way] });
export const readSupplierFile = ({ csv, xlsxBase64 }: ImportFile) => run({ kind: 'suppliers', args: [{ csv, xlsxBase64 }] });
export const readDrinkFile = ({ csv, xlsxBase64 }: ImportFile) => run({ kind: 'drinks', args: [{ csv, xlsxBase64 }] });
export const readDishFile = ({ csv, xlsxBase64 }: ImportFile) => run({ kind: 'dishes', args: [{ csv, xlsxBase64 }] });
export const readTableFile = ({ csv, xlsxBase64 }: ImportFile) => run({ kind: 'tables', args: [{ csv, xlsxBase64 }] });
export const readShopImageFile = (xlsxBase64: string) => run({ kind: 'shopImages', args: [xlsxBase64] });
export const readRoomPriceFile = ({ csv, xlsxBase64 }: ImportFile) => run({ kind: 'roomPrices', args: [{ csv, xlsxBase64 }] });
export const readEquipmentFile = ({ csv, xlsxBase64 }: ImportFile, layout: 'devices' | 'printers') => run({ kind: 'equipment', args: [{ csv, xlsxBase64 }, layout] });
export const readStatementFile = ({ csv, xlsxBase64, columnMap }: ImportFile & { columnMap?: ColumnMap }, saved: ColumnMap) =>
  run({ kind: 'statement', args: [{ csv, xlsxBase64 }, columnMap, saved] });
export const readOrdersFile = ({ csv, xlsxBase64, columnMap }: ImportFile & { columnMap?: OtaColumnMap }, saved: OtaColumnMap) =>
  run({ kind: 'orders', args: [{ csv, xlsxBase64 }, columnMap, saved] });

/** 开事务前等读表结束。同一编号的重提或作废仍优先按锁内结果答复，只有第一次办理才取出内容或抛出读表错误。 */
export async function prepareImport<T>(file: Promise<T>): Promise<() => T> {
  try {
    const contents = await file;
    return () => contents;
  } catch (error) {
    return () => {
      throw error;
    };
  }
}

export const stopSheetWorker = () => worker.stop();
