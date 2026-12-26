// 安排记录与改已做完的安排（8.3.57，店主 2026-12-04「按需求方」，PENDING_DECISIONS FL4，房4 / 房5；设计见 docs/ROOM_FL_V8357.md 第 4 节）：
//   · 安排记录（房态输 jl）：今天营业日的钟单，连同改过的记录；
//   · 对做完的钟单：改技师（提成跟着改）、改项目（手牌金额跟着改）、改钟数、改为不收费（技师不计提成）、退掉的恢复收费；
//     都写原因、留修改记录（session_amendments，只追加）；手牌结了账、锁了单的不能改（走收银台反结账、解锁）。
//   · 已生效的明细只追加：改技师、项目、钟数 = 原钟单的明细作废、另挂一笔（照价目）、另建一张照原来时间的已下钟钟单，挂的明细记到它上面；
//     改为不收费 = 只作废明细；恢复收费 = 照作废前的明细再挂一笔，记回原钟单（钟单的技师、时间都不变）。不动技师排位。
//   · 授权：不另设授权码（RC-2），用现有的「作废他人或超时明细」或「超时退技师」（当班管理层，待确认）。
// 加锁顺序（docs/LOCKING.md「房态中心」）：来访 → 账单 → 这张钟单的明细 → 钟单（与退钟同一顺序；不拿技师队列锁：不动排位、不建进行中的钟）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PRICE_TIERS, type PriceTier } from '@shared/catalog';
import { AMEND_KIND_LABELS, AMEND_KINDS, type AmendKind, type ArrangementRecord } from '@shared/room-center';
import { CALL_TYPE_LABELS, type CallType } from '@shared/technicians';
import { spaceLabel } from '@shared/spaces';
import type { Db } from '../db';
import { guard, guardAny } from '../auth/guard';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import { dateSchema, idParam, parse } from '../lib/validate';
import { checkTechnicianForLine, loadClockroomRules } from './clockroom';
import { assertBillUnlocked, assertOpen, businessDate, hashRequest, loadBills, lockVisits, nextDocNo, runIdempotent, saveKey } from './frontdesk';
import { logRoomEvent } from './room-center-core';
import { assertItemsFitSpace } from './room-waits';

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');

export const AmendInput = z
  .object({
    clientKey,
    kind: z.enum(AMEND_KINDS, '请选择改什么'),
    /** 改技师：改成哪位 */
    technicianId: z.number().int().positive().optional(),
    /** 改项目：改成哪个项目、哪一档 */
    itemId: z.number().int().positive().optional(),
    tier: z.enum(PRICE_TIERS, '档次不正确').optional(),
    /** 改钟数：改成几钟 */
    quantity: z.number('请填写钟数').int('钟数要是整数').min(1, '至少 1 钟').max(9, '最多 9 钟').optional(),
    reason: z.string('请写原因').trim().min(2, '请写原因（至少 2 个字）').max(100, '原因最多 100 字'),
    /** 改完以后这张钟单在手牌上的金额（分；页面上确认的，对不上就拒绝） */
    expectedTotal: z.number().int().min(0),
  })
  .refine((v) => v.kind !== 'technician' || v.technicianId !== undefined, '请选择改成哪位技师')
  .refine((v) => v.kind !== 'item' || v.itemId !== undefined, '请选择改成哪个项目')
  .refine((v) => v.kind !== 'clocks' || v.quantity !== undefined, '请填写改成几钟');

interface SessionRow {
  id: number;
  sessionNo: string;
  visitId: number;
  technicianId: number;
  itemId: number;
  callType: CallType;
  clocks: number;
  minutes: number;
  status: ArrangementRecord['status'];
  businessDate: string;
  startedBy: number | null;
  startedAt: string | null;
  endedBy: number | null;
  endedAt: string | null;
  spaceId: number | null;
}

interface LineRow {
  id: number;
  itemId: number;
  name: string;
  tier: PriceTier | null;
  quantity: number;
  amount: number;
  status: string;
  technicianId: number | null;
  callType: CallType | null;
  clockExtension: boolean;
  voidedAt: string | null;
}

