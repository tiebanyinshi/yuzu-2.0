// 客人待处理：点「已处理」、结账自动消掉未结离店、上报通知谁（店主 2026-12-27，docs/GUEST_PENDING.md）。
//   · 处理一次，这位客人身上的提醒一起消：这一张浴票的超时提醒（visit_overtime_dismissals）、没处理完的上报与未结离店（visit_incident_events），
//     再记一行 visit_handlings（当时为什么提醒、怎么处理的、那一刻的挂账）。账单、押金、余额都不动；
//   · 只有前厅部负责人及以上能点（GP4）；不处理不拦结账；
//   · 结账收齐了钱，这几张手牌上没处理完的未结离店自动写上处理结果（GP5），上报不动；免单、公司承担、挂账平掉的不算收齐，不自动消。
//
// 锁（docs/LOCKING.md 第 1 节）：来访（FOR UPDATE）→ 这次来访没处理完的异常（id 升序，FOR UPDATE）→ 写取消记录、处理结果、处理记录、操作编号。
// 挂账、押金的写入都先锁来访，锁住来访以后读到的挂账与预付就是准的。

import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { CheckoutMethod } from '@shared/checkout';
import { isPlaceholderTag } from '@shared/frontdesk';
import { AUTO_SETTLED_NOTE, HANDLE_PERMISSION, pendingReasons, unseenReasons, type PendingIncident, type PendingReason } from '@shared/guest-pending';
import { formatYuan } from '@shared/money';
import { guard } from '../../auth/guard';
import { readSnapshot, type Tx } from '../../db';
import { writeAudit } from '../../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../../lib/context';
import { conflict } from '../../lib/errors';
import { dateSchema, idParam, parse } from '../../lib/validate';
import { staffWhoCan } from './away-lock';
import { businessDate, hashRequest, lockVisits, runIdempotent, saveKey } from './common';
import { loadGuestRules } from './guest-read';
import { debtAckSql, guestHandled, prepaidSql, tagHandled } from './guest-pending-read';
import { markOvertimeHandled } from './overtime';
import { getVisit } from './visits';

const HandledInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  note: z.string('请写怎么处理的').trim().min(2, '请写怎么处理的（至少 2 个字）').max(200, '最多写 200 字'),
  /** 页面上看到的是哪几样：刚多出来、没看到的那一样不跟着消掉 */
  seen: z.object({
    hours: z.number().int().nullable().default(null),
    amount: z.boolean().default(false),
    incidentIds: z.array(z.number().int().positive()).max(100).default([]),
  }),
});

type LockedIncident = PendingIncident & { visitId: number };

/** 锁住这几次来访上没处理完的上报、未结离店（调用方已锁来访）；锁住以后再查有没有处理结果，不和查的那一句合在一起（等锁期间写上的看不到） */
async function lockOpenIncidents(tx: Tx, visitIds: number[], kinds: readonly ('report' | 'unsettled')[]): Promise<LockedIncident[]> {
  const rows = await tx<{ id: number; visitId: number; kind: 'report' | 'unsettled'; note: string; amountCents: number | null; createdBy: number; at: string }[]>`
    SELECT id, visit_id, kind, note, amount_cents, created_by, created_at AS at FROM visit_incidents
    WHERE visit_id IN ${tx(visitIds)} AND kind IN ${tx(kinds as unknown as string[])} ORDER BY id FOR UPDATE`;
  if (!rows.length) return [];
  const ids = rows.map((r) => Number(r.id));
  const done = new Set((await tx<{ id: number }[]>`SELECT incident_id AS id FROM visit_incident_events WHERE incident_id IN ${tx(ids)} AND action = 'resolve'`).map((r) => Number(r.id)));
  const names = new Map(
    (await tx<{ id: number; name: string }[]>`SELECT id, display_name AS name FROM staff WHERE id IN ${tx([...new Set(rows.map((r) => r.createdBy))])}`).map((s) => [Number(s.id), s.name]),
  );
  return rows
    .filter((r) => !done.has(Number(r.id)))
    .map((r) => ({
      id: Number(r.id),
      visitId: Number(r.visitId),
      kind: r.kind,
      note: r.note,
      amountCents: r.amountCents === null ? null : Number(r.amountCents),
      byName: names.get(Number(r.createdBy)) ?? '',
      at: r.at,
    }));
}

/** 清单里写全的一句；上报、未结离店带上当时写的 */
const reasonText = (r: PendingReason) => (r.note ? `${r.text}：${r.note.text}` : r.text);

