// OA 工资表「一键拉取选定月份已结账技师提成」（店主 2026-12-22 技师 0→1 断点 4）：
//   · 预览（GET /api/oa/payroll/batches/:id/tech-commission/preview）：
//     只读按工资表月份与门店范围聚合已结账（含反结账冲回）技师提成，按 technicians.staff_id 映射到本批次在职员工名单，
//     并明确警示：① 未绑定 OA 账号或不在发薪名单中的有提成技师；② 存在待确认扩钟金额（暂按建议金额计入）。
//   · 写入草稿（POST /api/oa/payroll/batches/:id/tech-commission/pull）：
//     锁草稿工资表行（oa_payroll_batches FOR UPDATE，与编辑、导入同序无环），在锁内实时重算该月已结账提成并写入目标金额列；
//     对在职名单内但尚未在表中的员工自动补行；写入 oa_payroll_tech_commission_pulled 审计（不记个人金额）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PayrollTechCommissionMatched, PayrollTechCommissionPreview, PayrollTechCommissionPullResult, PayrollTechCommissionUnlinked, PayslipField, PayslipValues } from '@shared/oa-payroll';
import { readSnapshot, type Db } from '../../db';
import { writeAudit } from '../../lib/audit';
import type { Deps } from '../../lib/context';
import { unprocessable } from '../../lib/errors';
import { DEFAULT_STORE_ID, runWithStoreSet } from '../../lib/store-context';
import { parse } from '../../lib/validate';
import { settledTechnicianLines, withCommission } from '../commission';
import { batchScope, canManagePayroll, loadBatch, lockDraft, monthEnd, monthStart, scopeOf, staffFor, touch, type PayrollScope } from './payroll';

const BatchParam = z.object({ id: z.coerce.number().int().positive('工资表编号不正确') });
const PullInput = z.object({
  fieldKey: z.string('请选择要写入的金额列').min(1, '请选择要写入的金额列').max(30),
  /** 目标列已有手填金额时是否覆盖：默认 true（刷新为系统最新提成）；false 时仅填空白单元格 */
  overwriteNonEmpty: z.boolean().default(true),
});

interface TechMetaRow {
  id: number;
  techNo: string;
  name: string;
  staffId: number | null;
  storeId: number;
  storeName: string;
}

type ComputedTechCommission = Omit<PayrollTechCommissionPreview, 'batchId' | 'month' | 'moneyFields' | 'recommendedFieldKey'>;

/** 解析批次对应的门店编号集合（全店则取所有门店） */
async function resolveStoreIds(db: Db, scope: PayrollScope): Promise<number[]> {
  if (!scope.all) return scope.stores.length ? scope.stores : [DEFAULT_STORE_ID];
  const rows = await db<{ id: number }[]>`SELECT id::int AS id FROM stores ORDER BY id`;
  return rows.length ? rows.map((r) => r.id) : [DEFAULT_STORE_ID];
}

