// 职位字典（8.3.64，docs/OA_APPROVAL_V2.md 第 7 节；需求文档第七章（三）（四））：类别、上级职位（层级）、所属部门；
// 新增、编辑、停用（带版本）；已关联员工、有下级职位、被审批模板引用的不能删，只能停用。改动记操作审计。
// 看：登录就能看（发起审批、选审批人、组织架构都要用）；改：人事行政员工与高级管理员（组织架构、新建审批模板两项权限之一）。
// 加锁：每个写操作（新建、改、删）第一步都把整张表按 id 升序锁住（职位很少），再核对版本、查环、查引用——
// 不先锁单行再锁整表，两人同时改不同职位不会互等（Codex 审查 d7b33b9）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { JOB_CATEGORY_KEYS, type JobTitle } from '@shared/oa-jobs';
import { isUniqueViolation, type Db, type Tx } from '../../db';
import { guard, guardAny } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Deps } from '../../lib/context';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { idParam, parse } from '../../lib/validate';
import { loadOrg } from './org';

const Input = z.object({
  name: z.string().trim().min(1, '请填写职位名称').max(20, '职位名称最多 20 个字'),
  category: z.enum(JOB_CATEGORY_KEYS, '请选职位类别'),
  parentId: z.number().int().positive().nullable().default(null),
  department: z.string().trim().min(1).max(40).nullable().default(null),
  sort: z.number().int().min(0).max(9999).default(0),
});
const EditInput = Input.extend({ active: z.boolean(), version: z.number().int().positive() });

export async function listJobTitles(db: Db): Promise<JobTitle[]> {
  const rows = await db<(JobTitle & { staffCount: number })[]>`
    SELECT j.id, j.name, j.category, j.parent_id, j.department, j.active, j.sort, j.version,
           (SELECT count(*)::int FROM staff_profiles p JOIN staff s ON s.id = p.staff_id WHERE p.job_title_id = j.id AND s.active AND p.status = 'active') AS staff_count
    FROM oa_job_titles j ORDER BY j.active DESC, j.sort, j.id`;
  return rows.map((r) => ({ ...r, id: Number(r.id), parentId: r.parentId === null ? null : Number(r.parentId) }));
}

/** 整张表按 id 升序锁住（每个写操作的第一步），返回各行的上级与在用 */
async function lockAll(tx: Tx) {
  return tx<{ id: number; parentId: number | null; active: boolean; version: number; name: string }[]>`
    SELECT id, parent_id, active, version, name FROM oa_job_titles ORDER BY id FOR UPDATE`;
}

/** 已经 lockAll 过：核对部门、上级在用、不绕成环 */
async function checkRefs(tx: Tx, all: Awaited<ReturnType<typeof lockAll>>, id: number | null, input: z.infer<typeof Input>) {
  if (input.department) {
    const org = await loadOrg(tx);
    if (!org.departments.some((d) => d.key === input.department)) throw unprocessable('DEPT_INVALID', '所属部门不存在');
  }
  if (input.parentId === null) return;
  if (input.parentId === id) throw unprocessable('JOB_PARENT_INVALID', '上级职位不能是自己');
  // 沿上级往上走，不能绕回自己
  const parentOf = new Map(all.map((r) => [Number(r.id), r.parentId === null ? null : Number(r.parentId)]));
  const parent = all.find((r) => Number(r.id) === input.parentId);
  if (!parent || !parent.active) throw unprocessable('JOB_PARENT_INVALID', '上级职位不存在或已停用');
  const seen = new Set<number>();
  for (let k: number | null = input.parentId; k !== null; k = parentOf.get(k) ?? null) {
    if (k === id || seen.has(k)) throw unprocessable('JOB_PARENT_LOOP', '上级职位绕成环了，请重新选');
    seen.add(k);
  }
}

const nameTaken = (error: unknown) => {
  if (isUniqueViolation(error, 'oa_job_titles_name_key')) throw conflict('JOB_NAME_TAKEN', '这个职位名称已经有了');
  throw error;
};

