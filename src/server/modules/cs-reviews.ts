// WCP 应用工作台 · 差评公示与三步闭环（docs/CS_REVIEWS.md；迁移 912、968、1157）：
//
// 三步闭环（店主 2026-12-26 拍板 1A/2A/3A+保留/4A+4R-A/5A/5V-A）：
//   ① 登记差评：多选涉及部门（部门负责人必选，可展开勾选部门其余在职员工抄送），被勾选人员均享有部门回复权限，
//      进入员工小程序第 1 步全屏占屏弹窗与持续震动提醒队列；
//   ② 部门回复：涉及部门负责人或被展开勾选抄送的员工均可提交「部门回复」（同部门任一有权限人回复即记该部门已回复，多部门各自独立），
//      可勾选涉及部门员工一并自动抄送回大客户部（仅站内消息提示，不弹占屏弹窗）；
//   ③ 大客户部审核与闭环：填写「对客回复」后点击「保存并抄送负责人闭环」一步直达已闭环（仅站内消息回执，不弹占屏弹窗）；
//      有 csReview.manage 权限的管理端（默认店主、店总、总经办、大客户部负责人与员工）未闭环时可编辑登记/审核信息，
//      已闭环后仍可点击指定差评查看并修改最后一步「对客回复」（及责任人、附图），原始差评与历史回复保持只读留痕。
// 锁（docs/LOCKING.md「客服 · 差评评查」）：
//   · 设置：lockSettings(tx) → settings；
//   · 登记：操作编号咨询锁 → 查编号 → 插入差评、涉及部门与勾选抄送员工 → 绑定图片 → 发送、收件人 → 流水 → 通知；
//   · 未闭环编辑：操作编号咨询锁 → 差评一行 FOR UPDATE（带版本）→ 改主表、涉及部门与勾选抄送员工 → 绑定新增图片 → 补送（仅新增部门/人员）→ 流水 → 通知 → 审计；
//   · 审核/对客回复/闭环后修改：操作编号咨询锁 → 差评一行 FOR UPDATE（带版本）→ 改 → 绑定附图 → 发送（可按 notifyHeads 控制）→ 流水 → 通知 → 审计；
//   · 批量闭环：操作编号咨询锁 → 这几条差评按 id 升序 FOR UPDATE → 闭环 → 发送 → 流水 → 通知；
//   · 转发：操作编号咨询锁 → 这几条差评按 id 升序 FOR SHARE → 发送 → 流水 → 通知；
//   · 部门回复：操作编号咨询锁 → 差评一行 FOR SHARE → 校验负责人或勾选抄送员工 → 流水（含勾选涉及员工）→ 绑定回复图 → 标本人已读 → 站内通知回传大客户部及涉及员工；
//   · 看过：只改自己名下收件人与关联站内通知的 read_at（不锁差评）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  canMoveStatus,
  CS_BATCH_CLOSE_NOTE,
  CS_BATCH_CLOSE_OWNER,
  CS_DUE_HOURS,
  CS_MAX_BATCH,
  CS_MAX_CC_STAFF,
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
  CS_OVERDUE_HOURS,
  CS_STATUS_LABELS,
  CS_STATUSES,
  DEFAULT_CS_REVIEW_SETTINGS,
  normalizeCsReviewSettings,
  type CsActivity,
  type CsBatchResult,
  type CsCcStaff,
  type CsCcStaffInput,
  type CsDepartment,
  type CsDeptHead,
  type CsDeptTrack,
  type CsEvent,
  type CsHeadCc,
  type CsImage,
  type CsMe,
  type CsRanking,
  type CsRecipient,
  type CsReviewDept,
  type CsReviewDetail,
  type CsReviewPage,
  type CsReviewRow,
  type CsReviewSettings,
  type CsSendKind,
  type CsSendPage,
  type CsStaffOption,
  type CsStage,
  type CsStats,
  type CsStatus,
} from '@shared/cs-reviews';
import { departmentOfPosition } from '@shared/oa';
import { can } from '@shared/permissions';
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
import { ccStaffOfReviews, clip, departmentsOfReviews, deptTracksOfReviews, headCcsOfReviews, iso, markReviewSeen, myUnreadReviewIds, pendingAlertsOf } from './cs-reviews-track';
import { ActivityQuery, RankingQuery, SendQuery, activity, listSends, ranking, recipientsOf, stats } from './cs-reviews-stats';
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