/** 选定月份 + 批次门店范围的已结账技师提成与发薪名单映射计算 */
async function computeBatchTechCommission(db: Db, batchId: number, month: string, fields: PayslipField[], scope: PayrollScope): Promise<ComputedTechCommission> {
  const from = monthStart(month);
  const to = monthEnd(month);
  const storeIds = await resolveStoreIds(db, scope);
  const moneyKeys = fields.filter((f) => f.kind === 'money').map((f) => f.key);

  const [lines, roster, existingSlips, techMeta] = await Promise.all([
    runWithStoreSet(storeIds, async () => withCommission(db, await settledTechnicianLines(db, from, to))),
    staffFor(db, month, scope),
    db<{ staffId: number; values: PayslipValues }[]>`SELECT staff_id::int AS staff_id, values FROM oa_payslips WHERE batch_id = ${batchId}`,
    db<TechMetaRow[]>`
      SELECT t.id::int AS id, t.tech_no, t.name, t.staff_id::int AS staff_id, t.store_id::int AS store_id, coalesce(st.name, '本店') AS store_name
      FROM technicians t LEFT JOIN stores st ON st.id = t.store_id
      WHERE t.store_id IN ${db(storeIds)}`,
  ]);

  const slipByStaff = new Map(existingSlips.map((s) => [s.staffId, s.values]));
  const techById = new Map(techMeta.map((t) => [t.id, t]));

  // 先按技师汇总该月已结账（含反结账冲回）钟数、提成合计与待确认扩钟金额
  const byTech = new Map<number, { clocks: number; commissionCents: number; pendingCallCents: number }>();
  let pendingCallCount = 0;
  let pendingCallTotalCents = 0;
  for (const l of lines) {
    const tid = Number(l.technicianId);
    const cur = byTech.get(tid) ?? { clocks: 0, commissionCents: 0, pendingCallCents: 0 };
    const money = l.base + l.bonus;
    cur.clocks += l.sign * l.quantity;
    cur.commissionCents += money;
    if (l.call?.status === 'pending') {
      cur.pendingCallCents += money;
      pendingCallCount += l.sign;
      pendingCallTotalCents += money;
    }
    byTech.set(tid, cur);
  }

  // 再按 staff_id 聚合进本批次在职员工名单；未绑账号或不在名单的有提成技师进入 unlinked 警示。
  // 注意：同一员工当月已结账随后全部反结账冲回净额归零（clocks=0, commissionCents=0）时，只要该员工仍在草稿工资表中，
  // 必须保留在 matched 中（commissionCents=0），确保再次以 overwriteNonEmpty=true 拉取时能把旧提成覆写归零，避免错发已冲回提成。
  const matchedByStaff = new Map<number, PayrollTechCommissionMatched>();
  const unlinked: PayrollTechCommissionUnlinked[] = [];

  for (const [tid, agg] of byTech.entries()) {
    const tm = techById.get(tid);
    if (!tm) continue;
    const isZeroNet = agg.clocks === 0 && agg.commissionCents === 0;
    const person = tm.staffId === null ? undefined : roster.get(tm.staffId);
    if (tm.staffId === null || !person || person.offRoster) {
      if (isZeroNet) continue;
      unlinked.push({
        technicianId: tid,
        techNo: tm.techNo,
        techName: tm.name,
        storeName: tm.storeName,
        clocks: agg.clocks,
        commissionCents: agg.commissionCents,
        pendingCallCents: agg.pendingCallCents,
        reason:
          tm.staffId === null
            ? '未绑定 OA 员工账号（请先在技师名册或技师手机端绑定）'
            : person?.offRoster
              ? `已绑账号「${person.name}」不在本月发薪名单（${person.offRoster}）`
              : '绑定的 OA 员工账号不在本工资表门店范围内',
      });
      continue;
    }
    const cur = matchedByStaff.get(tm.staffId);
    if (cur) {
      if (!cur.techNos.includes(tm.techNo)) cur.techNos.push(tm.techNo);
      cur.clocks += agg.clocks;
      cur.commissionCents += agg.commissionCents;
      cur.pendingCallCents += agg.pendingCallCents;
    } else {
      const vals = slipByStaff.get(tm.staffId);
      const existingValues: Record<string, number | null> = {};
      for (const k of moneyKeys) {
        const v = vals?.[k];
        existingValues[k] = typeof v === 'number' ? v : null;
      }
      matchedByStaff.set(tm.staffId, {
        staffId: tm.staffId,
        empNo: person.empNo,
        staffName: person.name,
        departmentName: person.departmentName,
        techNos: [tm.techNo],
        clocks: agg.clocks,
        commissionCents: agg.commissionCents,
        pendingCallCents: agg.pendingCallCents,
        inBatch: vals !== undefined,
        existingValues,
      });
    }
  }

  // 已从草稿表移出且净额归零的员工不自动补行；留在草稿表内的保留以便刷新归零
  const matched = [...matchedByStaff.values()]
    .filter((m) => m.inBatch || m.clocks !== 0 || m.commissionCents !== 0)
    .sort((a, b) => (a.empNo ?? '').localeCompare(b.empNo ?? '') || a.staffId - b.staffId);
  unlinked.sort((a, b) => a.techNo.localeCompare(b.techNo, 'zh-CN', { numeric: true }));
  const matchedTotalCents = matched.reduce((s, r) => s + r.commissionCents, 0);
  const unlinkedTotalCents = unlinked.reduce((s, r) => s + r.commissionCents, 0);

  return {
    from,
    to,
    matched,
    unlinked,
    matchedTotalCents,
    unlinkedTotalCents,
    pendingCallCount: Math.max(0, pendingCallCount),
    pendingCallTotalCents,
  };
}

