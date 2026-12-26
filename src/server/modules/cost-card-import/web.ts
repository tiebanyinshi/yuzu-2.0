// 成本卡导入的后台页面入口（店主 2026-12-12「正式服不用命令行导成本卡」，docs/COST_CARDS.md 第 12.2 节）：
// ERP「成本卡」页的「导入成本卡表」上传 .xlsx（浏览器里先去掉图片本体），先预览、再生效，与命令行 import-cost-cards 同一套读法与写法（index.ts）。
//   · 权限：「成本卡：全部」（CC37）——导入既建原料（外联部「填单换价」的事），又写选定部门的快捷成本卡；
//   · 部门：默认出品部，页面上可改（同 --dept）；经办人是当前登录的人（代替 --operator）；
//   · 预览只读，列出认出几张卡、原料新建与沿用、价钱怎么来的、快捷成本卡新建 / 换成新卡 / 没变跳过、与表格对不上的几张；
//   · 生效带回预览的摘要（planHash）与操作编号：整份一个事务；同一编号原样重提返回第一次的结果（导入记录 cost_card_imports，迁移 888），
//     内容不同拒绝；查回、确认作废走 ERP 那一套（cost_card_import）；
//   · 老版 .xls 不收：提示在 WPS / Excel 里另存为 .xlsx（CC38）；
//   · 第四次优化（店主 2026-12-14）：可选导到哪个板块（默认餐饮）；「下载模板」下标准成本卡模板（template.ts），导入也认它。
// 锁：操作编号的咨询锁（与「确认作废」串行）→ 其余同命令行（index.ts 文件头）。

import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { COST_IMPORT_MAX_BASE64, COST_IMPORT_XLS_HINT, COST_TEMPLATE_FILE, type CostCardImportPreview, type CostCardImportResult } from '@shared/cost-card-import';
import { COST_BOARDS } from '@shared/cost-cards';
import { ORG_DEPARTMENTS } from '@shared/positions';
import { readSnapshot } from '../../db';
import { guard } from '../../auth/guard';
import { ctxOf, type Deps, type OpContext } from '../../lib/context';
import { conflict, unprocessable } from '../../lib/errors';
import { assertNotFenced, lockOpKey } from '../../lib/fences';
import { hashRequest } from '../../lib/idempotency';
import { withTx } from '../../lib/tx';
import { parse } from '../../lib/validate';
import { XlsxReadError } from '../../lib/xlsx-read';
import { replyXlsx } from '../../lib/replies';
import { erpOpAbandoned } from '../erp-ops';
import { costImportSummary, DEFAULT_IMPORT_BOARD, importByKey, previewCostCardImport, runCostCardImport } from './core';
import { CostImportParseError, readCostCardBook, type RawCard } from './parse';
import { costCardTemplate } from './template';

/** 导入要的权限（CC37）：与「确认作废」那一边（erp-ops 的 cost_card_import）一致 */
export const COST_IMPORT_PERMISSION = 'costcard.all' as const;

const DEPT_KEYS = ORG_DEPARTMENTS.map((d) => d.key) as string[];

const FileInput = z.object({
  fileName: z.string('请选择文件').trim().min(1, '请选择文件').max(200, '文件名太长'),
  xlsxBase64: z.string('请选择 Excel（.xlsx）文件').min(1, '请选择 Excel（.xlsx）文件').max(COST_IMPORT_MAX_BASE64, '文件太大了：请在 WPS 里删掉多余的工作表或图片后另存再导入'),
  /** 导到哪个板块（第四次优化：各部门按标准模板填好再导），默认餐饮；不传的与加这一项以前一样 */
  board: z.enum(COST_BOARDS, '请选板块').default(DEFAULT_IMPORT_BOARD),
  /** 导成哪个部门的快捷成本卡（同命令行 --dept），默认出品部 */
  dept: z
    .string()
    .refine((d) => DEPT_KEYS.includes(d), '请选部门')
    .default('kitchen'),
});
const ApplyInput = FileInput.extend({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  planHash: z.string('请先预览').regex(/^[0-9a-f]{64}$/, '请先预览'),
});

