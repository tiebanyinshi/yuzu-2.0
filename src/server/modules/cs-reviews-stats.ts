// 差评公示 · 统计、改进关注榜、发送记录与实时动态查询（从 cs-reviews.ts 按读写职责拆分）

import { z } from 'zod';
import {
  CS_ACTIVITY_LIMIT,
  CS_MONTH_DAYS,
  CS_OVERDUE_HOURS,
  CS_RANK_RANGES,
  csRangeDates,
  rankDepts,
  type CsActivity,
  type CsRankRange,
  type CsRanking,
  type CsRecipient,
  type CsSendKind,
  type CsSendLog,
  type CsSendPage,
  type CsStats,
  type CsStatus,
} from '@shared/cs-reviews';
import { shiftDate } from '@shared/labels';
import type { Db } from '../db';
import { todayIn } from '../lib/dates';
import { currentStoreId } from '../lib/store-context';
import { clip, departmentsOfReviews, iso } from './cs-reviews-track';

const PAGE_DEFAULT = 50;
const PAGE_MAX = 200;

export async function recipientsOf(db: Db, sendIds: readonly number[]): Promise<Map<number, CsRecipient[]>> {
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

/** 本店这段日期里按部门的差评条数（支持多部门关联：一条差评涉及几个部门就分别计入；多的在前，同数按部门名） */
async function deptCounts(db: Db, from: string, to: string): Promise<CsRanking['byDept']> {
  const rows = await db<{ deptKey: string; deptName: string; n: number }[]>`
    SELECT d.dept_key, (array_agg(d.dept_name ORDER BY r.id DESC))[1] AS dept_name, count(*)::int AS n
    FROM cs_review_departments d
    JOIN cs_reviews r ON r.id = d.review_id
    WHERE r.store_id = ${currentStoreId()} AND r.occurred_on BETWEEN ${from} AND ${to}
    GROUP BY d.dept_key`;
  return rankDepts(rows.map((d) => ({ deptKey: d.deptKey, deptName: d.deptName, n: d.n })));
}

export const RankingQuery = z.object({ range: z.enum(CS_RANK_RANGES).default('month') });

/** 改进关注榜（KF13）：全店都能看，按近 7 天 / 近一个月 / 全部排 */
export async function ranking(db: Db, timeZone: string, range: CsRankRange): Promise<CsRanking> {
  const { from, to } = csRangeDates(todayIn(timeZone), range)!;
  const byDept = await deptCounts(db, from, to);
  return { range, from, to, total: byDept.reduce((a, d) => a + d.n, 0), depts: byDept.length, byDept };
}

export async function stats(db: Db, timeZone: string): Promise<CsStats> {
  const monthTo = todayIn(timeZone);
  const monthFrom = shiftDate(monthTo, -CS_MONTH_DAYS);
  const store = currentStoreId();
  const [t] = await db<{ total: number; closed: number; open: number; overdue: number; replied: number; monthTotal: number }[]>`
    SELECT count(*)::int AS total,
           count(*) FILTER (WHERE status = 'closed')::int AS closed,
           count(*) FILTER (WHERE status <> 'closed')::int AS open,
           count(*) FILTER (WHERE status <> 'closed' AND created_at < now() - make_interval(hours => ${CS_OVERDUE_HOURS}))::int AS overdue,
           count(*) FILTER (WHERE EXISTS (SELECT 1 FROM cs_review_events e WHERE e.review_id = r.id AND e.kind = 'reply'))::int AS replied,
           count(*) FILTER (WHERE occurred_on BETWEEN ${monthFrom} AND ${monthTo})::int AS month_total
    FROM cs_reviews r WHERE r.store_id = ${store}`;
  const [toCheck] = await db<{ n: number }[]>`
    SELECT count(*)::int AS n FROM cs_reviews r
    WHERE r.store_id = ${store} AND r.status <> 'closed'
      AND (SELECT max(created_at) FROM cs_review_events e WHERE e.review_id = r.id AND e.kind = 'reply')
        > (SELECT max(created_at) FROM cs_review_events e WHERE e.review_id = r.id AND e.kind IN ('submit', 'review'))`;
  const ranked = await deptCounts(db, monthFrom, monthTo);
  const [s] = await db<{ sends: number; ccRead: number; ccUnread: number; ccNoHead: number }[]>`
    SELECT (SELECT count(*)::int FROM cs_review_sends WHERE store_id = ${store}) AS sends,
           count(*) FILTER (WHERE rc.staff_id IS NOT NULL AND rc.read_at IS NOT NULL)::int AS cc_read,
           count(*) FILTER (WHERE rc.staff_id IS NOT NULL AND rc.read_at IS NULL)::int AS cc_unread,
           count(*) FILTER (WHERE rc.staff_id IS NULL)::int AS cc_no_head
    FROM cs_review_recipients rc JOIN cs_review_sends sd ON sd.id = rc.send_id
    WHERE sd.store_id = ${store} AND rc.role = 'cc'`;
  return {
    monthFrom,
    monthTo,
    monthCount: t!.monthTotal,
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

export const SendQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(PAGE_MAX).default(PAGE_DEFAULT),
});

export async function listSends(db: Db, q: z.infer<typeof SendQuery>): Promise<CsSendPage> {
  const rows = await db<{ id: number; kind: CsSendKind; note: string; dueAt: Date | null; staffName: string; createdAt: Date }[]>`
    SELECT sd.id, sd.kind, sd.note, sd.due_at, s.display_name AS staff_name, sd.created_at
    FROM cs_review_sends sd JOIN staff s ON s.id = sd.staff_id
    WHERE sd.store_id = ${currentStoreId()} ${q.before ? db`AND sd.id < ${q.before}` : db``}
    ORDER BY sd.id DESC LIMIT ${q.limit + 1}`;
  const page = rows.slice(0, q.limit);
  const ids = page.map((r) => Number(r.id));
  const recipients = await recipientsOf(db, ids);
  const items = ids.length
    ? await db<{ sendId: number; id: number; deptKey: string; deptName: string; occurredOn: string }[]>`
        SELECT i.send_id, r.id, r.dept_key, r.dept_name, r.occurred_on::text AS occurred_on
        FROM cs_review_send_items i JOIN cs_reviews r ON r.id = i.review_id WHERE i.send_id IN ${db(ids)} ORDER BY i.send_id, r.id`
    : [];
  const deptsMap = await departmentsOfReviews(db, items);
  const out: CsSendLog[] = page.map((r) => ({
    id: Number(r.id),
    kind: r.kind,
    note: r.note,
    dueAt: iso(r.dueAt),
    staffName: r.staffName,
    createdAt: iso(r.createdAt)!,
    reviews: items
      .filter((i) => Number(i.sendId) === Number(r.id))
      .map((i) => ({
        id: Number(i.id),
        deptName: (deptsMap.get(Number(i.id)) ?? []).map((d) => d.name).join('、') || i.deptName,
        occurredOn: i.occurredOn,
      })),
    recipients: recipients.get(Number(r.id)) ?? [],
  }));
  return { items: out, nextCursor: rows.length > q.limit && out.length ? String(out[out.length - 1]!.id) : null };
}

export const ActivityQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(CS_ACTIVITY_LIMIT) });

