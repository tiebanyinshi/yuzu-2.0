// 采购商城「按原单再提」（8.2.38，店主 2026-11-30）：
//   「被拒绝的采购需求，按原单再提是不需要再填写采购需求信息的，只需要在原来的信息做修改或补齐资料；终止的话这个申请就停止了，不允许按原单再提了。」
//   · 不采购（被拒绝）、自己撤回的需求单：页面把原来的信息（经办人、预算项目、期望到货、收货地点、优先级、备注、每一行）都带出来，
//     改或补齐以后提成一张新单——不采购、撤回是终态（迁移 027 的护栏），原单不动；新单记下从哪张原单再提（reorder_of，迁移 776）。
//   · 门店、费用主体、部门、拟定支付照原单；选品的行照原单的 SKU 与价格（只改数量、能删行），自主申请的行内容都能改（与退回补资料同一套规矩）。
//   · 建单走商城建单同一条路（createMallRequest：主管确认、核库、额度、版本快照、操作编号都照提新单）。
//   · 终止了的（撤回并记「终止：」开头的原因）拦下；被退回的照旧在原单上补资料（resubmitMallRequest），不走这里。
// 路由在 shop.ts（POST /api/erp/shop/requests/:id/reorder）。

import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { REQUEST_PRIORITIES } from '@shared/requests';
import { canReorderRequest, isTerminatedRequest } from '@shared/mall-fix';
import type { MallCreateResult } from '@shared/mall';
import type { Actor, Deps } from '../lib/context';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { todayIn } from '../lib/dates';
import { hashRequest } from '../lib/idempotency';
import { idParam, parse } from '../lib/validate';
import { guardAny } from '../auth/guard';
import { docDateSchema } from './inventory';
import { createMallRequest } from './mall';
import { stripCustomHead } from './mall-fix';
import { assertCustomSpec, customDetails, ResubmitLine, storedLines } from './mall-pilot';
import { assertSkusBuyable } from './shop-sku';

const ReorderInput = z.object({
  clientKey: z.uuid('缺少操作编号，请刷新页面后重试'),
  contactName: z.string().trim().min(1, '请填写经办人').max(40),
  budgetProject: z.string().trim().min(1, '请填写预算项目 / 费用归属').max(80),
  needBy: docDateSchema,
  deliveryAddress: z.string().trim().min(1, '请填写收货地点').max(120),
  priority: z.enum(REQUEST_PRIORITIES),
  note: z.string().trim().max(500).default(''),
  /** 原单的哪几行、改成什么（不带的行不要了）；选品的行只能改数量 */
  lines: z.array(ResubmitLine).min(1, '至少留一行').max(50),
});

