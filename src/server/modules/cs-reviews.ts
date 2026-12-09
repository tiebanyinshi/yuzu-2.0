// CRM「客服」板块 · 差评评查与部门联动（店主 2026-12-09 KF1–KF12，docs/CS_REVIEWS.md）。
//
// 谁能做什么：
//   · 看：登录的员工都能看全部门的差评（KF3「公示栏全店可看」；点餐平板、他店查询、设计师这几种专用账号不算）；
//   · 登记、评查、转发、批量闭环、导出、看抄送记录：「差评评查 · 管理」csReview.manage（KF7：总经办、客服部）；
//   · 回复整改：差评所在部门现在的负责人（KF5，组织架构里的主管，与 oa/org.ts 的 effectiveHead 同一个口径）。
// 抄送（KF2、KF8）：登记、转发、评查更新、批量闭环都在同一个事务里记一次发送（cs_review_sends），强制抄送涉及部门的负责人
//   （cs_review_recipients，部门没有负责人记「没有负责人」），并给收件人与负责人发站内通知（oa notify，员工小程序读同一个接口）。
//   负责人在「差评公示」里打开这条差评记「看过」（KF10）。
// 操作编号：每个写操作带 clientKey，新表自带唯一（差评、发送按编号唯一，流水按编号 + 差评唯一）；同编号原样重提返回原来的结果，
//   内容不同拒绝（IDEMPOTENCY_CONFLICT）。
// 锁（docs/LOCKING.md「客服：差评评查」）：
//   · 登记：操作编号的咨询锁 → 查编号 → 插入差评 → 发送、收件人 → 流水 → 通知；不锁已有的行；
//   · 评查：操作编号的咨询锁 → 差评一行 FOR UPDATE（带版本）→ 改 → 发送 → 流水 → 通知；
//   · 批量闭环：操作编号的咨询锁 → 这几条差评按 id 升序 FOR UPDATE → 同上；
//   · 转发：操作编号的咨询锁 → 这几条差评按 id 升序 FOR SHARE → 发送 → 流水 → 通知；
//   · 回复：操作编号的咨询锁 → 差评一行 FOR SHARE → 流水 → 通知（与评查互不改同一行，FOR SHARE 只挡住同时闭环）；
//   · 看过：只改自己那几行收件人的 read_at（不锁差评）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  canMoveStatus,
  CS_BATCH_CLOSE_NOTE,
  CS_BATCH_CLOSE_OWNER,
  CS_DUE_HOURS,
  CS_MAX_BATCH,
  CS_MAX_CONTENT,
  CS_MAX_FORWARD_NOTE,
  CS_MAX_IMAGES,
  CS_MAX_NOTE,
  CS_MAX_OWNER,
  CS_MAX_RECIPIENTS,
  CS_MAX_SUMMARY,
  CS_MONTH_DAYS,
  CS_OVERDUE_HOURS,
  CS_STATUS_LABELS,
  CS_STATUSES,
  rankDepts,
  type CsBatchResult,
  type CsDepartment,
  type CsEvent,
  type CsImage,
  type CsMe,
  type CsRecipient,
  type CsReviewDetail,
  type CsReviewPage,
  type CsReviewRow,
  type CsSendKind,
  type CsSendLog,
  type CsSendPage,
  type CsStaffOption,
  type CsStats,
  type CsStatus,
} from '@shared/cs-reviews';
import { departmentOfPosition } from '@shared/oa';
import { can } from '@shared/permissions';
import { shiftDate } from '@shared/labels';
import { guard } from '../auth/guard';
import type { Db, Tx } from '../db';
import { writeAudit } from '../lib/audit';
import type { Actor, Deps } from '../lib/context';
import { csvReply, toCsv } from '../lib/csv';
import { todayIn } from '../lib/dates';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { lockOpKey } from '../lib/fences';
import { currentStoreId } from '../lib/store-context';
import { dateSchema, idParam, parse } from '../lib/validate';
import { bindAttachments, notify, NOT_EMPLOYEE_ROLES, registerAttachmentRef } from './oa/index';

const IMAGE_REF = 'cs_review';
const MANAGE = 'csReview.manage' as const;
const IDEMPOTENCY_CONFLICT = () => conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一笔不同的业务，请刷新页面后重新发起');
const PAGE_DEFAULT = 50;
const PAGE_MAX = 200;
const EXPORT_MAX = 5000;

/** 登录的员工（专用账号不算）：看公示栏、本部门差评 */
const isEmployee = (actor: Actor) => !NOT_EMPLOYEE_ROLES.includes(actor.role);
function assertEmployee(actor: Actor) {
  if (!isEmployee(actor)) throw forbidden('这个账号不是员工账号，看不了差评公示');
}

// 差评的附图：登录的员工都能看（公示栏全店可看，KF3）——只限本店的差评（Codex 审查 #356：附件接口不看门店，这里核对）；
// strict：挂上以后上传的人也要过这条核对（换了门店或改成非员工账号就看不到）
registerAttachmentRef(
  IMAGE_REF,
  async (db, actor, refId) => {
    if (!isEmployee(actor)) return false;
    const [r] = await db<{ id: number }[]>`SELECT id FROM cs_reviews WHERE id = ${refId} AND store_id = ${currentStoreId()}`;
    return !!r;
  },
  { strict: true },
);

// ───────────────────────── 部门与负责人 ─────────────────────────

/**
 * 部门现在的负责人（KF5）：与 oa/org.ts 的 effectiveHead 同一个口径——指定的主管在职就用他；没指定或不在职，
 * 按本部门在职负责人岗位里最早建的账号；总经办取总经办岗位。在职 = 账号启用、档案不是离职（没有档案的算在职）
 */
function headJoin(db: Db) {
  return db`LEFT JOIN LATERAL (
    SELECT s.id, s.display_name AS name FROM staff s LEFT JOIN staff_profiles p ON p.staff_id = s.id
    WHERE s.active AND NOT s.system AND s.role <> ALL(${NOT_EMPLOYEE_ROLES}) AND COALESCE(p.status, 'active') = 'active'
      AND (s.id = d.head_staff_id OR s.position = CASE WHEN d.key = 'gmo' THEN 'gmo' ELSE d.key || '.lead' END)
    ORDER BY (s.id IS NOT DISTINCT FROM d.head_staff_id) DESC, s.id
    LIMIT 1) h ON true`;
}