/** 实时动态：本店差评的登记、对客回复、转发、部门回复、修改差评，新的在前 */
export async function activity(db: Db, q: z.infer<typeof ActivityQuery>): Promise<CsActivity[]> {
  const events = await db<
    {
      id: number;
      kind: CsActivity['kind'];
      status: CsStatus | null;
      note: string;
      staffName: string;
      createdAt: Date;
      sendId: number | null;
      reviewId: number;
      deptKey: string;
      deptName: string;
      content: string;
    }[]
  >`
    SELECT e.id, e.kind, e.status, e.note, s.display_name AS staff_name, e.created_at, e.send_id,
           r.id AS review_id, r.dept_key, r.dept_name, left(r.content, 60) AS content
    FROM cs_review_events e JOIN cs_reviews r ON r.id = e.review_id JOIN staff s ON s.id = e.staff_id
    WHERE r.store_id = ${currentStoreId()}
    ORDER BY e.id DESC LIMIT ${q.limit * 5}`;
  const deptsMap = await departmentsOfReviews(
    db,
    events.map((e) => ({ id: Number(e.reviewId), deptKey: e.deptKey, deptName: e.deptName })),
  );
  const out: (CsActivity & { sendId: number | null })[] = [];
  const bySend = new Map<string, CsActivity>();
  for (const e of events) {
    const rid = Number(e.reviewId);
    const fullDeptName = (deptsMap.get(rid) ?? []).map((d) => d.name).join('、') || e.deptName;
    const review = { id: rid, deptName: fullDeptName, content: clip(e.content, 40) };
    const group = e.sendId === null ? null : `${e.kind}:${e.sendId}`;
    const seen = group ? bySend.get(group) : undefined;
    if (seen) {
      seen.reviews.push(review);
      continue;
    }
    if (out.length >= q.limit) continue;
    const item = {
      id: Number(e.id),
      kind: e.kind,
      status: e.status,
      note: e.note,
      staffName: e.staffName,
      createdAt: iso(e.createdAt)!,
      reviews: [review],
      recipients: [],
      sendId: e.sendId === null ? null : Number(e.sendId),
    };
    out.push(item);
    if (group) bySend.set(group, item);
  }
  const recipients = await recipientsOf(
    db,
    out.flatMap((a) => (a.sendId === null ? [] : [a.sendId])),
  );
  return out.map(({ sendId, ...a }) => ({ ...a, reviews: a.reviews.sort((x, y) => x.id - y.id), recipients: sendId === null ? [] : (recipients.get(sendId) ?? []) }));
}
