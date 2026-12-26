// 差评公示 · 多部门独立查看留痕、展开勾选员工回复追踪与第 1 步全屏强制提醒队列（迁移 1157）：
//   · 批量转发（单次 cs_review_sends 挂多条差评）通过 audit_logs.cs_review_seen 做逐条隔离留痕，
//     打开 1 条绝不连带误标同批次其他差评为已读；全部涉及差评逐条留痕后才收口整批抄送与通知；
//   · 多部门联动差评按部门维度分别追踪查看（readAt）与部门回复（repliedAt）：
//     同部门内任意 1 位有权限人（负责人或 cs_review_cc_staff 展开勾选员工）提交部门回复，该部门即标为已回复（拍板 1A）；
//     多部门时仍要求各涉及部门各自独立完成回复，一方回复绝不抵消其他涉及部门待办；
//   · pendingAlertsOf 仅为第 1 步抄送（kind IN submit/forward/edit）的涉及部门负责人（cc）与展开勾选/转发收件员工（to）
//     提供未确认强弹窗队列；第 2 步部门回复与第 3 步闭环回执（review）均仅走站内消息提示，不进强制弹窗队列（拍板 5A）。

import type { CsCcStaff, CsDepartment, CsDeptTrack, CsHeadCc, CsPendingAlert, CsReviewDept, CsSeenAction, CsSendKind } from '@shared/cs-reviews';
import type { Db } from '../db';
import { writeAudit } from '../lib/audit';
import type { Actor } from '../lib/context';
import { currentStoreId } from '../lib/store-context';

export interface CsTrackRowBase {
  id: number;
  deptKey: string;
  deptName: string;
}

export const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());
export const clip = (text: string, n: number) => ([...text].length > n ? `${[...text].slice(0, n).join('')}…` : text);

/** 批量查差评涉及的全部部门（主部门排第一，其余按 dept_key 排）；问到的每条都有，没有关联行的就是主部门一个 */
export async function departmentsOfReviews(db: Db, reviews: readonly { id: number; deptKey: string; deptName: string }[]): Promise<Map<number, CsReviewDept[]>> {
  const out = new Map<number, CsReviewDept[]>();
  if (!reviews.length) return out;
  const ids = [...new Set(reviews.map((r) => Number(r.id)))];
  const rows = await db<{ reviewId: number; deptKey: string; deptName: string }[]>`
    SELECT review_id, dept_key, dept_name FROM cs_review_departments WHERE review_id IN ${db(ids)} ORDER BY review_id, dept_key`;
  const primary = new Map(reviews.map((r) => [Number(r.id), { key: r.deptKey, name: r.deptName }]));
  for (const r of rows) {
    const rid = Number(r.reviewId);
    const list = out.get(rid) ?? [];
    list.push({ key: r.deptKey, name: r.deptName });
    out.set(rid, list);
  }
  for (const [rid, p] of primary) {
    const list = out.get(rid);
    if (!list?.length) {
      out.set(rid, [p]);
    } else {
      list.sort((a, b) => (a.key === p.key ? -1 : b.key === p.key ? 1 : a.key.localeCompare(b.key)));
    }
  }
  return out;
}

interface SeenAuditEntry {
  latestAt: Date;
  sendIds: Map<number, Date>;
}

