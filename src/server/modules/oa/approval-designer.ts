// 审批流程模板管理 2.0（8.3.61，docs/OA_APPROVAL_V2.md 第 2–5 节；店主 2026-12-05《OA审批流程管理系统开发需求文档》第四、五章）：
//   · 新建：有「新建审批模板」（oa.templateCreate）或「审批模板设置」（oa.templates，高级管理员）的人；可从通用审批模型带出字段与节点，
//     保存成草稿（只有创建人、被指定编辑人、管理员看得到）或直接发布（全员可发起）。带操作编号（client_key），重提拿回同一个。
//   · 编辑：管理员全部；创建人自己建的；被指定编辑人被指定的那一个（权限按「角色 + 模板级授权」双重判定）。内置模板（请假等，挂接点在代码里）
//     只有管理员能改，且只改功能区、图标、说明、可见部门、超时提醒（审批人、条件、抄送照旧在「模板设置」里改）。
//   · 发布：能编辑的人可以把草稿发布；停用、重新启用、删除只有管理员（删除 = 不再显示，历史单据照旧；内置模板不能删）。
//   · 指定编辑人：创建人改自己建的，管理员改全部；即时生效。
//   · 每次新建、修改、发布、停用、启用、删除、改编辑人都记一行版本日志（带完整内容）与操作审计；改了只影响之后发起的单
//     （审批人在提交时就定下了，单据也记着发起时的模板版本）。
// 加锁：改模板锁那一行（FOR UPDATE 核对版本），与发起时读模板（FOR SHARE）串行（docs/LOCKING.md「办公审批」）。

import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { departmentOfPosition } from '@shared/oa';
import {
  APPROVAL_ZONE_KEYS,
  checkTemplateDraft,
  CUSTOM_FIELD_TYPES,
  type ApprovalTemplate,
  type ApprovalTemplateStatus,
  type CcSpec2,
  type ManagedTemplate,
  type OaOpState,
  type TemplateDraft,
  type TemplateVersionItem,
} from '@shared/oa-approval';
import { can } from '@shared/permissions';
import { positionLabel, type PositionKey } from '@shared/positions';
import type { Db, Fragment, Tx } from '../../db';
import { guard } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { assertNotFenced, fenceKey, isFenced } from '../../lib/fences';
import { idParam, parse } from '../../lib/validate';
import { TEMPLATE_COLS, toTemplate } from './approval-engine';
import { loadOrg, NOT_EMPLOYEE_ROLES } from './org';

const P = '/api/oa/approval/designer';

