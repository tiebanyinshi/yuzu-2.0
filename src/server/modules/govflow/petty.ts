// 业财法 P03：零星采购与备用金额度（docs/APPROVAL_V4.md 第 7 节）。
//   POST /api/gf/petty/preview            页面预检（不占额度）
//   POST /api/gf/petty                    发起零星采购：在事务里锁部门额度重算、冻结、紧急或超额走三岗顺签
//   POST /api/gf/petty/:id/accept         验收（部门里另一名员工）：冻结转实际占用、差额释放、发票冲抵（没票的后补）
//   POST /api/gf/petty/:id/invoice        后补发票
//   POST /api/gf/petty/:id/reverse        冲正（财总；追加负数，不删历史）
//   POST /api/gf/petty/overdue-reviews    保管人逾期后财总复核恢复
//   GET  /api/gf/petty/board              内控公示：各部门已用、冻结、剩余、逾期、疑似拆单
//   GET  /api/gf/petty/quota/:deptId      某个部门的额度（部门负责人看本部门）
//   POST /api/gf/quota-adjust             月度额度核定（内控提、财总＋CFO 共同审批、次月生效）
//   POST /api/gf/settings/purchase-dept   设置哪个部门是采购部门（店主）

import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { assertNewSpecialAllowed } from './contract-tasks';
import { currentStoreId } from '../../lib/store-context';
import { lockOpKey } from '../../lib/fences';
import { resolveDepartment } from '../requests';
import { saveDraft } from '../request-drafts';
import { loadExpenseRules } from '../expenses';
import { seesRequestPricesNow } from '../requester-prices';
import { MAX_LINE_IMAGES } from '@shared/requests';
import { z } from 'zod';
import { normSupplier, buyerDepartment, buyerTaken, lockDepts, lockNames, lockVendors, mallTaken, purchaseDeptId, storeEntity, supplierTaken, vendor, type Vendor } from './petty-sources';
import { COSIGN_FINANCE_CFO, type GfRole } from '@shared/govflow';
import {
  PETTY_EVIDENCE,
  PETTY_KINDS,
  PETTY_KIND_LABELS,
  PETTY_SPECIAL_NODE,
  serialSpecialNodes,
  pettyAllowed,
  pettyBasicText,
  pettyTemplate,
  pettyTier,
  purchaseDeptCheck,
  quotaCheck,
  rulesYuan,
  type GfRules,
  type PettyPreview,
  type PettyQuotaView,
} from '@shared/govflow-petty';
import { formatAmount } from '@shared/money';
import { can } from '@shared/permissions';
import type { Db, Sql, Tx } from '../../db';
import { isUniqueViolation } from '../../db';
import { guard } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { todayIn } from '../../lib/dates';
import { conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { nextDocNo, setTxTimeouts } from '../../lib/tx';
import { idParam, parse } from '../../lib/validate';
import { NOT_EMPLOYEE_ROLES } from '../oa/org';
import { notify } from '../oa/notifications';
import { assertExecutionAuthority, addCc, deptHeadOf, docScope, insertDoc, latestFlow, loadMembers, loadDoc, registerHooks, rolesOf, submitFlow, type DocRow } from './engine';
import { OVERSIGHT, publishQuotaWeeks, quotaScope, registerQuotaHistory } from './petty-weekly';
import { registerDeliveryRoutes, currentDelivery } from './petty-delivery';
import { closeReceipt } from './advances';
import { AcceptInput, checkAcceptance, acceptStock, fillPettyInvoice } from './petty-stock';
import { loadGfRules } from './rules';
import { templateFor } from './types';
import { DEFAULT_STORE_TIMEZONE } from '@shared/business-date';

/** 应用配置的时区（注册路由时设；钩子里算日期用） */
let TZ = DEFAULT_STORE_TIMEZONE;
const uuid = z.uuid('缺少有效的操作编号，请刷新页面后重试');
const monthStart = (day: string) => `${day.slice(0, 7)}-01`;
const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const yuan = (cents: number) => `¥${formatAmount(cents)}`;

/** 部门额度：最近一次核定（生效月 ≤ 本月）的；没有就按「流程与阈值」里的默认（预置日 1 万、月 5 万，8.2.15 起后台可改） */
async function limitsOf(db: Db, deptId: number, day: string, rules?: GfRules) {
  const [q] = await db<{ dailyCents: number; monthlyCents: number }[]>`
    SELECT daily_cents, monthly_cents FROM gf_dept_quotas WHERE department_id = ${deptId} AND effective_month <= ${monthStart(day)}::date
    ORDER BY effective_month DESC LIMIT 1`;
  if (q) return { dailyLimit: Number(q.dailyCents), monthlyLimit: Number(q.monthlyCents) };
  const r = rules ?? (await loadGfRules(db));
  return { dailyLimit: r.deptDailyCents, monthlyLimit: r.deptMonthlyCents };
}

type Pool = 'normal' | 'special';

/**
 * 台账汇总：部门普通额度上已实际占用（use − reverse）与冻结中（freeze − unfreeze），按天、按月。
 * 只算普通额度池：超额合并特批的超出部分记在专项特批池（一次性专项额度只给本事项），不挤占部门普通额度
 * （业财法 V2.0 第 1 批，必测反例 33「待批挤占普通额度」）。专项池另外给看（special*）。
 */
async function takenOf(db: Db, deptId: number, day: string) {
  const [r] = await db<{ dayUsed: number; dayFrozen: number; monthUsed: number; monthFrozen: number; specialDay: number; specialMonth: number }[]>`
    SELECT
      coalesce(sum(CASE WHEN pool = 'normal' AND biz_date = ${day}::date AND kind = 'use' THEN amount_cents WHEN pool = 'normal' AND biz_date = ${day}::date AND kind = 'reverse' THEN -amount_cents END), 0)::bigint AS day_used,
      coalesce(sum(CASE WHEN pool = 'normal' AND biz_date = ${day}::date AND kind = 'freeze' THEN amount_cents WHEN pool = 'normal' AND biz_date = ${day}::date AND kind = 'unfreeze' THEN -amount_cents END), 0)::bigint AS day_frozen,
      coalesce(sum(CASE WHEN pool = 'normal' AND kind = 'use' THEN amount_cents WHEN pool = 'normal' AND kind = 'reverse' THEN -amount_cents END), 0)::bigint AS month_used,
      coalesce(sum(CASE WHEN pool = 'normal' AND kind = 'freeze' THEN amount_cents WHEN pool = 'normal' AND kind = 'unfreeze' THEN -amount_cents END), 0)::bigint AS month_frozen,
      coalesce(sum(CASE WHEN pool = 'special' AND biz_date = ${day}::date AND kind IN ('freeze', 'use') THEN amount_cents WHEN pool = 'special' AND biz_date = ${day}::date THEN -amount_cents END), 0)::bigint AS special_day,
      coalesce(sum(CASE WHEN pool = 'special' AND kind IN ('freeze', 'use') THEN amount_cents WHEN pool = 'special' THEN -amount_cents END), 0)::bigint AS special_month
    FROM gf_quota_ledger WHERE department_id = ${deptId} AND biz_date >= ${monthStart(day)}::date AND biz_date < (${monthStart(day)}::date + interval '1 month')`;
  const mall = await mallTaken(db, deptId, day);
  return {
    mallMonth: mall.month,
    dayUsed: Number(r!.dayUsed),
    dayFrozen: Number(r!.dayFrozen) + mall.day,
    monthUsed: Number(r!.monthUsed),
    monthFrozen: Number(r!.monthFrozen) + mall.month,
    specialDay: Number(r!.specialDay),
    specialMonth: Number(r!.specialMonth),
  };
}

/**
 * 部门当天的零星采购日额度（8.1.55，店主 2026-11-27 K27-4「用 1 万」）：采购商城拟用部门备用金的需求单也照这一个额度，
 * 不另建一套。limit 日额度；taken 台账上当天已实际占用 + 冻结中
 */
export async function deptDailyQuota(db: Db, deptId: number, day: string) {
  const limits = await limitsOf(db, deptId, day);
  const t = await takenOf(db, deptId, day);
  return { limit: limits.dailyLimit, taken: t.dayUsed + t.dayFrozen, monthLimit: limits.monthlyLimit, monthTaken: t.monthUsed + t.monthFrozen };
}

/** 这个事项在台账上还冻结着多少、实际占用多少（合计，另按普通额度 / 专项特批两池分开） */
async function docLedger(db: Db, docId: number) {
  const [r] = await db<{ normalFrozen: number; specialFrozen: number; normalUsed: number; specialUsed: number; day: string | null; dept: number | null }[]>`
    SELECT coalesce(sum(CASE WHEN pool = 'normal' AND kind = 'freeze' THEN amount_cents WHEN pool = 'normal' AND kind = 'unfreeze' THEN -amount_cents END), 0)::bigint AS normal_frozen,
           coalesce(sum(CASE WHEN pool = 'special' AND kind = 'freeze' THEN amount_cents WHEN pool = 'special' AND kind = 'unfreeze' THEN -amount_cents END), 0)::bigint AS special_frozen,
           coalesce(sum(CASE WHEN pool = 'normal' AND kind = 'use' THEN amount_cents WHEN pool = 'normal' AND kind = 'reverse' THEN -amount_cents END), 0)::bigint AS normal_used,
           coalesce(sum(CASE WHEN pool = 'special' AND kind = 'use' THEN amount_cents WHEN pool = 'special' AND kind = 'reverse' THEN -amount_cents END), 0)::bigint AS special_used,
           min(biz_date)::text AS day, min(department_id) AS dept
    FROM gf_quota_ledger WHERE doc_id = ${docId}`;
  const normalFrozen = Number(r!.normalFrozen);
  const specialFrozen = Number(r!.specialFrozen);
  const normalUsed = Number(r!.normalUsed);
  const specialUsed = Number(r!.specialUsed);
  return {
    frozen: normalFrozen + specialFrozen,
    used: normalUsed + specialUsed,
    normalFrozen,
    specialFrozen,
    normalUsed,
    specialUsed,
    day: r!.day,
    dept: r!.dept === null ? null : Number(r!.dept),
  };
}

/** 记一条台账（只追加；同一操作编号只记一次）。专项特批池的操作编号带 :special，与普通额度那一条分开 */
async function ledger(
  tx: Tx,
  e: { deptId: number; day: string; kind: 'freeze' | 'unfreeze' | 'use' | 'reverse'; amount: number; docId: number; opKey: string; note?: string; actorId: number; pool?: Pool },
) {
  if (e.amount <= 0) return;
  const pool = e.pool ?? 'normal';
  const opKey = pool === 'special' ? `${e.opKey}:special` : e.opKey;
  await tx`
    INSERT INTO gf_quota_ledger (department_id, biz_date, kind, amount_cents, doc_id, note, op_key, created_by, pool)
    VALUES (${e.deptId}, ${e.day}, ${e.kind}, ${e.amount}, ${e.docId}, ${e.note ?? ''}, ${opKey}, ${e.actorId}, ${pool})
    ON CONFLICT (op_key) DO NOTHING`;
}

/** 保管人（经办人）有没有逾期没处理、也没经财总复核恢复的零星采购 */
async function overdueBlock(db: Db, staffId: number, today: string): Promise<string | null> {
  const [r] = await db<{ n: number; first: string | null }[]>`
    SELECT count(*)::int AS n, min(d.biz_no) AS first FROM gf_docs d
    WHERE d.doc_type = 'petty_purchase' AND d.created_by = ${staffId} AND d.withdrawn_at IS NULL AND d.completed_at IS NULL
      AND d.due_on < ${today}::date
      AND d.due_on >= coalesce((SELECT max(created_at)::date FROM gf_overdue_reviews WHERE staff_id = ${staffId}), '-infinity'::date)
      AND EXISTS (SELECT 1 FROM gf_flows f WHERE f.doc_id = d.id AND f.status = 'approved')`;
  return r && r.n > 0 ? `你有 ${r.n} 笔零星采购逾期没验收（${r.first} 等），先处理并请财总复核后才能新增` : null;
}

export const PettyFields = z.object({
  departmentId: z.number().int().positive('请选费用承担部门'),
  supplierName: z.string().trim().min(2, '请写供应商').max(80),
  items: z.string().trim().min(1, '请写买什么').max(300),
  qty: z.number().int().min(1, '件数至少 1').max(100_000),
  amountCents: z.number().int().positive('金额要大于 0').max(100_000_000),
  kind: z.enum(PETTY_KINDS).default('goods'),
  urgent: z.boolean().default(false),
  quoteNote: z.string().trim().max(500).default(''),
  necessityNote: z.string().trim().max(500).optional(),
  splitNote: z.string().trim().max(500).optional(),
});
const PettyInput = PettyFields.extend({ clientKey: uuid });

interface Assessment {
  hasMall: boolean;
  supplier: Vendor;
  entityId: number;
  supplierDailyCents: number;
  preview: PettyPreview;
  deptIdOfBuyer: number | null;
  purchaseDept: number | null;
  needSpecial: boolean;
}

/**
 * 预检与正式提交共用的判定（正式提交时在锁里再算一遍，页面预检不算占用）。阈值按「流程与阈值」里现在的（8.2.15）。
 * 「流程与阈值 → 试算」也用它（opts.skipOverdue：试算不看保管人逾期）。
 */
export async function assess(
  db: Db,
  actor: Pick<Actor, 'id'>,
  input: z.infer<typeof PettyFields>,
  today: string,
  opts: { skipOverdue?: boolean; entityId?: number; supplier?: Vendor } = {},
): Promise<Assessment> {
  const rules = await loadGfRules(db);
  const entityId = opts.entityId ?? (await storeEntity(db));
  const buyerDept = await buyerDepartment(db, actor.id);
  const supplier = opts.supplier ?? (await vendor(db, entityId, input.supplierName));
  const same = await supplierTaken(db, entityId, supplier, today);
  const combinedCents = same.amount + input.amountCents;
  const combinedQty = same.qty + input.qty;
  const supplierRoute = purchaseDeptCheck(combinedCents - input.amountCents, input.amountCents, input.urgent, rules.pettySupplierDailyCents);
  const missing = PETTY_EVIDENCE.filter(({ key }) => (input[key]?.length ?? 0) < (key === 'quoteNote' ? 4 : 1)).map(({ label }) => label);
  const tier = pettyTier(combinedCents, combinedQty, rules);
  const splitSuspect = same.amount > 0 && pettyTier(input.amountCents, input.qty, rules) === 'basic' && tier === 'enhanced';
  const limits = await limitsOf(db, input.departmentId, today, rules);
  const t = await takenOf(db, input.departmentId, today);
  const dayTaken = t.dayUsed + t.dayFrozen;
  const monthTaken = t.monthUsed + t.monthFrozen;
  const q = quotaCheck({ ...limits, dayTaken, monthTaken, amount: input.amountCents });
  const pdId = await purchaseDeptId(db);
  let pd: 'ok' | 'formal' | 'special' | null = null;
  if (pdId !== null && buyerDept === pdId) {
    pd = purchaseDeptCheck(await buyerTaken(db, entityId, pdId, today), input.amountCents, input.urgent, rules.purchaseDeptDailyCents);
  }
  let blockedReason: string | null = null;
  if (!pettyAllowed(input.kind)) blockedReason = `「${PETTY_KIND_LABELS[input.kind]}」不走零星采购快速通道，请走正式采购 / 合同`;
  else if (supplierRoute === 'formal') blockedReason = `同一经营主体今天向该供应商采购已超过 ${rulesYuan(rules.pettySupplierDailyCents)}，请转正式采购或合同。备用金额度特批不能替代。`;
  else if (pd === 'formal') blockedReason = `采购部门今天零星采购累计超过 ${rulesYuan(rules.purchaseDeptDailyCents)}：非紧急的转正式采购 / 合同（不能用备用金特批绕开）`;
  else if (tier === 'enhanced' && missing.length)
    blockedReason = `超出基础审核（${pettyBasicText(rules)}，同主体同日同供应商合并算），请补充${missing.join('、')}${missing.includes('价格依据') ? '（价格依据至少4个字）' : ''}`;
  else if (!opts.skipOverdue) blockedReason = await overdueBlock(db, actor.id, today);
  const needSpecial = input.urgent || q.needSpecial;
  return {
    entityId,
    supplier,
    hasMall: same.mall > 0 || t.mallMonth > 0,
    supplierDailyCents: rules.pettySupplierDailyCents,
    preview: { needSpecial, supplierRoute, tier, combinedCents, combinedQty, splitSuspect, quota: { ...q, ...limits, dayTaken, monthTaken }, purchaseDept: pd, blockedReason },
    deptIdOfBuyer: buyerDept,
    purchaseDept: pdId,
    needSpecial,
  };
}

async function visiblePreview(db: Db, a: Assessment, actor: Actor) {
  if (!a.hasMall || (await seesRequestPricesNow(db, actor))) return a.preview;
  const v = a.preview;
  return { ...v, pricesHidden: true, combinedCents: null, combinedQty: null, quota: { ...v.quota, dayTaken: null, monthTaken: null, overCents: null } };
}

async function createPetty(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<number> {
  const input = parse(PettyInput, raw);
  const requestHash = hashRequest({ ...input, clientKey: undefined });
  const existing = async (db: Db) => {
    const [r] = await db<{ id: number; createdBy: number; requestHash: string }[]>`SELECT id, created_by, request_hash FROM gf_docs WHERE client_key = ${input.clientKey}`;
    if (!r) return null;
    if (Number(r.createdBy) !== actor.id || r.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一笔，请刷新页面后重新填写');
    return Number(r.id);
  };
  const today = todayIn(deps.config.timezone);
  try {
    return await deps.sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      await lockOpKey(tx, input.clientKey);
      const found = await existing(tx);
      if (found) return found;
      if (
        (await tx`SELECT 1 FROM erp_drafts WHERE key=${input.clientKey} AND petty_source IS NOT NULL UNION ALL SELECT 1 FROM purchase_requests WHERE petty_source->>'key'=${input.clientKey} LIMIT 1`)
          .length
      )
        throw conflict('GF_PETTY_TRANSFERRED', '这笔零采已经转为正式采购，请在采购需求中继续处理。');
      const [dept] = await tx`SELECT 1 FROM departments WHERE id = ${input.departmentId} AND active`;
      if (!dept) throw unprocessable('GF_DEPT', '费用承担部门不存在或已停用');
      const entityId = await storeEntity(tx, true);
      const pd = await purchaseDeptId(tx);
      // 锁住费用承担部门与采购部门，在锁里重算（页面预检不算最终占用）
      await lockDepts(tx, [input.departmentId, ...(pd !== null ? [pd] : [])]);
      await lockNames(tx, entityId);
      const supplier = await vendor(tx, entityId, input.supplierName);
      await lockVendors(tx, entityId, today, [supplier]);
      // 重试可能在等待期间已经提交。先认原单，再重新判断累计，避免把重试算作第二笔。
      const replay = await existing(tx);
      if (replay) return replay;
      const a = await assess(tx, actor, input, today, { entityId, supplier });
      if (a.preview.blockedReason) {
        const code =
          !pettyAllowed(input.kind) || a.preview.supplierRoute === 'formal' || a.preview.purchaseDept === 'formal'
            ? 'GF_TO_FORMAL'
            : a.preview.blockedReason.includes('逾期')
              ? 'GF_OVERDUE_BLOCK'
              : 'GF_QUOTE_REQUIRED';
        throw unprocessable(code, a.preview.blockedReason, { preview: await visiblePreview(tx, a, actor) });
      }
      if (a.needSpecial) await assertNewSpecialAllowed(tx, entityId, input.departmentId);
      const headId = await deptHeadOf(tx, input.departmentId);
      const selfPurchase = headId === actor.id;
      const flags: string[] = [];
      if (a.preview.splitSuspect) flags.push('abnormal');
      if (input.urgent) flags.push('urgent');
      const id = await insertDoc(
        tx,
        {
          docType: 'petty_purchase',
          entityId,
          title: `${selfPurchase ? '负责人自购' : '零星采购'}：${input.items.slice(0, 40)}`,
          departmentId: input.departmentId,
          amountCents: input.amountCents,
          flags,
          payload: {
            supplierName: input.supplierName,
            supplierKey: a.supplier.key,
            ...(a.supplier.id ? { erpSupplierId: a.supplier.id } : {}),
            buyerDepartment: a.deptIdOfBuyer,
            day: today,
            qty: input.qty,
            items: input.items,
            kind: input.kind,
            quoteNote: input.quoteNote,
            necessityNote: input.necessityNote ?? '',
            splitNote: input.splitNote ?? '',
            supplierRoute: a.preview.supplierRoute,
            supplierDailyCents: a.supplierDailyCents,
            tier: a.preview.tier,
            includesMall: a.hasMall,
            combinedCents: a.preview.combinedCents,
            combinedQty: a.preview.combinedQty,
            splitSuspect: a.preview.splitSuspect,
            selfPurchase,
            storeId: currentStoreId(),
            needSpecial: a.needSpecial,
            serialSpecial: a.needSpecial,
            deferredQuota: a.preview.quota.needSpecial,
            requestedGapCents: a.preview.quota.overCents,
            overDaily: a.preview.quota.overDaily,
            overMonthly: a.preview.quota.overMonthly,
            purchaseDept: a.preview.purchaseDept,
          },
          clientKey: input.clientKey,
          requestHash,
        },
        actor,
        today,
      );
      // 05、33 超额整单待批。额度足够（含小额紧急）仍在有效提交时冻结普通余额。
      if (!a.preview.quota.needSpecial) {
        await ledger(tx, { deptId: input.departmentId, day: today, kind: 'freeze', amount: input.amountCents, docId: id, opKey: `freeze:${id}`, note: '申请冻结', actorId: actor.id });
      }
      if (a.needSpecial) {
        const specialNo = await nextDocNo(tx, 'gf_quota_special', 'TE', today);
        await tx`
          INSERT INTO gf_quota_specials (special_no, doc_id, over_daily, over_monthly, purchase_dept, over_cents)
          VALUES (${specialNo}, ${id}, ${a.preview.quota.overDaily}, ${a.preview.quota.overMonthly}, ${a.preview.purchaseDept === 'special'}, ${a.preview.quota.overCents})`;
      }
      const doc = await loadDoc(tx, id, true);
      await submitFlow(tx, doc, await templateFor(tx, doc), actor);
      // 负责人自购：采购部门只收系统记录（知会供应链负责人，进日报）
      if (selfPurchase) await addCc(tx, doc, { reason: '负责人自购记录（不需采购部门审批）', special: false, actorId: actor.id, roles: ['supply_chain_head'] });
      if (!a.preview.quota.needSpecial && a.preview.quota.warn && headId) {
        await notify(tx, [headId], {
          kind: 'system',
          title: `备用金额度预警 ${a.preview.quota.warn}%`,
          body: `部门今天 / 本月已占用（含这一笔）达到额度的 ${a.preview.quota.warn}% 以上`,
          link: `/oa/gov/${id}`,
          ref: { type: 'gf_quota_warn', id: input.departmentId },
        });
      }
      await writeAudit(tx, {
        staffId: actor.id,
        action: 'gf_petty',
        targetType: 'gf_doc',
        targetId: id,
        detail: { op: 'create', amountCents: input.amountCents, tier: a.preview.tier, special: a.needSpecial },
        ip,
      });
      return id;
    });
  } catch (error) {
    if (isUniqueViolation(error, 'gf_docs_client_key_key')) {
      const found = await existing(deps.sql);
      if (found) return found;
    }
    throw error;
  }
}

/** 释放冻结（驳回、撤回）：两池还冻结着的全部解冻 */
async function releaseFrozen(tx: Tx, doc: DocRow, actorId: number, why: string) {
  const l = await docLedger(tx, doc.id);
  if (l.dept === null || !l.day) return;
  await lockDepts(tx, [l.dept]);
  await ledger(tx, { deptId: l.dept, day: l.day, kind: 'unfreeze', amount: l.normalFrozen, docId: doc.id, opKey: `unfreeze:${doc.id}:${why}`, note: why, actorId });
  await ledger(tx, { deptId: l.dept, day: l.day, kind: 'unfreeze', amount: l.specialFrozen, docId: doc.id, opKey: `unfreeze:${doc.id}:${why}`, note: why, actorId, pool: 'special' });
}

/** 重算沿用台账原申请日。特批单只能消费本轮展示的专项上限，核算和记账同一事务。 */
async function deferredGap(tx: Tx, doc: DocRow) {
  const day = String(doc.payload.day);
  const deptId = doc.departmentId!;
  const amount = doc.amountCents!;
  await lockDepts(tx, [deptId]);
  const limits = await limitsOf(tx, deptId, day);
  const t = await takenOf(tx, deptId, day);
  const q = quotaCheck({ ...limits, dayTaken: t.dayUsed + t.dayFrozen, monthTaken: t.monthUsed + t.monthFrozen, amount });
  return { day, deptId, amount, q, includesMall: t.mallMonth > 0 || doc.payload.includesMall === true };
}

async function checkPettySupplier(tx: Tx, doc: DocRow) {
  const raw = String(doc.payload.supplierName ?? '');
  const byId = doc.payload.erpSupplierId ? Number(doc.payload.erpSupplierId) : undefined;
  if (!byId && !raw) return;
  await vendor(tx, Number(doc.entityId ?? 0), raw, byId);
}

registerHooks('petty_purchase', {
  beforeExecute: async (tx, doc, step) => {
    if (step === 'start') await checkPettySupplier(tx, doc);
    if (step !== 'start' && !doc.payload.acceptance) throw conflict('GF_ACCEPT_REQUIRED', '请先由实际收货人或使用人验收，不能直接标记完成');
  },
  lockedNodes: (doc) => (doc.payload.serialSpecial === true ? serialSpecialNodes() : null),
  beforeSubmit: async (tx, doc, actor) => {
    await checkPettySupplier(tx, doc);
    if (doc.payload.needSpecial !== true || (await latestFlow(tx, doc.id))?.status !== 'returned') return;
    if (doc.payload.deferredQuota !== true) return assertNewSpecialAllowed(tx, doc.entityId, doc.departmentId);
    // 退回重提开新一轮，前轮签字作废，保留最初缺口和每轮变动记录。
    const { q, includesMall } = await deferredGap(tx, doc);
    await assertNewSpecialAllowed(tx, doc.entityId, doc.departmentId);
    const snapshot = { includesMall, requestedGapCents: q.overCents, overDaily: q.overDaily, overMonthly: q.overMonthly };
    await tx`UPDATE gf_docs SET payload = payload || ${tx.json(snapshot)} WHERE id = ${doc.id}`;
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'gf_petty',
      targetType: 'gf_doc',
      targetId: doc.id,
      detail: { op: 'resubmit_gap', previousGapCents: Number(doc.payload.requestedGapCents), ...snapshot },
    });
  },
  template: (doc) => pettyTemplate({ needSpecial: doc.payload.needSpecial === true }),
  fixedNodes: (doc) => (doc.payload.needSpecial === true ? [PETTY_SPECIAL_NODE] : []),
  ccRoles: (doc) => (doc.payload.needSpecial ? ['chairman', 'business_gm', 'finance_chief', 'cfo'] : []),
  approved: async (tx, doc, actor) => {
    await checkPettySupplier(tx, doc);
    if (doc.payload.deferredQuota === true) {
      const { day, deptId, amount, q, includesMall } = await deferredGap(tx, doc);
      const cap = Number(doc.payload.requestedGapCents);
      if (!Number.isSafeInteger(cap) || cap < 0 || q.overCents > cap) {
        throw conflict('GF_PETTY_REAPPROVE', `部门可用额度已变化，当前专项缺口 ${yuan(q.overCents)} 超出本轮授权范围。请退回给发起人重新提交，由三岗重新审批。`);
      }
      const base = { deptId, day, docId: doc.id, opKey: `freeze:${doc.id}`, actorId: actor.id, kind: 'freeze' as const };
      await ledger(tx, { ...base, amount: amount - q.overCents, note: '顺签通过，冻结普通额度' });
      await ledger(tx, { ...base, amount: q.overCents, pool: 'special', note: '顺签通过，冻结本单专项额度' });
      await tx`UPDATE gf_docs SET payload = payload || ${tx.json({ includesMall, approvedGapCents: q.overCents })} WHERE id = ${doc.id}`;
      await writeAudit(tx, {
        staffId: actor.id,
        action: 'gf_petty',
        targetType: 'gf_doc',
        targetId: doc.id,
        detail: { op: 'approve_gap', day, cap, normalCents: amount - q.overCents, specialCents: q.overCents },
      });
    }
    const { pettyAcceptDays } = await loadGfRules(tx);
    await tx`UPDATE gf_docs SET due_on = ${addDays(todayIn(TZ), pettyAcceptDays)} WHERE id = ${doc.id}`;
  },
  ended: async (tx, doc, outcome, actor) => {
    // 退回的还要改了再交，额度继续冻结；驳回、撤回的解冻
    if (outcome !== 'returned') await releaseFrozen(tx, doc, actor.id, outcome);
  },
});