// 差评附图与部门回复/对客回复附图：登录的员工都能看（只限本店的差评，strict 核对；应用关闭时非管理人员不可读）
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
  const openRows = await db<RowDb[]>`
    ${rowSelect(db)}
    WHERE r.store_id = ${currentStoreId()} AND r.status <> 'closed'
      AND (
        ${headOf.length ? db`EXISTS (SELECT 1 FROM cs_review_departments d WHERE d.review_id = r.id AND d.dept_key IN ${db(headOf)})` : db`false`}
        OR EXISTS (SELECT 1 FROM cs_review_cc_staff c WHERE c.review_id = r.id AND c.staff_id = ${actor.id})
      )`;
  let pendingReplyCount = 0;
  if (openRows.length) {
    const openIds = openRows.map((r) => Number(r.id));
    const deptsMap = await departmentsOfReviews(
      db,
      openRows.map((r) => ({ id: Number(r.id), deptKey: r.deptKey, deptName: r.deptName })),
    );
    const [headCcsMap, ccStaffMap] = await Promise.all([headCcsOfReviews(db, openIds, deptsMap), ccStaffOfReviews(db, openIds, deptsMap)]);
    const tracksMap = await deptTracksOfReviews(db, openRows, deptsMap, headCcsMap, depts, ccStaffMap);
    for (const r of openRows) {
      const rid = Number(r.id);
      const tracks = tracksMap.get(rid) ?? [];
      const myCcDepts = (ccStaffMap.get(rid) ?? []).filter((c) => c.staffId === actor.id).map((c) => c.deptKey);
      const myReplyDepts = new Set([...headOf, ...myCcDepts]);
      if (tracks.some((t) => myReplyDepts.has(t.deptKey) && t.repliedAt === null)) pendingReplyCount += 1;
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

function filterSql(db: Db, f: Omit<ListFilter, 'before' | 'limit'>, opts: { deptKeysOverride?: readonly string[] | null; includeCcForStaffId?: number | null } = {}) {
  const like = f.q ? likeContains(f.q) : null;
  const deptKeys = opts.deptKeysOverride !== undefined ? opts.deptKeysOverride : f.dept ? [f.dept] : f.depts?.length ? f.depts : null;
  const ccStaffId = opts.includeCcForStaffId ?? null;
  const effectiveStatus = f.onlyPendingReply ? 'open' : f.status;
  const deptMatch = deptKeys
    ? deptKeys.length === 1
      ? db`EXISTS (SELECT 1 FROM cs_review_departments d WHERE d.review_id = r.id AND d.dept_key = ${deptKeys[0]!})`
      : deptKeys.length > 1
        ? db`EXISTS (SELECT 1 FROM cs_review_departments d WHERE d.review_id = r.id AND d.dept_key IN ${db([...deptKeys])})`
        : db`false`
    : null;
  const ccMatch = ccStaffId ? db`EXISTS (SELECT 1 FROM cs_review_cc_staff c WHERE c.review_id = r.id AND c.staff_id = ${ccStaffId})` : null;
  const scopeCond = deptMatch && ccMatch ? db`AND (${deptMatch} OR ${ccMatch})` : deptMatch ? db`AND ${deptMatch}` : ccMatch ? db`AND ${ccMatch}` : db``;

  return db`r.store_id = ${currentStoreId()}
    ${f.from ? db`AND r.occurred_on >= ${f.from}` : db``}
    ${f.to ? db`AND r.occurred_on <= ${f.to}` : db``}
    ${scopeCond}
    ${effectiveStatus === 'open' ? db`AND r.status <> 'closed'` : effectiveStatus !== 'all' ? db`AND r.status = ${effectiveStatus}` : db``}
    ${like ? db`AND (r.content ILIKE ${like} OR r.summary ILIKE ${like} OR r.owner_name ILIKE ${like} OR r.note ILIKE ${like})` : db``}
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

/** 批量查每条差评在部门回复/对客回复阶段导入的附图汇总 */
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
  ccStaff: CsCcStaff[],
  headCcs: CsHeadCc[],
  deptTracks: CsDeptTrack[],
  images: CsImage[],
  reviewImages: CsImage[],
  opts: { actorId?: number; actorHeadOf?: readonly string[]; myUnreadCc?: boolean } = {},
): CsReviewRow {
  const open = r.status !== 'closed';
  const lastReply = r.lastReplyAt ? new Date(r.lastReplyAt).getTime() : null;
  const lastForward = r.lastForwardAt ? new Date(r.lastForwardAt).getTime() : null;
  const responderTracks = deptTracks.filter((t) => t.hasResponder);
  const needsReply = open && (responderTracks.length ? responderTracks.some((t) => t.repliedAt === null) : lastReply === null || (lastForward !== null && lastReply < lastForward));
  const actorReplyDepts = new Set<string>(opts.actorHeadOf ?? []);
  if (opts.actorId) {
    for (const c of ccStaff) if (c.staffId === opts.actorId) actorReplyDepts.add(c.deptKey);
  }
  const myNeedsReply = open && deptTracks.some((t) => actorReplyDepts.has(t.deptKey) && t.repliedAt === null);
  const due = r.dueAt ? new Date(r.dueAt).getTime() : null;
  const primaryCc = headCcs.find((c) => c.deptKey === r.deptKey) ?? headCcs[0] ?? null;
  const replyToCheck = open && lastReply !== null && (r.lastReviewAt === null || lastReply > new Date(r.lastReviewAt).getTime());
  const stage: CsStage = !open ? 'closed' : !needsReply || replyToCheck ? 'awaiting_vip' : 'awaiting_dept';
  return {
    id: Number(r.id),
    occurredOn: r.occurredOn,
    deptKey: r.deptKey,
    deptName: departments.map((d) => d.name).join('、') || r.deptName,
    departments,
    ccStaff,
    content: r.content,
    summary: r.summary,
    status: r.status,
    stage,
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
    replyToCheck,
  };
}

async function hydrateRows(db: Db, actor: Actor, page: readonly RowDb[], orgDepts: readonly CsDepartment[]): Promise<CsReviewRow[]> {
  if (!page.length) return [];
  const ids = page.map((r) => Number(r.id));
  const actorHeadOf = orgDepts.filter((d) => d.head?.id === actor.id).map((d) => d.key);
  const [deptsMap, images, reviewImages, unreadSet] = await Promise.all([departmentsOfReviews(db, page), imagesOf(db, IMAGE_REF, ids), reviewImagesOf(db, ids), myUnreadReviewIds(db, actor.id, ids)]);
  const [headCcsMap, ccStaffMap] = await Promise.all([headCcsOfReviews(db, ids, deptsMap), ccStaffOfReviews(db, ids, deptsMap)]);
  const tracksMap = await deptTracksOfReviews(db, page, deptsMap, headCcsMap, orgDepts, ccStaffMap);
  return page.map((r) => {
    const id = Number(r.id);
    return toRow(r, deptsMap.get(id)!, ccStaffMap.get(id) ?? [], headCcsMap.get(id) ?? [], tracksMap.get(id) ?? [], images.get(id) ?? [], reviewImages.get(id) ?? [], {
      actorId: actor.id,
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
  let includeCcForStaffId: number | null = null;
  if (f.dept) {
    deptKeysOverride = [f.dept];
  } else if (f.depts?.length) {
    deptKeysOverride = f.depts;
  } else if (f.mine && f.onlyPendingReply) {
    deptKeysOverride = actorHeadOf;
    includeCcForStaffId = actor.id;
  } else if (f.mine) {
    deptKeysOverride = [...new Set([...actorHeadOf, ...(myDept ? [myDept] : [])])];
    includeCcForStaffId = actor.id;
  }
  if (deptKeysOverride && !deptKeysOverride.length && !includeCcForStaffId) return { items: [], nextCursor: null };

  let [beforeDate, beforeId] = f.before ? f.before.split('_') : [null, null];
  const nextRows = (limit: number) => db<RowDb[]>`
      ${rowSelect(db)}
      WHERE ${filterSql(db, f, { deptKeysOverride, includeCcForStaffId })}
        ${beforeDate ? db`AND (r.occurred_on, r.id) < (${beforeDate}::date, ${Number(beforeId)}::bigint)` : db``}
      ORDER BY r.occurred_on DESC, r.id DESC
      LIMIT ${limit}`;
  if (!f.onlyPendingReply) {
    const rows = await nextRows(f.limit + 1);
    const items = await hydrateRows(db, actor, rows.slice(0, f.limit), orgDepts);
    const last = items[items.length - 1];
    return { items, nextCursor: rows.length > f.limit && last ? `${last.occurredOn}_${last.id}` : null };
  }

  // 服务端精准筛选待回复（mine=1 时严格只看本人负责或被抄送且尚未回复的条目）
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

async function reviewDetail(db: Db, actor: Actor, id: number): Promise<CsReviewDetail> {
  const [row] = await db<RowDb[]>`${rowSelect(db)} WHERE r.id = ${id} AND r.store_id = ${currentStoreId()}`;
  if (!row) throw notFound('这条差评不存在');
  const events = await db<(Omit<CsEvent, 'ownerStaffIds' | 'createdAt' | 'images' | 'recipients'> & { ownerStaffIds: (number | string)[] | null; createdAt: Date; sendId: number | null })[]>`
    SELECT e.id, e.kind, e.status, e.note, e.owner_name, e.owner_staff_ids, e.plan_date::text AS plan_date,
           s.display_name AS staff_name, e.created_at, e.send_id
    FROM cs_review_events e JOIN staff s ON s.id = e.staff_id
    WHERE e.review_id = ${id} ORDER BY e.id`;
  const eventIds = events.map((e) => Number(e.id));
  const [deptsMap, recipients, images, eventImages, allStaff] = await Promise.all([
    departmentsOfReviews(db, [row]),
    recipientsOf(
      db,
      events.filter((e) => e.sendId !== null).map((e) => Number(e.sendId)),
    ),
    imagesOf(db, IMAGE_REF, [id]),
    imagesOf(db, EVENT_IMAGE_REF, eventIds),
    staffOptions(db),
  ]);
  const reviewDepts = deptsMap.get(id)!;
  const reviewDeptKeys = new Set(reviewDepts.map((d) => d.key));
  const [headCcsMap, ccStaffMap, orgDepts, unreadSet] = await Promise.all([
    headCcsOfReviews(db, [id], deptsMap),
    ccStaffOfReviews(db, [id], deptsMap),
    csDepartments(
      db,
      reviewDepts.map((d) => d.key),
    ),
    myUnreadReviewIds(db, actor.id, [id]),
  ]);
  const ccStaff = ccStaffMap.get(id) ?? [];
  const tracksMap = await deptTracksOfReviews(db, [row], deptsMap, headCcsMap, orgDepts, ccStaffMap);
  const orgByKey = new Map(orgDepts.map((d) => [d.key, d]));
  const heads: CsDeptHead[] = reviewDepts.map((d) => ({ deptKey: d.key, deptName: d.name, head: orgByKey.get(d.key)?.head ?? null }));
  const actorHeadOf = heads.filter((h) => h.head?.id === actor.id).map((h) => h.deptKey);
  const primaryHead = heads.find((h) => h.deptKey === row.deptKey)?.head ?? heads[0]?.head ?? null;
  const allReviewImages = eventIds.flatMap((eid) => eventImages.get(eid) ?? []);
  const base = toRow(row, reviewDepts, ccStaff, headCcsMap.get(id) ?? [], tracksMap.get(id) ?? [], images.get(id) ?? [], allReviewImages, {
    actorId: actor.id,
    actorHeadOf,
    myUnreadCc: unreadSet.has(id),
  });
  const involvedStaff = allStaff
    .filter((s) => s.deptKey !== null && reviewDeptKeys.has(s.deptKey))
    .sort((a, b) => Number(b.isHead) - Number(a.isHead) || (a.deptKey ?? '').localeCompare(b.deptKey ?? '') || a.name.localeCompare(b.name, 'zh-Hans-CN-u-co-pinyin'));
  const isCcEmployee = ccStaff.some((c) => c.staffId === actor.id);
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
    involvedStaff,
    canReply: base.status !== 'closed' && (heads.some((h) => h.head?.id === actor.id) || isCcEmployee),
  };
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

// ───────────────────────── 写：共用 ─────────────────────────

/** 记一次发送：收件人（to）+ 涉及的全部部门的负责人（cc，强制，自动从 to 去重已作为 cc 的负责人） */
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
  const deptKeys = [...new Set(input.reviews.flatMap((r) => r.deptKeys))];
  const depts = await csDepartments(tx, deptKeys);
  const heads = new Map<string, { id: number; name: string } | null>();
  const ccHeadIdSet = new Set<number>();
  for (const key of deptKeys) {
    const head = depts.find((d) => d.key === key)?.head ?? null;
    heads.set(key, head);
    if (head) ccHeadIdSet.add(head.id);
    await tx`INSERT INTO cs_review_recipients (send_id, role, staff_id, dept_key, name) VALUES (${sendId}, 'cc', ${head?.id ?? null}, ${key}, ${head?.name ?? '没有负责人'})`;
  }
  const uniqueTo = new Map<number, { id: number; name: string }>();
  for (const t of input.to) {
    if (!uniqueTo.has(t.id)) uniqueTo.set(t.id, t);
  }
  for (const t of uniqueTo.values()) {
    await tx`INSERT INTO cs_review_recipients (send_id, role, staff_id, name) VALUES (${sendId}, 'to', ${t.id}, ${t.name})`;
  }
  const ccNotifyIds = [...ccHeadIdSet].filter((id) => id !== actor.id);
  const toOnlyNotifyIds = [...uniqueTo.keys()].filter((id) => id !== actor.id && !ccHeadIdSet.has(id));
  return { sendId, ccNotifyIds, toOnlyNotifyIds, heads };
}

const boardLink = (reviewIds: readonly number[]) => (reviewIds.length === 1 ? `/crm/cs-board?review=${reviewIds[0]}` : '/crm/cs-board');

const WHERE_TO_REPLY = '请在汤崎 WCP 员工小程序「差评公示」或门户打开查看并提交部门回复';
const WHERE_TO_VIEW = '请在汤崎 WCP 员工小程序「差评公示」或门户打开查看详情';

async function notifySend(
  tx: Tx,
  send: { sendId: number; ccNotifyIds: readonly number[]; toOnlyNotifyIds: readonly number[] },
  title: string,
  body: string,
  reviewIds: readonly number[],
  opts: { toCanReply?: boolean; ccCanReply?: boolean } = {},
) {
  const link = boardLink(reviewIds);
  const ref = { type: 'cs_review_send', id: send.sendId };
  const ccTail = opts.ccCanReply === false ? WHERE_TO_VIEW : WHERE_TO_REPLY;
  const toTail = opts.toCanReply ? WHERE_TO_REPLY : WHERE_TO_VIEW;
  if (send.ccNotifyIds.length) {
    await notify(tx, send.ccNotifyIds, { kind: 'cs_review', title, body: `${body}（${ccTail}）`, link, ref });
  }
  if (send.toOnlyNotifyIds.length) {
    await notify(tx, send.toOnlyNotifyIds, { kind: 'cs_review', title, body: `${body}（${toTail}）`, link, ref });
  }
}

async function assertActiveEmployees(tx: Tx, ids: readonly number[], code: string, message: string): Promise<{ id: number; name: string; deptKey: string | null }[]> {
  if (!ids.length) return [];
  const staff = await tx<{ id: number; name: string; position: string | null }[]>`
    SELECT s.id, s.display_name AS name, s.position FROM staff s LEFT JOIN staff_profiles p ON p.staff_id = s.id
    WHERE s.id IN ${tx([...ids])} AND s.active AND NOT s.system AND s.role <> ALL(${NOT_EMPLOYEE_ROLES}) AND COALESCE(p.status, 'active') = 'active' ORDER BY s.id`;
  if (staff.length !== ids.length) throw unprocessable(code, message);
  return staff.map((s) => ({ id: Number(s.id), name: s.name, deptKey: departmentOfPosition((s.position ?? null) as Parameters<typeof departmentOfPosition>[0]) ?? null }));
}

async function bindImages(tx: Tx, actor: Actor, ref: { type: string; id: number }, imageIds: readonly number[], notImage: string): Promise<void> {
  if (!imageIds.length) return;
  const unique = [...new Set(imageIds)];
  const imgs = await tx<{ mime: string }[]>`SELECT mime FROM oa_attachments WHERE id IN ${tx(unique)}`;
  if (imgs.length !== unique.length || imgs.some((i) => !i.mime.startsWith('image/'))) throw unprocessable('ATTACHMENT_INVALID', notImage);
  await bindAttachments(tx, unique, actor, ref);
}
const bindEventImages = (tx: Tx, actor: Actor, eventId: number, imageIds: readonly number[]) => bindImages(tx, actor, { type: EVENT_IMAGE_REF, id: eventId }, imageIds, '只能上传图片附件');

const CcStaffItemSchema = z.object({
  deptKey: DeptKeySchema,
  staffId: z.number().int().positive(),
});

/** 归一化并校验登记/编辑时按涉及部门展开勾选的抄送员工（自动排除该部门现任必选负责人，避免重复行） */
async function resolveCcStaff(
  tx: Tx,
  deptKeys: readonly string[],
  rawItems: readonly CsCcStaffInput[],
  rawFlatIds: readonly number[],
): Promise<{ entries: CsCcStaffInput[]; toRecipients: { id: number; name: string }[] }> {
  const deptSet = new Set(deptKeys);
  const allIds = [...new Set([...rawItems.map((x) => x.staffId), ...rawFlatIds])].sort((a, b) => a - b);
  if (!allIds.length) return { entries: [], toRecipients: [] };
  if (allIds.length > CS_MAX_CC_STAFF) throw unprocessable('CC_STAFF_INVALID', `一次最多勾选 ${CS_MAX_CC_STAFF} 位抄送员工`);
  const active = await assertActiveEmployees(tx, allIds, 'CC_STAFF_INVALID', '抄送员工要选在职员工，请刷新后重选');
  const byId = new Map(active.map((s) => [s.id, s]));
  const orgDepts = await csDepartments(tx, deptKeys);
  const headIdByDept = new Map(orgDepts.map((d) => [d.key, d.head?.id ?? null]));

  const dedup = new Map<string, CsCcStaffInput>();
  for (const item of rawItems) {
    if (!deptSet.has(item.deptKey)) throw unprocessable('CC_STAFF_INVALID', '所选抄送员工对应的部门不在已选涉及部门中');
    if (headIdByDept.get(item.deptKey) === item.staffId) continue;
    dedup.set(`${item.deptKey}:${item.staffId}`, { deptKey: item.deptKey, staffId: item.staffId });
  }
  for (const sid of rawFlatIds) {
    const emp = byId.get(sid);
    if (!emp) continue;
    const dk = emp.deptKey && deptSet.has(emp.deptKey) ? emp.deptKey : deptKeys[0]!;
    if (headIdByDept.get(dk) === sid) continue;
    dedup.set(`${dk}:${sid}`, { deptKey: dk, staffId: sid });
  }
  const entries = [...dedup.values()].sort((a, b) => a.deptKey.localeCompare(b.deptKey) || a.staffId - b.staffId);
  const headIds = new Set([...headIdByDept.values()].filter((x): x is number => x !== null));
  const toRecipients = [...new Set(entries.map((e) => e.staffId))].filter((sid) => !headIds.has(sid)).map((sid) => ({ id: sid, name: byId.get(sid)!.name }));
  return { entries, toRecipients };
}

const ccStaffKey = (list: readonly CsCcStaffInput[]) =>
  [...list]
    .sort((a, b) => a.deptKey.localeCompare(b.deptKey) || a.staffId - b.staffId)
    .map((x) => `${x.deptKey}:${x.staffId}`)
    .join(',');

// ───────────────────────── 写：登记（支持多部门展开勾选其余员工抄送） ─────────────────────────

const SubmitInput = z
  .object({
    clientKey: z.uuid('操作编号不正确'),
    occurredOn: dateSchema('差评日期'),
    deptKey: DeptKeySchema.optional(),
    deptKeys: z.array(DeptKeySchema).min(1, '请至少选择一个部门').max(CS_MAX_DEPTS, `一次最多选 ${CS_MAX_DEPTS} 个部门`).optional(),
    ccStaff: z.array(CcStaffItemSchema).max(CS_MAX_CC_STAFF, `最多勾选 ${CS_MAX_CC_STAFF} 位抄送员工`).default([]),
    ccStaffIds: z.array(z.number().int().positive()).max(CS_MAX_CC_STAFF, `最多勾选 ${CS_MAX_CC_STAFF} 位抄送员工`).default([]),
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
      const seenCc = await tx<{ deptKey: string; staffId: number }[]>`
        SELECT dept_key, staff_id FROM cs_review_cc_staff WHERE review_id = ${seen.id} ORDER BY dept_key, staff_id`;
      const resolved = await resolveCcStaff(tx, deptKeys, b.ccStaff, b.ccStaffIds);
      if (ccStaffKey(seenCc.map((x) => ({ deptKey: x.deptKey, staffId: Number(x.staffId) }))) !== ccStaffKey(resolved.entries)) throw IDEMPOTENCY_CONFLICT();
      return { id: Number(seen.id) };
    }
    const orgDepts = await tx<{ key: string; name: string }[]>`
      SELECT key, name FROM org_departments WHERE key IN ${tx(deptKeys)} AND key <> 'company'`;
    if (orgDepts.length !== deptKeys.length) throw unprocessable('DEPT_INVALID', '组织架构里没有所选的部门，请刷新后重选');
    const nameByKey = new Map(orgDepts.map((d) => [d.key, d.name]));
    const { entries: ccEntries, toRecipients } = await resolveCcStaff(tx, deptKeys, b.ccStaff, b.ccStaffIds);
    const primaryKey = deptKeys[0]!;
    const primaryName = nameByKey.get(primaryKey)!;
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO cs_reviews (store_id, client_key, occurred_on, dept_key, dept_name, content, summary, created_by)
      VALUES (${currentStoreId()}, ${b.clientKey}, ${b.occurredOn}, ${primaryKey}, ${primaryName}, ${b.content}, ${b.summary}, ${actor.id}) RETURNING id`;
    const id = Number(row!.id);
    for (const key of deptKeys) {
      await tx`INSERT INTO cs_review_departments (review_id, dept_key, dept_name) VALUES (${id}, ${key}, ${nameByKey.get(key)!})`;
    }
    for (const c of ccEntries) {
      await tx`INSERT INTO cs_review_cc_staff (review_id, dept_key, staff_id) VALUES (${id}, ${c.deptKey}, ${c.staffId})`;
    }
    await bindImages(tx, actor, { type: IMAGE_REF, id }, b.imageIds, '差评只能传图片');
    const send = await recordSend(tx, actor, { clientKey: b.clientKey, kind: 'submit', note: '', dueAt: null, reviews: [{ id, deptKeys }], to: toRecipients });
    await tx`INSERT INTO cs_review_events (review_id, client_key, kind, status, note, owner_name, send_id, staff_id)
      VALUES (${id}, ${b.clientKey}, 'submit', 'pending', '登记差评', ${actor.displayName.slice(0, CS_MAX_OWNER)}, ${send.sendId}, ${actor.id})`;
    const deptNames = deptKeys.map((k) => nameByKey.get(k)!).join('、');
    await notifySend(tx, send, `${clip(deptNames, 30)}有一条新差评`, `${b.occurredOn}：${clip(b.content, 60)}`, [id], { toCanReply: true, ccCanReply: true });
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'cs_review_submit',
      targetType: 'cs_review',
      targetId: id,
      detail: { dept: primaryKey, depts: deptKeys, ccStaffIds: ccEntries.map((c) => c.staffId), occurredOn: b.occurredOn },
      ip,
    });
    return { id };
  });
}

