// 员工信息导入覆盖（8.3.64，docs/OA_APPROVAL_V2.md 第 7 节；需求文档第七章（二））：在「批量开通」之外，按手机号匹配已有员工、补全或更新信息。
//   · 匹配：手机号（员工档案里的，或登录账号就是手机号的）唯一匹配；全公司的员工都能匹配（店主 2026-12-13 WO1 起不分门店，同 OA-01）。
//   · 覆盖：只改表里非空的字段，空的保留原值：姓名、职位（职位字典里在用的）、职级、工号、入职日期。
//     部门、所属门店、在职状态牵涉岗位权限与离职手续：与现在不一样的只提醒，请到「员工账号」「组织架构」里改（OW1）。
//     总裁、技术支持部的账号只有总裁能改（同 OA-01）。
//   · 没匹配到的行：跳过并列出来，页面上可以一键带去「批量开通」新增（沿用批量开通的权限规矩与临时密码，OW2）。
//   · 预览：逐行核对，给出覆盖 / 没变 / 没匹配 / 有问题的条数与改前改后；确认后执行，有问题的行不改、其余照常。
//   · 留痕：批次记导入人、时间、文件、结果；每个员工的改前改后（只追加）；可整批回滚（还等于「改后」的字段改回「改前」，之后又被改过的不动）。
// 导入记录：管全店的（总裁）看全部批次，人事只看自己导入的（结果里有文件里的手机号）。回滚：锁住员工以后核对总裁、技术支持部账号。
// 加锁：按操作编号排队查重 → 同一时间只跑一批（咨询锁）→ 要改的员工按 id 升序锁住（staff FOR NO KEY UPDATE、档案 FOR UPDATE）→ 锁住以后重算一遍再写。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { EMP_NO_PATTERN, type EmployeeProfile } from '@shared/oa';
import type { OaOpState } from '@shared/oa-approval';
import { STAFF_OVERWRITE_COLUMNS, STAFF_OVERWRITE_MAX_ROWS, type OverwriteBatch, type OverwriteDiff, type OverwritePreview, type OverwriteRow } from '@shared/oa-jobs';
import { isTopAccount } from '@shared/positions';
import { isUniqueViolation, type Db, type Tx } from '../../db';
import { guardAny } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { conflict, forbidden, notFound, unprocessable } from '../../lib/errors';
import { sheetDigest, type Sheet } from '../../lib/sheet-read';
import { prepareImport, readImportFile, writeXlsx } from '../../spreadsheets/run';
import { fenceKey, isFenced, lockOpKey } from '../../lib/fences';
import { withTx } from '../../lib/tx';
import { idParam, parse } from '../../lib/validate';
import { replyOnce, replyXlsx } from '../../lib/replies';
import { isTopActor, loadOrg, managesOrg, orgScope } from './org';
import { ApplyInput, FileInput } from './staff-import';

const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
const STATUS: Record<string, 'active' | 'left'> = { 在职: 'active', 离职: 'left' };

interface Planned {
  sha256: string;
  rows: OverwriteRow[];
  /** 要写的：员工、改后的值 */
  writes: { staffId: number; row: number; name?: string; jobTitleId?: number | null; jobTitle?: string; grade?: string; empNo?: string; hireDate?: string; before: Record<string, unknown> }[];
}

/** 总裁、技术支持部的账号：全部权限的岗位，或没写岗位的店主账号（档案上没有旧岗位，另查一次） */
async function topAccountsOf(db: Db): Promise<(e: EmployeeProfile) => boolean> {
  const owners = new Set((await db<{ id: number }[]>`SELECT id FROM staff WHERE role = 'owner'`).map((r) => Number(r.id)));
  return (e) => owners.has(e.staffId) || isTopAccount('staff', e.position);
}

const sheetOf = (f: z.infer<typeof FileInput>) => readImportFile(f, { required: ['手机号'], dateColumns: ['入职日期'] });

