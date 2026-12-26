// 合同的接口（v0.7.31，docs/CONTRACTS.md）：前缀 /api/erp/contracts，跟 ERP「合同」模块的开关走（模块关着时一律拒绝）。
// 查看要「查看合同」，维护要「维护合同」，审批（同意、退回）与审批中心一样要能用审批中心；能不能审某一级看审批规则。

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CONTRACT_CATEGORIES, type ContractMeta } from '@shared/contracts';
import { guardAny } from '../../auth/guard';
import { readSnapshot } from '../../db';
import type { Deps, Actor } from '../../lib/context';
import { todayIn } from '../../lib/dates';
import { notFound } from '../../lib/errors';
import { idParam, parse } from '../../lib/validate';
import { replyOnce } from '../../lib/replies';
import { readFile } from '../inventory';
import {
  actOnChange,
  actOnContract,
  actOnSeal,
  addFile,
  archiveContract,
  createChange,
  createContract,
  createSeal,
  removeFile,
  resubmitSeal,
  signContract,
  submitChange,
  submitContract,
  terminateContract,
  updateChange,
  updateContract,
  voidChange,
  voidContract,
  withdrawChange,
  withdrawContract,
  withdrawSeal,
} from './flow';
import { checkAgainstContract, contractOptions, expiringContracts, getContract, listContracts, type ContractListFilter } from './ledger';

const READ = guardAny('contract.read');
const MANAGE = guardAny('contract.manage');
const ACT = guardAny('approval.act', 'inventory.approve', 'expense.approve');
const PO = guardAny('purchase.manage', 'contract.read');

const ListQuery = z.object({
  filter: z.enum(['all', 'drafting', 'reviewing', 'effective', 'expiring', 'closed']).default('all'),
  category: z.enum(CONTRACT_CATEGORIES).optional(),
  q: z.string().trim().max(32).optional(),
  // 按公司主体筛（8.0.22）
  entityId: z.coerce.number().int().positive().optional(),
});
const CheckBody = z.object({
  contractId: z.number().int().positive(),
  poId: z.number().int().positive().nullable().default(null),
  lines: z
    .array(
      z.object({
        lineNo: z.number().int().positive(),
        materialId: z.number().int().positive(),
        purchaseUnit: z.string().max(8),
        purchaseQtyMilli: z.number().int().positive(),
        priceCents: z.number().int().min(0),
      }),
    )
    .max(200),
});

const param = (req: FastifyRequest) => parse(idParam, req.params).id;
/** 挂在合同下的几张表 */
const CHILD_NAMES = { contract_changes: '变更单', contract_seals: '用印申请', contract_files: '扫描件' };