// ───────────────────────── 写：未闭环差评基础信息修改（拍板 4A + 4R-A） ─────────────────────────

const EditReviewInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  version: z.number().int().positive(),
  occurredOn: dateSchema('差评日期'),
  deptKeys: z.array(DeptKeySchema).min(1, '请至少选择一个部门').max(CS_MAX_DEPTS, `一次最多选 ${CS_MAX_DEPTS} 个部门`),
  ccStaff: z.array(CcStaffItemSchema).max(CS_MAX_CC_STAFF, `最多勾选 ${CS_MAX_CC_STAFF} 位抄送员工`).default([]),
  ccStaffIds: z.array(z.number().int().positive()).max(CS_MAX_CC_STAFF, `最多勾选 ${CS_MAX_CC_STAFF} 位抄送员工`).default([]),
  content: z.string('请填写差评内容').trim().min(1, '请填写差评内容').max(CS_MAX_CONTENT, `差评内容最多 ${CS_MAX_CONTENT} 个字`),
  summary: z.string().trim().max(CS_MAX_SUMMARY, `总结最多 ${CS_MAX_SUMMARY} 个字`).default(''),
  addImageIds: z.array(z.number().int().positive()).max(CS_MAX_IMAGES, `最多 ${CS_MAX_IMAGES} 张图片`).default([]),
});