/** 另挂的一条：项目、档次、钟数，以及补记到钟单上时的上钟方式、是不是加钟（改技师、恢复收费照原来逐条的，Codex 审查 21cc63d P1） */
interface PlanLine {
  itemId: number;
  tier: PriceTier | undefined;
  quantity: number;
  callType: CallType;
  clockExtension: boolean;
}

/**
 * 接替这张钟单的那张的单号：改安排另建的（改技师、项目、钟数），或钟房、房态转钟（transferred_from）、换工种另建的（technician_session_changes）。
 * 被接替的不能再改、不能恢复收费：费用与提成已经在接替的那张上（Codex 审查 21cc63d P1：转钟以后原钟单是退钟、明细作废，恢复收费会重复收）
 */
/** 列名只用代码里写死的 s.id（不是外来的值），拼进查询 */
const REPLACED_NO = (col: 's.id') => `
  coalesce((SELECT n.session_no FROM session_amendments a JOIN technician_sessions n ON n.id = a.new_session_id WHERE a.session_id = ${col} ORDER BY a.id LIMIT 1),
           (SELECT n.session_no FROM technician_sessions n WHERE n.transferred_from = ${col} LIMIT 1),
           (SELECT n.session_no FROM technician_session_changes c JOIN technician_sessions n ON n.id = c.new_session_id WHERE c.session_id = ${col} ORDER BY c.id LIMIT 1))`;

async function replacedBy(db: Db, sessionId: number): Promise<string | null> {
  const [r] = await db<{ no: string | null }[]>`SELECT ${db.unsafe(REPLACED_NO('s.id'))} AS no FROM technician_sessions s WHERE s.id = ${sessionId}`;
  return r?.no ?? null;
}

/**
 * 能做哪几种修改（只看钟单本身；客人在不在店、账单锁没锁另看）：做完的能改技师、项目、钟数、改为不收费；
 * 做完了或上了钟被退掉的（退钟）、明细都作废了的能恢复收费。还没做完的、取消了派钟的不在这里改
 */
function allowedKinds(s: Pick<SessionRow, 'status'>, activeAmount: number, voidedBefore: boolean, replaced: boolean): AmendKind[] {
  if (replaced) return [];
  if (s.status === 'done' && activeAmount > 0) return ['technician', 'item', 'clocks', 'free'];
  return (s.status === 'done' || s.status === 'rejected') && activeAmount === 0 && voidedBefore ? ['restore'] : [];
}

const notAllowedText = (status: SessionRow['status']) =>
  status === 'waiting' || status === 'serving' ? '还没做完：在房态里换技师、换项目、退项目' : status === 'cancelled' ? '取消了的派钟没有做，不用改' : '这张没有挂账，没什么可改';

