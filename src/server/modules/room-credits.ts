// 提成人、扩钟人（房态功能优化需求 3，店主 2026-12-11；设计见 docs/CRM_ROOM_FLOW.md 第 32 节）：
//   · 房里一单（登记单）记「提成人」，某一钟（钟单）记「扩钟人」；开单以后在房间详情里填，补单时一起填；
//   · 改的时候追加一行、指向被改的那一行（原来的不改不删），要写原因——「更正」留痕，房间详情里能看改过的；
//   · 只是标记：不改计费、不改技师业绩与提成的算法（提成照旧按现有规则），报表要用时按这张表取。
// 工号先找员工名单、再找系统账号的登录名（与出单员一样），都没有再找技师工号（扩钟常是技师自己推的）。
// 写入带操作编号，照房态中心房间动作的「结果待确认」（space_dispatch，ref 是这一次的房间事件 credit）。
// 加锁顺序（docs/LOCKING.md「房态中心」）：房态行（一间）→ 新插入一行（只追加，被改的那一行靠唯一索引防两个人同时改）。

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CREDIT_KIND_LABELS, CREDIT_KINDS, type CreditKind, type RoomCreditHistoryRow, type RoomCreditView } from '@shared/room-center-1211';
import { MAX_SELLER_NO } from '@shared/room-center';
import { guard } from '../auth/guard';
import type { Db, Tx } from '../db';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Actor, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { currentStoreId } from '../lib/store-context';
import { idParam, parse } from '../lib/validate';
import { lockRoomStates, logRoomEvent } from './room-center-core';
import { findSeller, runRoomOp } from './room-center-ops';

const clientKey = z.uuid('缺少有效的操作编号，请刷新页面后重试');
const personNo = z.string('工号要写字').trim().max(MAX_SELLER_NO, `工号最多 ${MAX_SELLER_NO} 个字`);

export const CreditInput = z.object({
  clientKey,
  registrationId: z.number('请选是哪一单').int().positive('请选是哪一单'),
  kind: z.enum(CREDIT_KINDS, '请选提成人还是扩钟人'),
  /** 扩钟人记在哪一钟上（选填）；提成人记在整张登记单上 */
  sessionId: z.number().int().positive().nullable().default(null),
  /** 空字符串是清掉 */
  personNo,
  note: z.string('原因要写字').trim().max(60, '原因最多 60 个字').default(''),
});

/** 工号是谁：员工名单 / 系统账号（与出单员一样），都没有再按技师工号找（「12 号 小王」） */
export async function findCreditPerson(db: Db, no: string): Promise<{ no: string; name: string }> {
  try {
    return await findSeller(db, no);
  } catch (e) {
    const [t] = await db<{ techNo: string; name: string }[]>`
      SELECT tech_no, name FROM technicians WHERE tech_no = ${no.trim()} AND store_id = ${currentStoreId()} AND active`;
    if (t) return { no: t.techNo, name: t.name };
    throw e;
  }
}