export async function editReview(deps: Deps, actor: Actor, id: number, raw: unknown, ip?: string): Promise<CsReviewDetail> {
  const b = parse(EditReviewInput, raw);
  const deptKeys = [...new Set(b.deptKeys)];
  const addImageIds = [...new Set(b.addImageIds)];
  if (b.occurredOn > todayIn(deps.config.timezone)) throw unprocessable('DATE_IN_FUTURE', '差评日期不能晚于今天');
  await deps.sql.begin(async (tx) => {
    await lockOpKey(tx, `cs_review:${b.clientKey}`);
    const [seen] = await tx<{ reviewId: number; kind: string }[]>`
      SELECT review_id, kind FROM cs_review_events WHERE client_key = ${b.clientKey}`;
    if (seen) {
      if (seen.kind !== 'edit' || Number(seen.reviewId) !== id) throw IDEMPOTENCY_CONFLICT();
      const [cur] = await tx<{ occurredOn: string; content: string; summary: string }[]>`
        SELECT occurred_on::text AS occurred_on, content, summary FROM cs_reviews WHERE id = ${id} AND store_id = ${currentStoreId()}`;
      const curDepts = (await tx<{ deptKey: string }[]>`SELECT dept_key FROM cs_review_departments WHERE review_id = ${id} ORDER BY dept_key`).map((d) => d.deptKey);
      const curCc = await tx<{ deptKey: string; staffId: number }[]>`SELECT dept_key, staff_id FROM cs_review_cc_staff WHERE review_id = ${id} ORDER BY dept_key, staff_id`;
      const wantDepts = [...deptKeys].sort();
      const sameDeptsReplay = curDepts.length === wantDepts.length && curDepts.every((k, i) => k === wantDepts[i]);
      const resolvedReplay = await resolveCcStaff(tx, deptKeys, b.ccStaff, b.ccStaffIds);
      const sameCcReplay = ccStaffKey(curCc.map((x) => ({ deptKey: x.deptKey, staffId: Number(x.staffId) }))) === ccStaffKey(resolvedReplay.entries);
      if (!cur || cur.occurredOn !== b.occurredOn || cur.content !== b.content || cur.summary !== b.summary || !sameDeptsReplay || !sameCcReplay) {
        throw IDEMPOTENCY_CONFLICT();
      }
      return;
    }
    const [r] = await tx<{ status: CsStatus; occurredOn: string; deptKey: string; deptName: string; content: string; summary: string; version: number }[]>`
      SELECT status, occurred_on::text AS occurred_on, dept_key, dept_name, content, summary, version
      FROM cs_reviews WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!r) throw notFound('这条差评不存在');
    if (r.version !== b.version) throw conflict('VERSION_CONFLICT', '这条差评刚被别人更新过，请刷新后再改');
    if (r.status === 'closed') throw unprocessable('REVIEW_CLOSED', '已闭环的差评不能修改原始登记内容，请直接修改对客回复');

    const orgDepts = await tx<{ key: string; name: string }[]>`
      SELECT key, name FROM org_departments WHERE key IN ${tx(deptKeys)} AND key <> 'company'`;
    if (orgDepts.length !== deptKeys.length) throw unprocessable('DEPT_INVALID', '组织架构里没有所选的部门，请刷新后重选');
    const nameByKey = new Map(orgDepts.map((d) => [d.key, d.name]));
    const { entries: nextCcEntries, toRecipients } = await resolveCcStaff(tx, deptKeys, b.ccStaff, b.ccStaffIds);

    const prevDepts = (await tx<{ deptKey: string }[]>`SELECT dept_key FROM cs_review_departments WHERE review_id = ${id} ORDER BY dept_key`).map((d) => d.deptKey);
    const prevCcRows = await tx<{ deptKey: string; staffId: number }[]>`SELECT dept_key, staff_id FROM cs_review_cc_staff WHERE review_id = ${id} ORDER BY dept_key, staff_id`;
    const prevCc = prevCcRows.map((x) => ({ deptKey: x.deptKey, staffId: Number(x.staffId) }));
    const prevDeptSet = new Set(prevDepts);
    const prevCcStaffSet = new Set(prevCc.map((x) => x.staffId));
    const sameDepts = r.deptKey === deptKeys[0] && prevDepts.length === deptKeys.length && [...deptKeys].sort().every((k, i) => k === prevDepts[i]);
    const sameCc = ccStaffKey(prevCc) === ccStaffKey(nextCcEntries);
    if (r.occurredOn === b.occurredOn && r.content === b.content && r.summary === b.summary && sameDepts && sameCc && addImageIds.length === 0) {
      throw unprocessable('NO_CHANGE', '没有改动');
    }

    const existingImgs = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM oa_attachments WHERE ref_type = ${IMAGE_REF} AND ref_id = ${id}`;
    if ((existingImgs[0]?.n ?? 0) + addImageIds.length > CS_MAX_IMAGES) {
      throw unprocessable('ATTACHMENT_INVALID', `差评原始图片总共最多 ${CS_MAX_IMAGES} 张`);
    }

    const primaryKey = deptKeys[0]!;
    const primaryName = nameByKey.get(primaryKey)!;
    await tx`
      UPDATE cs_reviews
      SET occurred_on = ${b.occurredOn}, dept_key = ${primaryKey}, dept_name = ${primaryName},
          content = ${b.content}, summary = ${b.summary}, version = version + 1, updated_at = now()
      WHERE id = ${id}`;

    if (!sameDepts) {
      await tx`DELETE FROM cs_review_departments WHERE review_id = ${id}`;
      for (const key of deptKeys) {
        await tx`INSERT INTO cs_review_departments (review_id, dept_key, dept_name) VALUES (${id}, ${key}, ${nameByKey.get(key)!})`;
      }
    }
    if (!sameCc) {
      await tx`DELETE FROM cs_review_cc_staff WHERE review_id = ${id}`;
      for (const c of nextCcEntries) {
        await tx`INSERT INTO cs_review_cc_staff (review_id, dept_key, staff_id) VALUES (${id}, ${c.deptKey}, ${c.staffId})`;
      }
    }
    await bindImages(tx, actor, { type: IMAGE_REF, id }, addImageIds, '差评只能传图片');

    // 仅对新增的涉及部门负责人或新增勾选的抄送员工补发一次第 1 步抄送（触发占屏弹窗与站内通知）
    const addedDeptKeys = deptKeys.filter((k) => !prevDeptSet.has(k));
    const addedTo = toRecipients.filter((t) => !prevCcStaffSet.has(t.id));
    let sendId: number | null = null;
    if (addedDeptKeys.length || addedTo.length) {
      const send = await recordSend(tx, actor, {
        clientKey: b.clientKey,
        kind: 'edit',
        note: '修改差评补送',
        dueAt: null,
        reviews: [{ id, deptKeys: addedDeptKeys }],
        to: addedTo,
      });
      sendId = send.sendId;
      const deptNames = deptKeys.map((k) => nameByKey.get(k)!).join('、');
      await notifySend(tx, send, `${clip(deptNames, 30)}有一条差评待回复`, `${b.occurredOn}：${clip(b.content, 60)}`, [id], { toCanReply: true, ccCanReply: true });
    }

    const changeParts: string[] = [];
    if (r.occurredOn !== b.occurredOn) changeParts.push(`日期改为 ${b.occurredOn}`);
    if (!sameDepts) changeParts.push(`涉及部门改为 ${deptKeys.map((k) => nameByKey.get(k)!).join('、')}`);
    if (!sameCc) changeParts.push(`更新抄送员工（${nextCcEntries.length} 位）`);
    if (r.content !== b.content) changeParts.push('修改了差评内容');
    if (r.summary !== b.summary) changeParts.push('修改了问题总结');
    if (addImageIds.length) changeParts.push(`补充图片 ${addImageIds.length} 张`);
    await tx`
      INSERT INTO cs_review_events (review_id, client_key, kind, note, send_id, staff_id)
      VALUES (${id}, ${b.clientKey}, 'edit', ${changeParts.join('；') || '修改差评信息'}, ${sendId}, ${actor.id})`;
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'cs_review_edit',
      targetType: 'cs_review',
      targetId: id,
      detail: { depts: deptKeys, addedDeptKeys, ccStaffIds: nextCcEntries.map((c) => c.staffId), addImages: addImageIds.length },
      ip,
    });
  });
  return reviewDetail(deps.sql, actor, id);
}

