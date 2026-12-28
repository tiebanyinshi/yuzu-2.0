import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BOARD_ACTIONS, type BoardEvent, type BoardHistory, type BoardTicket } from '@shared/board-preview';
import { can } from '@shared/permissions';
import { readSnapshot, type Db, type Tx } from '../db';
import { guard, guardAny } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { badRequest, conflict, forbidden } from '../lib/errors';
import { assertNotFenced, lockOpKey } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { currentStoreId, DEFAULT_STORE_ID } from '../lib/store-context';
import { withTx } from '../lib/tx';
import { parse, dateSchema } from '../lib/validate';
import { allowedStores } from './stores';
import { computeSettlement } from './settlement';
import { reportClock } from './reports';
import { previewBoardFile } from '../spreadsheets/run';
import { boardFeed } from './board-feed';

type Snapshot = BoardEvent['summary'];
type Ticket = { staffId: number; storeId: number; expectedId: number; expires: number; summary: Snapshot; digest: string; revision: number | null };
const stale = () => conflict('BOARD_STALE', '该营业日的记录已变化，请刷新并重新核对。');
const input = z
  .object({
    clientKey: z.uuid().transform((v) => v.toLowerCase()),
    storeId: z.number().int().positive(),
    businessDate: dateSchema('营业日期'),
    action: z.enum(BOARD_ACTIONS),
    expectedId: z.number().int().nonnegative(),
    targetId: z.number().int().positive().optional(),
    ticket: z.uuid().optional(),
    note: z.string().trim().min(2, '请填写核对意见或原因').max(300),
    evidence: z.string().trim().min(2).max(100).optional(),
    checked: z.literal(true),
    totals: z.object({ revenue: z.number().int(), visits: z.number().int().positive(), orders: z.number().int().positive() }).strict().optional(),
  })
  .strict();
type Command = z.infer<typeof input>;
type RecordRow = Pick<BoardEvent, 'id' | 'action' | 'summary' | 'evidence' | 'authorId' | 'settlementRev'> & { sourceDigest: string };

async function confirmStore(db: Db, ctx: OpContext, id: number) {
  const store = (await allowedStores(db, ctx.actor)).find((s) => s.id === currentStoreId() && s.id === id);
  if (!store) throw forbidden('当前门店已变化，请刷新并重新选择。');
  return store;
}

async function rev(db: Db, storeId: number, date: string) {
  const [row] = await db<{ revision: number }[]>`SELECT revision FROM daily_settlements WHERE store_id=${storeId} AND business_date=${date}`;
  return row?.revision ?? null;
}

async function history(db: Db, storeId: number, day?: string): Promise<BoardHistory> {
  const days = await db<BoardHistory['days']>`
   SELECT business_date,max(id) AS head, max(created_at) AS updated_at,
    coalesce(max(id)=max(id) FILTER(WHERE action='submit'), false) AS pending,
    CASE WHEN coalesce(max(id) FILTER(WHERE action='withdraw'),0)<max(id) FILTER(WHERE action IN ('publish','restore'))
      THEN max(id) FILTER(WHERE action IN ('publish','restore')) END AS current
   FROM board_releases WHERE store_id=${storeId} GROUP BY business_date ORDER BY pending DESC,business_date DESC`;
  const selected = day ?? days[0]?.businessDate;
  const events = selected
    ? await db<BoardEvent[]>`
   SELECT r.id,r.business_date,r.action,r.target_id,r.actor_id,s.display_name AS actor_name,r.author_id,r.note,r.evidence,r.summary,r.created_at,r.settlement_rev
   FROM board_releases r JOIN staff s ON r.actor_id=s.id WHERE r.store_id=${storeId} AND r.business_date=${selected} ORDER BY r.id DESC`
    : [];
  return { days, events };
}

async function verifyClose(tx: Tx, cmd: Command, version: number | null, today: string) {
  const { storeId, businessDate: day } = cmd;
  if (day >= today) throw badRequest('请在营业日结束后再发布。');
  await tx`SELECT pg_advisory_xact_lock(hashtext(${'settle:' + (storeId === DEFAULT_STORE_ID ? '' : storeId + ':') + day}))`;
  if ((await rev(tx, storeId, day)) !== version) throw conflict('BOARD_REVISION', '日结版本已变化，请重新预检。');
  if (version !== null) {
    const close = (await computeSettlement(tx, day, today)).closed;
    if (!close || close.changedSinceClose || close.revision !== version) throw conflict('BOARD_CHANGED', '日结后有变动，请重新日结并重新预检。');
  }
}