async function plan(db: Db, sheet: Sheet, actor: Actor): Promise<Planned> {
  const col = (name: string) => sheet.header.indexOf(name);
  if (col('手机号') < 0) throw unprocessable('IMPORT_HEADER', `表头缺少「手机号」列（模板的列：${STAFF_OVERWRITE_COLUMNS.join('、')}）`);
  if (!sheet.rows.length) throw unprocessable('IMPORT_EMPTY', '文件里只有表头，没有要导入的行');
  if (sheet.rows.length > STAFF_OVERWRITE_MAX_ROWS) throw unprocessable('IMPORT_TOO_LARGE', `一份最多 ${STAFF_OVERWRITE_MAX_ROWS} 行，请分批导入`);
  const org = await loadOrg(db);
  const top = await topAccountsOf(db);
  const byPhone = new Map<string, EmployeeProfile>();
  for (const e of org.employees) if (e.phone && e.status === 'active') byPhone.set(e.phone, e);
  // 登录账号就是手机号、档案里还没填手机号的也认（8.2.41 起登录名是手机号）
  for (const e of org.employees) if (/^1\d{10}$/.test(e.username) && !byPhone.has(e.username) && e.status === 'active') byPhone.set(e.username, e);
  const jobs = await db<{ id: number; name: string; active: boolean }[]>`SELECT id, name, active FROM oa_job_titles`;
  const jobByName = new Map(jobs.map((j) => [j.name, j]));
  const empNos = new Map((await db<{ empNo: string; staffId: number }[]>`SELECT emp_no, staff_id FROM staff_profiles WHERE emp_no IS NOT NULL`).map((r) => [r.empNo, Number(r.staffId)]));
  const deptName = new Map(org.departments.map((d) => [d.key, d.name]));
  const storeRows = await db<{ staffId: number; name: string }[]>`SELECT x.staff_id, st.name FROM staff_stores x JOIN stores st ON st.id = x.store_id`;
  const storesOf = new Map<number, string[]>();
  for (const r of storeRows) storesOf.set(Number(r.staffId), [...(storesOf.get(Number(r.staffId)) ?? []), r.name]);

  const rows: OverwriteRow[] = [];
  const writes: Planned['writes'] = [];
  const seenPhone = new Map<string, number>();
  const seenEmpNo = new Map<string, number>();
  for (const r of sheet.rows) {
    const cell = (name: string) => {
      const i = col(name);
      return i < 0 ? '' : (r.cells[i] ?? '').trim();
    };
    const phone = cell('手机号').replace(/[\s-]/g, '');
    const errors: string[] = [];
    const notes: string[] = [];
    const diff: OverwriteDiff = {};
    const raw = { name: cell('姓名'), empNo: cell('工号'), department: cell('部门'), hireDate: cell('入职日期') };
    if (!/^1\d{10}$/.test(phone)) {
      rows.push({ row: r.row, phone, staffId: null, name: raw.name, kind: 'error', diff, errors: [`手机号「${phone}」要是 11 位`], notes });
      continue;
    }
    if (seenPhone.has(phone)) {
      rows.push({ row: r.row, phone, staffId: null, name: raw.name, kind: 'error', diff, errors: [`手机号与第 ${seenPhone.get(phone)} 行重复`], notes });
      continue;
    }
    seenPhone.set(phone, r.row);
    const e = byPhone.get(phone);
    if (!e) {
      rows.push({ row: r.row, phone, staffId: null, name: raw.name, kind: 'unmatched', diff, errors: [], notes: ['没有这个手机号的在职员工（可以带去「批量开通」新增）'], raw });
      continue;
    }
    if (!e.active) errors.push('账号已停用');
    if (!isTopActor(actor) && top(e)) errors.push('总裁、技术支持部的信息只有总裁能改');
    const write: Planned['writes'][number] = { staffId: e.staffId, row: r.row, before: {} };
    if (raw.name && raw.name !== e.name) {
      if ([...raw.name].length > 20) errors.push('姓名最多 20 个字');
      diff.name = [e.name, raw.name];
      write.name = raw.name;
      write.before.name = e.name;
    }
    const job = cell('职位');
    if (job && job !== (e.jobTitleName ?? '')) {
      const j = jobByName.get(job);
      if (!j || !j.active) errors.push(`职位「${job}」不在职位字典里（或已停用），先在「职位字典」里加`);
      else {
        diff.jobTitle = [e.jobTitleName, job];
        write.jobTitleId = Number(j.id);
        write.jobTitle = job;
        write.before.jobTitleId = e.jobTitleId;
      }
    }
    const grade = cell('职级');
    if (grade && grade !== (e.grade ?? '')) {
      if ([...grade].length > 20) errors.push('职级最多 20 个字');
      diff.grade = [e.grade, grade];
      write.grade = grade;
      write.before.grade = e.grade;
    }
    if (raw.empNo && raw.empNo !== (e.empNo ?? '')) {
      if (!EMP_NO_PATTERN.test(raw.empNo)) errors.push('工号为 1–20 位字母、数字、- 或 _');
      else if (empNos.has(raw.empNo) && empNos.get(raw.empNo) !== e.staffId) errors.push(`工号 ${raw.empNo} 已经有人用了`);
      else if (seenEmpNo.has(raw.empNo)) errors.push(`工号与第 ${seenEmpNo.get(raw.empNo)} 行重复`);
      diff.empNo = [e.empNo, raw.empNo];
      write.empNo = raw.empNo;
      write.before.empNo = e.empNo;
    }
    if (raw.empNo) seenEmpNo.set(raw.empNo, r.row);
    if (raw.hireDate && raw.hireDate !== (e.hireDate ?? '')) {
      if (!isDate(raw.hireDate)) errors.push(`入职日期「${raw.hireDate}」写成 2026-01-31`);
      diff.hireDate = [e.hireDate, raw.hireDate];
      write.hireDate = raw.hireDate;
      write.before.hireDate = e.hireDate;
    }
    // 只提醒不改的（OW1）：部门、门店、状态
    const curDept = e.department ? (deptName.get(e.department) ?? '') : '';
    if (raw.department && raw.department !== curDept) notes.push(`部门写的是「${raw.department}」，现在是「${curDept || '未设'}」：改部门会改岗位权限，请在「员工账号」里改`);
    const store = cell('所属门店');
    const curStores = storesOf.get(e.staffId) ?? [];
    if (store && !curStores.includes(store)) notes.push(`所属门店写的是「${store}」，现在是「${curStores.join('、') || '本店'}」：请在「员工账号」里调店`);
    const status = cell('状态');
    if (status && STATUS[status] === undefined) errors.push('状态写「在职」或「离职」');
    else if (status && STATUS[status] !== e.status) notes.push(`状态写的是「${status}」：办离职、复职请在「组织架构」里办`);
    const kind: OverwriteRow['kind'] = errors.length ? 'error' : Object.keys(diff).length ? 'update' : 'same';
    rows.push({ row: r.row, phone, staffId: e.staffId, name: e.name, kind, diff, errors, notes });
    if (kind === 'update') writes.push(write);
  }
  return { sha256: sheet.sha256, rows, writes };
}