/** 批量查各条差评的逐条查看留痕（audit_logs.cs_review_seen，按 sendId 精确对齐 + 严格晚于发送时间兜底，消除同毫秒竞态） */
async function reviewSeenAuditMap(db: Db, ids: readonly number[], staffIds?: readonly number[]): Promise<Map<string, SeenAuditEntry>> {
  const out = new Map<string, SeenAuditEntry>();
  if (!ids.length) return out;
  const targetIds = [...new Set(ids)].map(String);
  const rows = await db<{ targetId: string; staffId: number; createdAt: Date; detail: { sendIds?: number[]; sendId?: number | null } | null }[]>`
    SELECT target_id, staff_id, created_at, detail
    FROM audit_logs
    WHERE store_id = ${currentStoreId()} AND action = 'cs_review_seen' AND target_type = 'cs_review'
      AND target_id = ANY(${targetIds}::text[])
      ${staffIds?.length ? db`AND staff_id IN ${db([...new Set(staffIds)])}` : db``}
    ORDER BY created_at ASC, id ASC`;
  for (const r of rows) {
    const key = `${Number(r.targetId)}:${Number(r.staffId)}`;
    const at = new Date(r.createdAt);
    let entry = out.get(key);
    if (!entry) {
      entry = { latestAt: at, sendIds: new Map() };
      out.set(key, entry);
    } else if (at.getTime() > entry.latestAt.getTime()) {
      entry.latestAt = at;
    }
    const list = Array.isArray(r.detail?.sendIds) ? r.detail.sendIds : [];
    for (const sid of list) {
      const n = Number(sid);
      if (Number.isInteger(n) && n > 0) entry.sendIds.set(n, at);
    }
    if (r.detail?.sendId) {
      const n = Number(r.detail.sendId);
      if (Number.isInteger(n) && n > 0 && !entry.sendIds.has(n)) entry.sendIds.set(n, at);
    }
  }
  return out;
}

function seenAtForSend(audited: Map<string, SeenAuditEntry>, reviewId: number, staffId: number, sendId: number, sendCreatedAt: Date): Date | null {
  const entry = audited.get(`${reviewId}:${staffId}`);
  if (!entry) return null;
  const exact = entry.sendIds.get(sendId);
  if (exact) return exact;
  return entry.latestAt.getTime() > new Date(sendCreatedAt).getTime() ? entry.latestAt : null;
}

/** 批量查每条差评登记/编辑时按涉及部门展开勾选的抄送员工及已读状态（迁移 1157） */
export async function ccStaffOfReviews(db: Db, ids: readonly number[], deptsMap: Map<number, CsReviewDept[]>): Promise<Map<number, CsCcStaff[]>> {
  const out = new Map<number, CsCcStaff[]>();
  if (!ids.length) return out;
  for (const rid of ids) out.set(rid, []);
  const rows = await db<{ reviewId: number; deptKey: string; staffId: number; name: string }[]>`
    SELECT c.review_id, c.dept_key, c.staff_id, s.display_name AS name
    FROM cs_review_cc_staff c
    JOIN staff s ON s.id = c.staff_id
    WHERE c.review_id IN ${db([...ids])}
    ORDER BY c.review_id, c.dept_key, c.staff_id`;
  if (!rows.length) return out;
  const staffIds = [...new Set(rows.map((r) => Number(r.staffId)))];
  const recRows = await db<{ reviewId: number; sendId: number; staffId: number; readAt: Date | null; sendCreatedAt: Date; itemCount: number }[]>`
    SELECT DISTINCT ON (i.review_id, rc.staff_id)
           i.review_id, i.send_id, rc.staff_id, rc.read_at, sd.created_at AS send_created_at,
           (SELECT count(*)::int FROM cs_review_send_items x WHERE x.send_id = i.send_id) AS item_count
    FROM cs_review_send_items i
    JOIN cs_review_sends sd ON sd.id = i.send_id
    JOIN cs_review_recipients rc ON rc.send_id = i.send_id
    WHERE i.review_id IN ${db([...ids])} AND rc.staff_id IN ${db(staffIds)} AND sd.kind IN ('submit', 'edit', 'forward')
    ORDER BY i.review_id, rc.staff_id, i.send_id DESC`;
  const batchIds = [...new Set(recRows.filter((r) => r.itemCount > 1 && r.readAt === null).map((r) => Number(r.reviewId)))];
  const seenAudit = await reviewSeenAuditMap(db, batchIds, staffIds);
  const readByReviewStaff = new Map<string, string | null>();
  for (const r of recRows) {
    const rid = Number(r.reviewId);
    const sid = Number(r.staffId);
    let effectiveRead: Date | null = r.readAt;
    if (!effectiveRead && r.itemCount > 1) {
      effectiveRead = seenAtForSend(seenAudit, rid, sid, Number(r.sendId), r.sendCreatedAt);
    }
    readByReviewStaff.set(`${rid}:${sid}`, iso(effectiveRead));
  }
  for (const r of rows) {
    const rid = Number(r.reviewId);
    const sid = Number(r.staffId);
    const deptName = deptsMap.get(rid)?.find((d) => d.key === r.deptKey)?.name ?? r.deptKey;
    out.get(rid)!.push({
      deptKey: r.deptKey,
      deptName,
      staffId: sid,
      name: r.name,
      readAt: readByReviewStaff.get(`${rid}:${sid}`) ?? null,
    });
  }
  return out;
}

