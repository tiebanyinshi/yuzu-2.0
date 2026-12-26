// WCP 应用工作台 · 差评公示与多部门联动（docs/CS_REVIEWS.md；迁移 912、968）：
//
// 谁能做什么：
//   · 看：登录的员工都能看全部门的差评公示（KF3，专用账号不算）；应用开关（settings.cs_reviews_settings.enabled）关闭时，
//     普通员工与员工小程序接口返回 503 CS_REVIEWS_CLOSED，有管理权限的管理员仍可进 WCP 应用工作台重新开启；
//   · 管理（登记、评查、转发、批量闭环、导出、看抄送记录、应用开关设置）：「差评公示 · 管理」csReview.manage
//     （默认收敛为店主、店总、总经办、大客户部负责人与员工；超级管理员固定全权限）；
//   · 回复整改：差评涉及的任一部门现在的 WCP 负责人（KF5，与 oa/org.ts 的 effectiveHead 同一个口径）。
// 抄送与通知（KF2、KF8）：
//   · 登记支持多选部门，登记、转发、评查更新、批量闭环在同一事务里记一次发送（cs_review_sends），强制抄送全部涉及部门的 WCP 负责人；
//   · 实时评查支持多选责任人并导入图片（挂在 cs_review_event 上），保存时将责任人选择同步抄送给全部涉及部门负责人并通知所选责任人；
//   · 负责人在网页或员工小程序里打开差评或回复整改，自动标记 cs_review_recipients 与关联的 oa_notifications 已读，并改变待回复/待复核状态。
// 操作编号：每个写操作带 clientKey，新表自带唯一；同编号原样重提返回原来的结果，内容不同拒绝（IDEMPOTENCY_CONFLICT）。
// 锁（docs/LOCKING.md「客服：差评评查」）：
//   · 设置：lockSettings(tx) → settings；
//   · 登记：操作编号咨询锁 → 查编号 → 插入差评与关联部门 → 绑定图片 → 发送、收件人 → 流水 → 通知；
//   · 评查：操作编号咨询锁 → 差评一行 FOR UPDATE（带版本）→ 改 → 绑定评查图片 → 发送 → 流水 → 通知；
//   · 批量闭环：操作编号咨询锁 → 这几条差评按 id 升序 FOR UPDATE → 同上；
//   · 转发：操作编号咨询锁 → 这几条差评按 id 升序 FOR SHARE → 发送 → 流水 → 通知；
//   · 回复：操作编号咨询锁 → 差评一行 FOR SHARE → 流水 → 绑定整改图片 → 标已读（抄送 + 通知）→ 通知；
//   · 看过：只改自己名下收件人与关联站内通知的 read_at（不锁差评）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  canMoveStatus,
  CS_ACTIVITY_LIMIT,
  CS_BATCH_CLOSE_NOTE,
  CS_BATCH_CLOSE_OWNER,
  CS_DUE_HOURS,
  CS_MAX_BATCH,
  CS_MAX_CONTENT,
  CS_MAX_DEPTS,
  CS_MAX_FORWARD_NOTE,
  CS_MAX_IMAGES,
  CS_MAX_NOTE,
  CS_MAX_OWNER,
  CS_MAX_OWNERS,
  CS_MAX_PICK,
  CS_MAX_RECIPIENTS,
  CS_MAX_SUMMARY,
  CS_MONTH_DAYS,
  CS_OVERDUE_HOURS,
  CS_RANK_RANGES,
  CS_STATUS_LABELS,
  CS_STATUSES,
  csRangeDates,
  DEFAULT_CS_REVIEW_SETTINGS,
  normalizeCsReviewSettings,
  rankDepts,
  type CsActivity,
  type CsBatchResult,
  type CsDepartment,
  type CsDeptHead,
  type CsDeptTrack,
  type CsEvent,
  type CsHeadCc,
  type CsImage,
  type CsMe,
  type CsRankRange,
  type CsRanking,
  type CsRecipient,
  type CsReviewDept,
  type CsReviewDetail,
  type CsReviewPage,
  type CsReviewRow,
  type CsReviewSettings,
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
import { AppError, conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { lockOpKey } from '../lib/fences';
import { likeContains } from '../lib/like';
import { lockSettings } from '../lib/rule-settings';
import { currentStoreId } from '../lib/store-context';
import { dateSchema, idParam, parse } from '../lib/validate';
import { bindAttachments, loadOrg, notify, NOT_EMPLOYEE_ROLES, registerAttachmentRef, registerNotificationVisibility } from './oa/index';
import { clip, departmentsOfReviews, deptTracksOfReviews, headCcsOfReviews, iso, markReviewSeen, myUnreadReviewIds, pendingAlertsOf } from './cs-reviews-track';
import { settingRow } from '../lib/store-settings';

const IMAGE_REF = 'cs_review';
const EVENT_IMAGE_REF = 'cs_review_event';
const MANAGE = 'csReview.manage' as const;
export const CS_REVIEWS_SETTINGS_KEY = 'cs_reviews_settings';

const IDEMPOTENCY_CONFLICT = () => conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一笔不同的业务，请刷新页面后重新发起');
const PAGE_DEFAULT = 50;
const PAGE_MAX = 200;
const EXPORT_MAX = 5000;

/** 登录的员工（专用账号不算）：看公示栏、本部门差评 */
const isEmployee = (actor: Actor) => !NOT_EMPLOYEE_ROLES.includes(actor.role);

// ───────────────────────── 应用开关设置 ─────────────────────────

export async function loadCsReviewSettings(db: Db): Promise<CsReviewSettings> {
  const row = await settingRow<Partial<CsReviewSettings>>(db, CS_REVIEWS_SETTINGS_KEY);
  return normalizeCsReviewSettings(row?.value ?? DEFAULT_CS_REVIEW_SETTINGS);
}

export async function saveCsReviewSettings(tx: Tx, patch: Partial<CsReviewSettings>, staffId: number): Promise<CsReviewSettings> {
  await lockSettings(tx);
  const cur = await loadCsReviewSettings(tx);
  const next = normalizeCsReviewSettings({ ...cur, ...patch });
  await tx`
    INSERT INTO settings (key, value, updated_by, updated_at)
    VALUES (${CS_REVIEWS_SETTINGS_KEY}, ${tx.json(next as never)}, ${staffId}, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
  return next;
}

/** 员工端读、回复前核对：要是员工账号；应用开关关闭时非管理人员返回 503 CS_REVIEWS_CLOSED，管理员在 WCP 后台仍可查看并重新开启 */
async function openForViewer(db: Db, actor: Actor): Promise<CsReviewSettings> {
  if (!isEmployee(actor)) throw forbidden('这个账号不是员工账号，看不了差评公示');
  const settings = await loadCsReviewSettings(db);
  if (!settings.enabled && !can(actor, MANAGE)) {
    throw new AppError(503, 'CS_REVIEWS_CLOSED', '差评公示应用当前已关闭，请联系管理员在 WCP 应用工作台开启');
  }
  return settings;
}

// 应用总开关关闭时隐藏普通员工的差评站内通知（管理员仍可查看）；重开开关后未读提醒自动恢复可见
registerNotificationVisibility(
  'cs_review',
  (db, staffId) => db`(
    COALESCE((SELECT (value->>'enabled')::boolean FROM settings WHERE key = ${CS_REVIEWS_SETTINGS_KEY}), true)
    OR EXISTS (
      SELECT 1 FROM staff q
      LEFT JOIN position_catalog pc ON pc.key = q.position
      WHERE q.id = ${staffId} AND q.active AND NOT q.system
        AND (
          q.role IN ('owner', 'store_manager')
          OR COALESCE(pc.all_permissions, false)
          OR (
            NOT (COALESCE(q.permission_adjust->'remove', '[]'::jsonb) ? ${MANAGE})
            AND (
              COALESCE(q.permission_adjust->'add', '[]'::jsonb) ? ${MANAGE}
              OR EXISTS (SELECT 1 FROM position_suggestions ps WHERE ps.position_key = q.position AND ps.permission = ${MANAGE})
            )
          )
        )
    )
  )`,
);

// 差评附图与评查/整改附图：登录的员工都能看（只限本店的差评，strict 核对；应用关闭时非管理人员不可读）
const canSeeImages = async (db: Db, actor: Actor) => isEmployee(actor) && ((await loadCsReviewSettings(db)).enabled || can(actor, MANAGE));
registerAttachmentRef(
  IMAGE_REF,
  async (db, actor, refId) => {
    if (!(await canSeeImages(db, actor))) return false;
    const [r] = await db<{ id: number }[]>`SELECT id FROM cs_reviews WHERE id = ${refId} AND store_id = ${currentStoreId()}`;
    return !!r;
  },
  { strict: true },
);

registerAttachmentRef(
  EVENT_IMAGE_REF,
  async (db, actor, refId) => {
    if (!(await canSeeImages(db, actor))) return false;
    const [r] = await db<{ id: number }[]>`
      SELECT e.id FROM cs_review_events e JOIN cs_reviews r ON r.id = e.review_id
      WHERE e.id = ${refId} AND r.store_id = ${currentStoreId()}`;
    return !!r;
  },
  { strict: true },
);

// ───────────────────────── 部门与负责人 ─────────────────────────

/**
 * 部门现在的负责人（KF5、KF19）：直接复用 OA 组织架构的 loadOrg / effectiveHead，
 * 与汤崎 WCP 小程序通讯录里每个部门标的「主管」完全同一口径。
 */
export async function csDepartments(db: Db, keys?: readonly string[]): Promise<CsDepartment[]> {
  if (keys && !keys.length) return [];
  const org = await loadOrg(db);
  const list = org.departments.filter((d) => d.key !== 'company' && (!keys || keys.includes(d.key)));
  const headIds = [...new Set(list.flatMap((d) => (d.head ? [d.head.id] : [])))];
  const bound = new Set(
    headIds.length ? (await db<{ staffId: number }[]>`SELECT DISTINCT staff_id FROM staffmp_bindings WHERE revoked_at IS NULL AND staff_id IN ${db(headIds)}`).map((r) => Number(r.staffId)) : [],
  );
  return list.map((d) => ({
    key: d.key,
    name: d.name,
    head: d.head ? { id: d.head.id, name: d.head.name, empNo: d.head.empNo, designated: d.head.designated, wcp: bound.has(d.head.id) } : null,
  }));
}

async function csMe(db: Db, actor: Actor, settings: CsReviewSettings): Promise<CsMe> {
  const deptKey = departmentOfPosition(actor.position ?? null);
  const depts = await csDepartments(db);
  const headOf = depts.filter((d) => d.head?.id === actor.id).map((d) => d.key);
  let pendingReplyCount = 0;
  if (headOf.length) {
    const openRows = await db<RowDb[]>`
      ${rowSelect(db)}
      WHERE r.store_id = ${currentStoreId()} AND r.status <> 'closed'
        AND EXISTS (SELECT 1 FROM cs_review_departments d WHERE d.review_id = r.id AND d.dept_key IN ${db(headOf)})`;
    if (openRows.length) {
      const openIds = openRows.map((r) => Number(r.id));
      const deptsMap = await departmentsOfReviews(
        db,
        openRows.map((r) => ({ id: Number(r.id), deptKey: r.deptKey, deptName: r.deptName })),
      );
      const headCcsMap = await headCcsOfReviews(db, openIds, deptsMap);
      const tracksMap = await deptTracksOfReviews(db, openRows, deptsMap, headCcsMap, depts);
      for (const r of openRows) {
        const tracks = tracksMap.get(Number(r.id)) ?? [];
        if (tracks.some((t) => headOf.includes(t.deptKey) && t.repliedAt === null)) pendingReplyCount += 1;
      }
    }
  }
  const [unread, pendingAlerts] = await Promise.all([
    db<{ n: number }[]>`
      SELECT count(*)::int AS n FROM oa_notifications
      WHERE staff_id = ${actor.id} AND kind = 'cs_review' AND read_at IS NULL`,
    pendingAlertsOf(db, actor.id),
  ]);
  return {
    deptKey,
    deptName: deptKey ? (depts.find((d) => d.key === deptKey)?.name ?? null) : null,
    headOf,
    canManage: can(actor, MANAGE),
    enabled: settings.enabled,
    pendingReplyCount,
    unreadNoticeCount: unread[0]?.n ?? 0,
    pendingAlerts,
    serverNow: new Date().toISOString(),
  };
}

// ───────────────────────── 读 ─────────────────────────

const DeptKeySchema = z.string().regex(/^[a-z]{1,12}$/, '部门不正确');
const DeptKeysParamSchema = z
  .string()
  .regex(new RegExp(`^[a-z]{1,12}(,[a-z]{1,12}){0,${CS_MAX_DEPTS - 1}}$`), '部门筛选格式不正确')
  .transform((v) => [...new Set(v.split(','))]);
const FlagParam = z
  .enum(['1', 'true'])
  .transform(() => true)
  .optional();

const ListQuery = z.object({
  from: dateSchema('开始日期').optional(),
  to: dateSchema('结束日期').optional(),
  dept: DeptKeySchema.optional(),
  depts: DeptKeysParamSchema.optional(),
  mine: FlagParam,
  onlyPendingReply: FlagParam,
  status: z.enum([...CS_STATUSES, 'open', 'all'] as const).default('all'),
  q: z.string().trim().max(50, '关键词太长').optional(),
  /** 只看这几条（勾选的导出、打印）：逗号分隔的编号 */
  ids: z
    .string()
    .regex(new RegExp(`^\\d{1,12}(,\\d{1,12}){0,${CS_MAX_PICK - 1}}$`), `勾选的差评不正确（一次最多 ${CS_MAX_PICK} 条）`)
    .transform((v) => [...new Set(v.split(',').map(Number))])
    .optional(),
  /** 上一页最后一条：日期_编号 */
  before: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}_\d+$/, '翻页位置不正确')
    .optional(),
  limit: z.coerce.number().int().min(1).max(PAGE_MAX).default(PAGE_DEFAULT),
});
type ListFilter = z.infer<typeof ListQuery>;

function filterSql(db: Db, f: Omit<ListFilter, 'before' | 'limit'>, deptKeysOverride?: readonly string[] | null) {
  const like = f.q ? likeContains(f.q) : null;
  const deptKeys = deptKeysOverride !== undefined ? deptKeysOverride : f.dept ? [f.dept] : f.depts?.length ? f.depts : null;
  const effectiveStatus = f.onlyPendingReply ? 'open' : f.status;
  return db`r.store_id = ${currentStoreId()}
    ${f.from ? db`AND r.occurred_on >= ${f.from}` : db``}
    ${f.to ? db`AND r.occurred_on <= ${f.to}` : db``}
    ${deptKeys ? (deptKeys.length === 1 ? db`AND EXISTS (SELECT 1 FROM cs_review_departments d WHERE d.review_id = r.id AND d.dept_key = ${deptKeys[0]!})` : db`AND EXISTS (SELECT 1 FROM cs_review_departments d WHERE d.review_id = r.id AND d.dept_key IN ${db([...deptKeys])})`) : db``}
    ${effectiveStatus === 'open' ? db`AND r.status <> 'closed'` : effectiveStatus !== 'all' ? db`AND r.status = ${effectiveStatus}` : db``}
    ${like ? db`AND (r.content ILIKE ${like} OR r.summary ILIKE ${like} OR r.owner_name ILIKE ${like})` : db``}
    ${f.ids ? db`AND r.id IN ${db(f.ids)}` : db``}`;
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
  ownerStaffIds: (number | string)[] | null;
  version: number;
  createdAt: Date;
  createdByName: string;
  overdue: boolean;
  dueAt: Date | null;
  lastForwardAt: Date | null;
  lastReplyAt: Date | null;
  lastReviewAt: Date | null;
}

const numArr = (v: readonly (number | string)[] | null | undefined): number[] => (v ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
const sameIds = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x, i) => x === b[i]);

function rowSelect(db: Db) {
  return db`
    SELECT r.id, r.occurred_on::text AS occurred_on, r.dept_key, r.dept_name, r.content, r.summary, r.status, r.note,
           r.owner_name, r.owner_staff_ids, r.version,
           r.created_at, s.display_name AS created_by_name,
           (r.status <> 'closed' AND r.created_at < now() - make_interval(hours => ${CS_OVERDUE_HOURS})) AS overdue,
           fw.due_at, fw.created_at AS last_forward_at,
           (SELECT max(e.created_at) FROM cs_review_events e WHERE e.review_id = r.id AND e.kind = 'reply') AS last_reply_at,
           (SELECT max(e.created_at) FROM cs_review_events e WHERE e.review_id = r.id AND e.kind IN ('submit', 'review')) AS last_review_at
    FROM cs_reviews r
    JOIN staff s ON s.id = r.created_by
    LEFT JOIN LATERAL (
      SELECT sd.due_at, sd.created_at FROM cs_review_send_items i JOIN cs_review_sends sd ON sd.id = i.send_id
      WHERE i.review_id = r.id AND sd.kind = 'forward' ORDER BY sd.id DESC LIMIT 1) fw ON true`;
}

type ImageRow = { id: number; refId: number; hasThumb: boolean };
function imagesByRef(rows: readonly ImageRow[]): Map<number, CsImage[]> {
  const out = new Map<number, CsImage[]>();
  for (const r of rows) {
    const id = Number(r.id);
    const list = out.get(Number(r.refId)) ?? [];
    list.push({ id, url: `/api/oa/attachments/${id}`, thumbUrl: r.hasThumb ? `/api/oa/attachments/${id}/thumb` : null });
    out.set(Number(r.refId), list);
  }
  return out;
}

async function imagesOf(db: Db, refType: string, ids: readonly number[]): Promise<Map<number, CsImage[]>> {
  if (!ids.length) return new Map();
  return imagesByRef(
    await db<ImageRow[]>`
    SELECT id, ref_id, thumb IS NOT NULL AS has_thumb FROM oa_attachments WHERE ref_type = ${refType} AND ref_id IN ${db([...ids])} ORDER BY id`,
  );
}

/** 批量查每条差评在评查/整改阶段导入的附图汇总 */
async function reviewImagesOf(db: Db, reviewIds: readonly number[]): Promise<Map<number, CsImage[]>> {
  if (!reviewIds.length) return new Map();
  return imagesByRef(
    await db<ImageRow[]>`
    SELECT a.id, e.review_id AS ref_id, a.thumb IS NOT NULL AS has_thumb
    FROM oa_attachments a
    JOIN cs_review_events e ON e.id = a.ref_id
    WHERE a.ref_type = ${EVENT_IMAGE_REF} AND e.review_id IN ${db([...reviewIds])}
    ORDER BY a.id`,
  );
}

function toRow(
  r: RowDb,
  departments: CsReviewDept[],
  headCcs: CsHeadCc[],
  deptTracks: CsDeptTrack[],
  images: CsImage[],
  reviewImages: CsImage[],
  opts: { actorHeadOf?: readonly string[]; myUnreadCc?: boolean } = {},
): CsReviewRow {
  const open = r.status !== 'closed';
  const lastReply = r.lastReplyAt ? new Date(r.lastReplyAt).getTime() : null;
  const lastForward = r.lastForwardAt ? new Date(r.lastForwardAt).getTime() : null;
  const headedTracks = deptTracks.filter((t) => t.hasHead);
  const needsReply = open && (headedTracks.length ? headedTracks.some((t) => t.repliedAt === null) : lastReply === null || (lastForward !== null && lastReply < lastForward));
  const actorHeadOf = opts.actorHeadOf ?? [];
  const myNeedsReply = open && deptTracks.some((t) => actorHeadOf.includes(t.deptKey) && t.repliedAt === null);
  const due = r.dueAt ? new Date(r.dueAt).getTime() : null;
  const primaryCc = headCcs.find((c) => c.deptKey === r.deptKey) ?? headCcs[0] ?? null;
  return {
    id: Number(r.id),
    occurredOn: r.occurredOn,
    deptKey: r.deptKey,
    deptName: departments.map((d) => d.name).join('、') || r.deptName,
    departments,
    content: r.content,
    summary: r.summary,
    status: r.status,
    note: r.note,
    ownerName: r.ownerName,
    ownerStaffIds: numArr(r.ownerStaffIds),
    version: r.version,
    createdAt: iso(r.createdAt)!,
    createdByName: r.createdByName,
    images,
    reviewImages,
    overdue: r.overdue,
    headCc: primaryCc ? { name: primaryCc.name, hasHead: primaryCc.hasHead, readAt: primaryCc.readAt } : null,
    headCcs,
    deptTracks,
    replyDueAt: iso(r.dueAt),
    lastReplyAt: iso(r.lastReplyAt),
    needsReply,
    myNeedsReply,
    myUnreadCc: !!opts.myUnreadCc,
    replyOverdue: needsReply && due !== null && due < Date.now(),
    replyToCheck: open && lastReply !== null && (r.lastReviewAt === null || lastReply > new Date(r.lastReviewAt).getTime()),
  };
}

async function hydrateRows(db: Db, actor: Actor, page: readonly RowDb[], orgDepts: readonly CsDepartment[]): Promise<CsReviewRow[]> {
  if (!page.length) return [];
  const ids = page.map((r) => Number(r.id));
  const actorHeadOf = orgDepts.filter((d) => d.head?.id === actor.id).map((d) => d.key);
  const [deptsMap, images, reviewImages, unreadSet] = await Promise.all([departmentsOfReviews(db, page), imagesOf(db, IMAGE_REF, ids), reviewImagesOf(db, ids), myUnreadReviewIds(db, actor.id, ids)]);
  const headCcsMap = await headCcsOfReviews(db, ids, deptsMap);
  const tracksMap = await deptTracksOfReviews(db, page, deptsMap, headCcsMap, orgDepts);
  return page.map((r) => {
    const id = Number(r.id);
    return toRow(r, deptsMap.get(id)!, headCcsMap.get(id) ?? [], tracksMap.get(id) ?? [], images.get(id) ?? [], reviewImages.get(id) ?? [], {
      actorHeadOf,
      myUnreadCc: unreadSet.has(id),
    });
  });
}

async function listReviews(db: Db, actor: Actor, f: ListFilter): Promise<CsReviewPage> {
  const orgDepts = await csDepartments(db);
  const actorHeadOf = orgDepts.filter((d) => d.head?.id === actor.id).map((d) => d.key);
  const myDept = departmentOfPosition(actor.position ?? null);
  let deptKeysOverride: string[] | null | undefined;
  if (f.dept) deptKeysOverride = [f.dept];
  else if (f.depts?.length) deptKeysOverride = f.depts;
  else if (f.mine && f.onlyPendingReply) deptKeysOverride = actorHeadOf;
  else if (f.mine) deptKeysOverride = [...new Set([...actorHeadOf, ...(myDept ? [myDept] : [])])];
  if (deptKeysOverride && !deptKeysOverride.length) return { items: [], nextCursor: null };

  let [beforeDate, beforeId] = f.before ? f.before.split('_') : [null, null];
  const nextRows = (limit: number) => db<RowDb[]>`
      ${rowSelect(db)}
      WHERE ${filterSql(db, f, deptKeysOverride)}
        ${beforeDate ? db`AND (r.occurred_on, r.id) < (${beforeDate}::date, ${Number(beforeId)}::bigint)` : db``}
      ORDER BY r.occurred_on DESC, r.id DESC
      LIMIT ${limit}`;
  if (!f.onlyPendingReply) {
    const rows = await nextRows(f.limit + 1);
    const items = await hydrateRows(db, actor, rows.slice(0, f.limit), orgDepts);
    const last = items[items.length - 1];
    return { items, nextCursor: rows.length > f.limit && last ? `${last.occurredOn}_${last.id}` : null };
  }

  // 服务端精准筛选待整改回复（避免前端按 50 条本地过滤丢页）；mine=1 时严格只看我分管部门尚未回复的条目
  const matched: CsReviewRow[] = [];
  const chunk = Math.max(f.limit * 2, 100);
  let exhausted = false;
  while (matched.length < f.limit + 1 && !exhausted) {
    const batch = await nextRows(chunk);
    if (!batch.length) break;
    const hydrated = await hydrateRows(db, actor, batch, orgDepts);
    for (const item of hydrated) {
      const ok = f.mine ? item.myNeedsReply : item.needsReply;
      if (ok) {
        matched.push(item);
        if (matched.length >= f.limit + 1) break;
      }
    }
    const tail = batch[batch.length - 1]!;
    beforeDate = tail.occurredOn;
    beforeId = String(tail.id);
    if (batch.length < chunk) exhausted = true;
  }
  const items = matched.slice(0, f.limit);
  const last = items[items.length - 1];
  return { items, nextCursor: matched.length > f.limit && last ? `${last.occurredOn}_${last.id}` : null };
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
  const events = await db<(Omit<CsEvent, 'ownerStaffIds' | 'createdAt' | 'images' | 'recipients'> & { ownerStaffIds: (number | string)[] | null; createdAt: Date; sendId: number | null })[]>`
    SELECT e.id, e.kind, e.status, e.note, e.owner_name, e.owner_staff_ids, e.plan_date::text AS plan_date,
           s.display_name AS staff_name, e.created_at, e.send_id
    FROM cs_review_events e JOIN staff s ON s.id = e.staff_id
    WHERE e.review_id = ${id} ORDER BY e.id`;
  const eventIds = events.map((e) => Number(e.id));
  const [deptsMap, recipients, images, eventImages] = await Promise.all([
    departmentsOfReviews(db, [row]),
    recipientsOf(
      db,
      events.filter((e) => e.sendId !== null).map((e) => Number(e.sendId)),
    ),
    imagesOf(db, IMAGE_REF, [id]),
    imagesOf(db, EVENT_IMAGE_REF, eventIds),
  ]);
  const reviewDepts = deptsMap.get(id)!;
  const [headCcsMap, orgDepts, unreadSet] = await Promise.all([
    headCcsOfReviews(db, [id], deptsMap),
    csDepartments(
      db,
      reviewDepts.map((d) => d.key),
    ),
    myUnreadReviewIds(db, actor.id, [id]),
  ]);
  const tracksMap = await deptTracksOfReviews(db, [row], deptsMap, headCcsMap, orgDepts);
  const orgByKey = new Map(orgDepts.map((d) => [d.key, d]));
  const heads: CsDeptHead[] = reviewDepts.map((d) => ({ deptKey: d.key, deptName: d.name, head: orgByKey.get(d.key)?.head ?? null }));
  const actorHeadOf = heads.filter((h) => h.head?.id === actor.id).map((h) => h.deptKey);
  const primaryHead = heads.find((h) => h.deptKey === row.deptKey)?.head ?? heads[0]?.head ?? null;
  const allReviewImages = eventIds.flatMap((eid) => eventImages.get(eid) ?? []);
  const base = toRow(row, reviewDepts, headCcsMap.get(id) ?? [], tracksMap.get(id) ?? [], images.get(id) ?? [], allReviewImages, {
    actorHeadOf,
    myUnreadCc: unreadSet.has(id),
  });
  return {
    ...base,
    events: events.map((e) => ({
      id: Number(e.id),
      kind: e.kind,
      status: e.status,
      note: e.note,
      ownerName: e.ownerName,
      ownerStaffIds: numArr(e.ownerStaffIds),
      planDate: e.planDate,
      staffName: e.staffName,
      createdAt: iso(e.createdAt)!,
      images: eventImages.get(Number(e.id)) ?? [],
      recipients: e.sendId === null ? [] : (recipients.get(Number(e.sendId)) ?? []),
    })),
    head: primaryHead,
    heads,
    canReply: base.status !== 'closed' && heads.some((h) => h.head?.id === actor.id),
  };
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

const RankingQuery = z.object({ range: z.enum(CS_RANK_RANGES).default('month') });

/** 改进关注榜（KF13）：全店都能看，按近 7 天 / 近一个月 / 全部排 */
async function ranking(db: Db, timeZone: string, range: CsRankRange): Promise<CsRanking> {
  const { from, to } = csRangeDates(todayIn(timeZone), range)!;
  const byDept = await deptCounts(db, from, to);
  return { range, from, to, total: byDept.reduce((a, d) => a + d.n, 0), depts: byDept.length, byDept };
}

async function stats(db: Db, timeZone: string): Promise<CsStats> {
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

async function staffOptions(db: Db): Promise<CsStaffOption[]> {
  const rows = await db<{ id: number; name: string; position: string | null }[]>`
    SELECT s.id, s.display_name AS name, s.position FROM staff s LEFT JOIN staff_profiles p ON p.staff_id = s.id
    WHERE s.active AND NOT s.system AND s.role <> ALL(${NOT_EMPLOYEE_ROLES}) AND COALESCE(p.status, 'active') = 'active'
    ORDER BY s.display_name, s.id`;
  const allDepts = await csDepartments(db);
  const deptNames = new Map(allDepts.map((d) => [d.key, d.name]));
  const headIds = new Set(allDepts.flatMap((d) => (d.head ? [d.head.id] : [])));
  return rows.map((r) => {
    const id = Number(r.id);
    const key = departmentOfPosition((r.position ?? null) as Parameters<typeof departmentOfPosition>[0]);
    return { id, name: r.name, deptKey: key ?? null, deptName: key ? (deptNames.get(key) ?? '') : '', isHead: headIds.has(id) };
  });
}

const ActivityQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(CS_ACTIVITY_LIMIT) });

/**
 * 实时动态：本店差评的登记、评查、转发、部门回复，新的在前。
 * 同一次发送（一次转发几条、一次批量闭环几条）的流水并成一条；多取几倍的流水再并，并完取前 limit 条。
 */
async function activity(db: Db, q: z.infer<typeof ActivityQuery>): Promise<CsActivity[]> {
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

// ───────────────────────── 写：共用 ─────────────────────────

/** 记一次发送：收件人（to）+ 涉及的全部部门的负责人（cc，强制）；返回发送编号、抄送负责人与仅收件人员工 */
async function recordSend(
  tx: Tx,
  actor: Actor,
  input: { clientKey: string; kind: CsSendKind; note: string; dueAt: Date | null; reviews: { id: number; deptKeys: string[] }[]; to: { id: number; name: string }[] },
): Promise<{ sendId: number; ccNotifyIds: number[]; toOnlyNotifyIds: number[]; heads: Map<string, { id: number; name: string } | null> }> {
  const [send] = await tx<{ id: number }[]>`
    INSERT INTO cs_review_sends (store_id, client_key, kind, note, due_at, staff_id)
    VALUES (${currentStoreId()}, ${input.clientKey}, ${input.kind}, ${input.note}, ${input.dueAt}, ${actor.id}) RETURNING id`;
  const sendId = Number(send!.id);
  for (const r of input.reviews) await tx`INSERT INTO cs_review_send_items (send_id, review_id) VALUES (${sendId}, ${r.id})`;
  for (const t of input.to) await tx`INSERT INTO cs_review_recipients (send_id, role, staff_id, name) VALUES (${sendId}, 'to', ${t.id}, ${t.name})`;
  const deptKeys = [...new Set(input.reviews.flatMap((r) => r.deptKeys))];
  const depts = await csDepartments(tx, deptKeys);
  const heads = new Map<string, { id: number; name: string } | null>();
  for (const key of deptKeys) {
    const head = depts.find((d) => d.key === key)?.head ?? null;
    heads.set(key, head);
    await tx`INSERT INTO cs_review_recipients (send_id, role, staff_id, dept_key, name) VALUES (${sendId}, 'cc', ${head?.id ?? null}, ${key}, ${head?.name ?? '没有负责人'})`;
  }
  const ccNotifyIds = [...new Set([...heads.values()].flatMap((h) => (h ? [h.id] : [])))].filter((id) => id !== actor.id);
  const ccSet = new Set(ccNotifyIds);
  const toOnlyNotifyIds = [...new Set(input.to.map((t) => t.id))].filter((id) => id !== actor.id && !ccSet.has(id));
  return { sendId, ccNotifyIds, toOnlyNotifyIds, heads };
}

const boardLink = (reviewIds: readonly number[]) => (reviewIds.length === 1 ? `/crm/cs-board?review=${reviewIds[0]}` : '/crm/cs-board');

/** 汤崎 WCP 员工小程序与门户铃铛共用这条通知：区分部门负责人（需整改回复）与普通责任人/知会员工（仅查看详情） */
const WHERE_TO_RECTIFY = '请在汤崎 WCP 员工小程序「差评公示」或门户打开查看并回复整改';
const WHERE_TO_VIEW = '请在汤崎 WCP 员工小程序「差评公示」或门户打开查看详情';

async function notifySend(tx: Tx, send: { sendId: number; ccNotifyIds: readonly number[]; toOnlyNotifyIds: readonly number[] }, title: string, body: string, reviewIds: readonly number[]) {
  const link = boardLink(reviewIds);
  const ref = { type: 'cs_review_send', id: send.sendId };
  if (send.ccNotifyIds.length) {
    await notify(tx, send.ccNotifyIds, { kind: 'cs_review', title, body: `${body}（${WHERE_TO_RECTIFY}）`, link, ref });
  }
  if (send.toOnlyNotifyIds.length) {
    await notify(tx, send.toOnlyNotifyIds, { kind: 'cs_review', title, body: `${body}（${WHERE_TO_VIEW}）`, link, ref });
  }
}

async function assertActiveEmployees(tx: Tx, ids: readonly number[], code: string, message: string): Promise<{ id: number; name: string }[]> {
  if (!ids.length) return [];
  const staff = await tx<{ id: number; name: string }[]>`
    SELECT s.id, s.display_name AS name FROM staff s LEFT JOIN staff_profiles p ON p.staff_id = s.id
    WHERE s.id IN ${tx([...ids])} AND s.active AND NOT s.system AND s.role <> ALL(${NOT_EMPLOYEE_ROLES}) AND COALESCE(p.status, 'active') = 'active' ORDER BY s.id`;
  if (staff.length !== ids.length) throw unprocessable(code, message);
  return staff.map((s) => ({ id: Number(s.id), name: s.name }));
}

async function bindImages(tx: Tx, actor: Actor, ref: { type: string; id: number }, imageIds: readonly number[], notImage: string): Promise<void> {
  if (!imageIds.length) return;
  const unique = [...new Set(imageIds)];
  const imgs = await tx<{ mime: string }[]>`SELECT mime FROM oa_attachments WHERE id IN ${tx(unique)}`;
  if (imgs.length !== unique.length || imgs.some((i) => !i.mime.startsWith('image/'))) throw unprocessable('ATTACHMENT_INVALID', notImage);
  await bindAttachments(tx, unique, actor, ref);
}
const bindEventImages = (tx: Tx, actor: Actor, eventId: number, imageIds: readonly number[]) => bindImages(tx, actor, { type: EVENT_IMAGE_REF, id: eventId }, imageIds, '只能上传图片附件');

// ───────────────────────── 写：登记（支持多部门选择联动） ─────────────────────────

const SubmitInput = z
  .object({
    clientKey: z.uuid('操作编号不正确'),
    occurredOn: dateSchema('差评日期'),
    deptKey: DeptKeySchema.optional(),
    deptKeys: z.array(DeptKeySchema).min(1, '请至少选择一个部门').max(CS_MAX_DEPTS, `一次最多选 ${CS_MAX_DEPTS} 个部门`).optional(),
    content: z.string('请填写差评内容').trim().min(1, '请填写差评内容').max(CS_MAX_CONTENT, `差评内容最多 ${CS_MAX_CONTENT} 个字`),
    summary: z.string().trim().max(CS_MAX_SUMMARY, `总结最多 ${CS_MAX_SUMMARY} 个字`).default(''),
    imageIds: z.array(z.number().int().positive()).max(CS_MAX_IMAGES, `最多 ${CS_MAX_IMAGES} 张图片`).default([]),
  })
  .refine((v) => !!(v.deptKeys?.length || v.deptKey), { message: '请至少选择一个部门', path: ['deptKeys'] });

export async function submitReview(deps: Deps, actor: Actor, raw: unknown, ip?: string): Promise<{ id: number }> {
  const b = parse(SubmitInput, raw);
  const deptKeys = [...new Set(b.deptKeys?.length ? b.deptKeys : b.deptKey ? [b.deptKey] : [])];
  if (b.occurredOn > todayIn(deps.config.timezone)) throw unprocessable('DATE_IN_FUTURE', '差评日期不能晚于今天');
  return deps.sql.begin(async (tx) => {
    await lockOpKey(tx, `cs_review:${b.clientKey}`);
    const [seen] = await tx<{ id: number; occurredOn: string; deptKey: string; content: string; summary: string }[]>`
      SELECT id, occurred_on::text AS occurred_on, dept_key, content, summary FROM cs_reviews WHERE client_key = ${b.clientKey}`;
    if (seen) {
      const seenDepts = (await tx<{ deptKey: string }[]>`SELECT dept_key FROM cs_review_departments WHERE review_id = ${seen.id} ORDER BY dept_key`).map((d) => d.deptKey);
      const wantDepts = [...deptKeys].sort();
      const sameDepts = seenDepts.length === wantDepts.length && seenDepts.every((k, i) => k === wantDepts[i]);
      if (seen.occurredOn !== b.occurredOn || !sameDepts || seen.content !== b.content || seen.summary !== b.summary) throw IDEMPOTENCY_CONFLICT();
      return { id: Number(seen.id) };
    }
    const orgDepts = await tx<{ key: string; name: string }[]>`
      SELECT key, name FROM org_departments WHERE key IN ${tx(deptKeys)} AND key <> 'company'`;
    if (orgDepts.length !== deptKeys.length) throw unprocessable('DEPT_INVALID', '组织架构里没有所选的部门，请刷新后重选');
    const nameByKey = new Map(orgDepts.map((d) => [d.key, d.name]));
    const primaryKey = deptKeys[0]!;
    const primaryName = nameByKey.get(primaryKey)!;
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO cs_reviews (store_id, client_key, occurred_on, dept_key, dept_name, content, summary, created_by)
      VALUES (${currentStoreId()}, ${b.clientKey}, ${b.occurredOn}, ${primaryKey}, ${primaryName}, ${b.content}, ${b.summary}, ${actor.id}) RETURNING id`;
    const id = Number(row!.id);
    for (const key of deptKeys) {
      await tx`INSERT INTO cs_review_departments (review_id, dept_key, dept_name) VALUES (${id}, ${key}, ${nameByKey.get(key)!})`;
    }
    await bindImages(tx, actor, { type: IMAGE_REF, id }, b.imageIds, '差评只能传图片');
    const send = await recordSend(tx, actor, { clientKey: b.clientKey, kind: 'submit', note: '', dueAt: null, reviews: [{ id, deptKeys }], to: [] });
    await tx`INSERT INTO cs_review_events (review_id, client_key, kind, status, note, owner_name, send_id, staff_id)
      VALUES (${id}, ${b.clientKey}, 'submit', 'pending', '登记差评', ${actor.displayName.slice(0, CS_MAX_OWNER)}, ${send.sendId}, ${actor.id})`;
    const deptNames = deptKeys.map((k) => nameByKey.get(k)!).join('、');
    await notifySend(tx, send, `${clip(deptNames, 30)}有一条新差评`, `${b.occurredOn}：${clip(b.content, 60)}`, [id]);
    await writeAudit(tx, { staffId: actor.id, action: 'cs_review_submit', targetType: 'cs_review', targetId: id, detail: { dept: primaryKey, depts: deptKeys, occurredOn: b.occurredOn }, ip });
    return { id };
  });
}