// ───────────────────────── 写：大客户部审核 / 对客回复一步闭环 / 闭环后修改（拍板 3A + 4A） ─────────────────────────

const ReviewInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  version: z.number().int().positive(),
  status: z.enum(CS_STATUSES, '状态不正确'),
  note: z.string().trim().max(CS_MAX_NOTE, `对客回复最多 ${CS_MAX_NOTE} 个字`).default(''),
  ownerName: z.string().trim().max(CS_MAX_OWNER, `责任人最多 ${CS_MAX_OWNER} 个字`).default(''),
  ownerStaffIds: z.array(z.number().int().positive()).max(CS_MAX_OWNERS, `责任人最多选 ${CS_MAX_OWNERS} 位`).default([]),
  imageIds: z.array(z.number().int().positive()).max(CS_MAX_IMAGES, `最多 ${CS_MAX_IMAGES} 张图片`).default([]),
  /** 是否同步抄送通知涉及部门负责人（第 3 步闭环默认 true；已闭环后修改对客回复时可勾选/取消） */
  notifyHeads: z.boolean().default(true),
});

export async function updateReview(deps: Deps, actor: Actor, id: number, raw: unknown, ip?: string): Promise<CsReviewDetail> {
  const b = parse(ReviewInput, raw);
  const ownerStaffIds = [...new Set(b.ownerStaffIds)].sort((x, y) => x - y);
  const imageIds = [...new Set(b.imageIds)];
  if (b.status !== 'pending' && !b.note) throw unprocessable('NOTE_REQUIRED', '请填写对客回复');
  await deps.sql.begin(async (tx) => {
    await lockOpKey(tx, `cs_review:${b.clientKey}`);
    const [seen] = await tx<{ reviewId: number; status: CsStatus; note: string; ownerName: string; ownerStaffIds: (number | string)[] | null }[]>`
      SELECT review_id, status, note, owner_name, owner_staff_ids FROM cs_review_events WHERE client_key = ${b.clientKey} AND kind = 'review'`;
    if (seen) {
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
    const afterClose = r.status === 'closed';
    if (afterClose && b.status !== 'closed') {
      throw unprocessable('REVIEW_CLOSED', '已闭环的差评不能退回未闭环状态');
    }
    if (!afterClose && !canMoveStatus(r.status, b.status)) {
      throw unprocessable('STATUS_ORDER', `状态要按顺序向下推进：${CS_STATUS_LABELS[r.status]}不能退回${CS_STATUS_LABELS[b.status]}`);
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

    let sendId: number | null = null;
    if (b.notifyHeads) {
      const send = await recordSend(tx, actor, {
        clientKey: b.clientKey,
        kind: 'review',
        note: '',
        dueAt: null,
        reviews: [{ id, deptKeys }],
        to: selectedOwners.map((o) => ({ id: o.id, name: o.name })),
      });
      sendId = send.sendId;
      const title = afterClose
        ? `${clip(deptNames, 30)}的对客回复已修改`
        : b.status === 'closed'
          ? `${clip(deptNames, 30)}的差评已闭环`
          : `${clip(deptNames, 30)}的差评：${CS_STATUS_LABELS[b.status]}`;
      const noticeBody =
        [resolvedOwnerName ? `责任人：${resolvedOwnerName}` : '', b.note ? `对客回复：${clip(b.note, 80)}` : '', imageIds.length ? `附图 ${imageIds.length} 张` : ''].filter(Boolean).join(' · ') ||
        '对客回复已更新';
      // 拍板 5A：第 3 步闭环与闭环后修改仅发站内消息回执，不触发占屏弹窗
      await notifySend(tx, send, title, noticeBody, [id], { toCanReply: false, ccCanReply: b.status !== 'closed' });
    }

    const [ev] = await tx<{ id: number }[]>`
      INSERT INTO cs_review_events (review_id, client_key, kind, status, note, owner_name, owner_staff_ids, send_id, staff_id)
      VALUES (${id}, ${b.clientKey}, 'review', ${b.status}, ${b.note}, ${resolvedOwnerName}, ${ownerStaffIds}, ${sendId}, ${actor.id})
      RETURNING id`;
    await bindEventImages(tx, actor, Number(ev!.id), imageIds);
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'cs_review_update',
      targetType: 'cs_review',
      targetId: id,
      detail: { from: r.status, to: b.status, afterClose, notifyHeads: b.notifyHeads, ownerStaffIds, images: imageIds.length },
      ip,
    });
  });
  return reviewDetail(deps.sql, actor, id);
}