export function registerOaJobTitleRoutes(app: FastifyInstance, { sql }: Deps) {
  // 人事行政员工与高级管理员：组织架构（人力行政部负责人、总裁）或新建审批模板（人力行政部员工）
  const manage = guardAny('hr.org', 'staff.manage', 'oa.templateCreate');

  app.get('/api/oa/job-titles', { preHandler: guard() }, async () => listJobTitles(sql));

  app.post('/api/oa/job-titles', { preHandler: manage }, async (req, reply) => {
    const input = parse(Input, req.body);
    try {
      await sql.begin(async (tx) => {
        await checkRefs(tx, await lockAll(tx), null, input);
        const [row] = await tx<{ id: number }[]>`
          INSERT INTO oa_job_titles (name, category, parent_id, department, sort, created_by)
          VALUES (${input.name}, ${input.category}, ${input.parentId}, ${input.department}, ${input.sort}, ${req.actor.id}) RETURNING id`;
        await writeAudit(tx, { staffId: req.actor.id, action: 'oa_job_title', targetType: 'oa_job_title', targetId: Number(row!.id), detail: { action: 'create', ...input }, ip: req.ip });
      });
    } catch (e) {
      nameTaken(e);
    }
    reply.code(201);
    return listJobTitles(sql);
  });

  app.put('/api/oa/job-titles/:id', { preHandler: manage }, async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(EditInput, req.body);
    try {
      await sql.begin(async (tx) => {
        const all = await lockAll(tx);
        const cur = all.find((r) => Number(r.id) === id);
        if (!cur) throw notFound('职位不存在');
        if (cur.version !== input.version) throw conflict('VERSION_CONFLICT', '这个职位刚被别人改过，请刷新后再改');
        await checkRefs(tx, all, id, input);
        if (!input.active) {
          const [child] = await tx`SELECT 1 FROM oa_job_titles WHERE parent_id = ${id} AND active LIMIT 1`;
          if (child) throw unprocessable('JOB_HAS_CHILDREN', '还有在用的下级职位，先停用或改掉下级的上级');
        }
        await tx`
          UPDATE oa_job_titles SET name = ${input.name}, category = ${input.category}, parent_id = ${input.parentId}, department = ${input.department},
                 sort = ${input.sort}, active = ${input.active}, version = version + 1, updated_at = now()
          WHERE id = ${id}`;
        await writeAudit(tx, { staffId: req.actor.id, action: 'oa_job_title', targetType: 'oa_job_title', targetId: id, detail: { action: 'edit', ...input }, ip: req.ip });
      });
    } catch (e) {
      nameTaken(e);
    }
    return listJobTitles(sql);
  });

  // 删：没关联员工、没下级职位、没被审批模板引用的才行；否则只能停用
  app.post('/api/oa/job-titles/:id/delete', { preHandler: manage }, async (req) => {
    const { id } = parse(idParam, req.params);
    await sql.begin(async (tx) => {
      const cur = (await lockAll(tx)).find((r) => Number(r.id) === id);
      if (!cur) throw notFound('职位不存在');
      const [used] = await tx`SELECT 1 FROM staff_profiles WHERE job_title_id = ${id} LIMIT 1`;
      if (used) throw unprocessable('JOB_IN_USE', '已关联员工的职位不能删，可以停用');
      const [child] = await tx`SELECT 1 FROM oa_job_titles WHERE parent_id = ${id} LIMIT 1`;
      if (child) throw unprocessable('JOB_HAS_CHILDREN', '有下级职位的不能删，可以停用');
      const needle = JSON.stringify([{ approver: { kind: 'job', jobTitleId: id } }]);
      const ccNeedle = JSON.stringify([{ kind: 'job', jobTitleId: id }]);
      const [tpl] = await tx`SELECT 1 FROM oa_approval_templates WHERE status <> 'deleted' AND (flow @> ${needle}::jsonb OR cc @> ${ccNeedle}::jsonb) LIMIT 1`;
      if (tpl) throw unprocessable('JOB_IN_TEMPLATE', '有审批模板按这个职位指定审批人或抄送，先改模板，或者停用');
      await tx`DELETE FROM oa_job_titles WHERE id = ${id}`;
      await writeAudit(tx, { staffId: req.actor.id, action: 'oa_job_title', targetType: 'oa_job_title', targetId: id, detail: { action: 'delete', name: cur.name }, ip: req.ip });
    });
    return listJobTitles(sql);
  });
}
