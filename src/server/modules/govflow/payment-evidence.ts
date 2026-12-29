// 每笔实付自己的任务和附件。与发票、合同、其他分笔互不销项。
import type { FastifyInstance, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import { addWorkdays } from '@shared/govflow';
import { PAYMENT_EVIDENCE_DAYS, type PaymentEvidence } from '@shared/govflow-payment';
import type { Db, Sql, TransactionSource, Tx } from '../../db';
import type { Actor, Deps } from '../../lib/context';
import { dateIn, todayIn, storeTimeZone } from '../../lib/dates';
import { hashRequest } from '../../lib/idempotency';
import { conflict, forbidden, notFound } from '../../lib/errors';
import { currentStoreId, forEachStore } from '../../lib/store-context';
import { eachIsolated } from '../../lib/throttle';
import { withTx } from '../../lib/tx';
import { parse } from '../../lib/validate';
import { blobOffloadMode, cleanupQuarantinedAfterCommit, placeBufferBlob, registerBlobObject, withBlobGcSharedLock } from '../blobs';
import { notify } from '../oa/index';
import { docScope, loadDoc, loadMembers, rolesOf, type DocRow } from './engine';
import { priorEvent, recordEvent, replayEvent } from './payment-events';

export async function openTask(tx: Tx, d: DocRow, payoutId: number, paidAt: Date) {
  const day = dateIn(paidAt, storeTimeZone());
  const days = await tx<{ day: string; kind: 'holiday' | 'workday' }[]>`SELECT day::text,kind FROM oa_holidays WHERE day>${day}::date`;
  const due = addWorkdays(day, PAYMENT_EVIDENCE_DAYS, new Map(days.map((r) => [r.day, r.kind])));
  await tx`INSERT INTO gf_payout_tasks(payout_id,due_on) VALUES (${payoutId},${due})`;
  await notify(tx, [d.createdBy], {
    kind: 'system',
    title: '微信付款待补证',
    body: `${d.bizNo} 实付记录 #${payoutId} 付款日 ${day}，请于 ${due} 前提交截图和 OA 补登说明`,
    link: `/oa/gov/${d.id}`,
    ref: { type: 'gf_payout_task', id: payoutId },
  });
}

export async function remindPayouts(sql: Sql, tz: string, now: Date) {
  const today = dateIn(now, tz);
  await forEachStore(sql, async (storeId) => {
    const tasks = await sql<{ payoutId: number; docId: number }[]>`SELECT t.payout_id,o.doc_id FROM gf_payout_tasks t JOIN gf_payouts o ON o.id=t.payout_id
     WHERE t.store_id=${storeId} AND t.closed_at IS NULL AND t.escalated_at IS NULL AND
     ((t.due_on<=${today}::date+1 AND t.reminded_at IS NULL) OR t.due_on<${today}::date) ORDER BY t.payout_id`;
    await eachIsolated(
      tasks,
      async ({ payoutId, docId }) =>
        withTx(sql, async (tx) => {
          const [task] = await tx<{ due: string; remindedAt: Date | null }[]>`SELECT due_on::text AS due,reminded_at FROM gf_payout_tasks
       WHERE payout_id=${payoutId} AND closed_at IS NULL AND escalated_at IS NULL FOR UPDATE SKIP LOCKED`;
          if (!task) return;
          const late = task.due < today;
          if (!late && task.remindedAt) return;
          const d = await loadDoc(tx, docId);
          const m = await loadMembers(tx, d.entityId, d.departmentId, today);
          await notify(
            tx,
            [d.createdBy, ...(late ? [...(m.finance_chief ?? []), ...(m.cfo ?? [])] : [])].sort((a, b) => a - b),
            {
              kind: 'system',
              title: late ? '微信付款补证逾期' : '微信付款补证即将到期',
              body: `${d.bizNo} 实付记录 #${payoutId}，期限 ${task.due}，缺截图及 OA 补登`,
              link: `/oa/gov/${docId}`,
              ref: { type: 'gf_payout_task', id: payoutId },
            },
          );
          if (late) await tx`UPDATE gf_payout_tasks SET escalated_at=now() WHERE payout_id=${payoutId}`;
          else await tx`UPDATE gf_payout_tasks SET reminded_at=now() WHERE payout_id=${payoutId}`;
        }),
      (r) => `实付 #${r.payoutId}`,
    );
  });
}

export async function evidenceView(db: Db, docId: number) {
  const today = todayIn(storeTimeZone());
  const rows = await db<{ id: number; due: string; escalatedAt: Date | null; closedAt: Date | null; displayName: string | null; fileId: string | null; note: string; reason: string | null }[]>`
   SELECT p.id,t.due_on::text AS due,t.escalated_at,t.closed_at,s.display_name,e.detail->>'fileId' AS file_id,e.detail->>'note' AS note,r.detail->>'reason' AS reason
   FROM gf_payouts p LEFT JOIN gf_payout_tasks t ON t.payout_id=p.id
   LEFT JOIN gf_payment_events e ON e.payout_id=p.id AND e.kind='evidence'
   LEFT JOIN staff s ON s.id=e.staff_id LEFT JOIN gf_payment_events r ON r.payout_id=p.id AND r.kind='return'
   WHERE p.doc_id=${docId}`;
  const out = new Map<number, { evidence: PaymentEvidence | null; returnNote: string | null }>();
  for (const r of rows)
    out.set(r.id, {
      returnNote: r.reason,
      evidence: r.due
        ? {
            dueOn: r.due,
            overdue: !r.closedAt && r.due < today,
            late: !!r.closedAt && r.due < dateIn(r.closedAt, storeTimeZone()),
            escalated: !!r.escalatedAt,
            closedAt: r.closedAt ? new Date(r.closedAt).toISOString() : null,
            closedBy: r.displayName,
            fileId: r.fileId ? Number(r.fileId) : null,
            note: r.note ?? '',
          }
        : null,
    });
  return out;
}

const Params = z.object({ id: z.coerce.number().int().positive(), payoutId: z.coerce.number().int().positive() });
const Report = z.object({ clientKey: z.uuid(), reason: z.string().trim().min(2).max(200) }).strict();
const Backfill = z
  .object({
    clientKey: z.uuid(),
    note: z.string().trim().min(2).max(500),
    screenshot: z.object({
      fileName: z.string().trim().min(1).max(120),
      mime: z.enum(['image/png', 'image/jpeg', 'image/webp']),
      base64: z.string().min(4).max(7_000_000),
    }),
  })
  .strict();

// 频率限制在所有接口前由 onRequest 统一执行（lib/protect.ts：按会话/IP 每分钟上限），此处按单据与实付记录校验归属
async function loadPayoutDoc(db: Db, id: number, payoutId: number, actor: Actor, kind: 'evidence' | 'return', lock = false) {
  const d = await loadDoc(db, id, lock);
  if (d.docType !== 'payment') throw notFound('不是付款申请');
  const roles = await rolesOf(db, actor.id, undefined, docScope(d));
  if (kind === 'evidence' ? d.createdBy !== actor.id && !roles.includes('finance_reviewer') : !roles.includes('cashier') && !roles.includes('finance_reviewer')) throw forbidden('无权办理本笔付款');
  const [p] = await db`SELECT p.id FROM gf_payouts p JOIN gf_payment_events e ON e.payout_id=p.id AND e.kind='pay'
   WHERE p.id=${payoutId} AND p.doc_id=${id} AND e.store_id=${currentStoreId()}`;
  if (!p) throw notFound('没有对应的实付流水');
  return d;
}

async function submitEvidence(deps: Deps, req: FastifyRequest, validate: (file: z.infer<typeof Backfill>['screenshot'], label: string) => { buf: Buffer; sha256: string }) {
  const { id, payoutId } = parse(Params, req.params);
  const { clientKey, note, screenshot } = parse(Backfill, req.body);
  const { buf, sha256 } = validate(screenshot, '微信同意截图');
  const input = { id, payoutId, note, sha256, fileName: screenshot.fileName, mime: screenshot.mime };
  const actor = req.actor;
  const run = (db: TransactionSource, storage: 'db' | 'external') =>
    withTx(db, async (tx) => {
      if (await replayEvent(tx, clientKey, actor.id, 'evidence', input)) return;
      const d = await loadPayoutDoc(tx, id, payoutId, actor, 'evidence', true);
      const [task] = await tx<{ closedAt: Date | null; due: string }[]>`SELECT closed_at,due_on::text AS due FROM gf_payout_tasks WHERE payout_id=${payoutId} FOR UPDATE`;
      if (!task) throw notFound('这笔实付没有微信补证任务');
      if (task.closedAt) {
        const [old] = await tx<{ requestHash: string; staffId: number }[]>`SELECT request_hash,staff_id FROM gf_payment_events WHERE payout_id=${payoutId} AND kind='evidence'`;
        if (old?.staffId === actor.id && old.requestHash === hashRequest(input)) return;
        throw conflict('GF_BACKFILLED', '本笔已补登，不能覆盖原件');
      }
      const objectId = storage === 'external' ? await registerBlobObject(tx, { domain: 'govflow', sha256, sizeBytes: buf.length }) : null;
      const [file] = await tx<{ id: number }[]>`INSERT INTO gf_files(owner_type,owner_id,purpose,file_name,mime,size_bytes,sha256,content,uploaded_by,storage,object_id)
       VALUES ('doc',${id},'ok_screenshot',${screenshot.fileName},${screenshot.mime},${buf.length},${sha256},${storage === 'external' ? null : buf},${actor.id},${storage},${objectId}) RETURNING id`;
      await recordEvent(tx, id, actor.id, 'evidence', { note, fileId: file!.id, sha256, dueOn: task.due }, { key: clientKey, input, payoutId, ip: req.ip });
      await tx`UPDATE gf_payout_tasks SET closed_at=now() WHERE payout_id=${payoutId}`;
      await tx`UPDATE gf_docs SET version=version+1,updated_at=now() WHERE id=${id}`;
      await notify(tx, [d.createdBy], {
        kind: 'system',
        title: '微信实付已补证',
        body: `${d.bizNo} 实付记录 #${payoutId} 已补齐截图和 OA 说明`,
        link: `/oa/gov/${id}`,
        ref: { type: 'gf_payout_task', id: payoutId },
      });
    });
  if ((await blobOffloadMode(deps.sql, 'govflow')) === 'write') {
    if (await priorEvent(deps.sql, clientKey, actor.id, 'evidence', input)) return { payoutId };
    await loadPayoutDoc(deps.sql, id, payoutId, actor, 'evidence');
    const [task] = await deps.sql`SELECT closed_at FROM gf_payout_tasks WHERE payout_id=${payoutId}`;
    if (!task) throw notFound('这笔实付没有微信补证任务');
    if (task.closedAt) {
      await run(deps.sql, 'db');
      return { payoutId };
    }
    await withBlobGcSharedLock(deps.sql, async (conn) => {
      const storage = await placeBufferBlob(conn, deps.config, 'govflow', sha256, buf);
      await run(conn, storage);
      if (storage === 'external') await cleanupQuarantinedAfterCommit(deps.config, 'govflow', sha256);
    });
  } else await run(deps.sql, 'db');
  return { payoutId };
}

async function reportReturn(deps: Deps, req: FastifyRequest) {
  const { id, payoutId } = parse(Params, req.params);
  const { clientKey, reason } = parse(Report, req.body);
  const input = { id, payoutId, reason };
  await withTx(deps.sql, async (tx) => {
    if (await replayEvent(tx, clientKey, req.actor.id, 'return', input)) return;
    const d = await loadPayoutDoc(tx, id, payoutId, req.actor, 'return', true);
    const [old] = await tx`SELECT FROM gf_payment_events WHERE kind='return' AND payout_id=${payoutId}`;
    if (old) throw conflict('GF_BANK_RETURN', '本笔已登记退汇，不得重复登记');
    await recordEvent(tx, id, req.actor.id, 'return', { reason }, { key: clientKey, input, payoutId, ip: req.ip });
    await tx`UPDATE gf_docs SET version=version+1,updated_at=now() WHERE id=${id}`;
    const m = await loadMembers(tx, d.entityId, d.departmentId);
    await notify(tx, [d.createdBy, ...(m.finance_chief ?? []), ...(m.finance_reviewer ?? [])], {
      kind: 'system',
      title: '退汇待核对',
      body: `${d.bizNo} 实付记录 #${payoutId} 已登记退汇，未恢复可付额`,
      link: `/oa/gov/${id}`,
      ref: { type: 'gf_pay_return', id: payoutId },
    });
  });
  return { payoutId };
}

export function registerEvidenceRoutes(
  app: FastifyInstance,
  deps: Deps,
  staffOnly: preHandlerAsyncHookHandler,
  validate: (file: z.infer<typeof Backfill>['screenshot'], label: string) => { buf: Buffer; sha256: string },
) {
  const path = '/api/gf/payments/:id/payouts/:payoutId';
  // 频率限制已由全局 onRequest（lib/protect.ts）统一执行
  app.post(path + '/evidence', { preHandler: staffOnly, bodyLimit: 8 * 1024 * 1024 }, async (req) => submitEvidence(deps, req, validate));
  app.post(path + '/return', { preHandler: staffOnly }, async (req) => reportReturn(deps, req));
}