/** 老版 Excel（.xls，OLE 复合文档）的文件头 */
const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

/** 上传的文件读成成本卡（事务外做：解压、读表是计算，不占数据库连接）；老版 .xls、读不出来、认不出表头的直接拒绝 */
function readUpload(f: { fileName: string; xlsxBase64: string }): { raw: RawCard[]; sha256: string; bytes: number } {
  const buf = Buffer.from(f.xlsxBase64, 'base64');
  if (buf.subarray(0, OLE_MAGIC.length).equals(OLE_MAGIC) || /\.xls$/i.test(f.fileName)) throw unprocessable('IMPORT_XLS', COST_IMPORT_XLS_HINT);
  try {
    return { raw: readCostCardBook(buf), sha256: createHash('sha256').update(buf).digest('hex'), bytes: buf.length };
  } catch (e) {
    if (e instanceof CostImportParseError || e instanceof XlsxReadError) throw unprocessable('IMPORT_FILE_INVALID', e.message);
    throw e;
  }
}

/** 预览：只读（一个只读快照里读原料与快捷成本卡），不写任何东西 */
export async function previewCostCardImportWeb(deps: Deps, body: unknown): Promise<CostCardImportPreview> {
  const f = parse(FileInput, body);
  const file = readUpload(f);
  const p = await readSnapshot(deps.sql, (tx) => previewCostCardImport(tx, file.raw, f.dept, file.sha256, f.board));
  const format = file.raw.some((c) => c.template) ? 'template' : 'kitchen';
  return { fileName: f.fileName, fileSha256: file.sha256, bytes: file.bytes, planHash: p.planHash, format, ...costImportSummary(p) };
}

/** 生效：操作编号（咨询锁）→ 同编号导过的原样返回 → 没被确认作废 → 整份写入（锁住以后重新算，与预览的摘要对不上拒绝） */
export async function applyCostCardImportWeb(deps: Deps, body: unknown, ctx: OpContext): Promise<CostCardImportResult> {
  const { clientKey, planHash, ...f } = parse(ApplyInput, body);
  const file = readUpload(f);
  // 板块已经算进预览的摘要（planHash）里，不另进请求摘要：加板块以前发出去、还没结论的原样重提照旧对得上
  const requestHash = hashRequest({ fileSha256: file.sha256, fileName: f.fileName, dept: f.dept, planHash });
  return withTx(deps.sql, async (tx) => {
    await lockOpKey(tx, clientKey);
    const done = await importByKey(tx, clientKey);
    if (done) {
      if (done.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已经用在另一次导入上了，请刷新页面后重新预览');
      return { ...done.record, replayed: true };
    }
    await assertNotFenced(tx, clientKey, 'cost_card_import', erpOpAbandoned);
    const record = await runCostCardImport(tx, deps, file.raw, {
      operatorId: ctx.actor.id,
      board: f.board,
      dept: f.dept,
      fileName: f.fileName,
      sha256: file.sha256,
      clientKey,
      requestHash,
      planHash,
      ip: ctx.ip,
    });
    return { ...record, replayed: false };
  });
}

export function registerCostCardImportRoutes(app: FastifyInstance, deps: Deps) {
  const opts = { preHandler: guard(COST_IMPORT_PERMISSION), bodyLimit: COST_IMPORT_MAX_BASE64 + 64 * 1024 };
  app.post('/api/erp/cost-cards/import/preview', opts, async (req) => previewCostCardImportWeb(deps, req.body));
  app.post('/api/erp/cost-cards/import', opts, async (req) => applyCostCardImportWeb(deps, req.body, ctxOf(req)));
  // 标准成本卡模板（第四次优化）：只读，不连数据库
  app.get('/api/erp/cost-cards/import/template', { preHandler: guard(COST_IMPORT_PERMISSION) }, async (_req, reply) => replyXlsx(reply, COST_TEMPLATE_FILE, costCardTemplate()));
}