/** 安排记录（房态 jl）：一个营业日的钟单（默认今天，需求方 2026-12-01 定能按营业日查以前的；最近的在前，最多 300 张），连同改过的记录与现在能做的修改 */
export async function arrangementRecords(deps: Deps, date?: string): Promise<ArrangementRecord[]> {
  const db = deps.sql;
  const day = date ?? (await businessDate(db, deps, new Date()));
  const rows = await db<
    (Omit<ArrangementRecord, 'room' | 'replacedBy' | 'allowed' | 'blocked' | 'amendments' | 'amount' | 'tier' | 'restoreAmount'> & {
      restoreAmount: number;
      spaceCode: string | null;
      spaceName: string | null;
      amount: number;
      voided: number;
      tier: PriceTier | null;
      visitStatus: string;
      billLockedAt: string | null;
      replacedNo: string | null;
    })[]
  >`
    SELECT s.id AS session_id, s.session_no, s.visit_id, h.code AS tag_code, coalesce(sp.bed_no, sp.code) AS space_code, sp.display_name AS space_name,
           s.item_id, i.name AS item_name, s.technician_id, t.tech_no, t.name AS tech_name, s.call_type, s.clocks, s.status, s.started_at, s.ended_at,
           (SELECT coalesce(sum(l.amount), 0)::int FROM bill_lines l WHERE l.session_id = s.id AND l.status = 'active') AS amount,
           (SELECT count(*)::int FROM bill_lines l WHERE l.session_id = s.id AND l.status = 'voided') AS voided,
           (SELECT coalesce(sum(l.amount), 0)::int FROM bill_lines l WHERE l.session_id = s.id AND l.status = 'voided'
              AND l.voided_at = (SELECT max(x.voided_at) FROM bill_lines x WHERE x.session_id = s.id AND x.status = 'voided')) AS restore_amount,
           (SELECT l.tier FROM bill_lines l WHERE l.session_id = s.id ORDER BY l.id LIMIT 1) AS tier,
           v.status AS visit_status, v.bill_locked_at,
           ${db.unsafe(REPLACED_NO('s.id'))} AS replaced_no
    FROM technician_sessions s JOIN visits v ON v.id = s.visit_id JOIN hand_tags h ON h.id = v.tag_id
    JOIN technicians t ON t.id = s.technician_id JOIN service_items i ON i.id = s.item_id LEFT JOIN spaces sp ON sp.id = s.space_id
    WHERE s.store_id = ${currentStoreId()} AND s.business_date = ${day}
    ORDER BY s.id DESC LIMIT 300`;
  const ids = rows.map((r) => Number(r.sessionId));
  const amends = ids.length
    ? await db<{ sessionId: number; kind: AmendKind; reason: string; byName: string; at: string; amountBefore: number; amountAfter: number }[]>`
        SELECT a.session_id, a.kind, a.reason, st.display_name AS by_name, a.created_at AS at, a.amount_before, a.amount_after
        FROM session_amendments a JOIN staff st ON st.id = a.created_by WHERE a.session_id IN ${db(ids)} ORDER BY a.id`
    : [];
  return rows.map((r) => {
    const replaced = r.replacedNo !== null;
    const kinds = allowedKinds(r, r.amount, r.voided > 0, replaced);
    const blocked =
      r.visitStatus !== 'open'
        ? '客人已结账离店：走收银台反结账'
        : r.billLockedAt
          ? '手牌账单锁了单：先在收银台解锁'
          : replaced
            ? `已经转成或改成了 ${r.replacedNo}，改那一张`
            : kinds.length === 0
              ? notAllowedText(r.status)
              : null;
    const { spaceCode, spaceName, voided: _v, visitStatus: _s, billLockedAt: _b, replacedNo, ...rest } = r;
    return {
      ...rest,
      sessionId: Number(r.sessionId),
      visitId: Number(r.visitId),
      technicianId: Number(r.technicianId),
      itemId: Number(r.itemId),
      room: spaceCode ? spaceLabel(spaceCode, spaceName ?? '') : null,
      replacedBy: replacedNo,
      allowed: blocked ? [] : kinds,
      restoreAmount: kinds.includes('restore') ? r.restoreAmount : null,
      blocked,
      amendments: amends.filter((a) => Number(a.sessionId) === Number(r.sessionId)).map(({ sessionId: _id, ...a }) => a),
    };
  });
}

