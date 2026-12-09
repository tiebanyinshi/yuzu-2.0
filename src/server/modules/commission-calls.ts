// 扩钟提成待确认（技师项目与提成 12.08 第 1 批，docs/TECH_COMMISSION_1208.md 第 4.4、4.6 节）：
// 按分钟的版本里，扩钟明细按「实际分钟 × 板块单价」算建议金额、标待确认；后台「技师 → 扩钟提成」改金额、确认。
// 确认只追加 commission_call_reviews（同一条明细以最后一次为准），不碰账单、钟单；报表与提成导出按确认金额算。
// 锁：按明细取事务咨询锁 commission_call:<明细编号> → 核对页面带来的上一次确认编号 → 插一行（docs/LOCKING.md）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { CheckoutCommissionLine, CommissionCallHistory, CommissionCallList, CommissionCallRow } from '@shared/clockroom';
import { can } from '@shared/permissions';
import { isUniqueViolation, readSnapshot, type Db } from '../db';
import { guard } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import type { Deps } from '../lib/context';
import { badRequest, conflict, notFound } from '../lib/errors';
import { cents, parse } from '../lib/validate';
import { currentStoreId } from '../lib/store-context';
import { settledTechnicianLines, withCommission } from './commission';
import { reportClock, reportPeriod } from './reports';
import { loadTechnicians } from './technicians';

/** 时段内结账了的、按分钟算的扩钟明细（只看结账计入的，反结账冲回的按同一金额自动冲） */
export async function commissionCalls(db: Db, from: string, to: string): Promise<Omit<CommissionCallList, 'canConfirm'>> {
  const lines = (await withCommission(db, await settledTechnicianLines(db, from, to))).filter((l) => l.call && l.sign > 0);
  const techs = await loadTechnicians(db);
  const rows: CommissionCallRow[] = lines.map((l) => {
    const t = techs.get(l.technicianId);
    return {
      lineId: Number(l.lineId),
      businessDate: l.businessDate,
      checkoutNo: l.checkoutNo,
      checkoutAt: new Date(l.checkoutAt).toISOString(),
      tagCode: l.tagCode,
      technicianId: l.technicianId,
      techNo: t?.techNo ?? '',
      technicianName: t?.name ?? '',
      itemName: l.name,
      quantity: l.quantity,
      amount: l.amount,
      minutes: l.minutes,
      formula: l.formula,
      suggested: l.call!.suggested,
      status: l.call!.status,
      confirmed: l.call!.confirmed,
      reviewId: l.call!.reviewId,
      reason: l.call!.reason,
      reviewedBy: l.call!.reviewedBy,
      reviewedAt: l.call!.reviewedAt,
    };
  });
  const totals = { pending: 0, pendingAmount: 0, confirmed: 0, confirmedAmount: 0 };
  for (const r of rows) {
    if (r.status === 'pending') {
      totals.pending += 1;
      totals.pendingAmount += r.suggested;
    } else {
      totals.confirmed += 1;
      totals.confirmedAmount += r.confirmed ?? 0;
    }
  }
  return { from, to, rows, totals };
}

/** 一张结账单（结账计入那一次）每条技师明细的提成与计算式 */
export async function checkoutCommission(db: Db, checkoutId: number, businessDate: string): Promise<CheckoutCommissionLine[]> {
  const lines = (await withCommission(db, await settledTechnicianLines(db, businessDate, businessDate))).filter((l) => Number(l.checkoutId) === checkoutId && l.sign > 0);
  const techs = await loadTechnicians(db);
  return lines.map((l) => {
    const t = techs.get(l.technicianId);
    return {
      lineId: Number(l.lineId),
      technician: t ? `${t.techNo} 号 ${t.name}` : '',
      itemName: l.name,
      minutes: l.minutes,
      formula: l.formula,
      amount: l.base + l.bonus,
      callStatus: l.call?.status ?? null,
    };
  });
}

/** 这条明细最近一次结账（还没反结账的）所在的营业日；没结账、已反结账的为空 */
async function settledDateOf(db: Db, lineId: number): Promise<string | null> {
  const [row] = await db<{ businessDate: string }[]>`
    SELECT k.business_date::text AS business_date
    FROM bill_lines l JOIN checkout_bills cb ON cb.bill_id = l.bill_id JOIN checkouts k ON k.id = cb.checkout_id
    WHERE l.id = ${lineId} AND k.store_id = ${currentStoreId()} AND k.voided_at IS NULL
      AND l.posted_at <= k.created_at AND (l.voided_at IS NULL OR l.voided_at > k.created_at)
    ORDER BY k.created_at DESC LIMIT 1`;
  return row?.businessDate ?? null;
}

const ConfirmInput = z.object({
  clientKey: z.string().uuid('操作编号不正确'),
  amount: cents('确认金额').max(10_000_000, '确认金额过大'),
  reason: z.string().trim().max(100, '原因最多 100 字').default(''),
  /** 页面看到的上一次确认编号（第一次为空） */
  previousId: z.number().int().positive().nullable(),
});