/** 组织架构里的部门（公司以外，KF11）与现在的负责人 */
export async function csDepartments(db: Db, keys?: readonly string[]): Promise<CsDepartment[]> {
  if (keys && !keys.length) return [];
  const rows = await db<{ key: string; name: string; headId: number | null; headName: string | null }[]>`
    SELECT d.key, d.name, h.id AS head_id, h.name AS head_name
    FROM org_departments d ${headJoin(db)}
    WHERE d.key <> 'company' ${keys ? db`AND d.key IN ${db([...keys])}` : db``}
    ORDER BY d.sort, d.key`;
  return rows.map((r) => ({ key: r.key, name: r.name, head: r.headId === null ? null : { id: Number(r.headId), name: r.headName ?? '' } }));
}

async function csMe(db: Db, actor: Actor): Promise<CsMe> {
  const deptKey = departmentOfPosition(actor.position ?? null);
  const depts = await csDepartments(db);
  return {
    deptKey,
    deptName: deptKey ? (depts.find((d) => d.key === deptKey)?.name ?? null) : null,
    headOf: depts.filter((d) => d.head?.id === actor.id).map((d) => d.key),
    canManage: can(actor, MANAGE),
  };
}

// ───────────────────────── 读 ─────────────────────────

const ListQuery = z.object({
  from: dateSchema('开始日期').optional(),
  to: dateSchema('结束日期').optional(),
  dept: z
    .string()
    .regex(/^[a-z]{1,12}$/, '部门不正确')
    .optional(),
  status: z.enum([...CS_STATUSES, 'open', 'all'] as const).default('all'),
  q: z.string().trim().max(50, '关键词太长').optional(),
  /** 上一页最后一条：日期_编号 */
  before: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}_\d+$/, '翻页位置不正确')
    .optional(),
  limit: z.coerce.number().int().min(1).max(PAGE_MAX).default(PAGE_DEFAULT),
});
type ListFilter = z.infer<typeof ListQuery>;