/** 批量查每条差评涉及的各部门最近一次抄送状态（批量转发多条差评时按逐条留痕隔离，避免看一条误标全批已读） */
export async function headCcsOfReviews(db: Db, ids: readonly number[], deptsMap: Map<number, CsReviewDept[]>): Promise<Map<number, CsHeadCc[]>> {
  const out = new Map<number, CsHeadCc[]>();
  if (!ids.length) return out;
  const rows = await db<{ reviewId: number; sendId: number; deptKey: string; name: string; staffId: number | null; readAt: Date | null; sendCreatedAt: Date; itemCount: number }[]>`
    SELECT DISTINCT ON (i.review_id, rc.dept_key)
           i.review_id, i.send_id, rc.dept_key, rc.name, rc.staff_id, rc.read_at, sd.created_at AS send_created_at,
           (SELECT count(*)::int FROM cs_review_send_items x WHERE x.send_id = i.send_id) AS item_count
    FROM cs_review_send_items i
    JOIN cs_review_sends sd ON sd.id = i.send_id
    JOIN cs_review_recipients rc ON rc.send_id = i.send_id
    WHERE i.review_id IN ${db([...ids])} AND rc.role = 'cc' AND rc.dept_key IS NOT NULL
    ORDER BY i.review_id, rc.dept_key, i.send_id DESC`;
  const batchIds = [...new Set(rows.filter((r) => r.itemCount > 1 && r.readAt === null && r.staffId !== null).map((r) => Number(r.reviewId)))];
  const seenAudit = await reviewSeenAuditMap(db, batchIds);
  const byReview = new Map<number, Map<string, { name: string; hasHead: boolean; readAt: string | null }>>();
  for (const r of rows) {
    const rid = Number(r.reviewId);
    const map = byReview.get(rid) ?? new Map();
    let effectiveRead: Date | null = r.readAt;
    if (!effectiveRead && r.itemCount > 1 && r.staffId !== null) {
      effectiveRead = seenAtForSend(seenAudit, rid, Number(r.staffId), Number(r.sendId), r.sendCreatedAt);
    }
    map.set(r.deptKey, { name: r.name, hasHead: r.staffId !== null, readAt: iso(effectiveRead) });
    byReview.set(rid, map);
  }
  for (const rid of ids) {
    const ccMap = byReview.get(rid);
    if (!ccMap?.size) {
      out.set(rid, []);
      continue;
    }
    const depts = deptsMap.get(rid) ?? [];
    const list: CsHeadCc[] = [];
    for (const d of depts) {
      const cc = ccMap.get(d.key);
      if (cc) list.push({ deptKey: d.key, deptName: d.name, ...cc });
    }
    for (const [k, cc] of ccMap) {
      if (!list.some((x) => x.deptKey === k)) list.push({ deptKey: k, deptName: k, ...cc });
    }
    out.set(rid, list);
  }
  return out;
}