function checkTotals(cmd: Command, data: Snapshot) {
  const t = cmd.totals;
  if (!t || t.revenue !== data.revenue || t.orders !== data.orders || t.visits !== data.visits) throw badRequest('核对数与报表不一致，请重新核对。');
}

async function change(tx: Tx, cmd: Command, ctx: OpContext, tickets: Map<string, Ticket>, today: string) {
  const { action, storeId, businessDate: day, clientKey, expectedId } = cmd;
  const staffId = ctx.actor.id;
  const direct = action === 'publish' && cmd.targetId === undefined;
  const digest = hashRequest({ ...cmd, staffId });
  await lockOpKey(tx, clientKey);
  const [old] = await tx<{ id: number; requestHash: string }[]>`SELECT id,request_hash FROM board_releases WHERE client_key=${clientKey}::uuid`;
  if (old) {
    if (old.requestHash !== digest) throw conflict('IDEMPOTENCY_CONFLICT', '操作编号已用于不同的报表请求。');
    return { refId: old.id, replayed: true };
  }
  await assertNotFenced(tx, clientKey, 'board_release', () => conflict('OP_ABANDONED', '该操作已作废。'));
  await lockOpKey(tx, `board:${storeId}:${day}`);
  const rows = await tx<RecordRow[]>`SELECT id,action,summary,evidence,author_id,settlement_rev,source_digest FROM board_releases
   WHERE store_id=${storeId} AND business_date=${day} ORDER BY id DESC`;
  const head = rows[0];
  if ((head?.id ?? 0) !== expectedId) throw stale();
  const current = rows.find((r) => r.action === 'publish' || r.action === 'restore' || r.action === 'withdraw');
  const live = current?.action === 'withdraw' ? undefined : current;
  let data: Pick<RecordRow, 'summary' | 'evidence' | 'authorId' | 'settlementRev' | 'sourceDigest'>;
  if (direct) {
    if (head?.action === 'submit') throw conflict('BOARD_PENDING', '本日已有历史待复核报表，请先处理。');
    const t = cmd.ticket ? tickets.get(cmd.ticket) : undefined;
    if (!t || t.expires <= Date.now() || t.staffId !== staffId || t.storeId !== storeId || t.summary.businessDate !== day || t.expectedId !== expectedId)
      throw conflict('BOARD_EXPIRED', '本次预检已失效，请重新选表预检。');
    if (!cmd.evidence) throw badRequest('请登记对应日结凭据。');
    if (cmd.totals) checkTotals(cmd, t.summary);
    if (live?.sourceDigest === t.digest) throw conflict('BOARD_DUPLICATE', '本日相同汇总已发布，无需重复发布。');
    await verifyClose(tx, cmd, t.revision, today);
    data = { summary: t.summary, evidence: cmd.evidence, authorId: staffId, settlementRev: t.revision, sourceDigest: t.digest };
  } else {
    if (cmd.ticket !== undefined || cmd.evidence !== undefined) throw badRequest('该操作无需重新上传预检凭据或日结凭据。');
    const target = rows.find((r) => r.id === cmd.targetId);
    if (!can(ctx.actor, 'board.review') && (!target || target.authorId !== staffId)) throw forbidden();
    if (!target) throw stale();
    if (action === 'publish' || action === 'reject') {
      if (target.id !== head?.id || target.action !== 'submit') throw stale();
    } else {
      if (head?.action === 'submit') throw conflict('BOARD_PENDING', '本日存在历史待复核报表，请先处理。');
      if (!['publish', 'restore'].includes(target.action)) throw stale();
      if (action === 'withdraw' ? live?.id !== target.id : live?.sourceDigest === target.sourceDigest) throw stale();
    }
    if (action === 'publish' || action === 'restore') {
      if (cmd.totals) checkTotals(cmd, target.summary);
      if (action === 'publish' && live?.sourceDigest === target.sourceDigest) throw conflict('BOARD_DUPLICATE', '本日相同汇总已发布，无需重复发布。');
      await verifyClose(tx, cmd, target.settlementRev, today);
    }
    data = target;
  }
  const [result] = await tx<{ id: number }[]>`INSERT INTO board_releases
   (store_id,business_date,action,target_id,actor_id,author_id,note,evidence,settlement_rev,summary,source_digest,client_key,request_hash)
   VALUES (${storeId},${day},${action},${cmd.targetId ?? null},${staffId},${data.authorId},${cmd.note},${data.evidence},${data.settlementRev},
     ${tx.json(data.summary as never)},${data.sourceDigest},${clientKey}::uuid,${digest}) RETURNING id`;
  const refId = result!.id;
  await writeAudit(tx, {
    staffId,
    storeId,
    ip: ctx.ip,
    action: 'board_release',
    businessDate: day,
    targetType: 'board_release',
    targetId: refId,
    detail: { action, expectedId, targetId: cmd.targetId ?? null, sourceDigest: data.sourceDigest, settlementRev: data.settlementRev },
  });
  return { refId, replayed: false };
}