const IdsInput = z.array(z.number().int().positive()).min(1, '请先勾选差评').max(CS_MAX_BATCH, `一次最多 ${CS_MAX_BATCH} 条`);
const BatchCloseInput = z.object({ clientKey: z.uuid('操作编号不正确'), ids: IdsInput });

/** 批量闭环（拍板 3A 适配一步闭环）：所有未闭环的均可一步闭环，跳过已闭环或不存在的；一个编号一次发送 */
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
      else targetRows.push({ id: Number(r.id), deptKey: r.deptKey, deptName: r.deptName });
    }
    if (!targetRows.length) throw unprocessable('NOTHING_TO_CLOSE', '所选差评都已闭环');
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
      { toCanReply: false, ccCanReply: false },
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
      to: staff.map((s) => ({ id: s.id, name: s.name })),
    });
    for (const r of rows) {
      await tx`INSERT INTO cs_review_events (review_id, client_key, kind, note, send_id, staff_id) VALUES (${r.id}, ${b.clientKey}, 'forward', ${b.note}, ${send.sendId}, ${actor.id})`;
    }
    const deptNames = [...new Set(rows.flatMap((r) => deptsMap.get(Number(r.id))!.map((d) => d.name)))].join('、');
    const dueText = b.dueHours ? `请 ${b.dueHours} 小时内提交部门回复。` : '';
    await notifySend(
      tx,
      send,
      `转发差评 ${rows.length} 条：${clip(deptNames, 30)}`,
      `${b.note ? `${clip(b.note, 80)} ` : ''}${dueText}`.trim() || '请查看并提交部门回复',
      rows.map((r) => Number(r.id)),
      { toCanReply: false, ccCanReply: true },
    );
    await writeAudit(tx, { staffId: actor.id, action: 'cs_review_forward', targetType: 'cs_review_send', targetId: send.sendId, detail: { reviews: ids, to, dueHours: b.dueHours }, ip });
    return send.sendId;
  });
  const recipients = await recipientsOf(deps.sql, [sendId]);
  return { sendId, cc: (recipients.get(sendId) ?? []).filter((r) => r.role === 'cc') };
}