/** 点「已处理」：带操作编号，同一编号重提返回第一次的结果。返回来访编号 */
export async function handleGuest(deps: Deps, visitId: number, raw: unknown, ctx: OpContext): Promise<number> {
  const { clientKey: key, ...payload } = parse(HandledInput, raw);
  const requestHash = hashRequest({ op: 'guest_handled', visitId, ...payload });
  await runIdempotent(deps, { key, opType: 'guest_handled', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visit = (await lockVisits(tx, [visitId])).get(visitId)!;
    const incidents = await lockOpenIncidents(tx, [visit.id], ['report', 'unsettled']);
    // 在店的：浴票、挂账都算；已经离店的（和团员先离场的）只剩没处理完的上报、未结离店
    const open = visit.status === 'open';
    const [tag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${visit.tagId}`;
    const [money] = await tx<{ amount: number; prepaid: number; ack: number | null; hours: number | null }[]>`
      SELECT b.amount_cents AS amount, ${prepaidSql(tx)} AS prepaid, ${debtAckSql(tx)} AS ack,
             (SELECT max(o.hours) FROM visit_overtime_dismissals o WHERE o.visit_id = v.id) AS hours
      FROM visits v JOIN bills b ON b.id = v.bill_id WHERE v.id = ${visit.id}`;
    const reasons = pendingReasons(
      {
        checkedInAt: new Date(visit.checkedInAt).toISOString(),
        leftEarly: !open || isPlaceholderTag(tag!.code),
        overtimeDismissedHours: Number(money!.hours ?? 0),
        amountCents: Number(money!.amount),
        prepaidCents: Number(money!.prepaid),
        debtAckCents: money!.ack === null ? null : Number(money!.ack),
        pendingIncidents: incidents,
      },
      at.getTime(),
      await loadGuestRules(tx),
    );
    if (!reasons.length) throw conflict('NOTHING_PENDING', '这位客人现在没有要处理的了（别人刚处理过，或已经结账），请刷新');
    const unseen = unseenReasons(reasons, payload.seen);
    if (unseen.length) throw conflict('PENDING_CHANGED', `这位客人刚多了一条：${unseen.map(reasonText).join('；')}。请看清楚再点「已处理」`);

    const date = await businessDate(tx, deps, at);
    const hours = reasons.find((r) => r.kind === 'overstay')?.hours ?? null;
    const incidentIds = incidents.map((i) => i.id);
    for (const id of incidentIds) await tx`INSERT INTO visit_incident_events (incident_id, action, note, operator_id) VALUES (${id}, 'resolve', ${payload.note}, ${ctx.actor.id})`;
    if (hours !== null) {
      const overtime = await markOvertimeHandled(tx, { visitId: visit.id, hours, reason: payload.note, note: payload.note, clientKey: key, date, actorId: ctx.actor.id, at });
      if (overtime !== null) incidentIds.push(overtime);
    }
    const debt = reasons.some((r) => r.kind === 'amount') ? Number(money!.amount) - Number(money!.prepaid) : null;
    const texts = reasons.map(reasonText);
    await tx`
      INSERT INTO visit_handlings (visit_id, reasons, note, overtime_hours, debt_cents, incident_ids, client_key, business_date, created_by, created_at)
      VALUES (${visit.id}, ${texts}, ${payload.note}, ${hours}, ${debt}, ${incidentIds}, ${key}, ${date}, ${ctx.actor.id}, ${at})`;
    await saveKey(tx, key, 'guest_handled', requestHash, visit.id, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'guest_handled',
      targetType: 'visit',
      targetId: visit.id,
      detail: { visitNo: visit.visitNo, tagCode: tag!.code, reasons: texts, note: payload.note, hours, debt, incidentIds },
      ip: ctx.ip,
      businessDate: date,
    });
    return visit.id;
  });
  return visitId;
}

/** 结账单里有这几样就不算「钱收齐」（GP5）：优惠 / 免单、公司承担、挂到协议单位 */
export const NOT_COLLECTED: ReadonlySet<CheckoutMethod> = new Set(['discount', 'company', 'on_account']);

/**
 * 结账收齐了钱（GP5）：这几张手牌上没处理完的未结离店写上处理结果、记一行自动消掉。在结账的事务里、来访已经锁住并结清以后调用；
 * 上报不动。返回消掉的是哪几条（进结账的审计）
 */
export async function clearUnsettledOnCheckout(tx: Tx, visitIds: number[], o: { actorId: number; at: Date; date: string }): Promise<{ visitId: number; incidentId: number; amount: number | null }[]> {
  const open = await lockOpenIncidents(tx, visitIds, ['unsettled']);
  for (const i of open) {
    await tx`INSERT INTO visit_incident_events (incident_id, action, note, operator_id) VALUES (${i.id}, 'resolve', ${AUTO_SETTLED_NOTE}, ${o.actorId})`;
    await tx`
      INSERT INTO visit_handlings (visit_id, auto, reasons, note, incident_ids, business_date, created_by, created_at)
      VALUES (${i.visitId}, true, ${[`未结离店 ${formatYuan(i.amountCents ?? 0)}：${i.note}`]}, ${AUTO_SETTLED_NOTE}, ${[i.id]}, ${o.date}, ${o.actorId}, ${o.at})`;
  }
  return open.map((i) => ({ visitId: i.visitId, incidentId: i.id, amount: i.amountCents }));
}

/** 上报通知谁（GP6）：这家店在职的前厅部负责人（没设岗位的老账号按店总、值班经理）；一位都没有时通知别的能点「已处理」的人 */
export async function reportRecipients(tx: Tx): Promise<number[]> {
  const able = await staffWhoCan(tx, [HANDLE_PERMISSION]);
  const leads = able.filter((s) => (s.position ? s.position === 'front.lead' : s.role === 'store_manager' || s.role === 'duty_manager'));
  return (leads.length ? leads : able).map((s) => s.id);
}

export function registerGuestPendingRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const DayQuery = z.object({ date: dateSchema('日期') });

  // 点「已处理」：前厅部负责人及以上（GP4）
  app.post('/api/frontdesk/visits/:id/handled', { preHandler: guard(HANDLE_PERMISSION) }, async (req) => {
    const { id } = parse(idParam, req.params);
    return getVisit(sql, await handleGuest(deps, id, req.body, ctxOf(req)), deps.config.timezone);
  });

  // 两个「已处理」页签（GP7）：能进发卡台的都能看
  app.get('/api/frontdesk/guest-handled', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { date } = parse(DayQuery, req.query);
    return readSnapshot(sql, async (tx) => ({ rows: await guestHandled(tx, deps.config.timezone, date) }));
  });
  app.get('/api/frontdesk/tag-handled', { preHandler: guard('frontdesk.read') }, async (req) => {
    const { date } = parse(DayQuery, req.query);
    return readSnapshot(sql, async (tx) => ({ rows: await tagHandled(tx, deps.config.timezone, date) }));
  });
}