export function registerBoard(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  // 仅缓存服务端刚计算的汇总。重启失效，可重新预检，已登记的操作仍可按编号查回。
  const tickets = new Map<string, Ticket>();
  const query = z.object({ storeId: z.coerce.number().int().positive() });
  app.get('/api/erp/revenue/board', { preHandler: guard('board.read') }, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { storeId } = parse(query.strict(), req.query);
    await confirmStore(sql, ctxOf(req), storeId);
    return boardFeed(sql, storeId, (await reportClock(deps)).today);
  });
  app.get('/api/erp/revenue/board/history', { preHandler: guardAny('board.submit', 'board.review') }, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { storeId, day } = parse(query.extend({ day: dateSchema().optional() }).strict(), req.query);
    await confirmStore(sql, ctxOf(req), storeId);
    return readSnapshot(sql, (tx) => history(tx, storeId, day));
  });
  app.post('/api/erp/revenue/board/actions', { preHandler: guardAny('board.submit', 'board.review') }, async (req) => {
    const cmd = parse(input, req.body);
    if (cmd.action === 'submit') throw badRequest('已取消复核二审，请在原表预检后直接发布。');
    const direct = cmd.action === 'publish' && cmd.targetId === undefined;
    if ((cmd.action === 'withdraw' || cmd.action === 'restore') && !can(req.actor, 'board.review')) throw forbidden();
    const ctx = ctxOf(req);
    await confirmStore(sql, ctx, cmd.storeId);
    const { today } = await reportClock(deps);
    const result = await withTx(sql, (tx) => change(tx, cmd, ctx, tickets, today));
    if (direct && cmd.ticket) tickets.delete(cmd.ticket);
    return result;
  });
  return async (buffer: Buffer, day: string, store: { id: number; code: string; name: string }, ctx: OpContext): Promise<BoardTicket> => {
    const { summary, parts } = await previewBoardFile(buffer, day, store);
    if (!(can(ctx.actor, 'board.submit') || can(ctx.actor, 'board.review')) || !parts) return summary;
    const [r] = await sql<{ id: number }[]>`SELECT id FROM board_releases WHERE store_id=${store.id} AND business_date=${day} ORDER BY id DESC LIMIT 1`;
    const revision = await rev(sql, store.id, day);
    const expectedId = r?.id ?? 0;

    const snapshot = { ...summary, ...parts };
    const now = Date.now();
    const digest = hashRequest(snapshot);
    for (const [key, t] of tickets) {
      if (t.expires <= now) {
        tickets.delete(key);
        continue;
      }
      if (t.staffId === ctx.actor.id && t.storeId === store.id && t.digest === digest && t.expectedId === expectedId && t.revision === revision) {
        t.expires = now + 20 * 60_000;
        return { ...summary, categories: snapshot.categories, ticket: key, expectedId, revision };
      }
    }
    if (tickets.size >= 256) tickets.delete(tickets.keys().next().value!);
    const ticket = randomUUID();
    tickets.set(ticket, { staffId: ctx.actor.id, storeId: store.id, expectedId, expires: now + 20 * 60_000, summary: snapshot, digest, revision });
    return { ...summary, categories: snapshot.categories, ticket, expectedId, revision };
  };
}