/** 批量查每条差评涉及的各部门独立查看与部门回复留痕（同部门任一有权限人回复即算该部门已回复，多部门互不抵消） */
export async function deptTracksOfReviews(
  db: Db,
  rows: readonly CsTrackRowBase[],
  deptsMap: Map<number, CsReviewDept[]>,
  headCcsMap: Map<number, CsHeadCc[]>,
  orgDepts: readonly CsDepartment[],
  ccStaffMap?: Map<number, CsCcStaff[]>,
): Promise<Map<number, CsDeptTrack[]>> {
  const out = new Map<number, CsDeptTrack[]>();
  if (!rows.length) return out;
  const ids = rows.map((r) => Number(r.id));
  const [replyRows, fwRows, histCcRows] = await Promise.all([
    db<{ id: number; reviewId: number; staffId: number; staffName: string; createdAt: Date }[]>`
      SELECT e.id, e.review_id, e.staff_id, s.display_name AS staff_name, e.created_at
      FROM cs_review_events e JOIN staff s ON s.id = e.staff_id
      WHERE e.review_id IN ${db(ids)} AND e.kind = 'reply'
      ORDER BY e.id DESC`,
    db<{ reviewId: number; lastFwId: number }[]>`
      SELECT review_id, max(id) AS last_fw_id
      FROM cs_review_events
      WHERE review_id IN ${db(ids)} AND kind = 'forward'
      GROUP BY review_id`,
    db<{ reviewId: number; deptKey: string; staffId: number }[]>`
      SELECT DISTINCT i.review_id, rc.dept_key, rc.staff_id
      FROM cs_review_send_items i
      JOIN cs_review_recipients rc ON rc.send_id = i.send_id
      WHERE i.review_id IN ${db(ids)} AND rc.role = 'cc' AND rc.dept_key IS NOT NULL AND rc.staff_id IS NOT NULL`,
  ]);
  const orgByKey = new Map(orgDepts.map((d) => [d.key, d]));
  const lastFwByReview = new Map<number, number>(fwRows.map((x) => [Number(x.reviewId), Number(x.lastFwId)]));
  const repliesByReview = new Map<number, { id: number; staffId: number; staffName: string; iso: string }[]>();
  for (const ev of replyRows) {
    const rid = Number(ev.reviewId);
    const list = repliesByReview.get(rid) ?? [];
    list.push({ id: Number(ev.id), staffId: Number(ev.staffId), staffName: ev.staffName, iso: iso(ev.createdAt)! });
    repliesByReview.set(rid, list);
  }
  const histByReviewDept = new Map<string, Set<number>>();
  for (const hc of histCcRows) {
    const k = `${Number(hc.reviewId)}:${hc.deptKey}`;
    const set = histByReviewDept.get(k) ?? new Set<number>();
    set.add(Number(hc.staffId));
    histByReviewDept.set(k, set);
  }
  for (const r of rows) {
    const rid = Number(r.id);
    const depts = deptsMap.get(rid)!;
    const ccs = headCcsMap.get(rid) ?? [];
    const ccStaffList = ccStaffMap?.get(rid) ?? [];
    const replies = repliesByReview.get(rid) ?? [];
    const lastFwId = lastFwByReview.get(rid) ?? null;
    const tracks: CsDeptTrack[] = depts.map((d) => {
      const head = orgByKey.get(d.key)?.head ?? null;
      const cc = ccs.find((c) => c.deptKey === d.key);
      const deptCcStaff = ccStaffList.filter((c) => c.deptKey === d.key);
      const hasHead = !!(head || cc?.hasHead);
      const hasResponder = hasHead || deptCcStaff.length > 0;
      const staffSet = new Set<number>(histByReviewDept.get(`${rid}:${d.key}`) ?? []);
      if (head) staffSet.add(head.id);
      for (const s of deptCcStaff) staffSet.add(s.staffId);
      const matchedReply = replies.find((ev) => (lastFwId === null || ev.id > lastFwId) && (staffSet.has(ev.staffId) || (depts.length === 1 && staffSet.size === 0)));
      return {
        deptKey: d.key,
        deptName: d.name,
        headId: head?.id ?? null,
        headName: head ? head.name : cc?.hasHead ? cc.name : '没有负责人',
        hasHead,
        hasResponder,
        ccStaffCount: deptCcStaff.length,
        readAt: cc?.readAt ?? null,
        repliedAt: matchedReply?.iso ?? null,
        repliedByName: matchedReply?.staffName ?? null,
      };
    });
    out.set(rid, tracks);
  }
  return out;
}