async function accept(deps: Deps, id: number, raw: unknown, actor: Actor, ip?: string) {
  const input = parse(AcceptInput, raw);
  await deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`gf_accept:${input.clientKey}`},0))`;
    const doc = await loadDoc(tx, id, true);
    if (doc.docType !== 'petty_purchase') throw notFound('不是零星采购');
    const requestHash = await checkAcceptance(tx, doc, input, actor);
    if (!requestHash) return;
    if (doc.withdrawnAt || doc.archivedAt || doc.completedAt) throw conflict('GF_STEP', '当前事项不能验收，请财务核对原单');
    const flow = await latestFlow(tx, id);
    if (flow?.status !== 'approved') throw conflict('GF_NOT_APPROVED', '审批通过以后才能验收');
    if (actor.id === doc.createdBy) throw forbidden('采购的人不能自己验收：请实际使用人或部门里另一名员工验收');
    await assertExecutionAuthority(tx, doc, flow);
    if (doc.payload.selfPurchase) await currentDelivery(tx, doc, actor.id);
    else {
      const [me] = await tx<{ departmentId: number | null }[]>`SELECT department_id FROM staff WHERE id = ${actor.id} AND active`;
      if (Number(me?.departmentId) !== doc.departmentId) throw forbidden('验收要由费用承担部门员工办理');
    }
    await lockDepts(tx, [doc.departmentId!]);
    const l = await docLedger(tx, id);
    if (input.actualCents > l.frozen) throw unprocessable('GF_OVER_APPROVED', `实际金额 ${yuan(input.actualCents)} 超过审批冻结的 ${yuan(l.frozen)}：超出部分要重新申请`);
    // 冻结转实际占用、差额释放（台账按原申请那天记）：先占普通额度里冻结的那部分，超出的才算专项特批
    if (l.dept !== doc.departmentId || l.day !== doc.payload.day) throw conflict('GF_LEDGER', '原申请与冻结台账不一致，请财务核对');
    await checkPettySupplier(tx, doc);
    const stock = await acceptStock(tx, doc, input, actor, todayIn(deps.config.timezone), requestHash);
    const normalUse = Math.min(input.actualCents, l.normalFrozen);
    const base = { deptId: l.dept!, day: l.day!, docId: id, actorId: actor.id };
    await ledger(tx, { ...base, kind: 'unfreeze', amount: l.normalFrozen, opKey: `accept-unfreeze:${id}`, note: '验收转出' });
    await ledger(tx, { ...base, kind: 'unfreeze', amount: l.specialFrozen, opKey: `accept-unfreeze:${id}`, note: '验收转出', pool: 'special' });
    await ledger(tx, { ...base, kind: 'use', amount: normalUse, opKey: `accept-use:${id}`, note: '验收实际占用' });
    await ledger(tx, { ...base, kind: 'use', amount: input.actualCents - normalUse, opKey: `accept-use:${id}`, note: '验收实际占用（专项特批）', pool: 'special' });
    const acceptance = {
      ...stock,
      requestHash,
      clientKey: input.clientKey,
      acceptorId: actor.id,
      actualCents: input.actualCents,
      invoiceNo: input.invoiceNo,
      stockIn: true,
      note: input.note,
      at: new Date().toISOString(),
    };
    await tx`
      UPDATE gf_docs SET payload = payload || ${tx.json({ acceptance } as never)}, completed_at = now(), completed_by = ${actor.id},
        exec_started_at = coalesce(exec_started_at, now()), exec_started_by = coalesce(exec_started_by, ${actor.id}),
        backfill_open = ${!input.invoiceNo}, version = version + 1, updated_at = now()
      WHERE id = ${id}`;
    if (stock.receiptId && input.invoiceNo) await closeReceipt(tx, id, actor.id);
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'gf_petty',
      targetType: 'gf_doc',
      targetId: id,
      detail: { op: 'accept', receiptId: stock.receiptId ?? null, actualCents: input.actualCents, released: l.frozen - input.actualCents },
      ip,
    });
  });
}

const AdjustInput = z.object({
  clientKey: uuid,
  departmentId: z.number().int().positive(),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, '月份写成 2026-12'),
  dailyCents: z.number().int().positive().max(100_000_000),
  monthlyCents: z.number().int().positive().max(1_000_000_000),
  reason: z.string().trim().min(2).max(300),
});

function futureMonth(month: unknown) {
  if (typeof month !== 'string' || !AdjustInput.shape.month.safeParse(month).success || month <= todayIn(TZ).slice(0, 7))
    throw unprocessable('GF_MONTH', '核定月份必须晚于签齐月份。已跨月请重新发起，不能追改当月额度');
  return month + '-01';
}
registerHooks('quota_adjust', {
  template: () => [COSIGN_FINANCE_CFO],
  lockedNodes: () => [COSIGN_FINANCE_CFO],
  ccRoles: ['chairman', 'business_gm'],
  beforeSubmit: async (tx, doc, actor) => {
    futureMonth(doc.payload.month);
    const pool = await loadMembers(tx, null, doc.departmentId);
    if (!pool.internal_control?.includes(actor.id)) throw forbidden('月度额度建议由授权内控提出');
    if (!pool.finance_chief?.some((a) => a !== actor.id && pool.cfo?.some((b) => b !== a && b !== actor.id))) throw unprocessable('GF_NO_APPROVER', '核定需要两名独立的财总和 CFO，内控提议人回避');
  },
  beforeApprove: async (_tx, doc) => {
    futureMonth(doc.payload.month);
  },
  approved: async (tx, doc) => {
    await lockDepts(tx, [doc.departmentId!]);
    const effective = futureMonth(doc.payload.month);
    const flow = await latestFlow(tx, doc.id);
    const [signed] = await tx`SELECT 1 FROM gf_flow_actions WHERE flow_id=${flow!.id} AND action='approve'
      AND seat IN ('finance_chief','cfo') AND actor_id<>${doc.createdBy}
      HAVING count(DISTINCT seat)=2 AND count(DISTINCT actor_id)>=2`;
    if (!signed) throw conflict('GF_QUOTA_COSIGN', '财总和 CFO 必须分别签署');
    const [dept] = await tx`SELECT id FROM departments WHERE id=${doc.departmentId} AND active FOR SHARE`;
    if (!dept) throw unprocessable('GF_DEPT', '部门已停用');
    const [saved] = await tx`
      INSERT INTO gf_dept_quotas (department_id, effective_month, daily_cents, monthly_cents, doc_id)
      VALUES (${doc.departmentId}, ${effective}, ${Number(doc.payload.dailyCents)}, ${Number(doc.payload.monthlyCents)}, ${doc.id})
      ON CONFLICT (department_id, effective_month) DO NOTHING RETURNING id`;
    if (!saved) throw conflict('GF_QUOTA_SET', '该部门本期已有核准额度，请先核对原核定单');
  },
});

async function quotaView(db: Db, deptId: number, name: string, day: string): Promise<PettyQuotaView> {
  const limits = await limitsOf(db, deptId, day);
  const t = await takenOf(db, deptId, day);
  const next = new Date(`${monthStart(day)}T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const [n] = await db<{ dailyCents: number; monthlyCents: number }[]>`
    SELECT daily_cents, monthly_cents FROM gf_dept_quotas WHERE department_id = ${deptId} AND effective_month = ${next.toISOString().slice(0, 10)}::date`;
  const [pending] = await db<{ amount: number; gap: number }[]>`
    SELECT coalesce(sum(d.amount_cents), 0)::bigint AS amount, coalesce(sum((d.payload->>'requestedGapCents')::bigint),0)::bigint AS gap
    FROM gf_docs d
    WHERE d.doc_type = 'petty_purchase' AND d.department_id = ${deptId} AND d.payload->>'day' = ${day}
      AND d.withdrawn_at IS NULL AND d.payload->>'deferredQuota' = 'true'
      AND (SELECT f.status FROM gf_flows f WHERE f.doc_id = d.id ORDER BY f.round DESC LIMIT 1) IN ('pending','returned')`;
  const [o] = await db<{ overdue: number; split: number }[]>`
    SELECT count(*) FILTER (WHERE d.due_on < ${day}::date AND d.completed_at IS NULL AND d.withdrawn_at IS NULL)::int AS overdue,
           count(*) FILTER (WHERE (d.payload->>'splitSuspect')::boolean AND d.payload->>'day' BETWEEN ${monthStart(day)} AND ${day})::int AS split
    FROM gf_docs d WHERE d.doc_type = 'petty_purchase' AND d.department_id = ${deptId} AND d.withdrawn_at IS NULL
      AND (d.due_on < ${day}::date OR d.payload->>'day' BETWEEN ${monthStart(day)} AND ${day})
      AND (SELECT status FROM gf_flows f WHERE f.doc_id=d.id ORDER BY round DESC LIMIT 1) <> 'rejected'`;
  const q = quotaCheck({ ...limits, dayTaken: t.dayUsed + t.dayFrozen, monthTaken: t.monthUsed + t.monthFrozen, amount: 0 });
  return {
    departmentId: deptId,
    departmentName: name,
    day,
    month: day.slice(0, 7),
    ...limits,
    dayUsed: t.dayUsed,
    dayFrozen: t.dayFrozen,
    monthUsed: t.monthUsed,
    monthFrozen: t.monthFrozen,
    pendingDay: Number(pending!.amount),
    pendingGapDay: Number(pending!.gap),
    specialDay: t.specialDay,
    specialMonth: t.specialMonth,
    dayRemaining: limits.dailyLimit - t.dayUsed - t.dayFrozen,
    monthRemaining: limits.monthlyLimit - t.monthUsed - t.monthFrozen,
    warn: q.warn,
    overdue: o!.overdue,
    splitSuspects: o!.split,
    nextMonth: n ? { dailyLimit: Number(n.dailyCents), monthlyLimit: Number(n.monthlyCents) } : null,
  };
}