function recommendMoneyFieldKey(moneyFields: readonly PayslipField[]): string | null {
  const byLabel = moneyFields.find((f) => /提成/.test(f.label));
  if (byLabel) return byLabel.key;
  const nonNet = moneyFields.find((f) => !f.net);
  return nonNet?.key ?? moneyFields[0]?.key ?? null;
}

export function registerOaPayrollTechCommissionRoutes(app: FastifyInstance, { sql }: Deps) {
  const canManage = canManagePayroll(sql);

  app.get('/api/oa/payroll/batches/:id/tech-commission/preview', { preHandler: canManage }, async (req): Promise<PayrollTechCommissionPreview> => {
    const { id } = parse(BatchParam, req.params);
    const mine = await scopeOf(sql, req.actor);
    return readSnapshot(sql, async (tx) => {
      const b = await loadBatch(tx, id, mine);
      const moneyFields = b.fields.filter((f) => f.kind === 'money');
      const calc = await computeBatchTechCommission(tx, id, b.month, b.fields, batchScope(b.storeIds));
      return {
        batchId: id,
        month: b.month,
        from: calc.from,
        to: calc.to,
        moneyFields,
        recommendedFieldKey: recommendMoneyFieldKey(moneyFields),
        matched: calc.matched,
        unlinked: calc.unlinked,
        matchedTotalCents: calc.matchedTotalCents,
        unlinkedTotalCents: calc.unlinkedTotalCents,
        pendingCallCount: calc.pendingCallCount,
        pendingCallTotalCents: calc.pendingCallTotalCents,
      };
    });
  });

  app.post('/api/oa/payroll/batches/:id/tech-commission/pull', { preHandler: canManage }, async (req): Promise<PayrollTechCommissionPullResult> => {
    const { id } = parse(BatchParam, req.params);
    const input = parse(PullInput, req.body);
    const mine = await scopeOf(sql, req.actor);

    return sql.begin(async (tx) => {
      const b = await lockDraft(tx, id, mine);
      const field = b.fields.find((f) => f.key === input.fieldKey);
      if (!field || field.kind !== 'money') {
        throw unprocessable('INVALID_PAYROLL_FIELD', '所选列不是本工资表模板中的金额列，请刷新后重选');
      }
      const calc = await computeBatchTechCommission(tx, id, b.month, b.fields, b.scope);
      let updatedCount = 0;
      let addedSlipCount = 0;
      let skippedCount = 0;
      let totalCents = 0;

      for (const m of calc.matched) {
        const existingVal = m.existingValues[field.key] ?? null;
        if (!input.overwriteNonEmpty && existingVal !== null) {
          skippedCount += 1;
          continue;
        }
        if (!m.inBatch) {
          const vals: PayslipValues = { [field.key]: m.commissionCents };
          await tx`
            INSERT INTO oa_payslips (batch_id, staff_id, values, updated_by)
            VALUES (${id}, ${m.staffId}, ${tx.json(vals as never)}, ${req.actor.id})
            ON CONFLICT (batch_id, staff_id) DO UPDATE
              SET values = oa_payslips.values || EXCLUDED.values, updated_at = now(), updated_by = EXCLUDED.updated_by`;
          addedSlipCount += 1;
        } else {
          const patch: PayslipValues = { [field.key]: m.commissionCents };
          await tx`
            UPDATE oa_payslips
            SET values = values || ${tx.json(patch as never)}, updated_at = now(), updated_by = ${req.actor.id}
            WHERE batch_id = ${id} AND staff_id = ${m.staffId}`;
        }
        updatedCount += 1;
        totalCents += m.commissionCents;
      }

      if (updatedCount > 0) await touch(tx, id, req.actor.id);

      // 审计不记个人金额，只记拉取人数与目标列（严格遵守 OA 薪资审计规范）
      await writeAudit(tx, {
        staffId: req.actor.id,
        action: 'oa_payroll_tech_commission_pulled',
        targetType: 'oa_payroll_batch',
        targetId: id,
        detail: {
          month: b.month,
          fieldKey: field.key,
          fieldLabel: field.label,
          overwriteNonEmpty: input.overwriteNonEmpty,
          updatedCount,
          addedSlipCount,
          skippedCount,
          unlinkedCount: calc.unlinked.length,
        },
        ip: req.ip,
      });

      return {
        batchId: id,
        fieldKey: field.key,
        fieldLabel: field.label,
        updatedCount,
        addedSlipCount,
        skippedCount,
        totalCents,
      };
    });
  });
}