/** 批量查当前员工在哪些差评上仍有未查看确认留痕的抄送/收件记录 */
export async function myUnreadReviewIds(db: Db, actorId: number, ids: readonly number[]): Promise<Set<number>> {
  const out = new Set<number>();
  if (!ids.length) return out;
  const rows = await db<{ reviewId: number; sendId: number; sendCreatedAt: Date; itemCount: number }[]>`
    SELECT i.review_id, i.send_id, sd.created_at AS send_created_at,
           (SELECT count(*)::int FROM cs_review_send_items x WHERE x.send_id = i.send_id) AS item_count
    FROM cs_review_send_items i
    JOIN cs_review_sends sd ON sd.id = i.send_id
    JOIN cs_review_recipients rc ON rc.send_id = i.send_id
    WHERE i.review_id IN ${db([...ids])} AND rc.staff_id = ${actorId} AND rc.read_at IS NULL`;
  if (!rows.length) return out;
  const batchIds = [...new Set(rows.filter((r) => r.itemCount > 1).map((r) => Number(r.reviewId)))];
  const audited = await reviewSeenAuditMap(db, batchIds, [actorId]);
  for (const r of rows) {
    const rid = Number(r.reviewId);
    if (r.itemCount === 1) {
      out.add(rid);
    } else if (!seenAtForSend(audited, rid, actorId, Number(r.sendId), r.sendCreatedAt)) {
      out.add(rid);
    }
  }
  return out;
}

/**
 * 第 1 步（登记 / 转发 / 修改补送）尚未查看确认留痕的未闭环差评提醒队列（拍板 5A）：
 *   · 同时覆盖涉及部门负责人（role = 'cc'）与展开勾选抄送/转发收件员工（role = 'to'）；
 *   · 严格限定 sd.kind IN ('submit', 'forward', 'edit')：第 2 步部门回复与第 3 步对客回复闭环均仅走站内消息，绝不弹占屏弹窗。
 */