// ───────────────────────── 写：第二步 部门回复（拍板 1A + 2A + 5A） ─────────────────────────

const ReplyInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  note: z.string('请填写部门回复').trim().min(1, '请填写部门回复').max(CS_MAX_NOTE, `部门回复最多 ${CS_MAX_NOTE} 个字`),
  planDate: dateSchema('预计完成日期').nullable().default(null),
  imageIds: z.array(z.number().int().positive()).max(CS_MAX_IMAGES, `最多 ${CS_MAX_IMAGES} 张图片`).default([]),
  /** 第 2 步：部门回复时可选勾选涉及部门员工，一并抄送回大客户部（拍板 2A） */
  mentionStaffIds: z.array(z.number().int().positive()).max(CS_MAX_OWNERS, `最多勾选 ${CS_MAX_OWNERS} 位涉及员工`).default([]),
});

/** 部门回复（拍板 1A + 2A + 5A）：涉及部门现任负责人或登记/编辑时展开勾选抄送的员工均可回复；同部门任一人回复即算该部门已回复；自动抄送回大客户部（仅站内消息提示，不弹占屏弹窗） */
export async function replyReview(deps: Deps, actor: Actor, id: number, raw: unknown, ip?: string): Promise<CsReviewDetail> {
  await openForViewer(deps.sql, actor);
  const b = parse(ReplyInput, raw);
  const imageIds = [...new Set(b.imageIds)];
  const mentionStaffIds = [...new Set(b.mentionStaffIds)].sort((x, y) => x - y);
  await deps.sql.begin(async (tx) => {
    await lockOpKey(tx, `cs_review:${b.clientKey}`);
    const [seen] = await tx<{ reviewId: number; kind: string; note: string; planDate: string | null; ownerStaffIds: (number | string)[] | null }[]>`
      SELECT review_id, kind, note, plan_date::text AS plan_date, owner_staff_ids FROM cs_review_events WHERE client_key = ${b.clientKey}`;
    if (seen) {
      if (seen.kind !== 'reply' || Number(seen.reviewId) !== id || seen.note !== b.note || seen.planDate !== b.planDate || !sameIds(numArr(seen.ownerStaffIds), mentionStaffIds)) {
        throw IDEMPOTENCY_CONFLICT();
      }
      return;
    }
    const [r] = await tx<{ status: CsStatus; deptKey: string; deptName: string; createdBy: number }[]>`
      SELECT status, dept_key, dept_name, created_by FROM cs_reviews WHERE id = ${id} AND store_id = ${currentStoreId()} FOR SHARE`;
    if (!r) throw notFound('这条差评不存在');
    if (r.status === 'closed') throw unprocessable('REVIEW_CLOSED', '这条差评已经闭环，不用再回复');
    const reviewDepts = (await departmentsOfReviews(tx, [{ id, deptKey: r.deptKey, deptName: r.deptName }])).get(id)!;
    const [orgDepts, myCcRows] = await Promise.all([
      csDepartments(
        tx,
        reviewDepts.map((d) => d.key),
      ),
      tx<{ deptKey: string }[]>`SELECT dept_key FROM cs_review_cc_staff WHERE review_id = ${id} AND staff_id = ${actor.id}`,
    ]);
    const myCcDeptSet = new Set(myCcRows.map((x) => x.deptKey));
    const myDepts = reviewDepts.filter((d) => orgDepts.find((o) => o.key === d.key)?.head?.id === actor.id || myCcDeptSet.has(d.key));
    if (!myDepts.length) {
      const names = reviewDepts.map((d) => d.name).join('、');
      throw new AppError(403, 'NOT_DEPT_HEAD', `只有${names}的负责人或被抄送的部门员工能提交部门回复`);
    }
    const mentionedStaff = await assertActiveEmployees(tx, mentionStaffIds, 'OWNER_INVALID', '涉及员工要选在职员工，请刷新后重选');
    const mentionNames = mentionedStaff.length ? clip(mentionedStaff.map((s) => s.name).join('、'), CS_MAX_OWNER) : '';
    const [ev] = await tx<{ id: number }[]>`
      INSERT INTO cs_review_events (review_id, client_key, kind, note, owner_name, owner_staff_ids, plan_date, staff_id)
      VALUES (${id}, ${b.clientKey}, 'reply', ${b.note}, ${mentionNames}, ${mentionStaffIds}, ${b.planDate}, ${actor.id})
      RETURNING id`;
    const evId = Number(ev!.id);
    await bindEventImages(tx, actor, evId, imageIds);
    // 回复即视为已处理：同步把本人名下的抄送记录与关联站内通知标为已读并记留痕（不影响其他涉及部门负责人或同部门未读记录）
    await markReviewSeen(tx, actor, id, { action: 'rectify', ip });
    const myDeptNames = myDepts.map((d) => d.name).join('、');
    // 抄送回大客户部（仅站内消息提示，不触发占屏弹窗，拍板 2A + 5A）：大客户部负责人 + 原登记人 + 历史审核/转发/编辑经办人
    const [vipDept, handlers] = await Promise.all([
      csDepartments(tx, ['vip']),
      tx<{ staffId: number }[]>`
        SELECT DISTINCT staff_id FROM cs_review_events
        WHERE review_id = ${id} AND kind IN ('review', 'forward', 'edit')`,
    ]);
    const vipHeadId = vipDept[0]?.head?.id ?? null;
    const vipNotifyIds = [...new Set([Number(r.createdBy), ...(vipHeadId ? [vipHeadId] : []), ...handlers.map((h) => Number(h.staffId))])].filter((x) => x !== actor.id);
    const replySummary = [mentionNames ? `涉及员工：${mentionNames}` : '', clip(b.note, 80), imageIds.length ? `附图片 ${imageIds.length} 张` : ''].filter(Boolean).join(' · ');
    if (vipNotifyIds.length) {
      await notify(tx, vipNotifyIds, {
        kind: 'cs_review',
        title: `${clip(myDeptNames, 30)}提交了部门回复`,
        body: replySummary,
        link: `/admin/cs-reviews/review?review=${id}`,
        ref: { type: 'cs_review_reply_event', id: evId },
      });
    }
    // 若部门勾选了涉及员工，一并发送站内消息知会（仅站内提示，不弹占屏弹窗）
    const vipSet = new Set(vipNotifyIds);
    const mentionNotifyIds = mentionStaffIds.filter((x) => x !== actor.id && !vipSet.has(x));
    if (mentionNotifyIds.length) {
      await notify(tx, mentionNotifyIds, {
        kind: 'cs_review',
        title: `${clip(myDeptNames, 30)}的部门回复关联了你`,
        body: `${clip(b.note, 80)}（已同步抄送回大客户部审核）`,
        link: `/crm/cs-board?review=${id}`,
        ref: { type: 'cs_review_reply_mention', id: evId },
      });
    }
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'cs_review_reply',
      targetType: 'cs_review',
      targetId: id,
      detail: { planDate: b.planDate, depts: myDepts.map((d) => d.key), mentionStaffIds, images: imageIds.length },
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
  const [headCcsMap, ccStaffMap] = await Promise.all([headCcsOfReviews(db, ids, deptsMap), ccStaffOfReviews(db, ids, deptsMap)]);
  const tracksMap = await deptTracksOfReviews(db, rows, deptsMap, headCcsMap, orgDepts, ccStaffMap);
  const lines: (string | number)[][] = [['编号', '日期', '部门', '差评内容', '总结', '当前状态', '对客回复', '责任人', '登记人', '登记时间', '负责人抄送', '负责人看过', '抄送部门员工']];
  for (const r of rows) {
    const id = Number(r.id);
    const row = toRow(r, deptsMap.get(id)!, ccStaffMap.get(id) ?? [], headCcsMap.get(id) ?? [], tracksMap.get(id) ?? [], [], []);
    const ccNames = row.headCcs.length ? row.headCcs.map((c) => (c.hasHead ? `${c.deptName}:${c.name}` : `${c.deptName}:没有负责人`)).join('；') : '';
    const ccReads = row.headCcs.length ? row.headCcs.map((c) => (c.readAt ? '已读' : c.hasHead ? '未读' : '没有负责人')).join('；') : '';
    const ccStaffNames = row.ccStaff.length ? row.ccStaff.map((c) => `${c.deptName}:${c.name}`).join('；') : '';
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
      ccNames,
      ccReads,
      ccStaffNames,
    ]);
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
  app.post('/api/cs-reviews/:id/edit', { preHandler: guard(MANAGE) }, async (req) => editReview(deps, req.actor, parse(idParam, req.params).id, req.body, req.ip));
  app.post('/api/cs-reviews/:id/review', { preHandler: guard(MANAGE) }, async (req) => updateReview(deps, req.actor, parse(idParam, req.params).id, req.body, req.ip));
  app.post('/api/cs-reviews/batch-close', { preHandler: guard(MANAGE) }, async (req) => batchClose(deps, req.actor, req.body, req.ip));
  app.post('/api/cs-reviews/forward', { preHandler: guard(MANAGE) }, async (req) => forwardReviews(deps, req.actor, req.body, req.ip));
}
