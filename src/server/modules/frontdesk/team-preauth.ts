// 团队负责人先离场的预授权（收银台改版 CX23，店主 2026-12-07「全部挂主的团定金为主、预授权为辅」；docs/CASHIER_REVAMP.md 第 12 节）。
//
//   · 登记（POST /api/frontdesk/visits/:id/team-preauths，id 是团队的主手牌）：金额、POS 参考号、有效期、担保人（对接人担保线下办，这里只记名字）；
//   · 做单（POST /api/frontdesk/team-preauths/:id/complete）：预授权完成，必须填完成参考号与做单金额（不超过预授权金额）；
//   · 撤销（POST /api/frontdesk/team-preauths/:id/void）：POS 上撤了预授权，写原因；
//   · 只追加或带状态（登记 → 完成 / 撤销，保护函数管着），留经办人与时间；三种都带操作编号（team_preauth），都返回这个团的主手牌来访
//     （与「结果待确认」查回的一样，页面再取 GET /api/frontdesk/team-preauths 看这个团的预授权）。
//   · 预授权不是收进来的钱：钱在团队最后一起结账时按刷卡记（POS 参考号照 CX73 填），所以这里不锁班次、不记收款；
//     有效的（登记着没到期的、已完成的）算进挂主的保额（CX24，team-leave.ts 的 teamExposureOf）；到期前 1 天进收银台提醒（待确认）；进日报（settlement-sensitive.ts「预授权」）。
// 加锁（docs/LOCKING.md 第 1 节「团队接待」）：登记：同行组（FOR UPDATE）→ 主手牌的来访（FOR UPDATE），与离场、结账同一个「同行组 → 来访」方向，
// 之后只插入一行；做单、撤销只锁预授权一行（FOR UPDATE，锁住以后核对还是「已登记」），不碰来访、账单、班次。