export const sendPettyWeekly = (sql: Sql, tz: string, now = new Date()) => publishQuotaWeeks(sql, tz, quotaView, now);

export function registerPettyRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const tz = deps.config.timezone;
  TZ = tz;
  const signedIn = guard();
  const staffOnly: preHandlerAsyncHookHandler = async function (req, reply) {
    await signedIn.call(this, req, reply);
    if ((NOT_EMPLOYEE_ROLES as readonly string[]).includes(req.actor.role)) throw forbidden('这个账号不能用业财法审批');
  };
  // 办事（冲正、逾期复核、补发票、提额度建议）只认真实有效的角色授权：权限管理员（gf.roles）不能代行财总、内控、财务（业财法 V2.0 第 1 批）；
  // 只是看（额度公示、某部门额度）的，权限管理员照旧看得到
  // scope：办某一张单 / 某个部门的事时只认管得到的授权；不给是全局的事（只认不限部门的授权）
  const hasRole = async (actor: Actor, roles: readonly GfRole[], scope?: { entityId?: number | null; departmentId: number | null }) =>
    (await rolesOf(sql, actor.id, undefined, scope)).some((r) => roles.includes(r));
  registerQuotaHistory(app, sql, tz, staffOnly);
  registerDeliveryRoutes(app, deps, staffOnly);

  app.post('/api/gf/petty/preview', { preHandler: staffOnly }, async (req) => visiblePreview(sql, await assess(sql, req.actor, parse(PettyFields, req.body), todayIn(tz)), req.actor));
  // 03。供应链负责人先按有效 ERP 编码核对经营主体和主档，前端不接受任意数字 ID。
  const aliasCode = z.string().trim().min(1).max(80);
  app.get('/api/gf/petty/aliases', { preHandler: staffOnly }, async (req) => {
    const { supplierCode } = parse(z.object({ supplierCode: aliasCode.optional() }), req.query ?? {});
    const entity = await storeEntity(sql);
    const allowed = await hasRole(req.actor, ['supply_chain_head'], { entityId: entity, departmentId: null });
    if (!supplierCode) return { allowed };
    if (!allowed) throw forbidden('需要本主体供应链负责人核对别名');
    const [row] = await sql<
      { name: string; entityName: string; id: number; code: string }[]
    >`SELECT s.name,e.name AS entity_name,s.id,s.code FROM suppliers s JOIN legal_entities e ON e.id=${entity} WHERE s.code=${supplierCode} AND s.active AND e.active`;
    if (!row) throw notFound('查无有效供应商编码');
    const names = await sql<{ name: string }[]>`SELECT name_key AS name FROM gf_petty_aliases WHERE entity_id=${entity} AND supplier_id=${row.id} ORDER BY name_key LIMIT 31`;
    return {
      supplierCode: row.code,
      supplierName: row.name,
      entityName: row.entityName,
      entityId: entity,
      supplierId: Number(row.id),
      aliases: names.slice(0, 30).map((r) => r.name),
      more: names.length > 30,
    };
  });
  app.post('/api/gf/petty/aliases', { preHandler: staffOnly }, async (req) => {
    const v = parse(
      z.object({
        supplierCode: aliasCode,
        alias: z
          .string()
          .trim()
          .min(2)
          .max(80)
          .refine((s) => normSupplier(s).length >= 2 && normSupplier(s).length <= 80, '请核对别名长度'),
        checked: z.object({ supplierId: z.number().int().positive(), entityId: z.number().int().positive(), supplierName: z.string().min(1) }),
      }),
      req.body,
    );
    return sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      const entity = await storeEntity(tx, true);
      if (!(await rolesOf(tx, req.actor.id, undefined, { entityId: entity, departmentId: null })).includes('supply_chain_head')) throw forbidden('需要本主体供应链负责人核对别名');
      await lockNames(tx, entity, true);
      const [row] = await tx<{ id: number; name: string }[]>`SELECT id,name FROM suppliers WHERE code=${v.supplierCode} AND active FOR SHARE`;
      if (!row) throw notFound('查无有效供应商编码');
      if (v.checked.supplierId !== Number(row.id) || v.checked.entityId !== entity || v.checked.supplierName !== row.name)
        throw conflict('GF_ALIAS_CHANGED', '经营主体或供应商档案已经变化，请重新核对');
      const prev = await vendor(tx, entity, v.alias);
      if (prev.id !== null && prev.id !== Number(row.id)) throw conflict('GF_ALIAS_EXISTS', '该名称已对应其他供应商，不可覆盖');
      if (prev.id === null) {
        const name = normSupplier(v.alias);
        await tx`INSERT INTO gf_petty_aliases(entity_id,name_key,supplier_id,created_by) VALUES (${entity},${name},${row.id},${req.actor.id})`;
        await writeAudit(tx, { staffId: req.actor.id, action: 'gf_petty', targetType: 'supplier', targetId: Number(row.id), detail: { op: 'supplier_alias', name, entity }, ip: req.ip });
      }
      return { ok: true };
    });
  });
  app.post('/api/gf/petty/formal', { preHandler: [staffOnly, guard('request.create')] }, async (req) => {
    const v = parse(PettyInput.extend({ imageIds: z.array(z.number().int().positive()).max(MAX_LINE_IMAGES).default([]), link: z.string().trim().max(600).default('') }), req.body);
    if (v.link && !/^https?:\/\/\S+$/i.test(v.link)) throw unprocessable('LINK_INVALID', '请填写有效的参考链接');
    const entity = await storeEntity(sql);
    const dept = await resolveDepartment(sql, req.actor, v.departmentId);
    const src = {
      key: v.clientKey,
      departmentId: dept,
      entityId: entity,
      storeId: currentStoreId(),
      supplier: v.supplierName,
      items: v.items,
      qty: v.qty,
      kind: v.kind,
      urgent: v.urgent,
      amountCents: v.amountCents,
      quoteNote: v.quoteNote,
      necessityNote: v.necessityNote ?? '',
      splitNote: v.splitNote ?? '',
      imageIds: v.imageIds,
      link: v.link,
    };
    const { purposes } = await loadExpenseRules(sql);
    const saved = await saveDraft(
      deps,
      v.clientKey,
      {
        saveId: v.clientKey,
        rev: 0,
        body: {
          departmentId: dept,
          priority: v.urgent ? 'urgent' : 'normal',
          note: ('零采转入 ' + src.necessityNote).slice(0, 300),
          lines: [
            {
              kind: 'new',
              name: v.items.slice(0, 80),
              details: v.items,
              qty: String(v.qty),
              unit: '件',
              supplierInfo: v.supplierName,
              link: v.link,
              imageIds: v.imageIds,
              purpose: purposes.includes('其他') ? '其他' : (purposes[0] ?? ''),
              note: src.splitNote.slice(0, 200),
              refPrice: v.amountCents % v.qty === 0 ? (v.amountCents / v.qty / 100).toFixed(2) : '',
            },
          ],
        },
      },
      req.actor,
      src,
    );
    return { draftKey: saved.key };
  });
  app.post('/api/gf/petty', { preHandler: staffOnly }, async (req) => ({ docId: await createPetty(deps, req.body, req.actor, req.ip) }));
  app.post('/api/gf/petty/:id/accept', { preHandler: staffOnly }, async (req) => {
    const { id } = parse(idParam, req.params);
    await accept(deps, id, req.body, req.actor, req.ip);
    return { ok: true };
  });
  app.post('/api/gf/petty/:id/invoice', { preHandler: staffOnly }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { invoiceNo, clientKey } = parse(z.object({ clientKey: uuid.optional(), invoiceNo: z.string().trim().min(4, '请填发票号').max(40) }), req.body);
    await sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      const doc = await loadDoc(tx, id, true);
      if (doc.docType !== 'petty_purchase' || !doc.payload.acceptance) throw conflict('GF_STEP', '验收以后才能补发票');
      if (doc.createdBy !== req.actor.id && !(await rolesOf(tx, req.actor.id, undefined, docScope(doc))).some((r) => r === 'finance_reviewer' || r === 'finance_chief'))
        throw forbidden('只有经办人或财务能补发票');
      if (!(await fillPettyInvoice(tx, doc, req.actor, invoiceNo, clientKey, todayIn(tz)))) return;
      await writeAudit(tx, { staffId: req.actor.id, action: 'gf_petty', targetType: 'gf_doc', targetId: id, detail: { op: 'invoice', invoiceNo }, ip: req.ip });
    });
    return { ok: true };
  });
  app.post('/api/gf/petty/:id/reverse', { preHandler: staffOnly }, async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(z.object({ clientKey: uuid, amountCents: z.number().int().positive(), reason: z.string().trim().min(2).max(200) }), req.body);
    await sql.begin(async (tx) => {
      const doc = await loadDoc(tx, id, true);
      if (doc.docType !== 'petty_purchase') throw notFound('不是零星采购');
      if (!(await hasRole(req.actor, ['finance_chief'], docScope(doc)))) throw forbidden('冲正要财总来做');
      await lockDepts(tx, [doc.departmentId!]);
      // 同一操作编号原样重提：两池各记一条，任一条已在就是做过了（只认原样的金额），不按剩下的占用再冲一遍
      const [prior] = await tx<{ n: number; s: number; docId: number }[]>`
        SELECT count(*)::int AS n, coalesce(sum(amount_cents), 0)::bigint AS s, min(doc_id) AS doc_id FROM gf_quota_ledger
        WHERE op_key IN (${`reverse:${input.clientKey}`}, ${`reverse:${input.clientKey}:special`})`;
      if (prior!.n > 0) {
        if (Number(prior!.docId) !== id || Number(prior!.s) !== input.amountCents) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已经用于另一笔冲正，请刷新页面后重试');
        return;
      }
      if ((doc.payload.acceptance as { receiptId?: number } | undefined)?.receiptId) throw conflict('GF_PETTY_LINKED', '已关联入库和原打款，不能只冲额度，请财务核对更正');
      const l = await docLedger(tx, id);
      if (input.amountCents > l.used) throw unprocessable('GF_REVERSE', `冲正金额超过实际占用 ${yuan(l.used)}`);
      // 先冲专项特批那部分（超额是最后花出去的），冲完再冲普通额度
      const fromSpecial = Math.min(input.amountCents, l.specialUsed);
      const base = { deptId: l.dept!, day: l.day!, kind: 'reverse' as const, docId: id, opKey: `reverse:${input.clientKey}`, note: input.reason, actorId: req.actor.id };
      await ledger(tx, { ...base, amount: fromSpecial, pool: 'special' });
      await ledger(tx, { ...base, amount: input.amountCents - fromSpecial });
      await writeAudit(tx, { staffId: req.actor.id, action: 'gf_petty', targetType: 'gf_doc', targetId: id, detail: { op: 'reverse', amountCents: input.amountCents }, ip: req.ip });
    });
    return docLedger(sql, id);
  });
  app.get('/api/gf/petty/:id/ledger', { preHandler: staffOnly }, async (req) => {
    const doc = await loadDoc(sql, parse(idParam, req.params).id);
    if (doc.docType !== 'petty_purchase') throw notFound('不是零星采购');
    if (
      doc.createdBy !== req.actor.id &&
      !can(req.actor, 'gf.roles') &&
      !(await hasRole(req.actor, OVERSIGHT, docScope(doc))) &&
      !(await quotaScope(sql, req.actor, todayIn(tz))).some((d) => d.id === doc.departmentId)
    )
      throw forbidden('无权查看该事项的额度台账');
    return docLedger(sql, doc.id);
  });
  app.post('/api/gf/petty/overdue-reviews', { preHandler: staffOnly }, async (req) => {
    const input = parse(z.object({ staffId: z.number().int().positive(), note: z.string().trim().min(2).max(200) }), req.body);
    if (!(await hasRole(req.actor, ['finance_chief']))) throw forbidden('逾期恢复要财总复核');
    await sql`INSERT INTO gf_overdue_reviews (staff_id, reviewed_by, note) VALUES (${input.staffId}, ${req.actor.id}, ${input.note})`;
    await writeAudit(sql, { staffId: req.actor.id, action: 'gf_petty', targetType: 'staff', targetId: input.staffId, detail: { op: 'overdue_review', note: input.note }, ip: req.ip });
    return { ok: true };
  });
  app.get('/api/gf/petty/board', { preHandler: staffOnly }, async (req) => {
    const day = todayIn(tz);
    const depts = (await quotaScope(sql, req.actor, day)).filter((d) => d.oversee);
    if (!depts.length) throw forbidden('额度公示给内控、财务、CFO、董事长看');
    return Promise.all(depts.map((d) => quotaView(sql, Number(d.id), d.name, day)));
  });
  app.get('/api/gf/petty/quota/:id', { preHandler: staffOnly }, async (req) => {
    const { id } = parse(idParam, req.params);
    const [d] = await sql<{ name: string; headId: number | null }[]>`SELECT name, head_id FROM departments WHERE id = ${id}`;
    if (!d) throw notFound('没有这个部门');
    const [me] = await sql<{ departmentId: number | null }[]>`SELECT department_id FROM staff WHERE id = ${req.actor.id}`;
    if (Number(d.headId) !== req.actor.id && Number(me?.departmentId) !== id && !can(req.actor, 'gf.roles') && !(await hasRole(req.actor, OVERSIGHT, { departmentId: id, entityId: null })))
      throw forbidden('只能看本部门的额度');
    return quotaView(sql, id, d.name, todayIn(tz));
  });
  app.post('/api/gf/quota-adjust', { preHandler: staffOnly }, async (req) => {
    const input = parse(AdjustInput, req.body);
    if (input.monthlyCents < input.dailyCents) throw unprocessable('GF_QUOTA', '月额度不能小于日额度');
    const requestHash = hashRequest({ ...input, clientKey: undefined });
    const docId = await sql.begin(async (tx) => {
      await setTxTimeouts(tx);
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`gf_adjust:${input.clientKey}`},0))`;
      // 同一编号原样重提拿回原来那一份；换了内容或换了人的拒绝（锁里核对内容，2026-12-09 同类排查）
      const [r] = await tx<{ id: number; createdBy: number; requestHash: string | null }[]>`SELECT id, created_by, request_hash FROM gf_docs WHERE client_key = ${input.clientKey}`;
      if (r) {
        if (Number(r.createdBy) !== req.actor.id || r.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一份额度建议，请刷新页面后重新填写');
        return Number(r.id);
      }
      const [d] = await tx<{ name: string }[]>`SELECT name FROM departments WHERE id = ${input.departmentId} AND active`;
      if (!d) throw unprocessable('GF_DEPT', '部门不存在或已停用');
      const id = await insertDoc(
        tx,
        {
          docType: 'quota_adjust',
          title: `月度额度核定：${d.name} ${input.month}（日 ${yuan(input.dailyCents)} / 月 ${yuan(input.monthlyCents)}）`,
          note: input.reason,
          departmentId: input.departmentId,
          amountCents: input.monthlyCents,
          payload: { month: input.month, dailyCents: input.dailyCents, monthlyCents: input.monthlyCents },
          clientKey: input.clientKey,
          requestHash,
        },
        req.actor,
        todayIn(tz),
      );
      const doc = await loadDoc(tx, id, true);
      await submitFlow(tx, doc, await templateFor(tx, doc), req.actor);
      return id;
    });
    return { docId };
  });
  app.post('/api/gf/settings/purchase-dept', { preHandler: guard('gf.roles') }, async (req) => {
    const { departmentId } = parse(z.object({ departmentId: z.number().int().positive() }), req.body);
    await sql`
      INSERT INTO gf_settings (key, value, updated_by) VALUES ('purchase_dept_id', ${sql.json(departmentId)}, ${req.actor.id})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
    return { departmentId };
  });
  // 8.2.15：带上现在的阈值（零星采购页的说明按它写）
  app.get('/api/gf/settings', { preHandler: staffOnly }, async () => ({ purchaseDeptId: await purchaseDeptId(sql), rules: await loadGfRules(sql) }));
}
