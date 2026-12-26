// 业财法审批流的引擎（P01，docs/APPROVAL_V4.md 第 3 节）：排链、谁能审、同意 / 退回 / 驳回、自动跳过、知会、状态。
// 各批的业务单据（供应商入库、零星采购、合同、付款、报销、HR 批次……）都挂在 gf_docs 上，提交时把模板交给 submitFlow。
// 锁顺序：事项一行（gf_docs FOR UPDATE）→ 在审那一轮（gf_flows FOR UPDATE）。

import {
  GF_CC_ROLES,
  GF_CONTROL_FLAGS,
  GF_ROLE_SHORT,
  ccTargets,
  ccUrgent,
  deriveStatus,
  nodeLabel,
  identities,
  recusedOf,
  proxyFor,
  seatPool,
  seatsFor,
  seatsOf,
  mayConfirm,
  type DerivedStatus,
  type GfFlowStatus,
  type GfNode,
  type GfRole,
  type SeatContext,
} from '@shared/govflow';
import type { Db, Sql, Tx } from '../../db';
import type { Actor } from '../../lib/context';
import { dateIn, todayIn } from '../../lib/dates';
import { AppError, conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { nextDocNo } from '../../lib/tx';
import { notify } from '../oa/notifications';
import { withProxies } from './proxies';
import { assertNotPaused } from './holds';
import { policyFor, preparePlan, riskFlags } from './policy';
import { hashRequest } from '../../lib/idempotency';
import { assertNotFenced, lockOpKey } from '../../lib/fences';
import { erpOpAbandoned } from '../erp-ops';
import { DEFAULT_STORE_TIMEZONE } from '@shared/business-date';

export interface DocRow {
  id: number;
  bizNo: string;
  docType: string;
  title: string;
  entityId: number | null;
  departmentId: number | null;
  amountCents: number | null;
  flags: string[];
  performerId: number | null;
  subjectStaffId: number | null;
  createdBy: number;
  version: number;
  withdrawnAt: string | null;
  execStartedAt: string | null;
  completedAt: string | null;
  archivedAt: string | null;
  dueOn: string | null;
  backfillOpen: boolean;
  payload: Record<string, unknown>;
}

export interface FlowRow {
  id: number;
  docId: number;
  round: number;
  nodes: GfNode[];
  notes: string[];
  currentLevel: number;
  status: GfFlowStatus;
  submittedBy: number;
  /** 提交时的审批人快照（8.2.14，WB2）；旧单为空，实时取 */
  seatSnapshot: SeatSnapshot | null;
}

export interface SeatSnapshot {
  controlFlags?: string[];
  riskDigest?: string | null;
  homeDepartmentId?: number | null;
  homeHeadId?: number | null;
  policy?: import('@shared/govflow-control').PolicyView;
  ccRoles?: readonly GfRole[];
  members: Partial<Record<GfRole, number[]>>;
  deptHeadId: number | null;
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** gf_docs 整行（没给类型的查询读出来的）当事项用 */
export const docOf = (r: Record<string, unknown>) => r as unknown as DocRow;

// 47。内控裁决必须能锁住暂停中的原单。其余所有写入口在读到行锁后再检查内控状态。
export async function loadDoc(db: Db, id: number, lock: boolean | 'control' = false): Promise<DocRow> {
  const [r] = lock ? await db<DocRow[]>`SELECT * FROM gf_docs WHERE id = ${id} FOR UPDATE` : await db<DocRow[]>`SELECT * FROM gf_docs WHERE id = ${id}`;
  if (!r) throw notFound('没有这个事项');
  if (lock === true) await assertNotPaused(db, id);
  return r;
}

export async function latestFlow(db: Db, docId: number, lock = false): Promise<FlowRow | null> {
  const rows = lock
    ? await db<FlowRow[]>`SELECT * FROM gf_flows WHERE doc_id = ${docId} ORDER BY round DESC LIMIT 1 FOR UPDATE`
    : await db<FlowRow[]>`SELECT * FROM gf_flows WHERE doc_id = ${docId} ORDER BY round DESC LIMIT 1`;
  return rows[0] ?? null;
}

// ───────────────────────── 各类事项的钩子（P02 起） ─────────────────────────

/**
 * 业务单据挂在事项上，审批走到某一步时各自处理（供应商入库、SKU 建码、价格版本……）。都在同一个事务里调。
 *   · beforeApprove：同意前核对（例如董事长批 SKU 要逐个确认异常的那几个，extra 是页面带来的逐行结论）；
 *   · approved：整轮通过；ended：退回、驳回、撤回（业务单据回到可改 / 作废）；
 *   · ccRoles：通过后知会谁（不给就是董事长、业态总经理、财总、CFO）。
 */
export interface TypeHooks {
  /** 审批链模板（各类事项自己定；要读设置的可以是异步的） */
  template?: (doc: DocRow, db: Db) => GfNode[] | Promise<GfNode[]>;
  /** 店主改了这类事项的流程（8.2.15）也照样追加在最后的节点：零星采购超额的财总＋CFO 合并特批 */
  fixedNodes?: (doc: DocRow) => GfNode[];
  /** 这一轮的审批链是硬性规定、不随「流程与阈值」改（付款重新授权的部门负责人 → 财总 → CFO）：返回非空就只用它 */
  lockedNodes?: (doc: DocRow) => GfNode[] | null;
  beforeApprove?: (tx: Tx, doc: DocRow, flow: FlowRow, ctx: { level: number; final: boolean; actor: Actor; extra: unknown }) => Promise<void>;
  approved?: (tx: Tx, doc: DocRow, actor: Actor) => Promise<void>;
  ended?: (tx: Tx, doc: DocRow, outcome: 'returned' | 'rejected' | 'withdrawn', actor: Actor) => Promise<void>;
  ccRoles?: readonly GfRole[] | ((doc: DocRow) => readonly GfRole[]);
  /** 提交（含退回后再提交）前核对业务单据、把它改成审核中 */
  beforeSubmit?: (tx: Tx, doc: DocRow, actor: Actor) => Promise<void>;
  /** 推进执行前（开始执行 / 完成 / 归档）：合同签署前核对类型确认与供应商入库，用印后定归档期限 */
  beforeExecute?: (tx: Tx, doc: DocRow, step: 'start' | 'complete' | 'archive', actor: Actor) => Promise<void>;
  /** 推进执行的人：默认发起人或履约执行人；用印证照由章证管理员 */
  executor?: 'owner_or_performer' | 'seal_keeper';
}
const HOOKS = new Map<string, TypeHooks>();
export function registerHooks(docType: string, hooks: TypeHooks) {
  HOOKS.set(docType, hooks);
}
export const hooksOf = (docType: string): TypeHooks => HOOKS.get(docType) ?? {};

// ───────────────────────── 店主改的流程（8.2.15） ─────────────────────────

export interface FlowConfigRow {
  version: number;
  enabled: boolean;
  nodes: GfNode[] | null;
  ccRoles: GfRole[] | null;
  note: string;
  createdBy: number;
  createdAt: Date;
}

/** 这类事项现在生效的自定义流程：最新的一版，清除了的（enabled = false）返回空，用内置的 */
export async function activeFlowConfig(db: Db, docType: string): Promise<FlowConfigRow | null> {
  const [r] = await db<FlowConfigRow[]>`
    SELECT version, enabled, nodes, cc_roles, note, created_by, created_at FROM gf_flow_configs WHERE doc_type = ${docType} ORDER BY version DESC LIMIT 1`;
  return r && r.enabled ? { ...r, createdBy: Number(r.createdBy) } : null;
}

/** 通过后知会谁：店主设了知会角色的按设的，否则按这类事项自己的，都没有的是董事长、业态总经理、财总、CFO */
export async function ccRolesFor(db: Db, doc: DocRow): Promise<readonly GfRole[] | undefined> {
  const cfg = await activeFlowConfig(db, doc.docType);
  if (cfg?.ccRoles) return cfg.ccRoles;
  const hooks = hooksOf(doc.docType);
  return typeof hooks.ccRoles === 'function' ? hooks.ccRoles(doc) : hooks.ccRoles;
}

// ───────────────────────── 角色与部门负责人 ─────────────────────────

// ───────────────────────── 授权按 主体、部门、岗位、期限 解析（业财法 V2.0 第 1 批，问题 1） ─────────────────────────

/** 门店时区（注册路由时设）：授权有效期按门店日期算 */
let GF_TZ = DEFAULT_STORE_TIMEZONE;
export const setGfTimezone = (tz: string) => {
  GF_TZ = tz;
};
export const gfToday = () => todayIn(GF_TZ);

/** 从今天往前 back 天起的法定假日与调休上班日：算工作日期限用（门店的今天，不用数据库会话时区的 current_date，docs/CONVENTIONS.md 第 7 节） */
export async function holidaysSince(db: Db, back: number): Promise<Map<string, 'holiday' | 'workday'>> {
  const rows = await db<{ day: string; kind: 'holiday' | 'workday' }[]>`SELECT day::text AS day, kind FROM oa_holidays WHERE day >= ${gfToday()}::date - ${back}::int`;
  return new Map(rows.map((r) => [r.day, r.kind]));
}

/**
 * 一条授权今天算不算数（m = gf_role_members，s = staff）：账号在用；在有效期内（门店日期，两头都含）；
 * 限定了岗位的，这个人现在还在这个岗位（换岗自动失效）。撤销另外看（在途单按快照，见 seatContext）。
 */
const grantInForce = (db: Db, day: string) =>
  db`s.active AND (m.valid_from IS NULL OR m.valid_from <= ${day}::date) AND (m.valid_until IS NULL OR m.valid_until >= ${day}::date)
     AND (m.position IS NULL OR m.position = s.position)`;
/** 授权管不管这张单：经营主体、费用承担部门对得上（授权上空 = 全部） */
const grantCovers = (db: Db, entityId: number | null, departmentId: number | null) =>
  db`(m.entity_id IS NULL OR m.entity_id = ${entityId}) AND (m.department_id IS NULL OR m.department_id = ${departmentId})`;

/**
 * 各角色现在有效授权的账号：没撤销、今天在有效期内、岗位对得上，并且管得到这张单的经营主体与费用承担部门。
 * 没有匹配的就是没有（排链时报 GF_NO_APPROVER 拦下），不拿店主或管理员顶替。
 */
export async function loadMembers(db: Db, entityId: number | null, departmentId: number | null = null, day = gfToday()): Promise<Partial<Record<GfRole, number[]>>> {
  const rows = await db<{ role: GfRole; staffId: number }[]>`
    SELECT DISTINCT m.role, m.staff_id FROM gf_role_members m JOIN staff s ON s.id = m.staff_id
    WHERE m.revoked_at IS NULL AND ${grantInForce(db, day)} AND ${grantCovers(db, entityId, departmentId)}
    ORDER BY m.role, m.staff_id`;
  const out: Partial<Record<GfRole, number[]>> = {};
  for (const r of rows) (out[r.role] ??= []).push(Number(r.staffId));
  return out;
}

/**
 * 这个人今天有效的角色。给了 scope（办某一张单：出纳付款、财总冲正、发起重新授权……）时只认管得到这张单的经营主体与费用承担部门的授权；
 * 不给 scope（全局的事：看全公司、导出、证照台账、按角色显示菜单）时只认不限部门的授权——限定了部门的授权不能当全局角色用（业财法 V2.0 第 1 批）。
 */
export async function rolesOf(db: Db, staffId: number, day = gfToday(), scope?: { entityId?: number | null; departmentId: number | null }): Promise<GfRole[]> {
  // 只给部门（部门额度、差旅批复这类不分经营主体的事）时不看经营主体
  const covers = !scope
    ? db`m.department_id IS NULL`
    : scope.entityId === undefined
      ? db`(m.department_id IS NULL OR m.department_id = ${scope.departmentId})`
      : grantCovers(db, scope.entityId, scope.departmentId);
  const rows = await db<{ role: GfRole }[]>`
    SELECT DISTINCT m.role FROM gf_role_members m JOIN staff s ON s.id = m.staff_id
    WHERE m.staff_id = ${staffId} AND m.revoked_at IS NULL AND ${grantInForce(db, day)} AND ${covers}
    ORDER BY m.role`;
  return rows.map((r) => r.role);
}

/** 办某一张单时的角色范围 */
export const docScope = (doc: Pick<DocRow, 'entityId' | 'departmentId'>) => ({ entityId: doc.entityId, departmentId: doc.departmentId });

/**
 * 快照里的人今天还有没有这个角色的有效授权（在途单用）：提交以后撤销、被替换的照旧算（WB2，改映射不影响在途单），
 * 但授权到期了、换了岗位的不再算（授权按期限、岗位解析）。返回「角色:人」的集合。
 */
async function snapshotStillInForce(db: Db, flowId: number, ids: number[], entityId: number | null, departmentId: number | null, day: string): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await db<{ role: GfRole; staffId: number }[]>`
    SELECT DISTINCT m.role, m.staff_id FROM gf_role_members m JOIN staff s ON s.id = m.staff_id
    WHERE m.staff_id IN ${db(ids)} AND ${grantInForce(db, day)} AND ${grantCovers(db, entityId, departmentId)}
      AND (m.revoked_at IS NULL OR m.revoked_at > (SELECT submitted_at FROM gf_flows WHERE id = ${flowId}))`;
  return new Set(rows.map((r) => `${r.role}:${Number(r.staffId)}`));
}

export async function deptHeadOf(db: Db, departmentId: number | null): Promise<number | null> {
  if (departmentId === null) return null;
  const [d] = await db<{ headId: number | null }[]>`
    SELECT d.head_id FROM departments d LEFT JOIN staff s ON s.id = d.head_id WHERE d.id = ${departmentId} AND d.active AND (d.head_id IS NULL OR s.active)`;
  return num(d?.headId);
}

/**
 * 这一轮各席谁能坐（8.2.14，WB2 方案 A）：按提交时的快照，改角色映射不影响在途单。
 * 快照里的人停用了（离职）：这一席没有在用的人时，改按现在的映射取，免得单子卡死；旧单没有快照的照旧实时取。
 */
export async function seatContext(db: Db, doc: DocRow, flow: FlowRow): Promise<SeatContext> {
  const day = gfToday();
  const live = await loadMembers(db, doc.entityId, doc.departmentId, day);
  const liveHead = await deptHeadOf(db, doc.departmentId);
  const snap = flow.seatSnapshot;
  let members = live;
  let deptHeadId = liveHead;
  if (snap) {
    const ids = [...new Set([...Object.values(snap.members).flat(), ...(snap.deptHeadId ? [snap.deptHeadId] : [])])].map(Number);
    const active = new Set(ids.length ? (await db<{ id: number }[]>`SELECT id FROM staff WHERE id IN ${db(ids)} AND active`).map((r) => Number(r.id)) : []);
    // 授权到期、换了岗位的（业财法 V2.0 第 1 批）：快照里也不再算
    const inForce = await snapshotStillInForce(db, flow.id, [...active], doc.entityId, doc.departmentId, day);
    members = {};
    for (const role of new Set([...Object.keys(snap.members), ...Object.keys(live)]) as Set<GfRole>) {
      const kept = (snap.members[role] ?? []).map(Number).filter((id) => active.has(id) && inForce.has(`${role}:${id}`));
      // WB2 普通审核保留原快照。新单特批、终审及内控须仍有直接授权。
      const sensitive = role === 'internal_control' || flow.nodes.some((n) => (n.serialSpecial || n.stage === 'special' || n.stage === 'final') && seatsOf(n).includes(role));
      const current = sensitive && snap.policy ? kept.filter((id) => live[role]?.includes(id)) : kept;
      members[role] = current.length ? current : (live[role] ?? []);
    }
    deptHeadId = snap.deptHeadId && active.has(Number(snap.deptHeadId)) ? Number(snap.deptHeadId) : liveHead;
  }
  const signers = await db<{ actorId: number; principalId: number | null; level: number; seat: string }[]>`
    SELECT a.actor_id,m.staff_id AS principal_id,a.level,a.seat FROM gf_flow_actions a
    LEFT JOIN gf_role_proxies p ON p.id=a.proxy_id LEFT JOIN gf_role_members m ON m.id=p.member_id
    WHERE a.flow_id=${flow.id} AND (a.action='approve' OR (a.action='skip' AND a.seat='internal_control'))
    UNION ALL SELECT actor_id,NULL::bigint,level,'internal_control' FROM gf_control_events WHERE flow_id=${flow.id}
      AND action IN ('pause','hard','return','verify')`;
  const both = (r: (typeof signers)[number]) => [Number(r.actorId), ...(r.principalId ? [Number(r.principalId)] : [])];
  const homeHeadId = snap?.homeDepartmentId && flow.nodes.some((n) => n.homeHead) ? await deptHeadOf(db, snap.homeDepartmentId) : null;
  if (snap?.policy && flow.nodes.some((n) => n.serialSpecial)) deptHeadId = liveHead;
  const withAgents = await withProxies(
    db,
    {
      specialSigners: signers.filter((r) => r.seat !== 'internal_control' && flow.nodes[Number(r.level) - 1]?.serialSpecial).flatMap(both),
      controlSigners: signers.filter((r) => r.seat === 'internal_control').flatMap(both),
      finalSigners: signers.filter((r) => r.seat !== 'internal_control' && flow.nodes[Number(r.level) - 1]?.stage === 'final').flatMap(both),
      otherSigners: signers.filter((r) => r.seat !== 'internal_control').flatMap(both),
      members,
      deptHeadId,
      homeHeadId,
      performerId: doc.performerId && members.performer?.includes(doc.performerId) ? doc.performerId : null,
      submittedBy: flow.submittedBy,
      subjectStaffId: doc.subjectStaffId,
      initiatorId: doc.createdBy,
    },
    doc,
    day,
  );
  if (flow.status === 'pending') reserveControl(flow.nodes.slice(flow.currentLevel - 1), withAgents);
  return withAgents;
}

// ───────────────────────── 新建事项 ─────────────────────────

export interface NewDoc {
  docType: string;
  title: string;
  note?: string;
  entityId?: number | null;
  departmentId?: number | null;
  amountCents?: number | null;
  payload?: Record<string, unknown>;
  flags?: readonly string[];
  performerId?: number | null;
  subjectStaffId?: number | null;
  relatedDocId?: number | null;
  clientKey: string;
  requestHash: string;
  dueOn?: string | null;
}

/** 写一行事项（业务编号 YCF…，各类事项共用）；调用方已核对过操作编号没用过 */
export async function insertDoc(tx: Tx, input: NewDoc, actor: Actor, today: string): Promise<number> {
  // 发起（合同、付款、报销、出差、招待、HR 批次……都走这里）：页面或小程序确认作废过的编号不再建（8.2.46，员工小程序线要的「确认作废」）
  await assertNotFenced(tx, input.clientKey, 'gf_create', erpOpAbandoned);
  if (input.relatedDocId) await assertNotPaused(tx, input.relatedDocId);
  const flags = await riskFlags(tx, { docType: input.docType, payload: input.payload ?? {}, flags: [...(input.flags ?? [])] });
  const bizNo = await nextDocNo(tx, 'gf_doc', 'YCF', today);
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO gf_docs (biz_no, doc_type, title, note, entity_id, department_id, amount_cents, payload, flags, performer_id, subject_staff_id,
                         related_doc_id, client_key, request_hash, created_by, due_on)
    VALUES (${bizNo}, ${input.docType}, ${input.title}, ${input.note ?? ''}, ${input.entityId ?? null}, ${input.departmentId ?? null}, ${input.amountCents ?? null},
            ${tx.json((input.payload ?? {}) as never)}, ${flags}, ${input.performerId ?? null}, ${input.subjectStaffId ?? null},
            ${input.relatedDocId ?? null}, ${input.clientKey}, ${input.requestHash}, ${actor.id}, ${input.dueOn ?? null})
    RETURNING id`;
  return Number(row!.id);
}

// ───────────────────────── 提交 ─────────────────────────

/** 这一级已经出过结论的席位（同意或自动跳过） */
async function filledSeats(db: Db, flowId: number, level: number): Promise<{ seats: Set<string>; people: Set<number> }> {
  const rows = await db<{ seat: string; actorId: number; principalId: number | null; action: string }[]>`
    SELECT a.seat, a.actor_id, a.action,m.staff_id AS principal_id FROM gf_flow_actions a
    LEFT JOIN gf_role_proxies p ON p.id=a.proxy_id LEFT JOIN gf_role_members m ON m.id=p.member_id
    WHERE a.flow_id = ${flowId} AND a.level = ${level} AND a.action IN ('approve', 'skip')`;
  return {
    seats: new Set(rows.map((r) => r.seat)),
    people: new Set(rows.filter((r) => r.action === 'approve').flatMap((r) => [Number(r.actorId), ...(r.principalId ? [Number(r.principalId)] : [])])),
  };
}

// 47 只沿用本单原内控本人已签的无异议。异议、退回补件和裁决记录均不自动折算为批准。
async function priorControl(tx: Tx, doc: DocRow, flow: FlowRow, node: GfNode) {
  const digest = flow.seatSnapshot?.riskDigest;
  if (!digest || flow.round < 2 || node.kind !== 'role' || node.role !== 'internal_control' || node.stage !== 'review') return;
  const [previous] = await tx`SELECT f.round,a.actor_id FROM gf_flows f JOIN gf_flow_actions a ON a.flow_id=f.id
    WHERE f.doc_id=${doc.id} AND f.round<${flow.round} AND f.status='returned' AND f.seat_snapshot->>'riskDigest'=${digest}
    AND a.action='approve' AND a.seat='internal_control' AND NOT EXISTS (
      SELECT 1 FROM gf_flows later WHERE later.doc_id=f.doc_id AND later.round>=f.round AND
      (later.seat_snapshot->>'riskDigest' IS DISTINCT FROM ${digest} OR EXISTS(SELECT 1 FROM gf_control_events e WHERE e.flow_id=later.id))
    ) ORDER BY f.round DESC LIMIT 1`;
  if (!previous) return;
  const current = await seatContext(tx, doc, flow);
  if (!seatsFor(node, Number(previous.actorId), current).includes('internal_control')) return;
  return { id: Number(previous.actorId), round: previous.round };
}

/**
 * 自动跳过（记一条 skip，不算谁同意）：部门负责人一级、履约执行人一级由本人发起的视同已确认（负责人自己发起、自己就是履约执行人）。
 * 返回审批是不是走完了。
 */
async function advance(tx: Tx, doc: DocRow, flow: FlowRow, ctx: SeatContext, actorId: number, from = flow.currentLevel): Promise<'pending' | 'approved'> {
  // stored：库里现在记的级别（同意以后调用方从下一级开始找，库里还是原来那一级）
  const stored = flow.currentLevel;
  let level = from;
  for (;;) {
    const node = flow.nodes[level - 1];
    if (!node) {
      await tx`UPDATE gf_flows SET status = 'approved', current_level = ${flow.nodes.length}, finished_at = now(), finished_by = ${actorId} WHERE id = ${flow.id}`;
      return 'approved';
    }
    const { seats } = await filledSeats(tx, flow.id, level);
    for (const seat of seatsOf(node)) {
      if (seats.has(seat)) continue;
      const prior = seat === 'internal_control' ? await priorControl(tx, doc, flow, node) : undefined;
      if (prior) {
        await tx`INSERT INTO gf_flow_actions(flow_id,level,action,seat,actor_id,comment,request_hash)
        VALUES(${flow.id},${level},'skip',${seat},${prior.id},${'风险及依据未变，引用第 ' + prior.round + ' 轮内控无异议结论'},${flow.seatSnapshot!.riskDigest!})`;
        seats.add(seat);
      } else if (mayConfirm(node, seat, ctx)) {
        await tx`
          INSERT INTO gf_flow_actions (flow_id, level, action, seat, actor_id, comment)
          VALUES (${flow.id}, ${level}, 'skip', ${seat}, ${flow.submittedBy}, ${seat === 'dept_head' ? '部门负责人本人发起，视同已确认' : '履约执行人本人发起，视同已确认'})`;
        seats.add(seat);
      }
    }
    if (seatsOf(node).every((s) => seats.has(s))) {
      level += 1;
      continue;
    }
    if (level !== stored) await tx`UPDATE gf_flows SET current_level = ${level}, level_started_at = now() WHERE id = ${flow.id}`;
    flow.currentLevel = level;
    return 'pending';
  }
}

/** 当前这一级还没出结论的席位，各自现在谁能坐 */
export async function waitingSeats(db: Db, doc: DocRow, flow: FlowRow, ctx?: SeatContext) {
  const c = ctx ?? (await seatContext(db, doc, flow));
  const node = flow.nodes[flow.currentLevel - 1]!;
  const { seats, people } = await filledSeats(db, flow.id, flow.currentLevel);
  const out: { seat: string; staffIds: number[] }[] = [];
  for (const seat of seatsOf(node)) {
    if (seats.has(seat)) continue;
    const pool = seatPool(node, seat, c);
    out.push({ seat, staffIds: pool.filter((id) => identities(c, seat, id).every((i) => !people.has(i)) && seatsFor(node, id, c).includes(seat as never)) });
  }
  return out;
}

export const seatLabel = (seat: string) => (seat === 'dept_head' ? '部门负责人' : seat === 'performer' ? '内部履约执行人' : (GF_ROLE_SHORT[seat as GfRole] ?? seat));

/** 提醒当前这一级能审的人 */
export async function notifyTodo(tx: Tx, doc: DocRow, flow: FlowRow, ctx: SeatContext) {
  const waiting = await waitingSeats(tx, doc, flow, ctx);
  const ids = [...new Set(waiting.flatMap((w) => w.staffIds))];
  await notify(tx, ids, {
    kind: 'approval_todo',
    title: `业财法待审：${doc.title}`,
    body: `${doc.bizNo} 第 ${flow.currentLevel} 级（${nodeLabel(flow.nodes[flow.currentLevel - 1]!)}）等你审批${flow.seatSnapshot?.policy ? ' · 适用版本 ' + flow.seatSnapshot.policy.version : ''}`,
    link: `/oa/gov/${doc.id}`,
    ref: { type: 'gf_doc', id: doc.id },
  });
}

// 内控与原审批分离。兼职的内控只能在其他必审都有替补时办理；唯一可用的内控不能先签其他岗位。
export function reserveControl(nodes: readonly GfNode[], ctx: SeatContext) {
  const ic = nodes.find((n) => n.kind === 'role' && n.role === 'internal_control');
  if (!ic) return;
  const others = nodes.filter((n) => n !== ic);
  if (approverProblems(others, ctx).length) return;
  const eligible = (ctx.members.internal_control ?? []).filter((id) => {
    if (!seatsFor(ic, id, ctx).includes('internal_control')) return false;
    const trial = { ...ctx, controlSigners: [...(ctx.controlSigners ?? []), id] };
    return !approverProblems(others, trial).length;
  });
  ctx.members = { ...ctx.members, internal_control: eligible };
  if (eligible.length === 1) ctx.reservedControlId = eligible[0];
}

export interface ApproverProblem {
  code: 'GF_NO_APPROVER' | 'GF_COSIGN_SAME';
  message: string;
  seat?: string;
}

/**
 * 一级里每一席都要不同的人坐（同意时一个人在一级里只坐一席）：按「席位 → 能坐的人」求最多能同时坐满几席（二分图最大匹配，增广路）。
 * 只看候选人并集的人数不够：财务、法务都只有甲、人事有乙丙时并集三人，但财务、法务坐不满（8.2.15）。
 */
export function maxDistinctSeats(pools: readonly (readonly number[])[]): number {
  const holder = new Map<number, number>(); // 人 → 坐的席位下标
  const tryAssign = (seat: number, seen: Set<number>): boolean => {
    for (const id of pools[seat]!) {
      if (seen.has(id)) continue;
      seen.add(id);
      const other = holder.get(id);
      if (other === undefined || tryAssign(other, seen)) {
        holder.set(id, seat);
        return true;
      }
    }
    return false;
  };
  let filled = 0;
  for (let i = 0; i < pools.length; i += 1) if (tryAssign(i, new Set())) filled += 1;
  return filled;
}

/**
 * 排好的链里哪几级现在没人能审（回避以后）：提交时拿第一条报错（GF_NO_APPROVER / GF_COSIGN_SAME），
 * 「流程与阈值 → 试算」全部列出来当提示（8.2.15）。部门负责人、履约执行人本人发起的那一级视同已确认，不算。
 */
export function approverProblems(nodes: readonly GfNode[], ctx: SeatContext): ApproverProblem[] {
  const out: ApproverProblem[] = [];
  const finals = nodes.filter((n) => n.stage === 'final');
  if (finals.length > 1) {
    const pools = finals.flatMap((node) =>
      seatsOf(node).map((seat) =>
        seatPool(node, seat, ctx)
          .filter((id) => seatsFor(node, id, ctx).includes(seat))
          .map((id) => proxyFor(ctx, seat, id)?.principalId ?? id),
      ),
    );
    if (maxDistinctSeats(pools) < pools.length) out.push({ code: 'GF_COSIGN_SAME', message: '多级终审必须有不同的有效授权人，不能由同一人或其代理重复审批' });
  }
  for (const node of nodes) {
    for (const seat of seatsOf(node)) {
      if (mayConfirm(node, seat, ctx)) continue;
      const pool = seatPool(node, seat, ctx);
      if (!pool.some((id) => seatsFor(node, id, ctx).includes(seat as never))) {
        out.push({
          code: 'GF_NO_APPROVER',
          message: node.serialSpecial
            ? '无法安排三名独立审批人。请核对部门负责人、财总和 CFO 的授权，发起人、提交人和事项本人须回避。'
            : `「${seatLabel(seat)}」现在没有可以审批的人（没有配角色或都要回避），请店主在「业财法 → 角色映射」里配好再提交`,
          seat,
        });
      }
    }
    // 会签 / 并行分审要不同的人坐每一席
    if (node.kind === 'all') {
      // 代理与原授权只提供一个独立席位，不能把两人算成两份授权。
      const pools = node.roles.map((r) =>
        seatPool(node, r, ctx)
          .filter((id) => seatsFor(node, id, ctx).includes(r))
          .map((id) => proxyFor(ctx, r, id)?.principalId ?? id),
      );
      if (maxDistinctSeats(pools) < node.roles.length) out.push({ code: 'GF_COSIGN_SAME', message: `「${nodeLabel(node)}」要 ${node.roles.length} 个不同的人审批，现在配的人不够` });
    }
  }
  return out;
}

/**
 * 提交（或退回后再提交）：按模板排链、开新一轮。调用方已锁住事项一行、核对过是提交人本人。
 * 驳回的不能再提交（驳回 = 不通过，要重新发起）；撤回的不能再提交；在审的不能重复提交。
 */
/** 这个事项有没有哪一轮审批通过过（付款重新授权被退回、驳回时，原来的授权仍在：照旧占合同、特批、发票） */
export async function everApproved(db: Db, docId: number): Promise<boolean> {
  const [r] = await db`SELECT 1 FROM gf_flows WHERE doc_id = ${docId} AND status = 'approved' LIMIT 1`;
  return !!r;
}

export async function submitFlow(tx: Tx, doc: DocRow, template: GfNode[], actor: Actor, opts: { reauthorize?: boolean; wechatEvidence?: boolean } = {}): Promise<FlowRow> {
  await assertNotPaused(tx, doc.id);
  if (doc.withdrawnAt) throw conflict('GF_WITHDRAWN', '这个事项已撤回，不能再提交');
  const last = await latestFlow(tx, doc.id, true);
  if (last?.status === 'pending') throw conflict('GF_PENDING', '这个事项正在审批，不用重复提交');
  // 重新授权（业财法 V2.0 第 1 批：付款换户以后旧授权失效）：在审批通过过的事项上开新一轮（重新授权被退回、驳回以后也可以再发起），只给调用方在核对过原因以后用
  if (opts.reauthorize) {
    if (!(await everApproved(tx, doc.id))) throw conflict('GF_STEP', '审批通过以后才需要重新授权');
  } else {
    if (last?.status === 'approved') throw conflict('GF_APPROVED', '这个事项已经审批通过');
    if (last?.status === 'rejected') throw conflict('GF_REJECTED', '这个事项已被驳回（不通过），要重新发起一个事项');
  }
  const locked = hooksOf(doc.docType).lockedNodes?.(doc) ?? null;
  if (locked) template = locked;
  await hooksOf(doc.docType).beforeSubmit?.(tx, doc, actor);
  const members = await loadMembers(tx, doc.entityId, doc.departmentId);
  const deptHeadId = await deptHeadOf(tx, doc.departmentId);
  if (template.some((n) => n.kind === 'dept_head') && deptHeadId === null) {
    throw unprocessable('GF_NO_DEPT_HEAD', '费用承担部门还没有设负责人（或负责人已停用），请先在组织架构里设好部门负责人');
  }
  if (template.some((n) => n.kind === 'performer') && doc.performerId === null) {
    throw unprocessable('GF_NO_PERFORMER', '合同类事项要先选内部履约执行人');
  }
  const day = gfToday();
  const { plan, ctx, warnings, homeDepartmentId, flags } = await preparePlan(
    tx,
    doc,
    template,
    { members, deptHeadId, performerId: doc.performerId, submittedBy: actor.id, subjectStaffId: doc.subjectStaffId, initiatorId: doc.createdBy },
    day,
  );
  if (warnings.length) throw unprocessable('GF_NO_DEPT_HEAD', warnings[0]!);
  if (plan.nodes.some((n) => n.kind === 'performer') && (!doc.performerId || !members.performer?.includes(doc.performerId))) throw unprocessable('GF_PERFORMER_ROLE', '履约执行人没有适用授权');
  reserveControl(plan.nodes, ctx);
  const problem = approverProblems(plan.nodes, ctx)[0];
  if (problem) throw unprocessable(problem.code, problem.message, problem.seat ? { seat: problem.seat } : undefined);
  const round = (last?.round ?? 0) + 1;
  // 用的是店主设置的哪一版流程（8.2.15；内置的为空），写在这一轮上：之后再改流程不影响这一轮
  const cfg = locked ? null : await activeFlowConfig(tx, doc.docType);
  const configVersion = cfg?.nodes ? cfg.version : null;
  if (configVersion !== null) plan.notes.unshift(`按「流程与阈值」里设置的流程（第 ${configVersion} 版）`);
  const snapshot = await policyFor(tx, doc, plan.nodes, flags, cfg?.version ?? null, day, await ccRolesFor(tx, doc));
  const [row] = await tx<FlowRow[]>`
    INSERT INTO gf_flows (doc_id, round, nodes, notes, submitted_by, seat_snapshot, config_version)
    VALUES (${doc.id}, ${round}, ${tx.json(plan.nodes as never)}, ${plan.notes}, ${actor.id}, ${tx.json({ members, deptHeadId, homeDepartmentId, homeHeadId: ctx.homeHeadId, ...snapshot } as never)}, ${configVersion})
    RETURNING *`;
  const flow = row!;
  const r = await advance(tx, doc, flow, ctx, actor.id);
  if (r === 'approved') await onApproved(tx, doc, flow, actor);
  else if (!opts.wechatEvidence) await notifyTodo(tx, doc, flow, ctx);
  return flow;
}

// ───────────────────────── 同意、退回、驳回 ─────────────────────────

export type ActKind = 'approve' | 'return' | 'reject';

/**
 * 审当前这一级。approve：坐上自己能坐、还空着的一席（会签里一个人只坐一席），席位都齐了进下一级；
 * return：退回提交人改了再交；reject：驳回（不通过，会签任一人不同意即不通过）。调用方已锁住事项一行。
 */
export async function actFlow(tx: Tx, doc: DocRow, actor: Actor, input: { flowId?: number; action: ActKind; level: number; comment: string; clientKey: string; extra?: unknown }) {
  // 同一编号原样重提拿回「已办过」；编号用在了别的事项、别的动作上拒绝（锁里核对内容，2026-12-09 同类排查）
  await lockOpKey(tx, input.clientKey);
  const requestHash = hashRequest({ ...input, clientKey: undefined });
  const [done] = await tx<{ docId: number; level: number; action: string; actorId: number; comment: string; requestHash: string | null }[]>`
    SELECT f.doc_id, a.level, a.action, a.actor_id, a.comment,a.request_hash FROM gf_flow_actions a JOIN gf_flows f ON f.id = a.flow_id WHERE a.client_key = ${input.clientKey}`;
  if (done) {
    if (
      Number(done.docId) !== doc.id ||
      Number(done.level) !== input.level ||
      done.action !== input.action ||
      Number(done.actorId) !== actor.id ||
      done.comment !== input.comment ||
      (done.requestHash && done.requestHash !== requestHash)
    )
      throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一次审批，请刷新页面后重新操作');
    return { replayed: true };
  }
  // 同意、退回、驳回：确认作废过的编号不再记（8.2.46）
  await assertNotFenced(tx, input.clientKey, 'gf_act', erpOpAbandoned);
  if ((await tx`SELECT 1 FROM idempotency_keys WHERE key=${input.clientKey}`).length) throw conflict('IDEMPOTENCY_CONFLICT', '编号已用于其他操作');
  await assertNotPaused(tx, doc.id);
  const flow = await latestFlow(tx, doc.id, true);
  if (!flow || flow.status !== 'pending') throw conflict('GF_NOT_PENDING', '这个事项现在不在审批中，请刷新后再看');
  if (input.flowId !== undefined && input.flowId !== flow.id) throw conflict('GF_MOVED', '审批轮次已改变，请刷新');
  if (input.level !== flow.currentLevel) throw conflict('GF_MOVED', `这个事项已经走到第 ${flow.currentLevel} 级（别人刚审过），请刷新后再看`, { level: flow.currentLevel });
  await lockAuthority(tx, doc, flow, actor.id);
  const ctx = await seatContext(tx, doc, flow);
  const node = flow.nodes[flow.currentLevel - 1]!;
  const mine = seatsFor(node, actor.id, ctx);
  if (mine.length === 0) {
    const recused = actor.id === flow.submittedBy || actor.id === doc.createdBy || actor.id === doc.subjectStaffId;
    throw forbidden(recused ? '这是你本人的事项，按回避规则要由其他审批人处理' : `这一级由「${nodeLabel(node)}」审批，你不在这一级的审批人里`);
  }
  const { seats, people } = await filledSeats(tx, flow.id, flow.currentLevel);
  if (input.action !== 'approve' && mine.includes('internal_control')) throw unprocessable('GF_CONTROL_REQUIRED', '请从内控处理区说明依据，选择退回补正或暂停');
  const available = mine.filter((s) => !seats.has(s) && identities(ctx, s, actor.id).every((id) => !people.has(id)));
  if (!available.length) throw conflict('GF_ALREADY', '本人或代理已在本级出过结论');
  if (input.action === 'approve') {
    const seat = available.find((s) => {
      const taken = new Set([...people, ...identities(ctx, s, actor.id)]);
      const rest = seatsOf(node).filter((r) => r !== s && !seats.has(r));
      const pools = rest.map((r) =>
        seatPool(node, r, ctx)
          .filter((id) => seatsFor(node, id, ctx).includes(r) && identities(ctx, r, id).every((i) => !taken.has(i)))
          .map((id) => proxyFor(ctx, r, id)?.principalId ?? id),
      );
      return maxDistinctSeats(pools) === rest.length;
    });
    if (!seat) throw conflict('GF_COSIGN_SAME', '代理或本人重复占位，请由另一独立授权人审批');
    await hooksOf(doc.docType).beforeApprove?.(tx, doc, flow, { level: flow.currentLevel, final: flow.currentLevel === flow.nodes.length, actor, extra: input.extra });
    await tx`
      INSERT INTO gf_flow_actions (flow_id, level, action, seat, actor_id, comment, client_key,proxy_id,request_hash)
      VALUES (${flow.id}, ${flow.currentLevel}, 'approve', ${seat}, ${actor.id}, ${input.comment}, ${input.clientKey},${proxyFor(ctx, seat, actor.id)?.id ?? null},${requestHash})`;
    seats.add(seat);
    if (!seatsOf(node).every((s) => seats.has(s))) return { replayed: false, outcome: 'partial' as const };
    const r = await advance(tx, doc, flow, ctx, actor.id, flow.currentLevel + 1);
    if (r === 'approved') {
      await onApproved(tx, doc, flow, actor);
      return { replayed: false, outcome: 'approved' as const };
    }
    await notifyTodo(tx, doc, flow, await seatContext(tx, doc, flow));
    return { replayed: false, outcome: 'advanced' as const };
  }
  if (input.comment.trim().length < 2) throw unprocessable('GF_REASON', input.action === 'return' ? '请写退回原因（至少 2 个字）' : '请写驳回原因（至少 2 个字）');
  const seat = available[0]!;
  await tx`
    INSERT INTO gf_flow_actions (flow_id, level, action, seat, actor_id, comment, client_key,proxy_id,request_hash)
    VALUES (${flow.id}, ${flow.currentLevel}, ${input.action}, ${seat}, ${actor.id}, ${input.comment}, ${input.clientKey},${proxyFor(ctx, seat, actor.id)?.id ?? null},${requestHash})`;
  const status = input.action === 'return' ? 'returned' : 'rejected';
  await tx`UPDATE gf_flows SET status = ${status}, finished_at = now(), finished_by = ${actor.id} WHERE id = ${flow.id}`;
  await hooksOf(doc.docType).ended?.(tx, doc, status, actor);
  await notify(tx, [flow.submittedBy], {
    kind: 'approval_result',
    title: `业财法${input.action === 'return' ? '退回' : '驳回'}：${doc.title}`,
    body: `${doc.bizNo} 在第 ${flow.currentLevel} 级被${input.action === 'return' ? '退回' : '驳回'}：${input.comment}`,
    link: `/oa/gov/${doc.id}`,
    ref: { type: 'gf_doc', id: doc.id },
  });
  return { replayed: false, outcome: status };
}

// 在原事项和轮次之后锁定授权。审批与执行均在写入之前重读有效期、岗位、撤销及代理关系。
async function lockAuthority(tx: Tx, doc: DocRow, flow: FlowRow, actorId: number) {
  const ids = [doc.departmentId, flow.seatSnapshot?.homeDepartmentId].filter((id): id is number => !!id);
  if (ids.length) await tx`SELECT id FROM departments WHERE id IN ${tx(ids)} ORDER BY id FOR SHARE`;
  await tx`SELECT m.id FROM gf_role_members m JOIN staff s ON s.id=m.staff_id
      WHERE (m.entity_id IS NULL OR m.entity_id=${doc.entityId}) AND (m.department_id IS NULL OR m.department_id=${doc.departmentId})
      AND m.revoked_at IS NULL ORDER BY m.id FOR SHARE OF m,s`;
  await tx`SELECT id FROM staff WHERE id=${actorId} OR id IN (SELECT actor_id FROM gf_flow_actions WHERE flow_id=${flow.id}) ORDER BY id FOR SHARE`;
}

/** 原签批原样保留，新单在生效与执行时复核终审、特批、内控及代理。旧单不猜授权版本。 */
export async function executionIssue(db: Db, doc: DocRow, flow: FlowRow): Promise<string | null> {
  const recorded = flow.seatSnapshot?.controlFlags;
  if (recorded) {
    try {
      const current = await riskFlags(db, doc);
      if (GF_CONTROL_FLAGS.some((flag) => current.includes(flag) && !recorded.includes(flag))) return '风险依据变化，请重新提交内控核验';
    } catch (error) {
      if (error instanceof AppError && error.code === 'GF_SOURCE') return error.message;
      throw error;
    }
  }
  const signed = await db<{ actorId: number; level: number; seat: GfRole | 'dept_head'; proxyId: number | null; action: string; requestHash: string | null }[]>`
    SELECT actor_id,level,seat,proxy_id,action,request_hash FROM gf_flow_actions WHERE flow_id=${flow.id} AND action IN ('approve','skip') ORDER BY id`;
  const ctx = await seatContext(db, doc, flow);
  const live = await loadMembers(db, doc.entityId, doc.departmentId);
  const blocked = recusedOf(ctx);
  for (const a of signed) {
    const node = flow.nodes[a.level - 1]!;
    const critical = node.serialSpecial || node.stage === 'final' || node.stage === 'special';
    if (a.action === 'skip') {
      if (critical) return '终审或特批缺少独立签字，须重新授权';
      if (a.seat === 'internal_control' && a.requestHash && !live.internal_control?.includes(Number(a.actorId))) return '引用的内控授权已失效，请重新核验';
      continue;
    }
    if (critical && blocked.has(Number(a.actorId))) return '终审或特批涉及本人，须重新授权';
    if (!a.proxyId && !flow.seatSnapshot?.policy) continue;
    const invalid = '原审批人或代理授权失效，请重新核实授权后执行';
    if (a.proxyId) {
      if (!ctx.proxies?.some((p) => p.id === Number(a.proxyId) && p.agentId === Number(a.actorId) && p.role === a.seat)) return invalid;
    } else if (critical || a.seat === 'internal_control') {
      if (a.seat === 'dept_head') {
        if ((await deptHeadOf(db, doc.departmentId)) !== Number(a.actorId)) return invalid;
      } else if (!live[a.seat]?.includes(Number(a.actorId))) return invalid;
    }
  }
  return null;
}
export async function assertExecutionAuthority(tx: Tx, doc: DocRow, flow: FlowRow) {
  await lockAuthority(tx, doc, flow, flow.submittedBy);
  const issue = await executionIssue(tx, doc, flow);
  if (issue) throw conflict('GF_AUTH_STALE', issue);
}
// B14、40：出纳独立核过微信原件后，在原轮次补记外部签署。保留实际录入人和渠道，
// 已签的席位只比对，不重签。严禁用它跳过内控、一般审批、退回或驳回。
export async function applyWechatEvidence(tx: Tx, doc: DocRow, flow: FlowRow, cashier: Actor, signatures: readonly { staffId: number; seat: string; at: string }[]) {
  if (
    !((doc.docType === 'general' && doc.payload.paymentAuthorization === true) || (doc.docType === 'petty_purchase' && doc.payload.serialSpecial === true)) ||
    flow.status !== 'pending' ||
    flow.nodes.length !== 3 ||
    signatures.length !== 3 ||
    !flow.nodes.every((n, i) => n.serialSpecial && seatsOf(n).length === 1 && seatsOf(n)[0] === signatures[i]!.seat)
  )
    throw conflict('GF_SPECIAL_FLOW', '只有原单三岗顺签可以核验微信授权');
  await assertNotPaused(tx, doc.id);
  await lockAuthority(tx, doc, flow, cashier.id);
  for (let i = flow.currentLevel - 1; i < 3; i++) {
    const sign = signatures[i]!;
    const ctx = await seatContext(tx, doc, flow);
    if (!seatsFor(flow.nodes[i]!, sign.staffId, ctx).some((seat) => seat === sign.seat)) throw forbidden('微信确认人与原单审批席位不符');
    await hooksOf(doc.docType).beforeApprove?.(
      tx,
      doc,
      { ...flow, currentLevel: i + 1 },
      {
        level: i + 1,
        final: i === 2,
        actor: cashier,
        extra: { channel: 'wechat', confirmation: sign },
      },
    );
    await tx`INSERT INTO gf_flow_actions(flow_id,level,action,seat,actor_id,comment)
       VALUES (${flow.id},${i + 1},'approve',${sign.seat},${sign.staffId},${`微信同意 ${sign.at}，出纳 #${cashier.id} 核验登记`})`;
  }
  await advance(tx, doc, flow, await seatContext(tx, doc, flow), cashier.id, 4);
  await onApproved(tx, doc, flow, cashier);
}

// ───────────────────────── 知会 ─────────────────────────

/** 异议已由原内控提出，记该席处理完毕；不写同意，不把裁决人记作原终审。 */
export async function resumeControl(tx: Tx, doc: DocRow, flow: FlowRow, objectorId: number, actorId: number) {
  if (flow.status !== 'pending') return;
  const node = flow.nodes[flow.currentLevel - 1]!;
  if (node.kind === 'role' && node.role === 'internal_control') {
    if (flow.currentLevel >= flow.nodes.length || node.stage !== 'review') throw conflict('GF_CONTROL_FINAL', '内控不能替代终审，请先核实原审批链');
    await tx`INSERT INTO gf_flow_actions(flow_id,level,action,seat,actor_id,comment)
      VALUES(${flow.id},${flow.currentLevel},'skip','internal_control',${objectorId},'原内控异议已处理，恢复后续审批，非终审同意')`;
    const ctx = await seatContext(tx, doc, flow);
    const state = await advance(tx, doc, flow, ctx, actorId, flow.currentLevel + 1);
    if (state === 'approved') throw conflict('GF_CONTROL_FINAL', '必须完成独立终审');
  }
  await notifyTodo(tx, doc, flow, await seatContext(tx, doc, flow));
}

async function onApproved(tx: Tx, doc: DocRow, flow: FlowRow, actor: Actor) {
  const [a] = await tx`SELECT 1 FROM gf_flow_actions WHERE flow_id = ${flow.id} AND action = 'approve' LIMIT 1`;
  if (!a) throw unprocessable('GF_NO_APPROVAL_RECORD', '至少要有一位审批人同意才能通过（不能全部自动跳过），请店主在「业财法 → 角色映射」里配好审批人');
  await assertExecutionAuthority(tx, doc, flow);
  const hooks = hooksOf(doc.docType);
  await hooks.approved?.(tx, doc, actor);
  await notify(tx, [flow.submittedBy], {
    kind: 'approval_result',
    title: `业财法通过：${doc.title}`,
    body: doc.docType === 'advance' && doc.payload.kind === 'standing' ? `${doc.bizNo} 已复核开立，打款另行登记` : `${doc.bizNo} 已审批通过，待执行`,
    link: `/oa/gov/${doc.id}`,
    ref: { type: 'gf_doc', id: doc.id },
  });
  await addCc(tx, doc, { reason: '审批通过', special: false, actorId: actor.id, roles: flow.seatSnapshot?.ccRoles ?? (await ccRolesFor(tx, doc)) });
}

/** 写知会（同一事项同一人只一次）；即时的马上发站内信，其他的等日报 */
export async function addCc(tx: Tx, doc: DocRow, opts: { reason: string; special: boolean; actorId: number; roles?: readonly GfRole[] }) {
  const members = await loadMembers(tx, doc.entityId, doc.departmentId);
  const candidates = (opts.roles ?? GF_CC_ROLES).flatMap((role) => (members[role] ?? []).map((staffId) => ({ staffId, role })));
  const acted = await tx<{ actorId: number }[]>`
    SELECT DISTINCT a.actor_id FROM gf_flow_actions a JOIN gf_flows f ON f.id = a.flow_id WHERE f.doc_id = ${doc.id} AND a.action <> 'skip'`;
  const participants = new Set(acted.map((a) => Number(a.actorId)));
  const targets = ccTargets(candidates, participants, doc.createdBy);
  if (!targets.length) return;
  const urgent = ccUrgent(doc.amountCents, doc.flags, opts.special);
  const fresh: number[] = [];
  for (const t of targets) {
    const rows = await tx<{ id: number }[]>`
      INSERT INTO gf_cc (doc_id, staff_id, role, urgent, reason, notified_at)
      VALUES (${doc.id}, ${t.staffId}, ${t.role}, ${urgent}, ${opts.reason}, ${urgent ? tx`now()` : null})
      ON CONFLICT (doc_id, staff_id) DO NOTHING RETURNING id`;
    if (rows.length) fresh.push(t.staffId);
  }
  if (urgent && fresh.length) {
    await notify(tx, fresh, {
      kind: 'system',
      title: `业财法知会：${doc.title}`,
      body: `${doc.bizNo} ${opts.reason}（只是知会，不用审批）`,
      link: `/oa/gov/${doc.id}`,
      ref: { type: 'gf_cc', id: doc.id },
    });
  }
}

/** 日报：每天 18 点以后，把还没发的普通知会按人汇总成一条站内信（重复跑不会重复发） */
export async function sendCcDigest(db: Sql, timeZone: string, now = new Date()): Promise<number> {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone }).format(now));
  if (hour < 18) return 0;
  const today = dateIn(now, timeZone);
  return db.begin(async (tx) => {
    type DigestRow = { id: number; staffId: number; title: string; bizNo: string };
    const rows: DigestRow[] = await tx<DigestRow[]>`
      SELECT c.id, c.staff_id, d.title, d.biz_no FROM gf_cc c JOIN gf_docs d ON d.id = c.doc_id
      WHERE c.notified_at IS NULL AND (c.created_at AT TIME ZONE ${timeZone})::date <= ${today}::date
      ORDER BY c.staff_id, c.id FOR UPDATE OF c SKIP LOCKED`;
    const byStaff = new Map<number, DigestRow[]>();
    for (const r of rows) {
      const list = byStaff.get(Number(r.staffId)) ?? [];
      list.push(r);
      byStaff.set(Number(r.staffId), list);
    }
    for (const [staffId, list] of byStaff) {
      await notify(tx, [staffId], {
        kind: 'system',
        title: `业财法知会日报：${list.length} 件`,
        body: list
          .slice(0, 10)
          .map((r) => `${r.bizNo} ${r.title}`)
          .join('；'),
        link: '/oa/gov?box=cc',
        ref: { type: 'gf_digest', id: Number(today.replaceAll('-', '')) },
      });
      await tx`UPDATE gf_cc SET notified_at = now() WHERE id IN ${tx(list.map((r) => Number(r.id)))}`;
    }
    return rows.length;
  });
}

// ───────────────────────── 状态 ─────────────────────────

export async function statusOf(db: Db, doc: DocRow, flowStatus: GfFlowStatus | null, timeZone: string): Promise<DerivedStatus> {
  // 关联的特批：挂在这个事项上的，或付款申请引用的（紧急付款先特批、后发起）
  const specialId = doc.payload.specialId ? Number(doc.payload.specialId) : 0;
  const [s] = await db<{ n: number; contractDue: string | null }[]>`SELECT count(*) FILTER(WHERE s.backfilled_at IS NULL)::int AS n,
    min(t.due_on) FILTER(WHERE t.required AND t.resolved_at IS NULL)::text AS contract_due FROM gf_specials s LEFT JOIN gf_contract_tasks t ON t.legacy_id=s.id
    WHERE (s.doc_id=${doc.id} OR s.id=${specialId}) AND NOT coalesce(t.cancelled,false)`;
  const [source] =
    doc.docType === 'general' && doc.payload.paymentAuthorization
      ? await db<{ paid: number; due: string | null }[]>`SELECT coalesce(sum(p.amount_cents),0)::bigint AS paid, (min(t.due_on) FILTER (WHERE t.closed_at IS NULL))::text AS due
      FROM gf_payment_events e JOIN gf_flows f ON f.id=e.flow_id JOIN gf_payouts p ON p.doc_id=e.doc_id
      LEFT JOIN gf_payout_tasks t ON t.payout_id=p.id WHERE e.kind='reserve' AND f.doc_id=${doc.id}`
      : [];
  const [task] = source
    ? [source]
    : doc.docType === 'payment'
      ? await db<{ due: string | null }[]>`SELECT min(t.due_on)::text AS due FROM gf_payout_tasks t JOIN gf_payouts p ON p.id=t.payout_id WHERE p.doc_id=${doc.id} AND t.closed_at IS NULL`
      : [];
  const deadlines = [s?.contractDue, task?.due, doc.backfillOpen ? doc.dueOn : null].filter((x): x is string => !!x).sort();
  const status = deriveStatus({
    flow: flowStatus,
    withdrawn: !!doc.withdrawnAt,
    execStarted: !!doc.execStartedAt || !!source?.paid,
    completed: !!doc.completedAt || (!!source?.paid && source.paid === doc.amountCents),
    archived: !!doc.archivedAt,
    specialUnfilled: (s?.n ?? 0) > 0 || !!task?.due,
    backfillOpen: doc.backfillOpen || !!s?.contractDue,
    dueOn: deadlines[0] ?? doc.dueOn,
    today: todayIn(timeZone),
  });
  if (task?.due && task.due < todayIn(timeZone)) status.overdue = true;
  return status;
}