// ───────────────────────── 写：实时评查（支持多选责任人 + 导入图片 + 同步负责人） ─────────────────────────

const ReviewInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  version: z.number().int().positive(),
  status: z.enum(CS_STATUSES, '评查状态不正确'),
  note: z.string().trim().max(CS_MAX_NOTE, `评查结论最多 ${CS_MAX_NOTE} 个字`).default(''),
  ownerName: z.string().trim().max(CS_MAX_OWNER, `责任人最多 ${CS_MAX_OWNER} 个字`).default(''),
  ownerStaffIds: z.array(z.number().int().positive()).max(CS_MAX_OWNERS, `责任人最多选 ${CS_MAX_OWNERS} 位`).default([]),
  imageIds: z.array(z.number().int().positive()).max(CS_MAX_IMAGES, `最多 ${CS_MAX_IMAGES} 张图片`).default([]),
});

export async function updateReview(deps: Deps, actor: Actor, id: number, raw: unknown, ip?: string): Promise<CsReviewDetail> {
  const b = parse(ReviewInput, raw);
  const ownerStaffIds = [...new Set(b.ownerStaffIds)].sort((x, y) => x - y);
  const imageIds = [...new Set(b.imageIds)];
  if (b.status !== 'pending' && !b.note) throw unprocessable('NOTE_REQUIRED', '请填写评查结论');
  await deps.sql.begin(async (tx) => {
    await lockOpKey(tx, `cs_review:${b.clientKey}`);
    const [seen] = await tx<{ reviewId: number; status: CsStatus; note: string; ownerName: string; ownerStaffIds: (number | string)[] | null }[]>`
      SELECT review_id, status, note, owner_name, owner_staff_ids FROM cs_review_events WHERE client_key = ${b.clientKey} AND kind = 'review'`;
    if (seen) {
      // 先按稳定请求字段判幂等，再查当前员工在职状态与姓名，防止已生效的多选责任人评查在责任人停用或改名后原样重提被拒（结果待确认）
      const sameOwner = ownerStaffIds.length > 0 ? sameIds(numArr(seen.ownerStaffIds), ownerStaffIds) : numArr(seen.ownerStaffIds).length === 0 && seen.ownerName === b.ownerName;
      if (Number(seen.reviewId) !== id || seen.status !== b.status || seen.note !== b.note || !sameOwner) {
        throw IDEMPOTENCY_CONFLICT();
      }
      return;
    }
    const selectedOwners = await assertActiveEmployees(tx, ownerStaffIds, 'OWNER_INVALID', '责任人要选在职员工，请刷新后重选');
    const resolvedOwnerName = selectedOwners.length ? clip(selectedOwners.map((o) => o.name).join('、'), CS_MAX_OWNER) : b.ownerName;
    const [r] = await tx<{ status: CsStatus; note: string; ownerName: string; ownerStaffIds: (number | string)[] | null; version: number; deptKey: string; deptName: string }[]>`
      SELECT status, note, owner_name, owner_staff_ids, version, dept_key, dept_name FROM cs_reviews WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!r) throw notFound('这条差评不存在');
    if (r.version !== b.version) throw conflict('VERSION_CONFLICT', '这条差评刚被别人更新过，请刷新后再改');
    if (r.status === 'closed') throw unprocessable('REVIEW_CLOSED', '这条差评已经闭环，不能再改');
    if (!canMoveStatus(r.status, b.status)) {
      throw unprocessable('STATUS_ORDER', `评查状态要按顺序走：${CS_STATUS_LABELS[r.status]}之后只能改成${r.status === 'pending' ? '已核实' : r.status === 'checking' ? '整改中或已闭环' : '已闭环'}`);
    }
    if (r.status === b.status && r.note === b.note && r.ownerName === resolvedOwnerName && sameIds(numArr(r.ownerStaffIds), ownerStaffIds) && imageIds.length === 0) {
      throw unprocessable('NO_CHANGE', '没有改动');
    }
    const depts = (await departmentsOfReviews(tx, [{ id, deptKey: r.deptKey, deptName: r.deptName }])).get(id)!;
    const deptKeys = depts.map((d) => d.key);
    const deptNames = depts.map((d) => d.name).join('、');

    await tx`
      UPDATE cs_reviews
      SET status = ${b.status}, note = ${b.note}, owner_name = ${resolvedOwnerName}, owner_staff_ids = ${ownerStaffIds}, version = version + 1, updated_at = now()
      WHERE id = ${id}`;
    const send = await recordSend(tx, actor, {
      clientKey: b.clientKey,
      kind: 'review',
      note: '',
      dueAt: null,
      reviews: [{ id, deptKeys }],
      to: selectedOwners,
    });
    const [ev] = await tx<{ id: number }[]>`
      INSERT INTO cs_review_events (review_id, client_key, kind, status, note, owner_name, owner_staff_ids, send_id, staff_id)
      VALUES (${id}, ${b.clientKey}, 'review', ${b.status}, ${b.note}, ${resolvedOwnerName}, ${ownerStaffIds}, ${send.sendId}, ${actor.id})
      RETURNING id`;
    await bindEventImages(tx, actor, Number(ev!.id), imageIds);
    const noticeBody =
      [resolvedOwnerName ? `责任人：${resolvedOwnerName}` : '', b.note ? clip(b.note, 80) : '', imageIds.length ? `附评查图 ${imageIds.length} 张` : ''].filter(Boolean).join(' · ') || '评查已更新';
    await notifySend(tx, send, `${clip(deptNames, 30)}的差评：${CS_STATUS_LABELS[b.status]}`, noticeBody, [id]);
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'cs_review_update',
      targetType: 'cs_review',
      targetId: id,
      detail: { from: r.status, to: b.status, ownerStaffIds, images: imageIds.length },
      ip,
    });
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
    const rows = await tx<{ id: number; status: CsStatus; deptKey: string; deptName: string }[]>`
      SELECT id, status, dept_key, dept_name FROM cs_reviews WHERE id IN ${tx(ids)} AND store_id = ${currentStoreId()} ORDER BY id FOR UPDATE`;
    if (sent) {
      if (sent.kind !== 'review') throw IDEMPOTENCY_CONFLICT();
      const done = await tx<{ reviewId: number }[]>`SELECT review_id FROM cs_review_events WHERE client_key = ${b.clientKey} AND kind = 'review' ORDER BY review_id`;
      const closed = done.map((d) => Number(d.reviewId));
      if (closed.some((c) => !ids.includes(c))) throw IDEMPOTENCY_CONFLICT();
      return { closed, skipped: ids.filter((i) => !closed.includes(i)).map((i) => ({ id: i, reason: '没有闭环' })) };
    }
    const skipped: CsBatchResult['skipped'] = ids.filter((i) => !rows.some((r) => Number(r.id) === i)).map((i) => ({ id: i, reason: '差评不存在' }));
    const targetRows: { id: number; deptKey: string; deptName: string }[] = [];
    for (const r of rows) {
      if (r.status === 'closed') skipped.push({ id: Number(r.id), reason: '已经闭环' });
      else if (r.status === 'pending') skipped.push({ id: Number(r.id), reason: '待评查的要先核实，不能直接闭环' });
      else targetRows.push({ id: Number(r.id), deptKey: r.deptKey, deptName: r.deptName });
    }
    if (!targetRows.length) throw unprocessable('NOTHING_TO_CLOSE', skipped.every((s) => s.reason === '已经闭环') ? '所选差评都已闭环' : '所选差评没有能闭环的：待评查的要先核实');
    const deptsMap = await departmentsOfReviews(tx, targetRows);
    const target = targetRows.map((t) => ({ id: t.id, deptKeys: deptsMap.get(t.id)!.map((d) => d.key) }));
    const send = await recordSend(tx, actor, { clientKey: b.clientKey, kind: 'review', note: '', dueAt: null, reviews: target, to: [] });
    for (const t of target) {
      await tx`UPDATE cs_reviews SET status = 'closed', note = ${CS_BATCH_CLOSE_NOTE}, owner_name = ${CS_BATCH_CLOSE_OWNER}, owner_staff_ids = '{}', version = version + 1, updated_at = now() WHERE id = ${t.id}`;
      await tx`INSERT INTO cs_review_events (review_id, client_key, kind, status, note, owner_name, send_id, staff_id)
        VALUES (${t.id}, ${b.clientKey}, 'review', 'closed', ${CS_BATCH_CLOSE_NOTE}, ${CS_BATCH_CLOSE_OWNER}, ${send.sendId}, ${actor.id})`;
    }
    await notifySend(
      tx,
      send,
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
    const staff = await assertActiveEmployees(tx, to, 'RECIPIENT_INVALID', '收件人要选在职员工，请刷新后重选');
    const [due] = b.dueHours ? await tx<{ at: Date }[]>`SELECT now() + make_interval(hours => ${b.dueHours}) AS at` : [];
    const deptsMap = await departmentsOfReviews(tx, rows);
    const send = await recordSend(tx, actor, {
      clientKey: b.clientKey,
      kind: 'forward',
      note: b.note,
      dueAt: due?.at ?? null,
      reviews: rows.map((r) => ({ id: Number(r.id), deptKeys: deptsMap.get(Number(r.id))!.map((d) => d.key) })),
      to: staff,
    });
    for (const r of rows) {
      await tx`INSERT INTO cs_review_events (review_id, client_key, kind, note, send_id, staff_id) VALUES (${r.id}, ${b.clientKey}, 'forward', ${b.note}, ${send.sendId}, ${actor.id})`;
    }
    const deptNames = [...new Set(rows.flatMap((r) => deptsMap.get(Number(r.id))!.map((d) => d.name)))].join('、');
    const dueText = b.dueHours ? `请 ${b.dueHours} 小时内回复整改。` : '';
    await notifySend(
      tx,
      send,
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

// ───────────────────────── 写：部门负责人回复整改（更改消息与抄送状态） ─────────────────────────

const ReplyInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  note: z.string('请填写整改措施').trim().min(1, '请填写整改措施').max(CS_MAX_NOTE, `整改措施最多 ${CS_MAX_NOTE} 个字`),
  planDate: dateSchema('预计完成日期').nullable().default(null),
  imageIds: z.array(z.number().int().positive()).max(CS_MAX_IMAGES, `最多 ${CS_MAX_IMAGES} 张图片`).default([]),
});

/** 部门负责人回复整改（KF5）：任一涉及部门现在的负责人均可回复；回复同步标记抄送与站内通知已读，消息状态变为「已回复 · 待复核」 */
export async function replyReview(deps: Deps, actor: Actor, id: number, raw: unknown, ip?: string): Promise<CsReviewDetail> {
  await openForViewer(deps.sql, actor);
  const b = parse(ReplyInput, raw);
  const imageIds = [...new Set(b.imageIds)];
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
    const reviewDepts = (await departmentsOfReviews(tx, [{ id, deptKey: r.deptKey, deptName: r.deptName }])).get(id)!;
    const orgDepts = await csDepartments(
      tx,
      reviewDepts.map((d) => d.key),
    );
    const myDepts = reviewDepts.filter((d) => orgDepts.find((o) => o.key === d.key)?.head?.id === actor.id);
    if (!myDepts.length) {
      const names = reviewDepts.map((d) => d.name).join('、');
      throw new AppError(403, 'NOT_DEPT_HEAD', `只有${names}的负责人能回复整改`);
    }
    const [ev] = await tx<{ id: number }[]>`
      INSERT INTO cs_review_events (review_id, client_key, kind, note, plan_date, staff_id)
      VALUES (${id}, ${b.clientKey}, 'reply', ${b.note}, ${b.planDate}, ${actor.id})
      RETURNING id`;
    const evId = Number(ev!.id);
    await bindEventImages(tx, actor, evId, imageIds);
    // 回复即视为已处理：同步把本人名下的抄送记录与关联站内通知标为已读并记留痕（不影响其他涉及部门负责人）
    await markReviewSeen(tx, actor, id, { action: 'rectify', ip });
    const myDeptNames = myDepts.map((d) => d.name).join('、');
    // 通知原登记人及最近评查/转发经办人（用独立命名空间 cs_review_reply_event + 事件编号 evId，避免多部门先后回复互相覆盖或与旧 reviewId 通知串读）
    const handlers = await tx<{ staffId: number }[]>`
      SELECT DISTINCT staff_id FROM cs_review_events
      WHERE review_id = ${id} AND kind IN ('review', 'forward')`;
    const notifyIds = [...new Set([Number(r.createdBy), ...handlers.map((h) => Number(h.staffId))])].filter((x) => x !== actor.id);
    await notify(tx, notifyIds, {
      kind: 'cs_review',
      title: `${clip(myDeptNames, 30)}回复了整改`,
      body: `${clip(b.note, 80)}${imageIds.length ? `（附整改图 ${imageIds.length} 张）` : ''}`,
      link: `/admin/cs-reviews/review?review=${id}`,
      ref: { type: 'cs_review_reply_event', id: evId },
    });
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'cs_review_reply',
      targetType: 'cs_review',
      targetId: id,
      detail: { planDate: b.planDate, depts: myDepts.map((d) => d.key), images: imageIds.length },
      ip,
    });
  });
  return reviewDetail(deps.sql, actor, id);
}

const SeenInput = z
  .object({
    sendId: z.number().int().positive().optional(),
    action: z.enum(['view', 'ack', 'rectify']).optional(),
  })
  .optional();

// ───────────────────────── 导出 ─────────────────────────

async function exportCsv(db: Db, f: ListFilter): Promise<string> {
  const rows = await db<RowDb[]>`${rowSelect(db)} WHERE ${filterSql(db, f)} ORDER BY r.occurred_on DESC, r.id DESC LIMIT ${EXPORT_MAX}`;
  const ids = rows.map((r) => Number(r.id));
  const [deptsMap, orgDepts] = await Promise.all([departmentsOfReviews(db, rows), csDepartments(db)]);
  const headCcsMap = await headCcsOfReviews(db, ids, deptsMap);
  const tracksMap = await deptTracksOfReviews(db, rows, deptsMap, headCcsMap, orgDepts);
  const lines: (string | number)[][] = [['编号', '日期', '部门', '差评内容', '总结', '评查状态', '评查结论', '责任人', '登记人', '登记时间', '负责人抄送', '负责人看过']];
  for (const r of rows) {
    const id = Number(r.id);
    const row = toRow(r, deptsMap.get(id)!, headCcsMap.get(id) ?? [], tracksMap.get(id) ?? [], [], []);
    const ccNames = row.headCcs.length ? row.headCcs.map((c) => (c.hasHead ? `${c.deptName}:${c.name}` : `${c.deptName}:没有负责人`)).join('；') : '';
    const ccReads = row.headCcs.length ? row.headCcs.map((c) => (c.readAt ? '已读' : c.hasHead ? '未读' : '没有负责人')).join('；') : '';
    lines.push([row.id, row.occurredOn, row.deptName, row.content, row.summary, CS_STATUS_LABELS[row.status], row.note, row.ownerName, row.createdByName, row.createdAt, ccNames, ccReads]);
  }
  return toCsv(lines);
}

// ───────────────────────── 路由 ─────────────────────────

const SettingsInput = z.object({
  enabled: z.boolean(),
});

export function registerCsReviewRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  const viewer = guard();

  // 看与回复（登录的员工都能用；应用开关关闭时非管理人员返回 503 CS_REVIEWS_CLOSED）
  app.get('/api/cs-reviews/me', { preHandler: viewer }, async (req): Promise<CsMe> => {
    const settings = await openForViewer(sql, req.actor);
    return csMe(sql, req.actor, settings);
  });
  app.get('/api/cs-reviews/departments', { preHandler: viewer }, async (req): Promise<CsDepartment[]> => {
    await openForViewer(sql, req.actor);
    return csDepartments(sql);
  });
  app.get('/api/cs-reviews', { preHandler: viewer }, async (req): Promise<CsReviewPage> => {
    await openForViewer(sql, req.actor);
    return listReviews(sql, req.actor, parse(ListQuery, req.query ?? {}));
  });
  app.get('/api/cs-reviews/stats', { preHandler: viewer }, async (req): Promise<CsStats> => {
    await openForViewer(sql, req.actor);
    return stats(sql, deps.config.timezone);
  });
  app.get('/api/cs-reviews/ranking', { preHandler: viewer }, async (req): Promise<CsRanking> => {
    await openForViewer(sql, req.actor);
    return ranking(sql, deps.config.timezone, parse(RankingQuery, req.query ?? {}).range);
  });
  app.get('/api/cs-reviews/activity', { preHandler: viewer }, async (req): Promise<CsActivity[]> => {
    await openForViewer(sql, req.actor);
    return activity(sql, parse(ActivityQuery, req.query ?? {}));
  });
  app.get('/api/cs-reviews/:id', { preHandler: viewer }, async (req): Promise<CsReviewDetail> => {
    await openForViewer(sql, req.actor);
    return reviewDetail(sql, req.actor, parse(idParam, req.params).id);
  });
  app.post('/api/cs-reviews/:id/seen', { preHandler: viewer }, async (req): Promise<{ marked: number }> => {
    await openForViewer(sql, req.actor);
    const b = parse(SeenInput, req.body && typeof req.body === 'object' ? req.body : undefined) ?? {};
    const id = parse(idParam, req.params).id;
    const marked = await sql.begin((tx) => markReviewSeen(tx, req.actor, id, { ...b, ip: req.ip }));
    return { marked };
  });
  app.post('/api/cs-reviews/:id/reply', { preHandler: viewer }, async (req) => replyReview(deps, req.actor, parse(idParam, req.params).id, req.body, req.ip));

  // WCP 应用工作台管理（默认收敛为店主、店总、总经办、大客户部负责人与员工）
  app.get('/api/admin/cs-reviews/settings', { preHandler: guard(MANAGE) }, async (): Promise<CsReviewSettings> => loadCsReviewSettings(sql));
  app.put('/api/admin/cs-reviews/settings', { preHandler: guard(MANAGE) }, async (req): Promise<CsReviewSettings> => {
    const patch = parse(SettingsInput, req.body);
    return sql.begin(async (tx) => {
      const before = await loadCsReviewSettings(tx);
      const after = await saveCsReviewSettings(tx, patch, req.actor.id);
      await writeAudit(tx, {
        staffId: req.actor.id,
        action: 'cs_reviews_settings_saved',
        targetType: 'settings',
        targetId: CS_REVIEWS_SETTINGS_KEY,
        detail: { before, after },
        ip: req.ip,
      });
      return after;
    });
  });
  app.get('/api/cs-reviews/sends', { preHandler: guard(MANAGE) }, async (req): Promise<CsSendPage> => listSends(sql, parse(SendQuery, req.query ?? {})));
  app.get('/api/cs-reviews/staff', { preHandler: guard(MANAGE) }, async (): Promise<CsStaffOption[]> => staffOptions(sql));
  app.get('/api/cs-reviews/export.csv', { preHandler: guard(MANAGE) }, async (req, reply) => {
    const f = parse(ListQuery, req.query ?? {});
    const name = f.ids ? `差评公示-勾选${f.ids.length}条-${todayIn(deps.config.timezone)}` : `差评公示-${f.from ?? '全部'}-${f.to ?? todayIn(deps.config.timezone)}`;
    return csvReply(reply, `${name}.csv`, await exportCsv(sql, f));
  });
  app.post('/api/cs-reviews', { preHandler: guard(MANAGE) }, async (req) => submitReview(deps, req.actor, req.body, req.ip));
  app.post('/api/cs-reviews/:id/review', { preHandler: guard(MANAGE) }, async (req) => updateReview(deps, req.actor, parse(idParam, req.params).id, req.body, req.ip));
  app.post('/api/cs-reviews/batch-close', { preHandler: guard(MANAGE) }, async (req) => batchClose(deps, req.actor, req.body, req.ip));
  app.post('/api/cs-reviews/forward', { preHandler: guard(MANAGE) }, async (req) => forwardReviews(deps, req.actor, req.body, req.ip));
}
