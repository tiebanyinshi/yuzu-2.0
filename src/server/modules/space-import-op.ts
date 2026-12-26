// 按表格导入（空间台账、房型、桌台、价格表、台位）与按数量新建、加床位的写入，共用的几步：认操作编号、认门店、有问题整份不写。
// 操作编号都记成 space_import 这一类；锁的顺序是编号最先，再到各自的台账、房型、分区锁。

import type { Tx } from '../db';
import { conflict, unprocessable } from '../lib/errors';
import { lockOpKey } from '../lib/fences';
import { currentStoreId } from '../lib/store-context';

/** 提交时在哪家门店：切了店再重提的拒绝，不写进另一家店；升级前的页面不带 */
export function assertImportStore(storeId: number | undefined) {
  if (storeId !== undefined && storeId !== currentStoreId()) throw conflict('STORE_MISMATCH', '这次导入是在另一家门店提交的：请切回原来的门店再查回或重提');
}

/**
 * 同一个操作编号排队：原样重提返回原来那次的记录编号；换了内容拒绝（retry 写请人怎么重来）；没做过返回 null。
 * hashes 是算同一份内容的摘要。确认作废过的编号晚到也不写入，由调用方接着 assertNotFenced
 */
export async function priorSpaceImport(tx: Tx, key: string, hashes: readonly string[], retry = '该操作编号已用于另一次导入，请刷新页面后重新选择文件'): Promise<number | null> {
  await lockOpKey(tx, key);
  const [seen] = await tx<{ opType: string; requestHash: string; refId: number }[]>`SELECT op_type, request_hash, ref_id FROM idempotency_keys WHERE key = ${key}`;
  if (!seen) return null;
  if (seen.opType !== 'space_import' || !hashes.includes(seen.requestHash)) throw conflict('IDEMPOTENCY_CONFLICT', retry);
  return Number(seen.refId);
}

/** 有问题的整份不写：提示里写前 3 处，全部的在 details 里 */
export function refuseImportIssues(issues: { row: number; message: string }[], unit: '行' | '处' = '处') {
  if (!issues.length) return;
  const head = issues.slice(0, 3).map((i) => `第 ${i.row} 行 ${i.message}`);
  throw unprocessable('IMPORT_INVALID', `有 ${issues.length} ${unit}要先改好才能导入：${head.join('；')}`, { issues });
}