function filterSql(db: Db, f: Omit<ListFilter, 'before' | 'limit'>) {
  const like = f.q ? `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  return db`r.store_id = ${currentStoreId()}
    ${f.from ? db`AND r.occurred_on >= ${f.from}` : db``}
    ${f.to ? db`AND r.occurred_on <= ${f.to}` : db``}
    ${f.dept ? db`AND r.dept_key = ${f.dept}` : db``}
    ${f.status === 'open' ? db`AND r.status <> 'closed'` : f.status !== 'all' ? db`AND r.status = ${f.status}` : db``}
    ${like ? db`AND (r.content ILIKE ${like} OR r.summary ILIKE ${like})` : db``}`;
}

interface RowDb {
  id: number;
  occurredOn: string;
  deptKey: string;
  deptName: string;
  content: string;
  summary: string;
  status: CsStatus;
  note: string;
  ownerName: string;
  version: number;
  createdAt: Date;
  createdByName: string;
  overdue: boolean;
  ccName: string | null;
  ccHasHead: boolean | null;
  ccReadAt: Date | null;
  dueAt: Date | null;
  lastForwardAt: Date | null;
  lastReplyAt: Date | null;
  lastReviewAt: Date | null;
}

const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());

/** 一行的计算列：最近一次抄送这个部门的负责人、最近一次转发的时限、最近一次回复与评查 */
function rowSelect(db: Db) {
  return db`
    SELECT r.id, r.occurred_on::text AS occurred_on, r.dept_key, r.dept_name, r.content, r.summary, r.status, r.note, r.owner_name, r.version,
           r.created_at, s.display_name AS created_by_name,
           (r.status <> 'closed' AND r.created_at < now() - make_interval(hours => ${CS_OVERDUE_HOURS})) AS overdue,
           cc.name AS cc_name, (cc.staff_id IS NOT NULL) AS cc_has_head, cc.read_at AS cc_read_at,
           fw.due_at, fw.created_at AS last_forward_at,
           (SELECT max(e.created_at) FROM cs_review_events e WHERE e.review_id = r.id AND e.kind = 'reply') AS last_reply_at,
           (SELECT max(e.created_at) FROM cs_review_events e WHERE e.review_id = r.id AND e.kind IN ('submit', 'review')) AS last_review_at
    FROM cs_reviews r
    JOIN staff s ON s.id = r.created_by
    LEFT JOIN LATERAL (
      SELECT rc.name, rc.staff_id, rc.read_at FROM cs_review_send_items i JOIN cs_review_recipients rc ON rc.send_id = i.send_id
      WHERE i.review_id = r.id AND rc.role = 'cc' AND rc.dept_key = r.dept_key ORDER BY i.send_id DESC LIMIT 1) cc ON true
    LEFT JOIN LATERAL (
      SELECT sd.due_at, sd.created_at FROM cs_review_send_items i JOIN cs_review_sends sd ON sd.id = i.send_id
      WHERE i.review_id = r.id AND sd.kind = 'forward' ORDER BY sd.id DESC LIMIT 1) fw ON true`;
}

async function imagesOf(db: Db, ids: readonly number[]): Promise<Map<number, CsImage[]>> {
  const out = new Map<number, CsImage[]>();
  if (!ids.length) return out;
  const rows = await db<{ id: number; refId: number; hasThumb: boolean }[]>`
    SELECT id, ref_id, thumb IS NOT NULL AS has_thumb FROM oa_attachments WHERE ref_type = ${IMAGE_REF} AND ref_id IN ${db([...ids])} ORDER BY id`;
  for (const r of rows) {
    const id = Number(r.id);
    const list = out.get(Number(r.refId)) ?? [];
    list.push({ id, url: `/api/oa/attachments/${id}`, thumbUrl: r.hasThumb ? `/api/oa/attachments/${id}/thumb` : null });
    out.set(Number(r.refId), list);
  }
  return out;
}

function toRow(r: RowDb, images: CsImage[]): CsReviewRow {
  const open = r.status !== 'closed';
  const lastReply = r.lastReplyAt ? new Date(r.lastReplyAt).getTime() : null;
  const lastForward = r.lastForwardAt ? new Date(r.lastForwardAt).getTime() : null;
  const needsReply = open && (lastReply === null || (lastForward !== null && lastReply < lastForward));
  const due = r.dueAt ? new Date(r.dueAt).getTime() : null;
  return {
    id: Number(r.id),
    occurredOn: r.occurredOn,
    deptKey: r.deptKey,
    deptName: r.deptName,
    content: r.content,
    summary: r.summary,
    status: r.status,
    note: r.note,
    ownerName: r.ownerName,
    version: r.version,
    createdAt: iso(r.createdAt)!,
    createdByName: r.createdByName,
    images,
    overdue: r.overdue,
    headCc: r.ccName === null ? null : { name: r.ccName, hasHead: !!r.ccHasHead, readAt: iso(r.ccReadAt) },
    replyDueAt: iso(r.dueAt),
    lastReplyAt: iso(r.lastReplyAt),
    needsReply,
    replyOverdue: needsReply && due !== null && due < Date.now(),
    replyToCheck: open && lastReply !== null && (r.lastReviewAt === null || lastReply > new Date(r.lastReviewAt).getTime()),
  };
}

async function listReviews(db: Db, f: ListFilter): Promise<CsReviewPage> {
  const [beforeDate, beforeId] = f.before ? f.before.split('_') : [null, null];
  const rows = await db<RowDb[]>`
    ${rowSelect(db)}
    WHERE ${filterSql(db, f)}
      ${beforeDate ? db`AND (r.occurred_on, r.id) < (${beforeDate}::date, ${Number(beforeId)}::bigint)` : db``}
    ORDER BY r.occurred_on DESC, r.id DESC
    LIMIT ${f.limit + 1}`;
  const page = rows.slice(0, f.limit);
  const images = await imagesOf(
    db,
    page.map((r) => Number(r.id)),
  );
  const items = page.map((r) => toRow(r, images.get(Number(r.id)) ?? []));
  const last = items[items.length - 1];
  return { items, nextCursor: rows.length > f.limit && last ? `${last.occurredOn}_${last.id}` : null };
}

async function recipientsOf(db: Db, sendIds: readonly number[]): Promise<Map<number, CsRecipient[]>> {
  const out = new Map<number, CsRecipient[]>();
  if (!sendIds.length) return out;
  const rows = await db<{ sendId: number; role: 'to' | 'cc'; staffId: number | null; deptKey: string | null; name: string; readAt: Date | null }[]>`
    SELECT send_id, role, staff_id, dept_key, name, read_at FROM cs_review_recipients WHERE send_id IN ${db([...sendIds])} ORDER BY role DESC, id`;
  for (const r of rows) {
    const list = out.get(Number(r.sendId)) ?? [];
    list.push({ role: r.role, staffId: r.staffId === null ? null : Number(r.staffId), deptKey: r.deptKey, name: r.name, readAt: iso(r.readAt) });
    out.set(Number(r.sendId), list);
  }
  return out;
}

async function reviewDetail(db: Db, actor: Actor, id: number): Promise<CsReviewDetail> {
  const [row] = await db<RowDb[]>`${rowSelect(db)} WHERE r.id = ${id} AND r.store_id = ${currentStoreId()}`;
  if (!row) throw notFound('这条差评不存在');
  const events = await db<
    { id: number; kind: CsEvent['kind']; status: CsStatus | null; note: string; ownerName: string; planDate: string | null; staffName: string; createdAt: Date; sendId: number | null }[]
  >`
    SELECT e.id, e.kind, e.status, e.note, e.owner_name, e.plan_date::text AS plan_date, s.display_name AS staff_name, e.created_at, e.send_id
    FROM cs_review_events e JOIN staff s ON s.id = e.staff_id
    WHERE e.review_id = ${id} ORDER BY e.id`;
  const recipients = await recipientsOf(
    db,
    events.filter((e) => e.sendId !== null).map((e) => Number(e.sendId)),
  );
  const images = await imagesOf(db, [id]);
  const [dept] = await csDepartments(db, [row.deptKey]);
  const head = dept?.head ?? null;
  const base = toRow(row, images.get(id) ?? []);
  return {
    ...base,
    events: events.map((e) => ({
      id: Number(e.id),
      kind: e.kind,
      status: e.status,
      note: e.note,
      ownerName: e.ownerName,
      planDate: e.planDate,
      staffName: e.staffName,
      createdAt: iso(e.createdAt)!,
      recipients: e.sendId === null ? [] : (recipients.get(Number(e.sendId)) ?? []),
    })),
    head,
    canReply: base.status !== 'closed' && head?.id === actor.id,
  };
}

async function stats(db: Db, timeZone: string): Promise<CsStats> {
  const monthTo = todayIn(timeZone);
  const monthFrom = shiftDate(monthTo, -CS_MONTH_DAYS);
  const store = currentStoreId();
  const [t] = await db<{ total: number; closed: number; open: number; overdue: number; replied: number }[]>`
    SELECT count(*)::int AS total,
           count(*) FILTER (WHERE status = 'closed')::int AS closed,
           count(*) FILTER (WHERE status <> 'closed')::int AS open,
           count(*) FILTER (WHERE status <> 'closed' AND created_at < now() - make_interval(hours => ${CS_OVERDUE_HOURS}))::int AS overdue,
           count(*) FILTER (WHERE EXISTS (SELECT 1 FROM cs_review_events e WHERE e.review_id = r.id AND e.kind = 'reply'))::int AS replied
    FROM cs_reviews r WHERE r.store_id = ${store}`;
  const [toCheck] = await db<{ n: number }[]>`
    SELECT count(*)::int AS n FROM cs_reviews r
    WHERE r.store_id = ${store} AND r.status <> 'closed'
      AND (SELECT max(created_at) FROM cs_review_events e WHERE e.review_id = r.id AND e.kind = 'reply')
        > (SELECT max(created_at) FROM cs_review_events e WHERE e.review_id = r.id AND e.kind IN ('submit', 'review'))`;
  const byDept = await db<{ deptKey: string; deptName: string; n: number }[]>`
    SELECT r.dept_key, (array_agg(r.dept_name ORDER BY r.id DESC))[1] AS dept_name, count(*)::int AS n
    FROM cs_reviews r WHERE r.store_id = ${store} AND r.occurred_on BETWEEN ${monthFrom} AND ${monthTo}
    GROUP BY r.dept_key`;
  const [s] = await db<{ sends: number; ccRead: number; ccUnread: number; ccNoHead: number }[]>`
    SELECT (SELECT count(*)::int FROM cs_review_sends WHERE store_id = ${store}) AS sends,
           count(*) FILTER (WHERE rc.staff_id IS NOT NULL AND rc.read_at IS NOT NULL)::int AS cc_read,
           count(*) FILTER (WHERE rc.staff_id IS NOT NULL AND rc.read_at IS NULL)::int AS cc_unread,
           count(*) FILTER (WHERE rc.staff_id IS NULL)::int AS cc_no_head
    FROM cs_review_recipients rc JOIN cs_review_sends sd ON sd.id = rc.send_id
    WHERE sd.store_id = ${store} AND rc.role = 'cc'`;
  const ranked = rankDepts(byDept.map((d) => ({ deptKey: d.deptKey, deptName: d.deptName, n: d.n })));
  return {
    monthFrom,
    monthTo,
    monthCount: ranked.reduce((a, d) => a + d.n, 0),
    monthDepts: ranked.length,
    open: t!.open,
    overdue: t!.overdue,
    total: t!.total,
    closed: t!.closed,
    closeRate: t!.total ? Math.round((t!.closed * 100) / t!.total) : 0,
    sends: s!.sends,
    ccRead: s!.ccRead,
    ccUnread: s!.ccUnread,
    ccNoHead: s!.ccNoHead,
    replied: t!.replied,
    replyToCheck: toCheck!.n,
    byDept: ranked,
  };
}

const SendQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(PAGE_MAX).default(PAGE_DEFAULT),
});

async function listSends(db: Db, q: z.infer<typeof SendQuery>): Promise<CsSendPage> {
  const rows = await db<{ id: number; kind: CsSendKind; note: string; dueAt: Date | null; staffName: string; createdAt: Date }[]>`
    SELECT sd.id, sd.kind, sd.note, sd.due_at, s.display_name AS staff_name, sd.created_at
    FROM cs_review_sends sd JOIN staff s ON s.id = sd.staff_id
    WHERE sd.store_id = ${currentStoreId()} ${q.before ? db`AND sd.id < ${q.before}` : db``}
    ORDER BY sd.id DESC LIMIT ${q.limit + 1}`;
  const page = rows.slice(0, q.limit);
  const ids = page.map((r) => Number(r.id));
  const recipients = await recipientsOf(db, ids);
  const items = ids.length
    ? await db<{ sendId: number; id: number; deptName: string; occurredOn: string }[]>`
        SELECT i.send_id, r.id, r.dept_name, r.occurred_on::text AS occurred_on
        FROM cs_review_send_items i JOIN cs_reviews r ON r.id = i.review_id WHERE i.send_id IN ${db(ids)} ORDER BY i.send_id, r.id`
    : [];
  const out: CsSendLog[] = page.map((r) => ({
    id: Number(r.id),
    kind: r.kind,
    note: r.note,
    dueAt: iso(r.dueAt),
    staffName: r.staffName,
    createdAt: iso(r.createdAt)!,
    reviews: items.filter((i) => Number(i.sendId) === Number(r.id)).map((i) => ({ id: Number(i.id), deptName: i.deptName, occurredOn: i.occurredOn })),
    recipients: recipients.get(Number(r.id)) ?? [],
  }));
  return { items: out, nextCursor: rows.length > q.limit && out.length ? String(out[out.length - 1]!.id) : null };
}

async function staffOptions(db: Db): Promise<CsStaffOption[]> {
  const rows = await db<{ id: number; name: string; position: string | null }[]>`
    SELECT s.id, s.display_name AS name, s.position FROM staff s LEFT JOIN staff_profiles p ON p.staff_id = s.id
    WHERE s.active AND NOT s.system AND s.role <> ALL(${NOT_EMPLOYEE_ROLES}) AND COALESCE(p.status, 'active') = 'active'
    ORDER BY s.display_name, s.id`;
  const depts = new Map((await csDepartments(db)).map((d) => [d.key, d.name]));
  return rows.map((r) => {
    const key = departmentOfPosition((r.position ?? null) as Parameters<typeof departmentOfPosition>[0]);
    return { id: Number(r.id), name: r.name, deptName: key ? (depts.get(key) ?? '') : '' };
  });
}

// ───────────────────────── 写：共用 ─────────────────────────

/** 记一次发送：收件人（to）+ 涉及部门的负责人（cc，强制）；返回发送编号与该发通知的员工 */
async function recordSend(
  tx: Tx,
  actor: Actor,
  input: { clientKey: string; kind: CsSendKind; note: string; dueAt: Date | null; reviews: { id: number; deptKey: string }[]; to: { id: number; name: string }[] },
): Promise<{ sendId: number; notifyIds: number[]; heads: Map<string, { id: number; name: string } | null> }> {
  const [send] = await tx<{ id: number }[]>`
    INSERT INTO cs_review_sends (store_id, client_key, kind, note, due_at, staff_id)
    VALUES (${currentStoreId()}, ${input.clientKey}, ${input.kind}, ${input.note}, ${input.dueAt}, ${actor.id}) RETURNING id`;
  const sendId = Number(send!.id);
  for (const r of input.reviews) await tx`INSERT INTO cs_review_send_items (send_id, review_id) VALUES (${sendId}, ${r.id})`;
  for (const t of input.to) await tx`INSERT INTO cs_review_recipients (send_id, role, staff_id, name) VALUES (${sendId}, 'to', ${t.id}, ${t.name})`;
  const deptKeys = [...new Set(input.reviews.map((r) => r.deptKey))];
  const depts = await csDepartments(tx, deptKeys);
  const heads = new Map<string, { id: number; name: string } | null>();
  for (const key of deptKeys) {
    const head = depts.find((d) => d.key === key)?.head ?? null;
    heads.set(key, head);
    await tx`INSERT INTO cs_review_recipients (send_id, role, staff_id, dept_key, name) VALUES (${sendId}, 'cc', ${head?.id ?? null}, ${key}, ${head?.name ?? '没有负责人'})`;
  }
  const notifyIds = [...input.to.map((t) => t.id), ...[...heads.values()].flatMap((h) => (h ? [h.id] : []))].filter((id) => id !== actor.id);
  return { sendId, notifyIds, heads };
}

const boardLink = (reviewIds: readonly number[]) => (reviewIds.length === 1 ? `/crm/cs-board?review=${reviewIds[0]}` : '/crm/cs-board');

async function notifySend(tx: Tx, staffIds: readonly number[], sendId: number, title: string, body: string, reviewIds: readonly number[]) {
  await notify(tx, staffIds, { kind: 'cs_review', title, body, link: boardLink(reviewIds), ref: { type: 'cs_review_send', id: sendId } });
}

const clip = (text: string, n: number) => ([...text].length > n ? `${[...text].slice(0, n).join('')}…` : text);

// ───────────────────────── 写：登记 ─────────────────────────

const SubmitInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  occurredOn: dateSchema('差评日期'),
  deptKey: z.string('请选择部门').regex(/^[a-z]{1,12}$/, '部门不正确'),
  content: z.string('请填写差评内容').trim().min(1, '请填写差评内容').max(CS_MAX_CONTENT, `差评内容最多 ${CS_MAX_CONTENT} 个字`),
  summary: z.string().trim().max(CS_MAX_SUMMARY, `总结最多 ${CS_MAX_SUMMARY} 个字`).default(''),
  imageIds: z.array(z.number().int().positive()).max(CS_MAX_IMAGES, `最多 ${CS_MAX_IMAGES} 张图片`).default([]),
});

export async function submitReview(deps: Deps, actor: Actor, raw: unknown, ip?: string): Promise<{ id: number }> {
  const b = parse(SubmitInput, raw);
  if (b.occurredOn > todayIn(deps.config.timezone)) throw unprocessable('DATE_IN_FUTURE', '差评日期不能晚于今天');
  return deps.sql.begin(async (tx) => {
    await lockOpKey(tx, `cs_review:${b.clientKey}`);
    const [seen] = await tx<{ id: number; occurredOn: string; deptKey: string; content: string; summary: string }[]>`
      SELECT id, occurred_on::text AS occurred_on, dept_key, content, summary FROM cs_reviews WHERE client_key = ${b.clientKey}`;
    if (seen) {
      if (seen.occurredOn !== b.occurredOn || seen.deptKey !== b.deptKey || seen.content !== b.content || seen.summary !== b.summary) throw IDEMPOTENCY_CONFLICT();
      return { id: Number(seen.id) };
    }
    const [dept] = await tx<{ name: string }[]>`SELECT name FROM org_departments WHERE key = ${b.deptKey} AND key <> 'company'`;
    if (!dept) throw unprocessable('DEPT_INVALID', '组织架构里没有这个部门，请刷新后重选');
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO cs_reviews (store_id, client_key, occurred_on, dept_key, dept_name, content, summary, created_by)
      VALUES (${currentStoreId()}, ${b.clientKey}, ${b.occurredOn}, ${b.deptKey}, ${dept.name}, ${b.content}, ${b.summary}, ${actor.id}) RETURNING id`;
    const id = Number(row!.id);
    if (b.imageIds.length) {
      const imgs = await tx<{ mime: string }[]>`SELECT mime FROM oa_attachments WHERE id IN ${tx(b.imageIds)}`;
      if (imgs.some((i) => !i.mime.startsWith('image/'))) throw unprocessable('ATTACHMENT_INVALID', '差评只能传图片');
      await bindAttachments(tx, b.imageIds, actor, { type: IMAGE_REF, id });
    }
    const send = await recordSend(tx, actor, { clientKey: b.clientKey, kind: 'submit', note: '', dueAt: null, reviews: [{ id, deptKey: b.deptKey }], to: [] });
    await tx`INSERT INTO cs_review_events (review_id, client_key, kind, status, note, owner_name, send_id, staff_id)
      VALUES (${id}, ${b.clientKey}, 'submit', 'pending', '客服部登记差评', ${actor.displayName.slice(0, CS_MAX_OWNER)}, ${send.sendId}, ${actor.id})`;
    await notifySend(tx, send.notifyIds, send.sendId, `${dept.name}有一条新差评`, `${b.occurredOn}：${clip(b.content, 60)}`, [id]);
    await writeAudit(tx, { staffId: actor.id, action: 'cs_review_submit', targetType: 'cs_review', targetId: id, detail: { dept: b.deptKey, occurredOn: b.occurredOn }, ip });
    return { id };
  });
}