const countsOf = (rows: OverwriteRow[]) => ({
  update: rows.filter((r) => r.kind === 'update').length,
  same: rows.filter((r) => r.kind === 'same').length,
  unmatched: rows.filter((r) => r.kind === 'unmatched').length,
  error: rows.filter((r) => r.kind === 'error').length,
});

async function batchOf(db: Db, id: number): Promise<OverwriteBatch> {
  const [b] = await db<
    {
      id: number;
      fileName: string;
      rowCount: number;
      result: { counts: OverwriteBatch['counts']; problems: OverwriteBatch['problems'] };
      createdByName: string;
      createdAt: Date;
      rolledBackAt: Date | null;
      rolledBackByName: string | null;
    }[]
  >`
    SELECT o.id, o.file_name, o.row_count, o.result, s.display_name AS created_by_name, o.created_at, o.rolled_back_at, r.display_name AS rolled_back_by_name
    FROM oa_staff_overwrites o JOIN staff s ON s.id = o.created_by LEFT JOIN staff r ON r.id = o.rolled_back_by WHERE o.id = ${id}`;
  if (!b) throw notFound('导入批次不存在');
  return {
    id: Number(b.id),
    fileName: b.fileName,
    rowCount: b.rowCount,
    counts: b.result.counts,
    problems: b.result.problems,
    createdByName: b.createdByName,
    createdAt: new Date(b.createdAt).toISOString(),
    rolledBackAt: b.rolledBackAt ? new Date(b.rolledBackAt).toISOString() : null,
    rolledBackByName: b.rolledBackByName,
  };
}