export async function pendingAlertsOf(db: Db, staffId: number): Promise<CsPendingAlert[]> {
  const storeId = currentStoreId();
  const rows = await db<
    {
      reviewId: number;
      sendId: number;
      deptKey: string;
      deptName: string;
      role: 'cc' | 'to';
      ccDeptKey: string | null;
      content: string;
      occurredOn: string;
      sendKind: CsSendKind;
      sendCreatedAt: Date;
      itemCount: number;
    }[]
  >`
    SELECT r.id AS review_id, sd.id AS send_id, r.dept_key, r.dept_name, rc.role, rc.dept_key AS cc_dept_key,
           r.content, r.occurred_on::text AS occurred_on, sd.kind AS send_kind, sd.created_at AS send_created_at,
           (SELECT count(*)::int FROM cs_review_send_items x WHERE x.send_id = sd.id) AS item_count
    FROM cs_review_recipients rc
    JOIN cs_review_sends sd ON sd.id = rc.send_id
    JOIN cs_review_send_items i ON i.send_id = sd.id
    JOIN cs_reviews r ON r.id = i.review_id
    WHERE r.store_id = ${storeId} AND r.status <> 'closed'
      AND sd.kind IN ('submit', 'forward', 'edit')
      AND rc.staff_id = ${staffId} AND rc.read_at IS NULL
      AND (
        (rc.role = 'cc' AND rc.dept_key IS NOT NULL AND EXISTS (SELECT 1 FROM cs_review_departments rd WHERE rd.review_id = r.id AND rd.dept_key = rc.dept_key))
        OR rc.role = 'to'
      )
      AND NOT (
        (SELECT count(*)::int FROM cs_review_send_items x WHERE x.send_id = sd.id) > 1
        AND EXISTS (
          SELECT 1 FROM audit_logs al
          WHERE al.store_id = ${storeId}
            AND al.action = 'cs_review_seen'
            AND al.target_type = 'cs_review'
            AND al.target_id = r.id::text
            AND al.staff_id = ${staffId}
            AND (
              (jsonb_typeof(al.detail->'sendIds') = 'array' AND (al.detail->'sendIds') @> jsonb_build_array(sd.id))
              OR (al.detail->>'sendId') = sd.id::text
              OR al.created_at > sd.created_at
            )
        )
      )
    ORDER BY sd.id DESC, r.id DESC
    LIMIT 120`;
  if (!rows.length) return [];
  const batchIds = [...new Set(rows.filter((r) => r.itemCount > 1).map((r) => Number(r.reviewId)))];
  const audited = await reviewSeenAuditMap(db, batchIds, [staffId]);
  const live = rows.filter((r) => r.itemCount === 1 || !seenAtForSend(audited, Number(r.reviewId), staffId, Number(r.sendId), r.sendCreatedAt));
  if (!live.length) return [];
  const uniqueReviews = new Map<number, { id: number; deptKey: string; deptName: string }>();
  for (const r of live) {
    const rid = Number(r.reviewId);
    if (!uniqueReviews.has(rid)) uniqueReviews.set(rid, { id: rid, deptKey: r.deptKey, deptName: r.deptName });
  }
  const uniqueIds = [...uniqueReviews.keys()];
  const [deptsMap, myCcRows] = await Promise.all([
    departmentsOfReviews(db, [...uniqueReviews.values()]),
    db<{ reviewId: number; deptKey: string }[]>`
      SELECT review_id, dept_key FROM cs_review_cc_staff WHERE review_id IN ${db(uniqueIds)} AND staff_id = ${staffId}`,
  ]);
  const myCcDeptByReview = new Map<number, string[]>();
  for (const c of myCcRows) {
    const rid = Number(c.reviewId);
    const list = myCcDeptByReview.get(rid) ?? [];
    if (!list.includes(c.deptKey)) list.push(c.deptKey);
    myCcDeptByReview.set(rid, list);
  }
  const byReview = new Map<number, { row: (typeof live)[number]; myKeys: string[] }>();
  for (const r of live) {
    const rid = Number(r.reviewId);
    const keysToAdd = r.role === 'cc' && r.ccDeptKey ? [r.ccDeptKey] : (myCcDeptByReview.get(rid) ?? []);
    const cur = byReview.get(rid);
    if (!cur) {
      byReview.set(rid, { row: r, myKeys: [...keysToAdd] });
    } else if (Number(r.sendId) === Number(cur.row.sendId)) {
      for (const k of keysToAdd) if (!cur.myKeys.includes(k)) cur.myKeys.push(k);
    }
  }
  const alerts: CsPendingAlert[] = [];
  for (const [rid, { row, myKeys }] of byReview) {
    const depts = deptsMap.get(rid) ?? [{ key: row.deptKey, name: row.deptName }];
    const allDeptNames = depts.map((d) => d.name).join('、') || row.deptName;
    const myNames = depts.filter((d) => myKeys.includes(d.key)).map((d) => d.name);
    const compact = row.content.replace(/\s+/g, ' ').trim();
    alerts.push({
      reviewId: rid,
      sendId: Number(row.sendId),
      deptNames: allDeptNames,
      myDeptNames: myNames.length ? myNames.join('、') : allDeptNames,
      excerpt: clip(compact, 80),
      occurredOn: row.occurredOn,
      createdAt: iso(row.sendCreatedAt)!,
      kind: row.sendKind,
    });
    if (alerts.length >= 60) break;
  }
  return alerts;
}