// ───────────────────────── 写：评查 ─────────────────────────

const ReviewInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  version: z.number().int().positive(),
  status: z.enum(CS_STATUSES, '评查状态不正确'),
  note: z.string().trim().max(CS_MAX_NOTE, `评查结论最多 ${CS_MAX_NOTE} 个字`).default(''),
  ownerName: z.string().trim().max(CS_MAX_OWNER, `责任人最多 ${CS_MAX_OWNER} 个字`).default(''),
});

export async function updateReview(deps: Deps, actor: Actor, id: number, raw: unknown, ip?: string): Promise<CsReviewDetail> {
  const b = parse(ReviewInput, raw);
  if (b.status !== 'pending' && !b.note) throw unprocessable('NOTE_REQUIRED', '请填写评查结论');
  await deps.sql.begin(async (tx) => {
    await lockOpKey(tx, `cs_review:${b.clientKey}`);
    const [seen] = await tx<{ reviewId: number; status: CsStatus; note: string; ownerName: string }[]>`
      SELECT review_id, status, note, owner_name FROM cs_review_events WHERE client_key = ${b.clientKey} AND kind = 'review'`;
    if (seen) {
      if (Number(seen.reviewId) !== id || seen.status !== b.status || seen.note !== b.note || seen.ownerName !== b.ownerName) throw IDEMPOTENCY_CONFLICT();
      return;
    }
    const [r] = await tx<{ status: CsStatus; note: string; ownerName: string; version: number; deptKey: string; deptName: string }[]>`
      SELECT status, note, owner_name, version, dept_key, dept_name FROM cs_reviews WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!r) throw notFound('这条差评不存在');
    if (r.version !== b.version) throw conflict('VERSION_CONFLICT', '这条差评刚被别人更新过，请刷新后再改');
    if (r.status === 'closed') throw unprocessable('REVIEW_CLOSED', '这条差评已经闭环，不能再改');
    if (!canMoveStatus(r.status, b.status)) {
      throw unprocessable('STATUS_ORDER', `评查状态要按顺序走：${CS_STATUS_LABELS[r.status]}之后只能改成${r.status === 'pending' ? '已核实' : r.status === 'checking' ? '整改中或已闭环' : '已闭环'}`);
    }
    if (r.status === b.status && r.note === b.note && r.ownerName === b.ownerName) throw unprocessable('NO_CHANGE', '没有改动');
    await tx`UPDATE cs_reviews SET status = ${b.status}, note = ${b.note}, owner_name = ${b.ownerName}, version = version + 1, updated_at = now() WHERE id = ${id}`;
    const send = await recordSend(tx, actor, { clientKey: b.clientKey, kind: 'review', note: '', dueAt: null, reviews: [{ id, deptKey: r.deptKey }], to: [] });
    await tx`INSERT INTO cs_review_events (review_id, client_key, kind, status, note, owner_name, send_id, staff_id)
      VALUES (${id}, ${b.clientKey}, 'review', ${b.status}, ${b.note}, ${b.ownerName}, ${send.sendId}, ${actor.id})`;
    await notifySend(tx, send.notifyIds, send.sendId, `${r.deptName}的差评：${CS_STATUS_LABELS[b.status]}`, clip(b.note || '评查已更新', 80), [id]);
    await writeAudit(tx, { staffId: actor.id, action: 'cs_review_update', targetType: 'cs_review', targetId: id, detail: { from: r.status, to: b.status }, ip });
  });
  return reviewDetail(deps.sql, actor, id);
}

const IdsInput = z.array(z.number().int().positive()).min(1, '请先勾选差评').max(CS_MAX_BATCH, `一次最多 ${CS_MAX_BATCH} 条`);
const BatchCloseInput = z.object({ clientKey: z.uuid('操作编号不正确'), ids: IdsInput });

/** 批量闭环：已核实、整改中的才闭环（待评查的不能跳到已闭环，KF4），补结论与责任人；一个编号一次发送 */
export async function batchClose(deps: Deps, actor: Actor, raw: unknown, ip?: string): Promise<CsBatchResult> {
  const b = parse(BatchCloseInput, raw);
  const ids = [...new Set(b.ids)].sort((x, y) => x - y);
  return deps.sql.begin(async (tx) => {
    await lockOpKey(tx, `cs_review:${b.clientKey}`);
    const [sent] = await tx<{ kind: CsSendKind }[]>`SELECT kind FROM cs_review_sends WHERE client_key = ${b.clientKey}`;
    const rows = await tx<{ id: number; status: CsStatus; deptKey: string }[]>`
      SELECT id, status, dept_key FROM cs_reviews WHERE id IN ${tx(ids)} AND store_id = ${currentStoreId()} ORDER BY id FOR UPDATE`;
    if (sent) {
      // 原样重提：按这个编号当时闭环的那几条回答（编号用在别的操作上的拒绝）
      if (sent.kind !== 'review') throw IDEMPOTENCY_CONFLICT();
      const done = await tx<{ reviewId: number }[]>`SELECT review_id FROM cs_review_events WHERE client_key = ${b.clientKey} AND kind = 'review' ORDER BY review_id`;
      const closed = done.map((d) => Number(d.reviewId));
      if (closed.some((c) => !ids.includes(c))) throw IDEMPOTENCY_CONFLICT();
      return { closed, skipped: ids.filter((i) => !closed.includes(i)).map((i) => ({ id: i, reason: '没有闭环' })) };
    }
    const skipped: CsBatchResult['skipped'] = ids.filter((i) => !rows.some((r) => Number(r.id) === i)).map((i) => ({ id: i, reason: '差评不存在' }));
    const target: { id: number; deptKey: string }[] = [];
    for (const r of rows) {
      if (r.status === 'closed') skipped.push({ id: Number(r.id), reason: '已经闭环' });
      else if (r.status === 'pending') skipped.push({ id: Number(r.id), reason: '待评查的要先核实，不能直接闭环' });
      else target.push({ id: Number(r.id), deptKey: r.deptKey });
    }
    if (!target.length) throw unprocessable('NOTHING_TO_CLOSE', skipped.every((s) => s.reason === '已经闭环') ? '所选差评都已闭环' : '所选差评没有能闭环的：待评查的要先核实');
    const send = await recordSend(tx, actor, { clientKey: b.clientKey, kind: 'review', note: '', dueAt: null, reviews: target, to: [] });
    for (const t of target) {
      await tx`UPDATE cs_reviews SET status = 'closed', note = ${CS_BATCH_CLOSE_NOTE}, owner_name = ${CS_BATCH_CLOSE_OWNER}, version = version + 1, updated_at = now() WHERE id = ${t.id}`;
      await tx`INSERT INTO cs_review_events (review_id, client_key, kind, status, note, owner_name, send_id, staff_id)
        VALUES (${t.id}, ${b.clientKey}, 'review', 'closed', ${CS_BATCH_CLOSE_NOTE}, ${CS_BATCH_CLOSE_OWNER}, ${send.sendId}, ${actor.id})`;
    }
    await notifySend(
      tx,
      send.notifyIds,
      send.sendId,
      `${target.length} 条差评已闭环`,
      CS_BATCH_CLOSE_NOTE,
      target.map((t) => t.id),
    );
    await writeAudit(tx, { staffId: actor.id, action: 'cs_review_update', targetType: 'cs_review', targetId: target[0]!.id, detail: { batchClose: target.map((t) => t.id) }, ip });
    return { closed: target.map((t) => t.id), skipped };
  });
}

// ───────────────────────── 写：转发 ─────────────────────────

const ForwardInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  ids: IdsInput,
  to: z.array(z.number().int().positive()).max(CS_MAX_RECIPIENTS, `收件人最多 ${CS_MAX_RECIPIENTS} 位`).default([]),
  note: z.string().trim().max(CS_MAX_FORWARD_NOTE, `转发备注最多 ${CS_MAX_FORWARD_NOTE} 个字`).default(''),
  dueHours: z
    .union([z.literal(CS_DUE_HOURS[0]), z.literal(CS_DUE_HOURS[1])])
    .nullable()
    .default(null),
});

export async function forwardReviews(deps: Deps, actor: Actor, raw: unknown, ip?: string): Promise<{ sendId: number; cc: CsRecipient[] }> {
  const b = parse(ForwardInput, raw);
  const ids = [...new Set(b.ids)].sort((x, y) => x - y);
  const to = [...new Set(b.to)].sort((x, y) => x - y);
  const sendId = await deps.sql.begin(async (tx) => {
    await lockOpKey(tx, `cs_review:${b.clientKey}`);
    const [sent] = await tx<{ id: number; kind: CsSendKind; note: string }[]>`SELECT id, kind, note FROM cs_review_sends WHERE client_key = ${b.clientKey}`;
    if (sent) {
      const items = await tx<{ reviewId: number }[]>`SELECT review_id FROM cs_review_send_items WHERE send_id = ${sent.id} ORDER BY review_id`;
      const tos = await tx<{ staffId: number }[]>`SELECT staff_id FROM cs_review_recipients WHERE send_id = ${sent.id} AND role = 'to' ORDER BY staff_id`;
      const same = sent.kind === 'forward' && sent.note === b.note && items.map((i) => Number(i.reviewId)).join() === ids.join() && tos.map((t) => Number(t.staffId)).join() === to.join();
      if (!same) throw IDEMPOTENCY_CONFLICT();
      return Number(sent.id);
    }
    const rows = await tx<{ id: number; deptKey: string; deptName: string }[]>`
      SELECT id, dept_key, dept_name FROM cs_reviews WHERE id IN ${tx(ids)} AND store_id = ${currentStoreId()} ORDER BY id FOR SHARE`;
    if (rows.length !== ids.length) throw notFound('有差评不存在，请刷新');
    const staff = to.length
      ? await tx<{ id: number; name: string }[]>`
          SELECT s.id, s.display_name AS name FROM staff s LEFT JOIN staff_profiles p ON p.staff_id = s.id
          WHERE s.id IN ${tx(to)} AND s.active AND NOT s.system AND s.role <> ALL(${NOT_EMPLOYEE_ROLES}) AND COALESCE(p.status, 'active') = 'active' ORDER BY s.id`
      : [];
    if (staff.length !== to.length) throw unprocessable('RECIPIENT_INVALID', '收件人要选在职员工，请刷新后重选');
    const [due] = b.dueHours ? await tx<{ at: Date }[]>`SELECT now() + make_interval(hours => ${b.dueHours}) AS at` : [];
    const send = await recordSend(tx, actor, {
      clientKey: b.clientKey,
      kind: 'forward',
      note: b.note,
      dueAt: due?.at ?? null,
      reviews: rows.map((r) => ({ id: Number(r.id), deptKey: r.deptKey })),
      to: staff.map((s) => ({ id: Number(s.id), name: s.name })),
    });
    for (const r of rows) {
      await tx`INSERT INTO cs_review_events (review_id, client_key, kind, note, send_id, staff_id) VALUES (${r.id}, ${b.clientKey}, 'forward', ${b.note}, ${send.sendId}, ${actor.id})`;
    }
    const deptNames = [...new Set(rows.map((r) => r.deptName))].join('、');
    const dueText = b.dueHours ? `请 ${b.dueHours} 小时内回复整改。` : '';
    await notifySend(
      tx,
      send.notifyIds,
      send.sendId,
      `转发差评 ${rows.length} 条：${clip(deptNames, 30)}`,
      `${b.note ? `${clip(b.note, 80)} ` : ''}${dueText}`.trim() || '请查看并回复整改',
      rows.map((r) => Number(r.id)),
    );
    await writeAudit(tx, { staffId: actor.id, action: 'cs_review_forward', targetType: 'cs_review_send', targetId: send.sendId, detail: { reviews: ids, to, dueHours: b.dueHours }, ip });
    return send.sendId;
  });
  const recipients = await recipientsOf(deps.sql, [sendId]);
  return { sendId, cc: (recipients.get(sendId) ?? []).filter((r) => r.role === 'cc') };
}

// ───────────────────────── 写：部门回复 ─────────────────────────

const ReplyInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  note: z.string('请填写整改措施').trim().min(1, '请填写整改措施').max(CS_MAX_NOTE, `整改措施最多 ${CS_MAX_NOTE} 个字`),
  planDate: dateSchema('预计完成日期').nullable().default(null),
});

/** 部门负责人回复整改（KF5）：只有这个部门现在的负责人；回复记进流水并告诉登记的人 */
export async function replyReview(deps: Deps, actor: Actor, id: number, raw: unknown, ip?: string): Promise<CsReviewDetail> {
  assertEmployee(actor);
  const b = parse(ReplyInput, raw);
  await deps.sql.begin(async (tx) => {
    await lockOpKey(tx, `cs_review:${b.clientKey}`);
    const [seen] = await tx<{ reviewId: number; kind: string; note: string; planDate: string | null }[]>`
      SELECT review_id, kind, note, plan_date::text AS plan_date FROM cs_review_events WHERE client_key = ${b.clientKey}`;
    if (seen) {
      if (seen.kind !== 'reply' || Number(seen.reviewId) !== id || seen.note !== b.note || seen.planDate !== b.planDate) throw IDEMPOTENCY_CONFLICT();
      return;
    }
    const [r] = await tx<{ status: CsStatus; deptKey: string; deptName: string; createdBy: number }[]>`
      SELECT status, dept_key, dept_name, created_by FROM cs_reviews WHERE id = ${id} AND store_id = ${currentStoreId()} FOR SHARE`;
    if (!r) throw notFound('这条差评不存在');
    if (r.status === 'closed') throw unprocessable('REVIEW_CLOSED', '这条差评已经闭环，不用再回复');
    const [dept] = await csDepartments(tx, [r.deptKey]);
    if (dept?.head?.id !== actor.id) throw forbidden(`只有${r.deptName}的负责人能回复整改`);
    await tx`INSERT INTO cs_review_events (review_id, client_key, kind, note, plan_date, staff_id)
      VALUES (${id}, ${b.clientKey}, 'reply', ${b.note}, ${b.planDate}, ${actor.id})`;
    // 回复了就算看过
    await markSeen(tx, actor, id);
    const notifyIds = [Number(r.createdBy)].filter((x) => x !== actor.id);
    await notify(tx, notifyIds, {
      kind: 'cs_review',
      title: `${r.deptName}回复了整改`,
      body: clip(b.note, 80),
      link: `/crm/cs-reviews/review?review=${id}`,
      ref: { type: 'cs_review_reply', id },
    });
    await writeAudit(tx, { staffId: actor.id, action: 'cs_review_reply', targetType: 'cs_review', targetId: id, detail: { planDate: b.planDate }, ip });
  });
  return reviewDetail(deps.sql, actor, id);
}

/** 打开这条差评就算看过（KF10）：这条差评涉及的发送里，发给我的、还没看过的 */
async function markSeen(db: Db, actor: Actor, id: number): Promise<number> {
  const rows = await db`
    UPDATE cs_review_recipients SET read_at = now()
    WHERE staff_id = ${actor.id} AND read_at IS NULL
      AND send_id IN (SELECT i.send_id FROM cs_review_send_items i JOIN cs_reviews r ON r.id = i.review_id WHERE i.review_id = ${id} AND r.store_id = ${currentStoreId()})
    RETURNING id`;
  return rows.length;
}

// ───────────────────────── 导出 ─────────────────────────

async function exportCsv(db: Db, f: ListFilter): Promise<string> {
  const rows = await db<RowDb[]>`${rowSelect(db)} WHERE ${filterSql(db, f)} ORDER BY r.occurred_on DESC, r.id DESC LIMIT ${EXPORT_MAX}`;
  const lines: (string | number)[][] = [['编号', '日期', '部门', '差评内容', '总结', '评查状态', '评查结论', '责任人', '登记人', '登记时间', '负责人抄送', '负责人看过']];
  for (const r of rows) {
    const row = toRow(r, []);
    lines.push([
      row.id,
      row.occurredOn,
      row.deptName,
      row.content,
      row.summary,
      CS_STATUS_LABELS[row.status],
      row.note,
      row.ownerName,
      row.createdByName,
      row.createdAt,
      row.headCc?.name ?? '',
      row.headCc ? (row.headCc.readAt ? '已读' : row.headCc.hasHead ? '未读' : '没有负责人') : '',
    ]);
  }
  return toCsv(lines);
}

// ───────────────────────── 路由 ─────────────────────────

export function registerCsReviewRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const viewer = guard();

  // 看（登录的员工都能看，KF3）
  app.get('/api/cs-reviews/me', { preHandler: viewer }, async (req): Promise<CsMe> => {
    assertEmployee(req.actor);
    return csMe(sql, req.actor);
  });
  app.get('/api/cs-reviews/departments', { preHandler: viewer }, async (req): Promise<CsDepartment[]> => {
    assertEmployee(req.actor);
    return csDepartments(sql);
  });
  app.get('/api/cs-reviews', { preHandler: viewer }, async (req): Promise<CsReviewPage> => {
    assertEmployee(req.actor);
    return listReviews(sql, parse(ListQuery, req.query ?? {}));
  });
  app.get('/api/cs-reviews/stats', { preHandler: viewer }, async (req): Promise<CsStats> => {
    assertEmployee(req.actor);
    return stats(sql, deps.config.timezone);
  });
  app.get('/api/cs-reviews/:id', { preHandler: viewer }, async (req): Promise<CsReviewDetail> => {
    assertEmployee(req.actor);
    return reviewDetail(sql, req.actor, parse(idParam, req.params).id);
  });
  // 看过（KF10）：只改自己那几行收件人；重复点不报错
  app.post('/api/cs-reviews/:id/seen', { preHandler: viewer }, async (req): Promise<{ marked: number }> => {
    assertEmployee(req.actor);
    return { marked: await markSeen(sql, req.actor, parse(idParam, req.params).id) };
  });
  // 部门负责人回复整改（KF5）
  app.post('/api/cs-reviews/:id/reply', { preHandler: viewer }, async (req) => replyReview(deps, req.actor, parse(idParam, req.params).id, req.body, req.ip));

  // 管（客服部，KF7）
  app.get('/api/cs-reviews/sends', { preHandler: guard(MANAGE) }, async (req): Promise<CsSendPage> => listSends(sql, parse(SendQuery, req.query ?? {})));
  app.get('/api/cs-reviews/staff', { preHandler: guard(MANAGE) }, async (): Promise<CsStaffOption[]> => staffOptions(sql));
  app.get('/api/cs-reviews/export.csv', { preHandler: guard(MANAGE) }, async (req, reply) => {
    const f = parse(ListQuery, req.query ?? {});
    return csvReply(reply, `差评公示-${f.from ?? '全部'}-${f.to ?? todayIn(deps.config.timezone)}.csv`, await exportCsv(sql, f));
  });
  app.post('/api/cs-reviews', { preHandler: guard(MANAGE) }, async (req) => submitReview(deps, req.actor, req.body, req.ip));
  app.post('/api/cs-reviews/:id/review', { preHandler: guard(MANAGE) }, async (req) => updateReview(deps, req.actor, parse(idParam, req.params).id, req.body, req.ip));
  app.post('/api/cs-reviews/batch-close', { preHandler: guard(MANAGE) }, async (req) => batchClose(deps, req.actor, req.body, req.ip));
  app.post('/api/cs-reviews/forward', { preHandler: guard(MANAGE) }, async (req) => forwardReviews(deps, req.actor, req.body, req.ip));
}