async function lockStaff(tx: Tx, ids: number[]) {
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  if (!sorted.length) return;
  await tx`SELECT id FROM staff WHERE id = ANY(${sorted}::bigint[]) ORDER BY id FOR NO KEY UPDATE`;
  await tx`SELECT staff_id FROM staff_profiles WHERE staff_id = ANY(${sorted}::bigint[]) ORDER BY staff_id FOR UPDATE`;
}

async function apply(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<{ batch: OverwriteBatch; replayed: boolean }> {
  const f = parse(ApplyInput, raw);
  const prepared = await prepareImport(sheetOf(f));
  const r = await withTx(deps.sql, async (tx) => {
    // 先按编号排队再查批次，连点两次时，后一次要能看到先提交的结果。
    await lockOpKey(tx, f.clientKey);
    const [seen] = await tx<{ id: number; createdBy: number; fileName: string; fileSha256: string }[]>`
      SELECT id, created_by, file_name, file_sha256 FROM oa_staff_overwrites WHERE client_key = ${f.clientKey}`;
    if (seen) {
      if (Number(seen.createdBy) !== actor.id || seen.fileName !== f.fileName || seen.fileSha256 !== sheetDigest(f.csv ?? Buffer.from(f.xlsxBase64!, 'base64'))) {
        throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一次导入，请刷新页面后重新选择文件');
      }
      return { id: Number(seen.id), replayed: true };
    }
    // 与「确认作废」串行：已作废的编号晚到也不写（Codex 安全审查 713ae22）
    if (await isFenced(tx, f.clientKey, ['oa_staff_overwrite'])) throw conflict('OP_ABANDONED', '这次导入已确认作废，请重新选择文件');
    // 同一时间只跑一批；要改的员工按 id 升序锁住以后重算一遍
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('oa_staff_overwrite', 0))`;
    const sheet = prepared();
    const first = await plan(tx, sheet, actor);
    await lockStaff(
      tx,
      first.writes.map((w) => w.staffId),
    );
    const p = await plan(tx, sheet, actor);
    if (p.writes.some((w) => !first.writes.some((x) => x.staffId === w.staffId))) throw conflict('IMPORT_STALE', '员工信息刚有变动，请重新预览');
    if (!p.writes.length) throw unprocessable('IMPORT_NOTHING', '没有要覆盖的行（都没变、没匹配到或有问题）');
    try {
      for (const w of p.writes) {
        if (w.name !== undefined) await tx`UPDATE staff SET display_name = ${w.name} WHERE id = ${w.staffId}`;
        const sets = {
          ...(w.jobTitleId !== undefined ? { job_title_id: w.jobTitleId } : {}),
          ...(w.grade !== undefined ? { grade: w.grade } : {}),
          ...(w.empNo !== undefined ? { emp_no: w.empNo } : {}),
          ...(w.hireDate !== undefined ? { hire_date: w.hireDate } : {}),
        };
        if (Object.keys(sets).length) {
          await tx`INSERT INTO staff_profiles (staff_id, updated_by) VALUES (${w.staffId}, ${actor.id}) ON CONFLICT (staff_id) DO NOTHING`;
          await tx`UPDATE staff_profiles SET ${tx(sets)}, version = version + 1, updated_at = now(), updated_by = ${actor.id} WHERE staff_id = ${w.staffId}`;
        }
      }
    } catch (e) {
      if (isUniqueViolation(e, 'staff_profiles_emp_no_key')) throw conflict('EMP_NO_EXISTS', '有工号刚被别人用了，请重新预览');
      throw e;
    }
    const problems = p.rows.filter((x) => x.kind === 'error' || x.kind === 'unmatched').map((x) => ({ row: x.row, phone: x.phone, message: [...x.errors, ...x.notes].join('；') }));
    const [rec] = await tx<{ id: number }[]>`
      INSERT INTO oa_staff_overwrites (file_name, file_sha256, row_count, result, created_by, client_key)
      VALUES (${f.fileName}, ${p.sha256}, ${p.rows.length}, ${tx.json({ counts: countsOf(p.rows), problems } as never)}, ${actor.id}, ${f.clientKey})
      RETURNING id`;
    const id = Number(rec!.id);
    for (const w of p.writes) {
      const after = { name: w.name, jobTitleId: w.jobTitleId, grade: w.grade, empNo: w.empNo, hireDate: w.hireDate };
      await tx`INSERT INTO oa_staff_overwrite_rows (overwrite_id, staff_id, row_no, before, after) VALUES (${id}, ${w.staffId}, ${w.row}, ${tx.json(w.before as never)}, ${tx.json(after as never)})`;
    }
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'oa_staff_overwrite',
      targetType: 'oa_staff_overwrite',
      targetId: id,
      detail: { fileName: f.fileName, rows: p.rows.length, updated: p.writes.length },
      ip,
    });
    return { id, replayed: false };
  });
  return { batch: await batchOf(deps.sql, r.id), replayed: r.replayed };
}

/** 回滚一批：还等于「改后」的字段改回「改前」；之后又被改过的不动 */
async function rollback(deps: Deps, id: number, actor: Actor, ip?: string): Promise<OverwriteBatch> {
  await withTx(deps.sql, async (tx) => {
    const [b] = await tx<{ rolledBackAt: Date | null; createdBy: number }[]>`SELECT rolled_back_at, created_by FROM oa_staff_overwrites WHERE id = ${id} FOR UPDATE`;
    if (!b) throw notFound('导入批次不存在');
    // 只管本门店的只能回滚自己导入的（与导入记录列表同一条，Codex 安全审查 713ae22）
    if (!(await orgScope(tx, actor)).all && Number(b.createdBy) !== actor.id) throw notFound('导入批次不存在');
    if (b.rolledBackAt) throw conflict('ROLLED_BACK', '这一批已经回滚过了');
    const rows = await tx<{ staffId: number; before: Record<string, unknown>; after: Record<string, unknown> }[]>`
      SELECT staff_id, before, after FROM oa_staff_overwrite_rows WHERE overwrite_id = ${id} ORDER BY staff_id`;
    await lockStaff(
      tx,
      rows.map((r) => Number(r.staffId)),
    );
    // 锁住以后再核对（与导入时 plan() 同一套）：总裁、技术支持部的账号只有总裁能改（Codex 审查 d7b33b9）；不分门店（店主 2026-12-13 WO1）
    const visible = new Map((await loadOrg(tx)).employees.map((e) => [e.staffId, e]));
    const top = await topAccountsOf(tx);
    if (rows.some((r) => !visible.has(Number(r.staffId)))) throw forbidden('这一批里有已经不在组织架构里的账号，请总裁回滚');
    if (!isTopActor(actor) && rows.some((r) => top(visible.get(Number(r.staffId))!))) throw forbidden('这一批里有总裁、技术支持部的账号，只有总裁能回滚');
    for (const r of rows) {
      const sid = Number(r.staffId);
      if (r.after.name !== undefined) await tx`UPDATE staff SET display_name = ${r.before.name as string} WHERE id = ${sid} AND display_name = ${r.after.name as string}`;
      if (r.after.jobTitleId !== undefined)
        await tx`UPDATE staff_profiles SET job_title_id = ${(r.before.jobTitleId as number | null) ?? null}, version = version + 1 WHERE staff_id = ${sid} AND job_title_id = ${r.after.jobTitleId as number}`;
      if (r.after.grade !== undefined)
        await tx`UPDATE staff_profiles SET grade = ${(r.before.grade as string | null) ?? null}, version = version + 1 WHERE staff_id = ${sid} AND grade = ${r.after.grade as string}`;
      if (r.after.empNo !== undefined)
        await tx`UPDATE staff_profiles SET emp_no = ${(r.before.empNo as string | null) ?? null}, version = version + 1 WHERE staff_id = ${sid} AND emp_no = ${r.after.empNo as string}`;
      if (r.after.hireDate !== undefined)
        await tx`UPDATE staff_profiles SET hire_date = ${(r.before.hireDate as string | null) ?? null}, version = version + 1 WHERE staff_id = ${sid} AND hire_date = ${r.after.hireDate as string}`;
    }
    await tx`UPDATE oa_staff_overwrites SET rolled_back_at = now(), rolled_back_by = ${actor.id} WHERE id = ${id}`;
    await writeAudit(tx, { staffId: actor.id, action: 'oa_staff_overwrite', targetType: 'oa_staff_overwrite', targetId: id, detail: { action: 'rollback', staff: rows.length }, ip });
  });
  return batchOf(deps.sql, id);
}

export function overwriteTemplate(): Promise<Buffer> {
  return writeXlsx({
    name: '员工信息导入覆盖',
    columns: STAFF_OVERWRITE_COLUMNS.map((c) => ({ header: c, width: c === '手机号' ? 14 : c === '所属门店' ? 14 : 11 })),
    rows: [['13800000000', '示例：张三（请替换）', '服务顾问', 'P2', 'A001', '2026-03-01', '前厅部', '', '在职']],
  });
}

export function registerOaStaffOverwriteRoutes(app: FastifyInstance, deps: Deps) {
  const gate = guardAny('hr.org', 'staff.manage');
  const P = '/api/oa/staff-overwrites';
  const check = async (actor: Actor) => {
    if (!(await managesOrg(deps.sql, actor))) throw forbidden('只有管组织架构的人能导入覆盖员工信息');
  };
  app.get(`${P}/template`, { preHandler: gate }, async (_req, reply) => replyXlsx(reply, '员工信息导入覆盖模板.xlsx', await overwriteTemplate()));
  app.get(P, { preHandler: gate }, async (req): Promise<OverwriteBatch[]> => {
    await check(req.actor);
    // 批次的结果里有导入文件里的手机号与原因（含没匹配到的人）：管全店的看全部，只管本门店的只看自己导入的（Codex 审查 d7b33b9）
    const scope = await orgScope(deps.sql, req.actor);
    const rows = await deps.sql<{ id: number }[]>`
      SELECT id FROM oa_staff_overwrites ${scope.all ? deps.sql`` : deps.sql`WHERE created_by = ${req.actor.id}`} ORDER BY id DESC LIMIT 30`;
    const out: OverwriteBatch[] = [];
    for (const r of rows) out.push(await batchOf(deps.sql, Number(r.id)));
    return out;
  });
  app.post(`${P}/preview`, { preHandler: gate, bodyLimit: 6 * 1024 * 1024 }, async (req): Promise<OverwritePreview> => {
    await check(req.actor);
    const f = parse(FileInput, req.body);
    const p = await plan(deps.sql, await sheetOf(f), req.actor);
    return { fileName: f.fileName, fileSha256: p.sha256, rows: p.rows, counts: countsOf(p.rows) };
  });
  app.post(P, { preHandler: gate, bodyLimit: 6 * 1024 * 1024 }, async (req, reply) => {
    await check(req.actor);
    return replyOnce(reply, await apply(deps, req.body, req.actor, req.ip));
  });
  // 执行没收到结果：按操作编号查回（只认本人导入的）、确认作废（之后晚到的原请求不再写）。页面不再从本机原样重发文件
  const opState = async (db: Db, key: string, actor: Actor): Promise<OaOpState> => {
    const [b] = await db<{ id: number; createdBy: number }[]>`SELECT id, created_by FROM oa_staff_overwrites WHERE client_key = ${key}::uuid`;
    if (b) {
      if (Number(b.createdBy) !== actor.id) throw forbidden('这个操作编号不是你的');
      return { state: 'done', id: Number(b.id) };
    }
    return (await isFenced(db, key, ['oa_staff_overwrite'])) ? { state: 'abandoned' } : { state: 'unknown' };
  };
  const OpKey = z.object({ key: z.uuid('操作编号格式不正确') });
  app.get(`${P}/ops/:key`, { preHandler: gate }, async (req): Promise<OaOpState> => {
    await check(req.actor);
    return opState(deps.sql, parse(OpKey, req.params).key, req.actor);
  });
  app.post(`${P}/ops/:key/abandon`, { preHandler: gate }, async (req): Promise<OaOpState> => {
    await check(req.actor);
    const { key } = parse(OpKey, req.params);
    return deps.sql.begin(async (tx) => {
      await fenceKey(tx, key, 'oa_staff_overwrite', req.actor.id);
      return opState(tx, key, req.actor);
    });
  });
  app.post(`${P}/:id/rollback`, { preHandler: gate }, async (req) => {
    await check(req.actor);
    return rollback(deps, parse(idParam, req.params).id, req.actor, req.ip);
  });
}