/** 打开这条差评、强制弹窗确认（「我已知晓」/「立即回复」）或部门回复均独立留痕（KF10）：只标本人、多条批量转发逐条隔离 */
export async function markReviewSeen(db: Db, actor: Actor, id: number, opts: { sendId?: number; action?: CsSeenAction; ip?: string } = {}): Promise<number> {
  const storeId = currentStoreId();
  const [exists] = await db<{ id: number }[]>`SELECT id FROM cs_reviews WHERE id = ${id} AND store_id = ${storeId}`;
  if (!exists) return 0;

  const pending = await db<{ id: number; sendId: number; role: 'to' | 'cc'; deptKey: string | null; sendCreatedAt: Date; itemCount: number }[]>`
    SELECT rc.id, rc.send_id, rc.role, rc.dept_key, sd.created_at AS send_created_at,
           (SELECT count(*)::int FROM cs_review_send_items x WHERE x.send_id = rc.send_id) AS item_count
    FROM cs_review_recipients rc
    JOIN cs_review_sends sd ON sd.id = rc.send_id
    JOIN cs_review_send_items i ON i.send_id = rc.send_id
    WHERE i.review_id = ${id} AND sd.store_id = ${storeId} AND rc.staff_id = ${actor.id} AND rc.read_at IS NULL`;

  const singleIds = pending.filter((p) => p.itemCount === 1).map((p) => Number(p.id));
  const batchRows = pending.filter((p) => p.itemCount > 1);
  let singleMarked = 0;
  if (singleIds.length) {
    const updated = await db`UPDATE cs_review_recipients SET read_at = now() WHERE id IN ${db(singleIds)} AND read_at IS NULL RETURNING id`;
    singleMarked = updated.length;
  }

  let batchMarked = 0;
  if (batchRows.length) {
    const auditedBefore = await reviewSeenAuditMap(db, [id], [actor.id]);
    batchMarked = batchRows.filter((b) => !seenAtForSend(auditedBefore, id, actor.id, Number(b.sendId), b.sendCreatedAt)).length;
  }

  const marked = singleMarked + batchMarked;
  const action = opts.action ?? 'view';
  const touchedSendIds = [...new Set([...pending.map((p) => Number(p.sendId)), ...(opts.sendId ? [opts.sendId] : [])])];
  if (marked > 0 || action === 'ack' || action === 'rectify') {
    await writeAudit(db, {
      staffId: actor.id,
      action: 'cs_review_seen',
      targetType: 'cs_review',
      targetId: id,
      detail: {
        action,
        sendId: opts.sendId ?? null,
        sendIds: touchedSendIds,
        marked,
        depts: [...new Set(pending.map((p) => p.deptKey).filter(Boolean))],
      },
      ip: opts.ip,
    });
  }

  // 批量转发：仅当该批次中涉及本人的所有差评均已逐条留痕后，才将整批抄送与通知标为已读
  const completedBatchSendIds: number[] = [];
  for (const b of batchRows) {
    const relatedReviews =
      b.role === 'cc' && b.deptKey
        ? await db<{ reviewId: number }[]>`
            SELECT i.review_id FROM cs_review_send_items i
            JOIN cs_review_departments d ON d.review_id = i.review_id AND d.dept_key = ${b.deptKey}
            WHERE i.send_id = ${b.sendId}`
        : await db<{ reviewId: number }[]>`SELECT review_id FROM cs_review_send_items WHERE send_id = ${b.sendId}`;
    const relIds = relatedReviews.map((x) => Number(x.reviewId));
    const seenAfter = await reviewSeenAuditMap(db, relIds, [actor.id]);
    if (relIds.length > 0 && relIds.every((rid) => !!seenAtForSend(seenAfter, rid, actor.id, Number(b.sendId), b.sendCreatedAt))) {
      await db`UPDATE cs_review_recipients SET read_at = now() WHERE id = ${b.id} AND read_at IS NULL`;
      completedBatchSendIds.push(Number(b.sendId));
    }
  }

  await db`
    UPDATE oa_notifications SET read_at = now()
    WHERE staff_id = ${actor.id} AND kind = 'cs_review' AND read_at IS NULL
      AND (
        (ref_type = 'cs_review_send' AND ref_id IN (
          SELECT i.send_id FROM cs_review_send_items i
          JOIN cs_reviews r ON r.id = i.review_id
          WHERE i.review_id = ${id} AND r.store_id = ${storeId}
            AND (SELECT count(*) FROM cs_review_send_items x WHERE x.send_id = i.send_id) = 1
        ))
        ${completedBatchSendIds.length ? db`OR (ref_type = 'cs_review_send' AND ref_id IN ${db(completedBatchSendIds)})` : db``}
        OR (ref_type = 'cs_review_reply' AND ref_id = ${id})
        OR (ref_type IN ('cs_review_reply_event', 'cs_review_reply_mention') AND ref_id IN (
          SELECT e.id FROM cs_review_events e WHERE e.review_id = ${id} AND e.kind = 'reply'
        ))
      )`;
  return marked;
}