export function registerCommissionCallRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;

  app.get('/api/admin/technicians/commission/calls', { preHandler: guard('report.commission') }, async (req): Promise<CommissionCallList> => {
    const { today } = await reportClock(deps);
    const { from, to } = reportPeriod(req.query, today);
    const list = await readSnapshot(sql, (tx) => commissionCalls(tx, from, to));
    return { ...list, canConfirm: can(req.actor, 'settings.manage') };
  });

  app.get('/api/admin/technicians/commission/calls/:lineId/history', { preHandler: guard('report.commission') }, async (req): Promise<CommissionCallHistory[]> => {
    const lineId = parse(z.object({ lineId: z.coerce.number().int().positive() }), req.params).lineId;
    const rows = await sql<CommissionCallHistory[]>`
      SELECT r.id, r.suggested_amount::int AS suggested, r.confirmed_amount::int AS confirmed, r.reason, s.display_name AS created_by_name, r.created_at
      FROM commission_call_reviews r LEFT JOIN staff s ON s.id = r.created_by
      WHERE r.bill_line_id = ${lineId} AND r.store_id = ${currentStoreId()} ORDER BY r.id DESC`;
    return rows.map((r) => ({ ...r, id: Number(r.id), createdAt: new Date(r.createdAt).toISOString() }));
  });

  // 确认（改）扩钟提成：只追加一行。原样重提（同一个操作编号、同样的内容）拿回原来那一行
  app.post('/api/admin/technicians/commission/calls/:lineId/confirm', { preHandler: guard('settings.manage') }, async (req) => {
    const lineId = parse(z.object({ lineId: z.coerce.number().int().positive() }), req.params).lineId;
    const input = parse(ConfirmInput, req.body);
    const store = currentStoreId();
    // 同一个操作编号：内容一样拿回原来那一行，不一样的拒绝。锁外先看一次（省得白算），锁里再看一次（并发同编号不同内容的第二笔
    // 在锁里才看得见第一笔，验收报的 commission-confirm-concurrent-replay-different-amount）
    const replay = async (db: Db) => {
      const [old] = await db<{ id: number; billLineId: number; confirmedAmount: number; reason: string; previousId: number | null }[]>`
        SELECT id, bill_line_id, confirmed_amount::int AS confirmed_amount, reason, previous_id FROM commission_call_reviews WHERE client_key = ${input.clientKey}`;
      if (!old) return null;
      const same =
        Number(old.billLineId) === lineId && old.confirmedAmount === input.amount && old.reason === input.reason && (old.previousId === null ? null : Number(old.previousId)) === input.previousId;
      if (!same) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已用于另一次确认，请刷新后重试');
      return { id: Number(old.id) };
    };
    const done = await replay(sql);
    if (done) return done;
    const date = await settledDateOf(sql, lineId);
    if (!date) throw notFound('这条明细没有结账或已反结账');
    // 建议金额与这条是不是按分钟算的扩钟：照报表同一算法算（事务外，只读）
    const line = (await withCommission(sql, await settledTechnicianLines(sql, date, date))).find((l) => Number(l.lineId) === lineId && l.sign > 0);
    if (!line?.call) throw badRequest('这条明细不是按分钟算的扩钟，不用确认');
    if (input.amount !== line.call.suggested && !input.reason) throw badRequest('金额与建议金额不同，请写原因');
    const write = sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`commission_call:${lineId}`}, 0))`;
      const again = await replay(tx);
      if (again) return again.id;
      const [last] = await tx<{ id: number }[]>`SELECT id FROM commission_call_reviews WHERE bill_line_id = ${lineId} ORDER BY id DESC LIMIT 1`;
      const lastId = last ? Number(last.id) : null;
      if (lastId !== input.previousId) throw conflict('COMMISSION_CALL_STALE', '这条扩钟提成刚被别人确认过，请刷新后再看');
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO commission_call_reviews (store_id, bill_line_id, technician_id, suggested_amount, confirmed_amount, reason, previous_id, client_key, created_by)
        VALUES (${store}, ${lineId}, ${line.technicianId}, ${line.call!.suggested}, ${input.amount}, ${input.reason}, ${input.previousId}, ${input.clientKey}, ${req.actor.id})
        RETURNING id`;
      await writeAudit(tx, {
        staffId: req.actor.id,
        action: 'commission_call_confirmed',
        targetType: 'bill_line',
        targetId: lineId,
        detail: {
          summary: `确认扩钟提成：${line.checkoutNo} ${line.name}，建议 ¥${(line.call!.suggested / 100).toFixed(2)}，确认 ¥${(input.amount / 100).toFixed(2)}${input.reason ? `（${input.reason}）` : ''}`,
          suggested: line.call!.suggested,
          confirmed: input.amount,
          before: line.call!.confirmed,
          reason: input.reason,
        },
        ip: req.ip,
      });
      return Number(row!.id);
    });
    // 同一个编号同时提给两条明细（两把不同的锁）：唯一索引拦下后一笔，再按内容核对一次（不一样的 409）
    const id = await write.catch(async (e: unknown) => {
      const prior = isUniqueViolation(e, 'commission_call_reviews_client_key_uq') ? await replay(sql) : null;
      if (prior) return prior.id;
      throw e;
    });
    return { id };
  });
}