import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { formatYuan } from '@shared/money';
import { TAG_DEPOSIT_SAFE_MAX_CENTS } from '@shared/tag-deposit';
import { PREAUTH_REF_PATTERN, normalizePreauthRef, preauthDueSoon, type TeamPreauth } from '@shared/team-preauth';
import { guard } from '../../auth/guard';
import type { Db, Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../../lib/context';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { idParam, parse } from '../../lib/validate';
import { assertOpen, businessDate, hashRequest, lockGroups, lockVisits, nextDocNo, runIdempotent, saveKey } from './common';
import { getVisit } from './visits';

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');
const posRef = (label: string) =>
  z
    .string(`请填${label}`)
    .transform((v) => normalizePreauthRef(v))
    .pipe(z.string().regex(PREAUTH_REF_PATTERN, `${label}是 POS 小票上的参考号：4–32 位字母或数字`));
const amount = z.number('预授权金额必须是数字').int('预授权金额必须精确到分').positive('预授权金额必须大于 0').max(TAG_DEPOSIT_SAFE_MAX_CENTS, '预授权金额过大');

const RegisterInput = z.object({
  clientKey,
  amount,
  posRef: posRef('POS 参考号'),
  /** 有效期到哪一刻（ISO 时间）：银行释放的时间，POS 小票上有 */
  expiresAt: z.iso.datetime({ offset: true, message: '请选预授权的有效期' }),
  guarantor: z.string('请写担保人').trim().min(1, '请写担保人').max(32, '担保人最多 32 个字'),
  note: z.string().trim().max(100, '备注最多 100 字').default(''),
});
const CompleteInput = z.object({ clientKey, completedRef: posRef('完成参考号'), amount });
const VoidInput = z.object({ clientKey, reason: z.string('请写撤销的原因').trim().min(2, '请写撤销的原因（至少 2 个字）').max(100, '原因最多 100 字') });

interface PreauthRow {
  id: number;
  preauthNo: string;
  groupId: number;
  bookingNo: string;
  teamName: string;
  masterVisitId: number;
  masterTagCode: string;
  amount: number;
  posRef: string;
  expiresAt: string;
  guarantor: string;
  note: string;
  status: TeamPreauth['status'];
  registeredByName: string;
  registeredAt: string;
  completedRef: string | null;
  completedAmount: number | null;
  completedByName: string | null;
  completedAt: string | null;
  voidedByName: string | null;
  voidedAt: string | null;
  voidReason: string | null;
}

const iso = (t: string | null) => (t === null ? null : new Date(t).toISOString());

/** 预授权清单（只读）：groupId 给了只列这个团的；open 只列还登记着的（收银台的到期提醒） */
export async function listPreauths(db: Db, o: { groupId?: number; open?: boolean }, now = new Date()): Promise<TeamPreauth[]> {
  const rows = await db<PreauthRow[]>`
    SELECT p.id, p.preauth_no, p.group_id, b.booking_no, b.team_name, p.master_visit_id, h.code AS master_tag_code, p.amount_cents AS amount, p.pos_ref,
           p.expires_at, p.guarantor, p.note, p.status, rs.display_name AS registered_by_name, p.registered_at,
           p.completed_ref, p.completed_amount_cents AS completed_amount, cs.display_name AS completed_by_name, p.completed_at,
           vs.display_name AS voided_by_name, p.voided_at, p.void_reason
    FROM team_preauths p JOIN group_bookings b ON b.id = p.group_booking_id
    JOIN visits v ON v.id = p.master_visit_id JOIN hand_tags h ON h.id = v.tag_id
    JOIN staff rs ON rs.id = p.registered_by LEFT JOIN staff cs ON cs.id = p.completed_by LEFT JOIN staff vs ON vs.id = p.voided_by
    WHERE p.store_id = ${currentStoreId()}
      ${o.groupId !== undefined ? db`AND p.group_id = ${o.groupId}` : db``}
      ${o.open ? db`AND p.status = 'registered'` : db``}
    ORDER BY p.expires_at, p.id LIMIT 200`;
  return rows.map((r) => {
    const view = {
      ...r,
      id: Number(r.id),
      groupId: Number(r.groupId),
      masterVisitId: Number(r.masterVisitId),
      amount: Number(r.amount),
      completedAmount: r.completedAmount === null ? null : Number(r.completedAmount),
      expiresAt: iso(r.expiresAt)!,
      registeredAt: iso(r.registeredAt)!,
      completedAt: iso(r.completedAt),
      voidedAt: iso(r.voidedAt),
    };
    return { ...view, dueSoon: preauthDueSoon(view, now.getTime()), expired: view.status === 'registered' && new Date(view.expiresAt).getTime() <= now.getTime() };
  });
}

/** CX24 的保额里算多少预授权：已完成的按做单金额，还登记着、没过有效期的按登记金额；撤销的、过了期还没做单的不算 */
export async function activePreauthCents(db: Db, groupId: number, at: Date): Promise<number> {
  const [r] = await db<{ n: number }[]>`
    SELECT coalesce(sum(CASE WHEN status = 'completed' THEN completed_amount_cents ELSE amount_cents END), 0)::bigint AS n
    FROM team_preauths WHERE group_id = ${groupId} AND (status = 'completed' OR (status = 'registered' AND expires_at > ${at}))`;
  return Number(r?.n ?? 0);
}

/** 登记一笔预授权（在团队的主手牌上）；返回主手牌的来访 */
export async function registerPreauth(deps: Deps, visitId: number, raw: unknown, ctx: OpContext) {
  const input = parse(RegisterInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: 'team_preauth_register', visitId, ...payload });
  const run = await runIdempotent(deps, { key, opType: 'team_preauth', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    // 同行组 → 主手牌的来访（与离场、结账同一个方向）；锁住以后核对它还是这个团的主手牌、还在店
    const [peek] = await tx<{ groupId: number | null }[]>`SELECT group_id FROM visits WHERE id = ${visitId} AND store_id = ${currentStoreId()}`;
    if (!peek) throw notFound('来访记录不存在，请刷新后重试');
    await lockGroups(tx, [peek.groupId]);
    const me = (await lockVisits(tx, [visitId])).get(visitId)!;
    assertOpen(me);
    const [g] = await tx<{ id: number; groupBookingId: number }[]>`
      SELECT id, group_booking_id FROM visit_groups WHERE id = ${me.groupId ?? 0} AND master_visit_id = ${visitId} AND group_booking_id IS NOT NULL`;
    if (!g) throw unprocessable('NOT_TEAM_MASTER', '预授权登记在团队的主手牌（负责人）上');
    const expiresAt = new Date(input.expiresAt);
    if (expiresAt.getTime() <= at.getTime()) throw unprocessable('PREAUTH_EXPIRED', '有效期已经过了：照 POS 小票上的有效期填');
    const date = await businessDate(tx, deps, at);
    const preauthNo = await nextDocNo(tx, 'team_preauth', 'YSQ', date);
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO team_preauths (preauth_no, group_id, group_booking_id, master_visit_id, amount_cents, pos_ref, expires_at, guarantor, note,
                                 business_date, client_key, registered_by, registered_at)
      VALUES (${preauthNo}, ${g.id}, ${g.groupBookingId}, ${visitId}, ${input.amount}, ${input.posRef}, ${expiresAt}, ${input.guarantor}, ${input.note},
              ${date}, ${key}, ${ctx.actor.id}, ${at})
      RETURNING id`;
    await saveKey(tx, key, 'team_preauth', requestHash, visitId, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'team_preauth',
      targetType: 'team_preauth',
      targetId: row!.id,
      detail: { op: 'register', preauthNo, visitNo: me.visitNo, amount: input.amount, posRef: input.posRef, expiresAt: expiresAt.toISOString(), guarantor: input.guarantor },
      ip: ctx.ip,
      businessDate: date,
    });
    return visitId;
  });
  return getVisit(deps.sql, run.refId, deps.config.timezone);
}

/** 做单或撤销：只锁预授权一行，锁住以后核对还是「已登记」；返回主手牌的来访 */
async function closePreauth(
  deps: Deps,
  id: number,
  ctx: OpContext,
  o: { key: string; requestHash: string; apply: (tx: Tx, row: { preauthNo: string; amount: number }, date: string, at: Date) => Promise<object> },
) {
  const [peek] = await deps.sql<{ id: number }[]>`SELECT id FROM team_preauths WHERE id = ${id} AND store_id = ${currentStoreId()}`;
  if (!peek) throw notFound('预授权登记不存在，请刷新');
  const run = await runIdempotent(deps, { key: o.key, opType: 'team_preauth', requestHash: o.requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const [row] = await tx<{ preauthNo: string; amount: number; status: string; masterVisitId: number }[]>`
      SELECT preauth_no, amount_cents AS amount, status, master_visit_id FROM team_preauths WHERE id = ${id} FOR UPDATE`;
    if (row!.status !== 'registered') throw conflict('PREAUTH_CLOSED', `预授权 ${row!.preauthNo} 已经${row!.status === 'completed' ? '做过单' : '撤销'}了`);
    const date = await businessDate(tx, deps, at);
    const detail = await o.apply(tx, { preauthNo: row!.preauthNo, amount: Number(row!.amount) }, date, at);
    await saveKey(tx, o.key, 'team_preauth', o.requestHash, Number(row!.masterVisitId), ctx.actor.id);
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'team_preauth', targetType: 'team_preauth', targetId: id, detail: { preauthNo: row!.preauthNo, ...detail }, ip: ctx.ip, businessDate: date });
    return Number(row!.masterVisitId);
  });
  return getVisit(deps.sql, run.refId, deps.config.timezone);
}

/** 做单（预授权完成）：必须填完成参考号；做单金额不超过预授权金额 */
export async function completePreauth(deps: Deps, id: number, raw: unknown, ctx: OpContext) {
  const input = parse(CompleteInput, raw);
  return closePreauth(deps, id, ctx, {
    key: input.clientKey,
    requestHash: hashRequest({ op: 'team_preauth_complete', id, completedRef: input.completedRef, amount: input.amount }),
    apply: async (tx, row, date, at) => {
      if (input.amount > row.amount) throw unprocessable('PREAUTH_OVER', `做单金额不能超过预授权金额 ${formatYuan(row.amount)}`);
      await tx`
        UPDATE team_preauths SET status = 'completed', completed_ref = ${input.completedRef}, completed_amount_cents = ${input.amount},
                                 completed_by = ${ctx.actor.id}, completed_at = ${at}, completed_business_date = ${date}
        WHERE id = ${id}`;
      return { op: 'complete', completedRef: input.completedRef, amount: input.amount };
    },
  });
}

/** 撤销（POS 上撤了预授权）：写原因 */
export async function voidPreauth(deps: Deps, id: number, raw: unknown, ctx: OpContext) {
  const input = parse(VoidInput, raw);
  return closePreauth(deps, id, ctx, {
    key: input.clientKey,
    requestHash: hashRequest({ op: 'team_preauth_void', id, reason: input.reason }),
    apply: async (tx, _row, date, at) => {
      await tx`
        UPDATE team_preauths SET status = 'voided', voided_by = ${ctx.actor.id}, voided_at = ${at}, voided_business_date = ${date}, void_reason = ${input.reason}
        WHERE id = ${id}`;
      return { op: 'void', reason: input.reason };
    },
  });
}

export function registerTeamPreauthRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  // 只列有界的集合：一个团的，或者还登记着的；不给条件的全量历史不提供（可靠性清单 R22：新接口不无界地列历史）
  const ListQuery = z
    .object({ groupId: z.coerce.number().int().positive().optional(), open: z.enum(['1', '0']).optional() })
    .refine((q) => q.groupId !== undefined || q.open === '1', { message: '请指定团（groupId）或只列还登记着的（open=1）' });
  app.get('/api/frontdesk/team-preauths', { preHandler: guard('frontdesk.read') }, async (req) => {
    const q = parse(ListQuery, req.query);
    return { preauths: await listPreauths(sql, { groupId: q.groupId, open: q.open === '1' }) };
  });
  app.post('/api/frontdesk/visits/:id/team-preauths', { preHandler: guard('frontdesk.checkout') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return registerPreauth(deps, id, req.body, ctxOf(req));
  });
  app.post('/api/frontdesk/team-preauths/:id/complete', { preHandler: guard('frontdesk.checkout') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return completePreauth(deps, id, req.body, ctxOf(req));
  });
  app.post('/api/frontdesk/team-preauths/:id/void', { preHandler: guard('frontdesk.checkout') }, async (req) => {
    const { id } = parse(idParam, req.params);
    return voidPreauth(deps, id, req.body, ctxOf(req));
  });
}