/** 记一行（补单时一起填、房间详情里改都调）。replacesId 是被改的那一行 */
export async function insertCreditMark(
  tx: Tx,
  m: {
    key?: string;
    registrationId: number;
    sessionId: number | null;
    kind: CreditKind;
    person: { no: string; name: string } | null;
    note: string;
    replacesId: number | null;
    staffId: number;
    at: Date;
  },
): Promise<number> {
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO room_credit_marks (client_key, registration_id, session_id, kind, person_no, person_name, note, replaces_id, created_by, created_at)
    VALUES (${m.key ?? randomUUID()}, ${m.registrationId}, ${m.sessionId}, ${m.kind}, ${m.person?.no ?? ''}, ${m.person?.name ?? ''}, ${m.note}, ${m.replacesId},
            ${m.staffId}, ${m.at})
    RETURNING id`;
  return Number(row!.id);
}

type MarkRow = {
  id: number;
  registrationId: number;
  sessionId: number | null;
  sessionNo: string | null;
  kind: CreditKind;
  personNo: string;
  personName: string;
  note: string;
  replacesId: number | null;
  byName: string;
  createdAt: Date;
};

const loadMarks = (db: Db, registrationIds: number[]) =>
  db<MarkRow[]>`
    SELECT m.id, m.registration_id, m.session_id, s.session_no, m.kind, m.person_no, m.person_name, m.note, m.replaces_id, st.display_name AS by_name, m.created_at
    FROM room_credit_marks m JOIN staff st ON st.id = m.created_by LEFT JOIN technician_sessions s ON s.id = m.session_id
    WHERE m.registration_id IN ${db(registrationIds)} ORDER BY m.id`;

/** 每张登记单现在的提成人、扩钟人（最新的那一行，清掉了的不列）与改过几次 */
export async function loadCredits(db: Db, registrationIds: number[]): Promise<Map<number, RoomCreditView[]>> {
  const ids = [...new Set(registrationIds)];
  const out = new Map<number, RoomCreditView[]>();
  if (!ids.length) return out;
  const rows = await loadMarks(db, ids);
  const replaced = new Set(rows.flatMap((r) => (r.replacesId === null ? [] : [Number(r.replacesId)])));
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  for (const r of rows) {
    if (replaced.has(Number(r.id)) || !r.personNo) continue;
    let changes = 0;
    for (let p = r.replacesId; p !== null; p = byId.get(Number(p))?.replacesId ?? null) changes += 1;
    const list = out.get(Number(r.registrationId)) ?? [];
    list.push({
      kind: r.kind,
      sessionId: r.sessionId === null ? null : Number(r.sessionId),
      personNo: r.personNo,
      personName: r.personName,
      at: new Date(r.createdAt).toISOString(),
      byName: r.byName,
      changes,
    });
    out.set(Number(r.registrationId), list);
  }
  return out;
}

/** 一张登记单的提成人、扩钟人全部历史（房间详情「改过的」、记录页的详情） */
export async function creditHistory(db: Db, registrationId: number): Promise<RoomCreditHistoryRow[]> {
  const rows = await loadMarks(db, [registrationId]);
  return rows
    .map((r) => ({
      id: Number(r.id),
      kind: r.kind,
      sessionId: r.sessionId === null ? null : Number(r.sessionId),
      personNo: r.personNo,
      personName: r.personName,
      note: r.note,
      byName: r.byName,
      at: new Date(r.createdAt).toISOString(),
      replacesId: r.replacesId === null ? null : Number(r.replacesId),
    }))
    .reverse();
}

/** 填或改提成人 / 扩钟人（这间房里的一单：还开着的，或这间房的补单） */
export async function setCredit(deps: Deps, spaceId: number, raw: unknown, ctx: OpContext): Promise<void> {
  const input = parse(CreditInput, raw);
  const { clientKey: key, ...rest } = input;
  await runRoomOp(deps, ctx, { key, opType: 'space_dispatch', requestHash: hashRequest({ op: 'room_credit', spaceId, ...rest }) }, async (tx, at, today) => {
    await lockRoomStates(tx, [spaceId]);
    const [reg] = await tx<{ id: number; visitId: number; tagCode: string; status: string; kind: string; sessionId: number | null }[]>`
      SELECT r.id, r.visit_id, h.code AS tag_code, r.status, r.kind, r.session_id FROM room_registrations r JOIN visits v ON v.id = r.visit_id JOIN hand_tags h ON h.id = v.tag_id
      WHERE r.id = ${input.registrationId} AND r.space_id = ${spaceId} AND r.store_id = ${currentStoreId()}`;
    if (!reg) throw notFound('这一单不在这间房，请刷新');
    if (reg.status !== 'open' && reg.kind !== 'backfill') throw conflict('REGISTRATION_CLOSED', `手牌 ${reg.tagCode} 这一单已经结束，提成人、扩钟人请在「房态记录」里查`);
    let sessionNo = '';
    if (input.sessionId !== null) {
      // 这张钟单要是这一单的（登记时建的那张，或之后加的钟）
      const [s] = await tx<{ sessionNo: string }[]>`
        SELECT session_no FROM technician_sessions WHERE id = ${input.sessionId} AND visit_id = ${reg.visitId} AND id >= ${reg.sessionId ?? input.sessionId}`;
      if (!s) throw notFound('这一钟不在这一单上，请刷新');
      sessionNo = s.sessionNo;
    }
    const [before] = await tx<{ id: number; personNo: string; personName: string }[]>`
      SELECT m.id, m.person_no, m.person_name FROM room_credit_marks m
      WHERE m.registration_id = ${reg.id} AND m.kind = ${input.kind} AND m.session_id IS NOT DISTINCT FROM ${input.sessionId}
        AND NOT EXISTS (SELECT 1 FROM room_credit_marks n WHERE n.replaces_id = m.id)
      ORDER BY m.id DESC LIMIT 1`;
    const person = input.personNo ? await findCreditPerson(tx, input.personNo) : null;
    const label = CREDIT_KIND_LABELS[input.kind];
    if (!before && !person) throw unprocessable('CREDIT_REQUIRED', `请填写${label}的工号`);
    if (before && (before.personNo || '') === (person?.no ?? '')) throw conflict('CREDIT_SAME', `${label}已经是${person ? ` ${person.no} ${person.name}` : '空的'}`);
    // 更正（已经填过的再改）要写原因
    if (before && input.note.length < 2) throw unprocessable('CREDIT_NOTE_REQUIRED', `改${label}要写原因（至少 2 个字）`);
    const id = await insertCreditMark(tx, {
      key,
      registrationId: Number(reg.id),
      sessionId: input.sessionId,
      kind: input.kind,
      person,
      note: input.note,
      replacesId: before ? Number(before.id) : null,
      staffId: ctx.actor.id,
      at,
    });
    const detail = {
      markId: id,
      tag: reg.tagCode,
      kind: input.kind,
      kindLabel: label,
      ...(sessionNo ? { session: sessionNo } : {}),
      person: person ? `${person.no} ${person.name}` : '',
      ...(before?.personNo ? { from: `${before.personNo} ${before.personName}` } : {}),
      ...(input.note ? { note: input.note } : {}),
    };
    await writeAudit(tx, { staffId: ctx.actor.id, action: 'room_credit', targetType: 'visit', targetId: Number(reg.visitId), detail, ip: ctx.ip, businessDate: today });
    return logRoomEvent(tx, { spaceId, kind: 'credit', registrationId: Number(reg.id), detail, staffId: ctx.actor.id, at });
  });
}

/** 路由：填、改与换技师同一个权限（钟房派钟，space_dispatch）；看历史要能看房态中心的客人 */
export function registerCreditRoutes(app: FastifyInstance, deps: Deps, h: { board: (req: { actor: Actor }) => Promise<unknown>; space: (req: { params: unknown }) => Promise<number> }) {
  const dispatch = guard('technician.dispatch');
  app.post('/api/room-center/rooms/:id/credits', { preHandler: dispatch }, async (req) => {
    await setCredit(deps, await h.space(req), req.body, ctxOf(req));
    return h.board(req);
  });
  const Params = z.object({ id: idParam.shape.id, rid: idParam.shape.id });
  app.get('/api/room-center/rooms/:id/registrations/:rid/credits', { preHandler: dispatch }, async (req) => {
    const { id, rid } = parse(Params, req.params);
    const [r] = await deps.sql`SELECT 1 FROM room_registrations WHERE id = ${rid} AND space_id = ${id} AND store_id = ${currentStoreId()}`;
    if (!r) throw notFound('这一单不在这间房，请刷新');
    return creditHistory(deps.sql, rid);
  });
}