export async function reorderMallRequest(deps: Deps, requestId: number, raw: unknown, actor: Actor, ip?: string): Promise<MallCreateResult> {
  const input = parse(ReorderInput, raw);
  const requestHash = hashRequest({ op: 'mall_reorder', requestId, ...input, clientKey: undefined });
  const [orig] = await deps.sql<
    {
      id: number;
      docNo: string;
      status: string;
      reason: string | null;
      source: string;
      requesterId: number;
      departmentId: number;
      storeId: number | null;
      entityId: number | null;
      paymentIntent: 'company_direct' | 'dept_petty' | null;
    }[]
  >`
    SELECT id, doc_no, status, reason, source, requester_id, department_id, store_id, entity_id, payment_intent FROM purchase_requests WHERE id = ${requestId}`;
  if (!orig) throw notFound('需求单不存在');
  // 原样重提（回复丢了）：同一个编号第一次已经建过新单，交给 createMallRequest 按编号认出来——不在这里因为状态变了拒绝
  const [seen] = await deps.sql<{ opType: string }[]>`SELECT op_type FROM idempotency_keys WHERE key = ${input.clientKey}`;
  if (!seen) {
    if (orig.source !== 'mall') throw conflict('NOT_MALL', '这张需求单不是采购商城提的，请在 ERP 的采购需求单里另提');
    if (Number(orig.requesterId) !== actor.id && actor.role !== 'owner') throw forbidden('只能按自己提的需求单再提');
    if (isTerminatedRequest(orig)) throw conflict('REQUEST_TERMINATED', '这张申购已经终止，申请到此为止，不能按原单再提');
    if (!canReorderRequest(orig)) {
      throw conflict('INVALID_STATE', orig.status === 'returned' ? '被退回的单请在原单上补资料重新提交' : '只有不采购（被拒绝）、撤回的需求单能按原单再提');
    }
  }
  const stored = await storedLines(deps.sql, requestId);
  const byId = new Map(stored.map((l) => [l.id, l]));
  if (new Set(input.lines.map((l) => l.id)).size !== input.lines.length) throw badRequest('同一行出现了两次');
  const lines = input.lines.map((x) => {
    const old = byId.get(x.id);
    if (!old) throw unprocessable('LINE_NOT_FOUND', '有一行不属于原单，刷新后再提');
    const base = {
      materialId: old.materialId,
      supplierId: old.supplierId,
      mallSkuCode: old.mallSkuCode,
      priceVersion: old.priceVersion,
      purpose: old.purpose,
      refPriceCents: old.refPriceCents,
      taxRateBp: old.taxRateBp,
      freightCents: old.freightCents,
      note: old.note,
      qtyMilli: x.qtyMilli,
    };
    // 选品的行与按物品下单的行（ES38）：照原单（只改数量）；物品停用了的建单时 validateLines 拦下
    if (old.mallSkuCode || old.materialId !== null) {
      return {
        ...base,
        name: old.name,
        unit: old.unit,
        link: old.link,
        details: old.details,
        brandModel: old.brandModel,
        expectedCategory: old.expectedCategory,
        reasonText: old.reasonText,
        imageIds: old.imageIds,
        customKind: old.customKind,
        customSpec: old.customSpec,
      };
    }
    // 自主申请的行：没改的照原单，改了的按新单的规矩核对（定制的必填、链接格式）
    const kind = x.customKind ?? old.customKind ?? 'standard';
    const spec = kind === 'custom' ? (x.customSpec === undefined ? old.customSpec : x.customSpec) : null;
    const link = x.link ?? old.link;
    if (link && !/^https?:\/\/\S+$/i.test(link)) throw unprocessable('LINK_INVALID', '参考链接要以 http:// 或 https:// 开头');
    const plain = x.details ?? stripCustomHead(old.details, old.customKind);
    if (!plain.trim() && kind === 'standard') throw unprocessable('DETAILS_REQUIRED', '请填写规格型号');
    const imageIds = x.imageIds ?? old.imageIds;
    if (spec) assertCustomSpec(spec, imageIds);
    return {
      ...base,
      name: x.name ?? old.name,
      unit: x.unit ?? old.unit,
      link,
      details: customDetails(plain, spec),
      brandModel: x.brandModel ?? old.brandModel,
      expectedCategory: x.expectedCategory ?? old.expectedCategory,
      reasonText: x.reasonText ?? old.reasonText,
      imageIds,
      customKind: kind,
      customSpec: spec,
    };
  });
  return createMallRequest(
    deps,
    {
      clientKey: input.clientKey,
      externalNo: `YZ-${input.clientKey}`,
      departmentId: Number(orig.departmentId),
      contactName: input.contactName,
      storeId: orig.storeId === null ? null : Number(orig.storeId),
      entityId: orig.entityId === null ? null : Number(orig.entityId),
      budgetProject: input.budgetProject,
      needBy: input.needBy,
      deliveryAddress: input.deliveryAddress,
      paymentIntent: orig.paymentIntent,
      priority: input.priority,
      note: input.note,
      lines,
    },
    actor,
    ip,
    // 建单的事务里再看一次原单：这期间被终止（撤回改成终止）的不再提
    async (tx) => {
      const [now] = await tx<{ status: string; reason: string | null }[]>`SELECT status, reason FROM purchase_requests WHERE id = ${requestId} FOR SHARE`;
      if (!now || !canReorderRequest(now)) throw conflict('REQUEST_TERMINATED', '原单刚刚变了（终止或重新打开），请刷新');
      // 选品的行照原单的 SKU：锁住再核一遍现在还能不能采购、够不够起订量（与从清单提交同一套，Codex 审查 #86）
      await assertSkusBuyable(tx, lines, orig.storeId === null ? null : Number(orig.storeId), todayIn(deps.config.timezone));
    },
    requestHash,
    requestId,
  );
}

/** 路由（挂在 shop.ts 的 /api/erp/shop 下）：要能提需求单 */
export function registerReorderRoute(app: FastifyInstance, deps: Deps, prefix: string) {
  app.post(`${prefix}/requests/:id/reorder`, { preHandler: guardAny('request.create') }, async (req, reply) => {
    const r = await reorderMallRequest(deps, parse(idParam, req.params).id, req.body, req.actor, req.ip);
    if (!r.replayed) reply.code(201);
    return r;
  });
}