export function registerContractRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const today = () => todayIn(deps.config.timezone);
  const detail = (contractId: number) => readSnapshot(sql, (tx) => getContract(tx, today(), contractId));
  /** 变更单、用印申请、扫描件上的操作：先按这一条找到合同，办完返回整份合同的详情。emptyBody：没带请求体时按它算 */
  type ChildAct = (deps: Deps, id: number, raw: unknown, actor: Actor, ip?: string) => Promise<unknown>;
  const onChild = (table: keyof typeof CHILD_NAMES, act: ChildAct, emptyBody?: object) => async (req: FastifyRequest) => {
    const id = param(req);
    const [row] = await sql<{ contractId: number }[]>`SELECT contract_id FROM ${sql(table)} WHERE id = ${id}`;
    if (!row) throw notFound(`${CHILD_NAMES[table]}不存在`);
    await act(deps, id, req.body ?? emptyBody, req.actor, req.ip);
    return detail(Number(row.contractId));
  };

  // ── 读 ──
  app.get('/api/erp/contracts', { preHandler: READ }, async (req) => {
    const q = parse(ListQuery, req.query);
    return readSnapshot(sql, (tx) => listContracts(tx, today(), { filter: q.filter as ContractListFilter, category: q.category, q: q.q, entityId: q.entityId }));
  });
  app.get(
    '/api/erp/contracts/meta',
    { preHandler: READ },
    async (): Promise<ContractMeta> =>
      readSnapshot(sql, async (tx) => ({
        today: today(),
        suppliers: await tx<ContractMeta['suppliers']>`SELECT id, name FROM suppliers WHERE active ORDER BY name`,
        departments: await tx<ContractMeta['departments']>`SELECT id, name FROM departments WHERE active ORDER BY name`,
        staff: await tx<ContractMeta['staff']>`SELECT id, display_name FROM staff WHERE active ORDER BY display_name`,
        materials: await tx<ContractMeta['materials']>`
        SELECT id, code, name, purchase_unit, specification FROM materials WHERE active ORDER BY code`,
      })),
  );
  app.get('/api/erp/contracts/expiring', { preHandler: READ }, async () => readSnapshot(sql, (tx) => expiringContracts(tx, today())));
  // 采购单选合同、按单价表核对（C9）：采购经办与看合同的人能用
  app.get('/api/erp/contracts/options', { preHandler: PO }, async (req) => {
    const { supplierId } = parse(z.object({ supplierId: z.coerce.number().int().positive('请选择供应商') }), req.query);
    return readSnapshot(sql, (tx) => contractOptions(tx, today(), supplierId));
  });
  app.post('/api/erp/contracts/check', { preHandler: PO }, async (req) => {
    const b = parse(CheckBody, req.body);
    return readSnapshot(sql, async (tx) => {
      const [c] = await tx<{ contractNo: string }[]>`SELECT contract_no FROM contracts WHERE id = ${b.contractId}`;
      if (!c) throw notFound('合同不存在');
      return checkAgainstContract(tx, b.contractId, c.contractNo, b.lines, b.poId);
    });
  });
  app.get('/api/erp/contracts/files/:id', { preHandler: READ }, async (req, reply) => {
    // 照片或 PDF（8.0.7 起，迁移 099）：PDF 在浏览器里直接打开；PDF 走 readFile 兼容库内/库外读（QM14 S6，不给短链）
    const [f] = await sql<{ fileId: number | null; imgMime: string | null; imgData: Buffer | null; name: string }[]>`
      SELECT f.file_id, i.mime AS img_mime, i.data AS img_data, f.name
      FROM contract_files f LEFT JOIN erp_images i ON i.id = f.image_id
      WHERE f.id = ${param(req)}`;
    if (!f) throw notFound('扫描件不存在');
    let mime: string;
    let data: Buffer;
    if (f.fileId !== null) {
      const pdf = await readFile(sql, deps.config, Number(f.fileId), 'contract_scan', { staffId: req.actor.id, via: 'erp.contract_scan' });
      if (!pdf) throw notFound('扫描件不存在');
      mime = pdf.mime;
      data = pdf.data;
    } else {
      if (!f.imgMime || !f.imgData) throw notFound('扫描件不存在');
      mime = f.imgMime;
      data = f.imgData;
    }
    reply.header('content-type', mime).header('cache-control', 'private, max-age=31536000, immutable');
    if (f.fileId !== null) {
      const fileName = (f.name || '合同扫描件').replace(/\.pdf$/i, '') + '.pdf';
      reply.header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    }
    return reply.send(data);
  });
  app.get('/api/erp/contracts/:id', { preHandler: READ }, async (req) => detail(param(req)));

  // ── 合同 ──
  app.post('/api/erp/contracts', { preHandler: MANAGE }, async (req, reply) => {
    const r = replyOnce(reply, await createContract(deps, req.body, req.actor, req.ip));
    return { contract: await detail(r.id), replayed: r.replayed };
  });
  app.put('/api/erp/contracts/:id', { preHandler: MANAGE }, async (req) => {
    await updateContract(deps, param(req), req.body, req.actor, req.ip);
    return detail(param(req));
  });
  const contractOps = { submit: submitContract, withdraw: withdrawContract, void: voidContract, terminate: terminateContract, sign: signContract, archive: archiveContract };
  for (const [op, fn] of Object.entries(contractOps)) {
    app.post(`/api/erp/contracts/:id/${op}`, { preHandler: MANAGE }, async (req) => {
      await fn(deps, param(req), req.body ?? {}, req.actor, req.ip);
      return detail(param(req));
    });
  }
  for (const action of ['approve', 'return'] as const) {
    app.post(`/api/erp/contracts/:id/${action}`, { preHandler: ACT }, async (req) => {
      await actOnContract(deps, param(req), action, req.body ?? {}, req.actor);
      return detail(param(req));
    });
  }

  // ── 扫描件 ──
  // 照片压缩到 1 MB 以内；PDF 最多 10 MB（Base64 约 13.4 MB）
  app.post('/api/erp/contracts/:id/files', { preHandler: MANAGE, bodyLimit: 14_500_000 }, async (req, reply) => {
    await addFile(deps, param(req), req.body, req.actor, req.ip);
    reply.code(201);
    return detail(param(req));
  });
  const dropFile: ChildAct = (d, id, _raw, actor, ip) => removeFile(d, id, actor, ip);
  app.post('/api/erp/contracts/files/:id/remove', { preHandler: MANAGE }, onChild('contract_files', dropFile));

  // ── 变更单（C10） ──
  app.post('/api/erp/contracts/:id/changes', { preHandler: MANAGE }, async (req, reply) => {
    const r = replyOnce(reply, await createChange(deps, param(req), req.body, req.actor, req.ip));
    const contract = await detail(param(req));
    return { change: contract.changes.find((c) => c.id === r.id)!, contract, replayed: r.replayed };
  });
  app.put('/api/erp/contracts/changes/:id', { preHandler: MANAGE }, onChild('contract_changes', updateChange));
  const changeOps = { submit: submitChange, withdraw: withdrawChange, void: voidChange };
  for (const [op, fn] of Object.entries(changeOps)) {
    app.post(`/api/erp/contracts/changes/:id/${op}`, { preHandler: MANAGE }, onChild('contract_changes', fn, {}));
  }

  // ── 用印申请（C7） ──
  app.post('/api/erp/contracts/:id/seals', { preHandler: MANAGE }, async (req, reply) => {
    const r = replyOnce(reply, await createSeal(deps, param(req), req.body, req.actor, req.ip));
    const contract = await detail(param(req));
    return { seal: contract.seals.find((s) => s.id === r.id)!, contract, replayed: r.replayed };
  });
  app.put('/api/erp/contracts/seals/:id', { preHandler: MANAGE }, onChild('contract_seals', resubmitSeal));
  app.post('/api/erp/contracts/seals/:id/withdraw', { preHandler: MANAGE }, onChild('contract_seals', withdrawSeal, {}));

  // ── 变更单、用印申请的审批 ──
  for (const action of ['approve', 'return'] as const) {
    const reviewChange: ChildAct = (d, id, raw, actor) => actOnChange(d, id, action, raw, actor);
    const reviewSeal: ChildAct = (d, id, raw, actor) => actOnSeal(d, id, action, raw, actor);
    app.post(`/api/erp/contracts/changes/:id/${action}`, { preHandler: ACT }, onChild('contract_changes', reviewChange, {}));
    app.post(`/api/erp/contracts/seals/:id/${action}`, { preHandler: ACT }, onChild('contract_seals', reviewSeal, {}));
  }
}