const fieldSchema = z.object({
  key: z.string(),
  label: z.string().trim(),
  type: z.enum(CUSTOM_FIELD_TYPES),
  required: z.boolean().optional(),
  max: z.number().int().optional(),
  min: z.number().int().optional(),
  options: z.array(z.string().trim()).max(30, '下拉选项最多 30 个').optional(),
  hint: z.string().trim().max(60, '填写提示最多 60 个字').optional(),
});
const approverSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('staff'), staffId: z.number().int().positive() }),
  z.object({ kind: z.literal('job'), jobTitleId: z.number().int().positive() }),
  z.object({ kind: z.literal('position'), position: z.string().min(1).max(40) }),
  z.object({ kind: z.literal('self_select') }),
  z.object({ kind: z.literal('dept_head') }),
  z.object({ kind: z.literal('parent_head') }),
  z.object({ kind: z.literal('gmo') }),
]);
const ccSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('staff'), staffId: z.number().int().positive() }),
  z.object({ kind: z.literal('dept_head') }),
  z.object({ kind: z.literal('job'), jobTitleId: z.number().int().positive() }),
  z.object({ kind: z.literal('position'), position: z.string().min(1).max(40) }),
]);
const DraftInput = z.object({
  name: z.string().trim(),
  zone: z.enum(APPROVAL_ZONE_KEYS),
  icon: z.string().trim().max(20).default(''),
  description: z.string().trim().max(200, '说明最多 200 个字').default(''),
  fields: z.array(fieldSchema).max(30),
  flow: z
    .array(
      z.object({
        id: z.string(),
        label: z.string().trim(),
        approver: approverSchema,
        when: z
          .object({ field: z.string(), op: z.enum(['gt', 'gte', 'lt', 'lte', 'eq', 'ne']), value: z.union([z.number().int(), z.string().max(30)]) })
          .nullable()
          .optional(),
      }),
    )
    .max(10),
  cc: z.array(ccSchema).max(10).default([]),
  scope: z.array(z.string().min(1).max(40)).max(40).default([]),
  timeoutHours: z.number().int().min(1).max(720).default(24),
});
const CreateInput = z.object({ clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'), draft: DraftInput, publish: z.boolean().default(false) });
const EditInput = z.object({ version: z.number().int().positive(), draft: DraftInput });
const BuiltinEditInput = z.object({
  version: z.number().int().positive(),
  zone: z.enum(APPROVAL_ZONE_KEYS),
  icon: z.string().trim().max(20).default(''),
  description: z.string().trim().max(200, '说明最多 200 个字').default(''),
  scope: z.array(z.string().min(1).max(40)).max(40).default([]),
  timeoutHours: z.number().int().min(1).max(720).default(24),
});
const StatusInput = z.object({ version: z.number().int().positive(), status: z.enum(['published', 'disabled', 'deleted']), note: z.string().trim().max(200).default('') });
const EditorsInput = z.object({ version: z.number().int().positive(), staffIds: z.array(z.number().int().positive()).max(20, '编辑人最多 20 位') });

type Row = ApprovalTemplate & {
  createdBy: number | null;
  createdByName: string | null;
  usedCount: number;
  createdAt: Date | null;
  updatedByName: string | null;
  updatedAt: Date | null;
};

const isAdmin = (actor: Actor) => can(actor, 'oa.templates');
const canCreate = (actor: Actor) => isAdmin(actor) || can(actor, 'oa.templateCreate');

async function rowsOf(db: Db, where: Fragment): Promise<Row[]> {
  return db<Row[]>`
    SELECT ${TEMPLATE_COLS(db)}, t.created_by, (SELECT s.display_name FROM staff s WHERE s.id = t.created_by) AS created_by_name,
           (SELECT count(*)::int FROM oa_approvals a WHERE a.template_id = t.id) AS used_count,
           -- 创建时间、最近一次改动的人与时间（版本日志；8.3.61 之前的内置模板没有）
           (SELECT min(v.created_at) FROM oa_template_versions v WHERE v.template_id = t.id) AS created_at,
           lv.updated_by_name, lv.updated_at
    FROM oa_approval_templates t
    LEFT JOIN LATERAL (
      SELECT s.display_name AS updated_by_name, v.created_at AS updated_at
      FROM oa_template_versions v JOIN staff s ON s.id = v.staff_id
      WHERE v.template_id = t.id ORDER BY v.id DESC LIMIT 1
    ) lv ON true
    WHERE ${where}
    ORDER BY t.sort, t.id`;
}

async function editorsOf(db: Db, ids: number[]): Promise<Map<number, { id: number; name: string }[]>> {
  const out = new Map<number, { id: number; name: string }[]>();
  if (!ids.length) return out;
  const rows = await db<{ templateId: number; id: number; name: string }[]>`
    SELECT e.template_id, s.id, s.display_name AS name FROM oa_template_editors e JOIN staff s ON s.id = e.staff_id
    WHERE e.template_id IN ${db(ids)} ORDER BY e.granted_at, s.id`;
  for (const r of rows) {
    const list = out.get(Number(r.templateId)) ?? [];
    list.push({ id: Number(r.id), name: r.name });
    out.set(Number(r.templateId), list);
  }
  return out;
}

/** 当前的人对这个模板能做什么（角色 + 模板级授权） */
function rights(actor: Actor, t: Pick<Row, 'builtin' | 'createdBy' | 'status'>, editorIds: number[]) {
  const admin = isAdmin(actor);
  const owner = t.createdBy !== null && Number(t.createdBy) === actor.id;
  const editor = editorIds.includes(actor.id);
  return {
    edit: t.status !== 'deleted' && (admin || (!t.builtin && (owner || editor))),
    editors: !t.builtin && t.status !== 'deleted' && (admin || owner),
    status: admin && t.status !== 'deleted',
    delete: admin && !t.builtin && t.status !== 'deleted',
  };
}

async function managed(db: Db, actor: Actor, rows: Row[]): Promise<ManagedTemplate[]> {
  const eds = await editorsOf(
    db,
    rows.map((r) => Number(r.id)),
  );
  return rows.map((r) => {
    const editors = eds.get(Number(r.id)) ?? [];
    return {
      ...toTemplate(r),
      createdBy: r.createdBy === null ? null : Number(r.createdBy),
      createdByName: r.createdByName,
      createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : null,
      updatedByName: r.updatedByName,
      updatedAt: r.updatedAt ? new Date(r.updatedAt).toISOString() : null,
      editors,
      usedCount: r.usedCount,
      can: rights(
        actor,
        r,
        editors.map((e) => e.id),
      ),
    };
  });
}

/** 后台能看到的模板：管理员全部（不含删除的）；别人只看自己建的与被指定的 */
async function visible(db: Db, actor: Actor, id?: number): Promise<ManagedTemplate[]> {
  const scope = isAdmin(actor)
    ? db`t.status <> 'deleted'`
    : db`t.status <> 'deleted' AND NOT t.builtin AND (t.created_by = ${actor.id} OR EXISTS (SELECT 1 FROM oa_template_editors e WHERE e.template_id = t.id AND e.staff_id = ${actor.id}))`;
  return managed(db, actor, await rowsOf(db, id === undefined ? scope : db`${scope} AND t.id = ${id}`));
}

/** 核对模板里引用的人、职位、岗位、部门都在 */
async function checkRefs(db: Db, d: TemplateDraft) {
  const staffIds = [...d.flow.flatMap((n) => (n.approver.kind === 'staff' ? [n.approver.staffId] : [])), ...d.cc.flatMap((c) => (c.kind === 'staff' ? [c.staffId] : []))];
  if (staffIds.length) {
    const ok = await db<{ id: number }[]>`
      SELECT s.id FROM staff s LEFT JOIN staff_profiles p ON p.staff_id = s.id
      WHERE s.id IN ${db([...new Set(staffIds)])} AND s.active AND NOT s.system AND s.role <> ALL(${NOT_EMPLOYEE_ROLES}) AND COALESCE(p.status, 'active') = 'active'`;
    if (ok.length !== new Set(staffIds).size) throw unprocessable('APPROVER_INVALID', '指定的审批人、抄送人要是在职员工');
  }
  const jobIds = [...d.flow.flatMap((n) => (n.approver.kind === 'job' ? [n.approver.jobTitleId] : [])), ...d.cc.flatMap((c) => (c.kind === 'job' ? [c.jobTitleId] : []))];
  if (jobIds.length) {
    const ok = await db<{ id: number }[]>`SELECT id FROM oa_job_titles WHERE id IN ${db([...new Set(jobIds)])} AND active`;
    if (ok.length !== new Set(jobIds).size) throw unprocessable('APPROVER_INVALID', '选的职位不存在或已停用');
  }
  const positions = [...d.flow.flatMap((n) => (n.approver.kind === 'position' ? [n.approver.position] : [])), ...d.cc.flatMap((c) => (c.kind === 'position' ? [c.position] : []))];
  if (positions.length) {
    const ok = await db<{ key: string }[]>`SELECT key FROM position_catalog WHERE key IN ${db([...new Set(positions)])}`;
    if (ok.length !== new Set(positions).size) throw unprocessable('APPROVER_INVALID', '选的岗位不存在');
  }
  if (d.scope.length) {
    const org = await loadOrg(db);
    const keys = new Set(org.departments.map((x) => x.key));
    if (d.scope.some((k) => !keys.has(k))) throw unprocessable('SCOPE_INVALID', '可见部门里有不存在的部门');
  }
}

function checked(raw: z.infer<typeof DraftInput>): TemplateDraft {
  const d: TemplateDraft = { ...raw, flow: raw.flow.map((n) => ({ ...n, when: n.when ?? null })), cc: raw.cc as CcSpec2[] };
  const why = checkTemplateDraft(d);
  if (why) throw unprocessable('TEMPLATE_INVALID', why);
  return d;
}

/** 内部编码：custom_ + 10 个小写字母（编码只能用字母与下划线） */
const newCode = () => `custom_${[...randomBytes(10)].map((b) => String.fromCharCode(97 + (b % 26))).join('')}`;

async function snapshot(tx: Tx, id: number) {
  const [t] = await tx<Row[]>`SELECT ${TEMPLATE_COLS(tx)}, t.created_by, NULL::text AS created_by_name, 0 AS used_count FROM oa_approval_templates t WHERE t.id = ${id}`;
  const editors = await tx<{ staffId: number }[]>`SELECT staff_id FROM oa_template_editors WHERE template_id = ${id} ORDER BY staff_id`;
  return { ...t!, editors: editors.map((e) => Number(e.staffId)) };
}
async function log(tx: Tx, id: number, action: TemplateVersionItem['action'], actor: Actor, note = '', ip?: string) {
  const snap = await snapshot(tx, id);
  await tx`INSERT INTO oa_template_versions (template_id, version, action, snapshot, staff_id, note) VALUES (${id}, ${snap.version}, ${action}, ${tx.json(snap as never)}, ${actor.id}, ${note})`;
  await writeAudit(tx, { staffId: actor.id, action: 'oa_approval_template_saved', targetType: 'oa_approval_template', targetId: id, detail: { action, version: snap.version, name: snap.name }, ip });
}

/** 锁住模板一行、核对版本与权限 */
async function lockFor(tx: Tx, actor: Actor, id: number, version: number, need: 'edit' | 'editors' | 'status' | 'delete') {
  const [t] = await tx<Row[]>`SELECT ${TEMPLATE_COLS(tx)}, t.created_by, NULL::text AS created_by_name, 0 AS used_count FROM oa_approval_templates t WHERE t.id = ${id} FOR UPDATE`;
  if (!t || t.status === 'deleted') throw notFound('审批模板不存在');
  const editors = (await tx<{ staffId: number }[]>`SELECT staff_id FROM oa_template_editors WHERE template_id = ${id}`).map((e) => Number(e.staffId));
  const r = rights(actor, t, editors);
  if (!r[need]) {
    const msg = {
      edit: '你不能编辑这个模板（只能编辑自己建的或被指定的）',
      editors: '只有创建人或管理员能指定编辑人',
      status: '只有管理员能停用、启用模板',
      delete: '只有管理员能删除模板（内置模板不能删）',
    }[need];
    throw forbidden(msg);
  }
  if (t.version !== version) throw conflict('TEMPLATE_CHANGED', '这个模板刚被别人改过，请刷新后再改');
  return t;
}

export function registerOaApprovalDesignerRoutes(app: FastifyInstance, { sql }: Deps) {
  const auth = guard();

  app.get(`${P}/templates`, { preHandler: auth }, async (req): Promise<ManagedTemplate[]> => visible(sql, req.actor));

  app.get(`${P}/templates/:id/versions`, { preHandler: auth }, async (req): Promise<TemplateVersionItem[]> => {
    const { id } = parse(idParam, req.params);
    if (!(await visible(sql, req.actor, id)).length) throw notFound('审批模板不存在');
    const rows = await sql<(Omit<TemplateVersionItem, 'createdAt'> & { createdAt: Date })[]>`
      SELECT v.id, v.version, v.action, s.display_name AS staff_name, v.note, v.created_at
      FROM oa_template_versions v JOIN staff s ON s.id = v.staff_id WHERE v.template_id = ${id} ORDER BY v.id DESC LIMIT 200`;
    return rows.map((r) => ({ ...r, id: Number(r.id), createdAt: new Date(r.createdAt).toISOString() }));
  });

  /** 设计器选人、职位、岗位、部门用（能新建或能编辑某个模板的人才给） */
  app.get(`${P}/options`, { preHandler: auth }, async (req) => {
    if (!canCreate(req.actor) && !(await visible(sql, req.actor)).length) throw forbidden('没有审批模板的编辑权限');
    const org = await loadOrg(sql);
    const staff = await sql<{ id: number; name: string; position: PositionKey | null }[]>`
      SELECT s.id, s.display_name AS name, s.position FROM staff s LEFT JOIN staff_profiles p ON p.staff_id = s.id
      WHERE s.active AND NOT s.system AND s.role <> ALL(${NOT_EMPLOYEE_ROLES}) AND COALESCE(p.status, 'active') = 'active'
      ORDER BY s.display_name, s.id`;
    const deptName = new Map(org.departments.map((d) => [d.key, d.name]));
    const positions = await sql<{ key: string; title: string; department: string }[]>`SELECT key, title, department FROM position_catalog ORDER BY department, key`;
    const jobs = await sql<{ id: number; name: string }[]>`SELECT id, name FROM oa_job_titles WHERE active ORDER BY sort, id`;
    return {
      staff: staff.map((s) => ({ id: Number(s.id), name: s.name, department: deptName.get(departmentOfPosition(s.position) ?? '') ?? '' })),
      positions: positions.map((p) => {
        // 岗位名多半已带部门名（「财务部负责人」），没带的才在前面补上
        const title = p.title || positionLabel(p.key as PositionKey);
        const dept = deptName.get(p.department) ?? '';
        return { key: p.key, label: title.startsWith(dept) ? title : `${dept}${title}` };
      }),
      jobTitles: jobs.map((j) => ({ id: Number(j.id), name: j.name })),
      departments: org.departments.map((d) => ({ key: d.key, name: d.name })),
      canCreate: canCreate(req.actor),
      isAdmin: isAdmin(req.actor),
    };
  });

  // 新建（草稿或直接发布）
  app.post(`${P}/templates`, { preHandler: auth }, async (req, reply): Promise<ManagedTemplate> => {
    if (!canCreate(req.actor)) throw forbidden('只有人事行政与管理员能新建审批模板');
    const input = parse(CreateInput, req.body);
    const d = checked(input.draft);
    const { id, replayed } = await sql.begin(async (tx) => {
      // 与「确认作废」串行：已作废的编号晚到也不建（Codex 安全审查 713ae22）
      await assertNotFenced(tx, input.clientKey, 'oa_template_create', () => conflict('OP_ABANDONED', '这次新建已确认作废，请重新填写'));
      const [seen] = await tx<{ id: number; createdBy: number }[]>`SELECT id, created_by FROM oa_approval_templates WHERE client_key = ${input.clientKey}`;
      if (seen) {
        if (Number(seen.createdBy) !== req.actor.id) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一次操作，请刷新页面后重试');
        return { id: Number(seen.id), replayed: true };
      }
      await checkRefs(tx, d);
      const [dup] = await tx`SELECT 1 FROM oa_approval_templates WHERE name = ${d.name} AND status <> 'deleted'`;
      if (dup) throw conflict('TEMPLATE_NAME_TAKEN', `已经有叫「${d.name}」的模板了，换个名字`);
      const status: ApprovalTemplateStatus = input.publish ? 'published' : 'draft';
      // 删除过的同名模板占着名字（name 唯一）：给它的名字加个后缀让出来
      await tx`UPDATE oa_approval_templates SET name = left(name, 12) || '（已删' || id || '）' WHERE name = ${d.name} AND status = 'deleted'`;
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO oa_approval_templates (code, name, description, fields, levels, conditions, cc, active, sort, zone, status, builtin, icon, flow, scope, timeout_hours, created_by, client_key)
        VALUES (${newCode()}, ${d.name}, ${d.description}, ${tx.json(d.fields as never)}, '[]', '{}', ${tx.json(d.cc as never)}, ${status === 'published'},
                (SELECT COALESCE(max(sort), 0) + 1 FROM oa_approval_templates), ${d.zone}, ${status}, false, ${d.icon}, ${tx.json(d.flow as never)},
                ${tx.json(d.scope as never)}, ${d.timeoutHours}, ${req.actor.id}, ${input.clientKey})
        RETURNING id`;
      const newId = Number(row!.id);
      await log(tx, newId, 'create', req.actor, input.publish ? '新建并发布' : '新建草稿', req.ip);
      return { id: newId, replayed: false };
    });
    reply.code(replayed ? 200 : 201);
    return (await visible(sql, req.actor, id))[0]!;
  });

  // 新建没收到结果：按操作编号查回（只认本人建的）、确认作废（之后晚到的原请求不再建）。页面不再从本机原样重发请求内容
  const opState = async (db: Db, key: string, actor: Actor): Promise<OaOpState> => {
    const [t] = await db<{ id: number; createdBy: number }[]>`SELECT id, created_by FROM oa_approval_templates WHERE client_key = ${key}::uuid`;
    if (t) {
      if (Number(t.createdBy) !== actor.id) throw forbidden('这个操作编号不是你的');
      return { state: 'done', id: Number(t.id) };
    }
    return (await isFenced(db, key, ['oa_template_create'])) ? { state: 'abandoned' } : { state: 'unknown' };
  };
  const OpKey = z.object({ key: z.uuid('操作编号格式不正确') });
  app.get(`${P}/ops/:key`, { preHandler: auth }, async (req): Promise<OaOpState> => opState(sql, parse(OpKey, req.params).key, req.actor));
  app.post(`${P}/ops/:key/abandon`, { preHandler: auth }, async (req): Promise<OaOpState> => {
    if (!canCreate(req.actor)) throw forbidden('只有人事行政与管理员能新建审批模板');
    const { key } = parse(OpKey, req.params);
    return sql.begin(async (tx) => {
      await fenceKey(tx, key, 'oa_template_create', req.actor.id);
      return opState(tx, key, req.actor);
    });
  });

  // 修改自建模板（全部内容）
  app.put(`${P}/templates/:id`, { preHandler: auth }, async (req): Promise<ManagedTemplate> => {
    const { id } = parse(idParam, req.params);
    const input = parse(EditInput, req.body);
    const d = checked(input.draft);
    await sql.begin(async (tx) => {
      const t = await lockFor(tx, req.actor, id, input.version, 'edit');
      if (t.builtin) throw unprocessable('BUILTIN_TEMPLATE', '内置模板的表单与流程不在这里改');
      await checkRefs(tx, d);
      const [dup] = await tx`SELECT 1 FROM oa_approval_templates WHERE name = ${d.name} AND id <> ${id} AND status <> 'deleted'`;
      if (dup) throw conflict('TEMPLATE_NAME_TAKEN', `已经有叫「${d.name}」的模板了，换个名字`);
      await tx`UPDATE oa_approval_templates SET name = left(name, 12) || '（已删' || id || '）' WHERE name = ${d.name} AND id <> ${id} AND status = 'deleted'`;
      await tx`
        UPDATE oa_approval_templates SET name = ${d.name}, zone = ${d.zone}, icon = ${d.icon}, description = ${d.description}, fields = ${tx.json(d.fields as never)},
               flow = ${tx.json(d.flow as never)}, cc = ${tx.json(d.cc as never)}, scope = ${tx.json(d.scope as never)}, timeout_hours = ${d.timeoutHours},
               version = version + 1, updated_at = now()
        WHERE id = ${id}`;
      await log(tx, id, 'edit', req.actor, '', req.ip);
    });
    return (await visible(sql, req.actor, id))[0]!;
  });

  // 内置模板：管理员改功能区、图标、说明、可见部门、超时提醒
  app.put(`${P}/templates/:id/basics`, { preHandler: auth }, async (req): Promise<ManagedTemplate> => {
    const { id } = parse(idParam, req.params);
    const input = parse(BuiltinEditInput, req.body);
    await sql.begin(async (tx) => {
      const t = await lockFor(tx, req.actor, id, input.version, 'edit');
      if (!t.builtin) throw unprocessable('NOT_BUILTIN', '自建模板请用「编辑」改');
      if (input.scope.length) {
        const org = await loadOrg(tx);
        const keys = new Set(org.departments.map((x) => x.key));
        if (input.scope.some((k) => !keys.has(k))) throw unprocessable('SCOPE_INVALID', '可见部门里有不存在的部门');
      }
      await tx`
        UPDATE oa_approval_templates SET zone = ${input.zone}, icon = ${input.icon}, description = ${input.description}, scope = ${tx.json(input.scope as never)},
               timeout_hours = ${input.timeoutHours}, version = version + 1, updated_at = now()
        WHERE id = ${id}`;
      await log(tx, id, 'edit', req.actor, '基础信息', req.ip);
    });
    return (await visible(sql, req.actor, id))[0]!;
  });

  // 发布、停用、重新启用、删除
  app.post(`${P}/templates/:id/status`, { preHandler: auth }, async (req): Promise<ManagedTemplate | { deleted: true }> => {
    const { id } = parse(idParam, req.params);
    const input = parse(StatusInput, req.body);
    await sql.begin(async (tx) => {
      // 草稿发布：能编辑的人就行；停用、启用要管理员；删除要管理员、不是内置
      const [cur] = await tx<{ status: ApprovalTemplateStatus }[]>`SELECT status FROM oa_approval_templates WHERE id = ${id}`;
      if (!cur || cur.status === 'deleted') throw notFound('审批模板不存在');
      const need = input.status === 'deleted' ? 'delete' : input.status === 'published' && cur.status === 'draft' ? 'edit' : 'status';
      const t = await lockFor(tx, req.actor, id, input.version, need);
      if (t.status === input.status) throw conflict('TEMPLATE_STATUS_SAME', '状态没变，请刷新');
      if (input.status === 'published' && t.builtin && t.code === 'expense') throw unprocessable('EXPENSE_MOVED', '报销已统一到「业财法审批 → 报销」，这个内置模板不再启用');
      await tx`UPDATE oa_approval_templates SET status = ${input.status}, active = ${input.status === 'published'}, version = version + 1, updated_at = now() WHERE id = ${id}`;
      const action: TemplateVersionItem['action'] = input.status === 'deleted' ? 'delete' : input.status === 'disabled' ? 'disable' : cur.status === 'draft' ? 'publish' : 'enable';
      await log(tx, id, action, req.actor, input.note, req.ip);
    });
    if (input.status === 'deleted') return { deleted: true };
    return (await visible(sql, req.actor, id))[0]!;
  });

  // 指定编辑人（整份替换）
  app.put(`${P}/templates/:id/editors`, { preHandler: auth }, async (req): Promise<ManagedTemplate> => {
    const { id } = parse(idParam, req.params);
    const input = parse(EditorsInput, req.body);
    await sql.begin(async (tx) => {
      const t = await lockFor(tx, req.actor, id, input.version, 'editors');
      const ids = [...new Set(input.staffIds)].filter((x) => x !== Number(t.createdBy));
      if (ids.length) {
        const ok = await tx<{ id: number }[]>`
          SELECT s.id FROM staff s LEFT JOIN staff_profiles p ON p.staff_id = s.id
          WHERE s.id IN ${tx(ids)} AND s.active AND NOT s.system AND s.role <> ALL(${NOT_EMPLOYEE_ROLES}) AND COALESCE(p.status, 'active') = 'active'`;
        if (ok.length !== ids.length) throw unprocessable('EDITOR_INVALID', '编辑人要是在职员工');
      }
      await tx`DELETE FROM oa_template_editors WHERE template_id = ${id} AND staff_id <> ALL(${ids}::bigint[])`;
      for (const s of ids) await tx`INSERT INTO oa_template_editors (template_id, staff_id, granted_by) VALUES (${id}, ${s}, ${req.actor.id}) ON CONFLICT DO NOTHING`;
      await tx`UPDATE oa_approval_templates SET version = version + 1, updated_at = now() WHERE id = ${id}`;
      await log(tx, id, 'editors', req.actor, '', req.ip);
    });
    return (await visible(sql, req.actor, id))[0]!;
  });
}