/** 改一张做完的钟单（见文件开头）。操作编号记成挂账一类（bill_post，指向这位客人），原样重提得到同一个结果 */
export async function amendSession(deps: Deps, sessionId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(AmendInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ op: 'session_amend', sessionId, ...payload });
  const [peek] = await deps.sql<{ visitId: number }[]>`SELECT visit_id FROM technician_sessions WHERE id = ${sessionId} AND store_id = ${currentStoreId()}`;
  if (!peek) throw notFound('钟单不存在，请刷新');
  const { PostInput, postChargesTx } = await loadBills();
  await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visit = (await lockVisits(tx, [Number(peek.visitId)])).get(Number(peek.visitId))!;
    if (visit.status !== 'open') throw conflict('VISIT_CLOSED', '客人已经结账离店了：改做完的安排要先到收银台反结账');
    assertOpen(visit);
    assertBillUnlocked(visit);
    await tx`SELECT id FROM bills WHERE id = ${visit.billId} FOR UPDATE`;
    const lines = await tx<LineRow[]>`
      SELECT id, item_id, name, tier, quantity, amount, status, technician_id, call_type, clock_extension, voided_at FROM bill_lines WHERE session_id = ${sessionId} ORDER BY id FOR UPDATE`;
    const [s] = await tx<SessionRow[]>`
      SELECT id, session_no, visit_id, technician_id, item_id, call_type, clocks, minutes, status, business_date::text AS business_date,
             started_by, started_at, ended_by, ended_at, space_id
      FROM technician_sessions WHERE id = ${sessionId} FOR UPDATE`;
    const active = lines.filter((l) => l.status === 'active');
    const before = active.reduce((n, l) => n + l.amount, 0);
    const replacedNo = await replacedBy(tx, sessionId);
    const kinds = allowedKinds(
      s!,
      before,
      lines.some((l) => l.status === 'voided'),
      replacedNo !== null,
    );
    if (!kinds.includes(input.kind)) {
      throw conflict(
        'AMEND_NOT_ALLOWED',
        replacedNo !== null
          ? `钟单 ${s!.sessionNo} 已经转成或改成了 ${replacedNo}：请改那一张`
          : kinds.length === 0
            ? `钟单 ${s!.sessionNo} ${notAllowedText(s!.status)}`
            : `钟单 ${s!.sessionNo} 现在不能「${AMEND_KIND_LABELS[input.kind]}」，请刷新`,
      );
    }
    // 店主 2026-12-15 需求 4：改成的项目要是这间房能做的（钟单没记房间的不管）
    if (input.kind === 'item' && s!.spaceId !== null) await assertItemsFitSpace(tx, Number(s!.spaceId), [input.itemId!]);
    const today = await businessDate(tx, deps, at);
    const text = `${AMEND_KIND_LABELS[input.kind]}：${input.reason}`;
    // 1. 作废原来的明细（恢复收费没有要作废的）
    for (const l of active) {
      await tx`UPDATE bill_lines SET status = 'voided', void_reason = ${text}, voided_by = ${ctx.actor.id}, voided_at = ${at} WHERE id = ${l.id}`;
    }
    if (active.length) await tx`UPDATE bills SET amount_cents = amount_cents - ${before}, line_count = line_count - ${active.length} WHERE id = ${visit.billId}`;
    // 2. 另挂一笔：照价目（与挂账同一条路），先不带技师，下面补记到钟单上
    const plan: PlanLine[] =
      input.kind === 'free'
        ? []
        : input.kind === 'technician'
          ? active.map((l) => planOf(l, s!.callType))
          : input.kind === 'restore'
            ? restorePlan(lines, s!.callType)
            : [
                {
                  itemId: input.kind === 'item' ? input.itemId! : Number(s!.itemId),
                  tier: input.kind === 'item' ? input.tier : (active[0]?.tier ?? undefined),
                  quantity: input.kind === 'clocks' ? input.quantity! : s!.clocks,
                  callType: s!.callType,
                  clockExtension: false,
                },
              ];
    let after = 0;
    let newSessionId: number | null = null;
    const technicianId = input.kind === 'technician' ? input.technicianId! : Number(s!.technicianId);
    if (plan.length) {
      const posted = await postChargesTx(
        tx,
        deps,
        visit.id,
        parse(PostInput, { clientKey: key, lines: plan.map((p) => ({ itemId: p.itemId, tier: p.tier, quantity: p.quantity })), expectedTotal: input.expectedTotal }),
        { key, requestHash, backfill: null },
        ctx,
        {
          queued: true,
        },
      );
      after = posted.total;
      let star: number | null = null;
      for (const p of posted.lines) {
        const [l] = await tx<{ source: string; tier: PriceTier | null }[]>`SELECT source, tier FROM bill_lines WHERE id = ${p.lineId}`;
        if (l!.source !== 'therapist') throw unprocessable('TECHNICIAN_REQUIRED', `「${p.name}」不是需要技师的项目，不能改成它`);
        star = (await checkTechnicianForLine(tx, { itemId: plan[posted.lines.indexOf(p)]!.itemId, tier: l!.tier, name: p.name }, technicianId)).star;
      }
      // 3. 改技师、项目、钟数：另建一张照原来时间的已下钟钟单（不算用过房间：房间的空闲、待清照原来那张算过了）；恢复收费记回原钟单
      let target = sessionId;
      if (input.kind !== 'restore') {
        const rules = await loadClockroomRules(tx);
        const [dur] = await tx<{ durationMinutes: number | null }[]>`SELECT duration_minutes FROM service_items WHERE id = ${plan[0]!.itemId}`;
        const clocks = plan.reduce((n, p) => n + p.quantity, 0);
        const minutes = input.kind === 'technician' ? s!.minutes : (dur?.durationMinutes ?? rules.defaultMinutes) * clocks;
        const sessionNo = await nextDocNo(tx, 'technician_session', 'ZD', s!.businessDate);
        const [row] = await tx<{ id: number }[]>`
          INSERT INTO technician_sessions (session_no, technician_id, visit_id, item_id, call_type, clocks, minutes, status, business_date,
                                           created_by, created_at, started_by, started_at, ended_by, ended_at, space_id, room_neutral)
          VALUES (${sessionNo}, ${technicianId}, ${visit.id}, ${plan[0]!.itemId}, ${s!.callType}, ${clocks}, ${minutes}, 'done', ${s!.businessDate},
                  ${ctx.actor.id}, ${at}, ${s!.startedBy ?? ctx.actor.id}, ${s!.startedAt ?? at}, ${s!.endedBy ?? ctx.actor.id}, ${s!.endedAt ?? at}, ${s!.spaceId}, true)
          RETURNING id`;
        target = Number(row!.id);
        newSessionId = target;
      }
      for (const [i, p] of posted.lines.entries()) {
        const { callType, clockExtension } = plan[i]!;
        await tx`
          UPDATE bill_lines SET technician_id = ${technicianId}, call_type = ${callType}, session_id = ${target}, tech_star = ${star}, clock_extension = ${clockExtension}
          WHERE id = ${p.lineId}`;
      }
    } else if (input.expectedTotal !== 0) {
      throw conflict('PRICE_CHANGED', '改完的金额与确认时不同，请刷新后重新确认', { total: 0 });
    }
    // 4. 修改记录（只追加）、房间历史、审计
    const techs = await tx<{ id: number; techNo: string; name: string }[]>`
      SELECT id, tech_no, name FROM technicians WHERE id IN ${tx([...new Set([Number(s!.technicianId), technicianId])])}`;
    const techText = (id: number) => {
      const t = techs.find((x) => Number(x.id) === id);
      return t ? `${t.techNo} 号 ${t.name}` : '';
    };
    const [itemNow] = plan.length ? await tx<{ name: string }[]>`SELECT name FROM service_items WHERE id = ${plan[0]!.itemId}` : [];
    const [itemWas] = await tx<{ name: string }[]>`SELECT name FROM service_items WHERE id = ${s!.itemId}`;
    const detail = {
      before: { technician: techText(Number(s!.technicianId)), item: itemWas?.name ?? '', clocks: s!.clocks, callType: CALL_TYPE_LABELS[s!.callType] },
      after: plan.length ? { technician: techText(technicianId), item: itemNow?.name ?? '', clocks: plan.reduce((n, p) => n + p.quantity, 0) } : null,
    };
    await tx`
      INSERT INTO session_amendments (visit_id, session_id, new_session_id, kind, amount_before, amount_after, detail, reason, op_key, created_by, created_at)
      VALUES (${visit.id}, ${sessionId}, ${newSessionId}, ${input.kind}, ${before}, ${after}, ${tx.json(detail as never)}, ${input.reason}, ${key}, ${ctx.actor.id}, ${at})`;
    const [tag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${visit.tagId}`;
    const summary = amendSummary(input.kind, detail, before, after);
    if (s!.spaceId !== null) {
      await logRoomEvent(tx, { spaceId: Number(s!.spaceId), kind: 'amend', detail: { tag: tag!.code, sessionNo: s!.sessionNo, summary, reason: input.reason }, staffId: ctx.actor.id, at });
    }
    await auditOp(tx, ctx, {
      action: 'session_amend',
      targetType: 'visit',
      targetId: visit.id,
      detail: { visitNo: visit.visitNo, sessionNo: s!.sessionNo, kind: input.kind, ...detail, amountBefore: before, amountAfter: after, reason: input.reason },
      businessDate: today,
    });
    // 改为不收费不挂账（postChargesTx 写编号的那一步没走到）：最后一步自己写编号，写之前在编号的咨询锁里核对「确认作废」（Codex 审查 21cc63d P1）
    if (!plan.length) await saveKey(tx, key, 'bill_post', requestHash, visit.id, ctx.actor.id);
    return visit.id;
  });
}

/** 照原来的一条明细另挂：项目、档次、钟数，补记时照它的上钟方式（续钟可能记点钟）与加钟标记 */
const planOf = (l: LineRow, sessionCallType: CallType): PlanLine => ({
  itemId: Number(l.itemId),
  tier: l.tier ?? undefined,
  quantity: l.quantity,
  callType: l.callType ?? sessionCallType,
  clockExtension: l.clockExtension,
});

/** 恢复收费：照最近一次作废的那几条明细（同一时刻、一起作废的）再挂 */
function restorePlan(lines: LineRow[], sessionCallType: CallType): PlanLine[] {
  const time = (l: LineRow) => (l.voidedAt ? new Date(l.voidedAt).getTime() : 0);
  const voided = lines.filter((l) => l.status === 'voided');
  const last = Math.max(0, ...voided.map(time));
  return voided.filter((l) => time(l) === last).map((l) => planOf(l, sessionCallType));
}

const yuan = (cents: number) => `¥${(cents / 100).toFixed(2).replace(/\.00$/, '')}`;

function amendSummary(
  kind: AmendKind,
  d: { before: { technician: string; item: string; clocks: number }; after: { technician: string; item: string; clocks: number } | null },
  before: number,
  after: number,
): string {
  switch (kind) {
    case 'technician':
      return `${d.before.item}：${d.before.technician} → ${d.after!.technician}`;
    case 'item':
      return `${d.before.item} → ${d.after!.item}（${yuan(before)} → ${yuan(after)}）`;
    case 'clocks':
      return `${d.before.item} ${d.before.clocks} 钟 → ${d.after!.clocks} 钟（${yuan(before)} → ${yuan(after)}）`;
    case 'free':
      return `${d.before.item}（${d.before.technician}）改为不收费，${yuan(before)} 从手牌上去掉`;
    case 'restore':
      return `${d.before.item}（${d.before.technician}）恢复收费 ${yuan(after)}`;
  }
}

/** 路由：看安排记录要能派钟；改要当班管理层（「作废他人或超时明细」或「超时退技师」，待确认） */
const RecordsQuery = z.object({ date: dateSchema('营业日').optional() });

export function registerAmendRoutes(app: FastifyInstance, deps: Deps) {
  app.get('/api/room-center/records', { preHandler: guard('technician.dispatch') }, async (req) => {
    const date = parse(RecordsQuery, req.query).date ?? (await businessDate(deps.sql, deps, new Date()));
    return { date, records: await arrangementRecords(deps, date) };
  });
  app.post('/api/room-center/sessions/:id/amend', { preHandler: [guard('technician.dispatch'), guardAny('frontdesk.correct', 'technician.voidLate')] }, async (req) => {
    await amendSession(deps, parse(idParam, req.params).id, req.body, ctxOf(req));
    return { records: await arrangementRecords(deps) };
  });
}
