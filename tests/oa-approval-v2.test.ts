// 8.3.64 OA 审批流程管理 2.0（docs/OA_APPROVAL_V2.md；店主 2026-12-05《OA审批流程管理系统开发需求文档》）：
//   · 权限：人事行政员工、管理员能新建，普通员工没有（接口拦）；创建人改自己的、被指定编辑人只改被指定的、管理员改全部；停用、删除只有管理员；
//   · 草稿只有创建人、编辑人、管理员看得到，发布后全员可发起；可见部门外的人看不到也发不了；
//   · 自建流程：指定人员、岗位、发起人自选、主管；条件分支（金额阈值）；抄送；版本日志与操作审计；改了只影响之后发起的单（单据记发起时的版本）；
//   · 处理：退回到之前通过过的某一级、归档；常用置顶；超时提醒只发一次；内置模板有功能区。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APPROVAL_MODELS } from '../src/shared/oa-approval-models';
import type { ApprovalDetail, ApprovalSaved, LaunchTemplate, ManagedTemplate, TemplateDraft, TemplateVersionItem } from '../src/shared/oa-approval';
import { runApprovalTimeoutReminders } from '../src/server/modules/oa/approvals';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
type Emp = { id: number; cookie: string };
const emp: Record<string, Emp> = {};
const err = (r: { body: unknown }) => (r.body as { error: { code: string } }).error?.code;

const hire = async (username: string, position: string): Promise<Emp> => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: username, position, password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${username}`;
  return { id: (r.body as { id: number }).id, cookie: await login(ctx.app, username) };
};
const model = (key: string): TemplateDraft => {
  const m = APPROVAL_MODELS.find((x) => x.key === key)!;
  return { name: m.name, zone: m.zone, icon: m.icon, description: m.description, fields: m.fields, flow: m.flow, cc: m.cc, scope: [], timeoutHours: 24 };
};
const create = (who: Emp, draft: TemplateDraft, publish = false) =>
  api<ManagedTemplate>(ctx.app, who.cookie, 'POST', '/api/oa/approval/designer/templates', { clientKey: randomUUID(), draft, publish });
const submit = (who: Emp, templateId: number, form: object, picks: Record<string, number> = {}) =>
  api<ApprovalSaved>(ctx.app, who.cookie, 'POST', '/api/oa/approvals', { clientKey: randomUUID(), templateId, form, picks });
const act = (who: Emp, id: number, body: object) => api<ApprovalSaved>(ctx.app, who.cookie, 'POST', `/api/oa/approvals/${id}/act`, { clientKey: randomUUID(), ...body });
const launchable = async (who: Emp) => (await api<LaunchTemplate[]>(ctx.app, who.cookie, 'GET', '/api/oa/approval/templates')).body;

beforeAll(async () => {
  ctx = await setup();
  emp.staff = await hire('v2_staff', 'front.staff');
  emp.lead = await hire('v2_lead', 'front.lead');
  emp.hrStaff = await hire('v2_hrs', 'hr.staff');
  emp.hrStaff2 = await hire('v2_hrs2', 'hr.staff');
  emp.hrLead = await hire('v2_hrl', 'hr.lead');
  emp.fin = await hire('v2_fin', 'finance.lead');
  emp.gmo = await hire('v2_gmo', 'gmo');
  emp.eng = await hire('v2_eng', 'eng.staff');
});
afterAll(async () => ctx?.close());

describe('模板 2.0：权限与状态', () => {
  it('普通员工不能新建；人事行政员工能建草稿，草稿只有创建人、编辑人、管理员看得到；发布后全员可发起', async () => {
    expect((await create(emp.staff!, model('car'))).status).toBe(403);
    const r = await create(emp.hrStaff!, model('car'));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ status: 'draft', zone: 'admin', builtin: false, createdBy: emp.hrStaff!.id, can: { edit: true, editors: true, status: false, delete: false } });
    // 草稿：别的人事员工看不到，管理员（人力行政部负责人有 oa.templates）看得到；员工发起页里没有
    const other = (await api<ManagedTemplate[]>(ctx.app, emp.hrStaff2!.cookie, 'GET', '/api/oa/approval/designer/templates')).body;
    expect(other.some((t) => t.id === r.body.id)).toBe(false);
    const admin = (await api<ManagedTemplate[]>(ctx.app, emp.hrLead!.cookie, 'GET', '/api/oa/approval/designer/templates')).body;
    expect(admin.find((t) => t.id === r.body.id)?.can).toMatchObject({ edit: true, status: true, delete: true });
    expect((await launchable(emp.staff!)).some((t) => t.id === r.body.id)).toBe(false);
    expect(err(await submit(emp.staff!, r.body.id, {}))).toBe('NOT_FOUND');
    // 创建人发布
    const pub = await api<ManagedTemplate>(ctx.app, emp.hrStaff!.cookie, 'POST', `/api/oa/approval/designer/templates/${r.body.id}/status`, { version: r.body.version, status: 'published' });
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    expect(pub.body.status).toBe('published');
    expect((await launchable(emp.staff!)).find((t) => t.id === r.body.id)).toMatchObject({ zone: 'admin', name: '用车申请' });
    // 停用只有管理员
    expect((await api(ctx.app, emp.hrStaff!.cookie, 'POST', `/api/oa/approval/designer/templates/${r.body.id}/status`, { version: pub.body.version, status: 'disabled' })).status).toBe(403);
    const off = await api<ManagedTemplate>(ctx.app, emp.hrLead!.cookie, 'POST', `/api/oa/approval/designer/templates/${r.body.id}/status`, { version: pub.body.version, status: 'disabled' });
    expect(off.body.status).toBe('disabled');
    expect((await launchable(emp.staff!)).some((t) => t.id === r.body.id)).toBe(false);
    const versions = (await api<TemplateVersionItem[]>(ctx.app, emp.hrLead!.cookie, 'GET', `/api/oa/approval/designer/templates/${r.body.id}/versions`)).body;
    expect(versions.map((v) => v.action)).toEqual(['disable', 'publish', 'create']);
  });

  it('编辑授权：创建人指定的人能编辑那一个模板；未授权的被拒；增删即时生效；被指定的人不能新建（没有新建权限时）', async () => {
    const t = (await create(emp.hrStaff!, { ...model('goods'), name: '物品领用A' }, true)).body;
    const edit = (who: Emp, cur: ManagedTemplate, name: string) =>
      api<ManagedTemplate>(ctx.app, who.cookie, 'PUT', `/api/oa/approval/designer/templates/${cur.id}`, { version: cur.version, draft: { ...model('goods'), name } });
    expect((await edit(emp.hrStaff2!, t, '物品领用B')).status).toBe(403);
    expect((await edit(emp.eng!, t, '物品领用B')).status).toBe(403);
    // 别人不能指定编辑人
    expect((await api(ctx.app, emp.hrStaff2!.cookie, 'PUT', `/api/oa/approval/designer/templates/${t.id}/editors`, { version: t.version, staffIds: [emp.hrStaff2!.id] })).status).toBe(403);
    const g = await api<ManagedTemplate>(ctx.app, emp.hrStaff!.cookie, 'PUT', `/api/oa/approval/designer/templates/${t.id}/editors`, { version: t.version, staffIds: [emp.eng!.id] });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    expect(g.body.editors.map((e) => e.id)).toEqual([emp.eng!.id]);
    const byEng = await edit(emp.eng!, g.body, '物品领用B');
    expect(byEng.status, JSON.stringify(byEng.body)).toBe(200);
    expect(byEng.body).toMatchObject({ name: '物品领用B', can: { edit: true, editors: false } });
    // 列表上的创建人与最近修改人（版本日志）
    expect(byEng.body).toMatchObject({ createdByName: 'v2_hrs', updatedByName: 'v2_eng' });
    expect(byEng.body.createdAt).not.toBeNull();
    expect(byEng.body.updatedAt).not.toBeNull();
    // 被指定编辑人不能新建、也不能再指定别人
    expect((await create(emp.eng!, { ...model('goods'), name: '工程物品' })).status).toBe(403);
    // 旧版本被拒
    expect(err(await edit(emp.hrStaff!, g.body, '物品领用C'))).toBe('TEMPLATE_CHANGED');
    // 取消授权即时生效
    const ug = await api<ManagedTemplate>(ctx.app, emp.hrStaff!.cookie, 'PUT', `/api/oa/approval/designer/templates/${t.id}/editors`, { version: byEng.body.version, staffIds: [] });
    expect(ug.status).toBe(200);
    expect((await edit(emp.eng!, ug.body, '物品领用D')).status).toBe(403);
    // 管理员能删（内置的不能）
    const del = await api(ctx.app, emp.hrLead!.cookie, 'POST', `/api/oa/approval/designer/templates/${t.id}/status`, { version: ug.body.version, status: 'deleted' });
    expect(del.status, JSON.stringify(del.body)).toBe(200);
    const leave = (await api<ManagedTemplate[]>(ctx.app, emp.hrLead!.cookie, 'GET', '/api/oa/approval/designer/templates')).body.find((x) => x.code === 'leave')!;
    expect(leave).toMatchObject({ builtin: true, zone: 'hr', can: { delete: false } });
    expect((await api(ctx.app, emp.hrLead!.cookie, 'POST', `/api/oa/approval/designer/templates/${leave.id}/status`, { version: leave.version, status: 'deleted' })).status).toBe(403);
  });

  it('核对：没有字段、没有节点、条件字段不存在、同名都拒；同一个操作编号重提拿回同一个', async () => {
    const base = model('general_apply');
    expect(err(await create(emp.hrStaff!, { ...base, name: '空的', fields: [] }))).toBe('TEMPLATE_INVALID');
    expect(err(await create(emp.hrStaff!, { ...base, name: '没节点', flow: [] }))).toBe('TEMPLATE_INVALID');
    expect(err(await create(emp.hrStaff!, { ...base, name: '坏条件', flow: [{ id: 'n1', label: '主管', approver: { kind: 'dept_head' }, when: { field: 'nope', op: 'gt', value: 1 } }] }))).toBe(
      'TEMPLATE_INVALID',
    );
    expect(err(await create(emp.hrStaff!, { ...base, name: '请假' }))).toBe('TEMPLATE_NAME_TAKEN');
    const clientKey = randomUUID();
    const a = await api<ManagedTemplate>(ctx.app, emp.hrStaff!.cookie, 'POST', '/api/oa/approval/designer/templates', { clientKey, draft: { ...base, name: '重提的' } });
    const b = await api<ManagedTemplate>(ctx.app, emp.hrStaff!.cookie, 'POST', '/api/oa/approval/designer/templates', { clientKey, draft: { ...base, name: '重提的' } });
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect(b.body.id).toBe(a.body.id);
  });
});

describe('模板 2.0：没收到结果', () => {
  it('新建按编号查回（只认本人的）；查不到的确认作废后，晚到的原请求被拒（Codex 安全审查 713ae22）', async () => {
    const key = randomUUID();
    const ops = `/api/oa/approval/designer/ops/${key}`;
    expect((await api(ctx.app, emp.hrStaff!.cookie, 'GET', ops)).body).toEqual({ state: 'unknown' });
    expect((await api(ctx.app, emp.hrStaff!.cookie, 'POST', `${ops}/abandon`, {})).body).toEqual({ state: 'abandoned' });
    const late = await api(ctx.app, emp.hrStaff!.cookie, 'POST', '/api/oa/approval/designer/templates', { clientKey: key, draft: { ...model('loan'), name: '作废的借款' }, publish: false });
    expect(err(late)).toBe('OP_ABANDONED');
    const key2 = randomUUID();
    const made = await api<ManagedTemplate>(ctx.app, emp.hrStaff!.cookie, 'POST', '/api/oa/approval/designer/templates', {
      clientKey: key2,
      draft: { ...model('loan'), name: '查回的借款' },
      publish: false,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await api(ctx.app, emp.hrStaff!.cookie, 'GET', `/api/oa/approval/designer/ops/${key2}`)).body).toEqual({ state: 'done', id: made.body.id });
    expect((await api(ctx.app, emp.hrStaff2!.cookie, 'GET', `/api/oa/approval/designer/ops/${key2}`)).status).toBe(403);
    expect((await api(ctx.app, emp.staff!.cookie, 'POST', `/api/oa/approval/designer/ops/${randomUUID()}/abandon`, {})).status).toBe(403);
  });
});

describe('模板 2.0：流程', () => {
  it('付款申请模型：金额不超过 5000 走主管 → 财务；超过加总经办；单据记发起时的版本，改模板不影响已发起的', async () => {
    const t = (await create(emp.hrLead!, model('payment'), true)).body;
    const small = await submit(emp.staff!, t.id, { payee: '供应商甲', amount: 300_000, title: '货款' });
    expect(small.status, JSON.stringify(small.body)).toBe(201);
    expect(small.body.approval.steps.map((s) => s.approverId)).toEqual([emp.lead!.id, emp.fin!.id]);
    expect(small.body.approval.templateVersion).toBe(t.version);
    const big = await submit(emp.staff!, t.id, { payee: '供应商乙', amount: 800_000, title: '设备款' });
    expect(big.body.approval.steps.map((s) => [s.label, s.approverId])).toEqual([
      ['部门主管审批', emp.lead!.id],
      ['总经办审批', emp.gmo!.id],
      ['财务审核', emp.fin!.id],
    ]);
    // 改模板（去掉财务那一级），之前的单不变
    const edited = await api<ManagedTemplate>(ctx.app, emp.hrLead!.cookie, 'PUT', `/api/oa/approval/designer/templates/${t.id}`, {
      version: t.version,
      draft: { ...model('payment'), flow: model('payment').flow.slice(0, 2) },
    });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    const after = await submit(emp.staff!, t.id, { payee: '供应商丙', amount: 300_000, title: '杂费' });
    expect(after.body.approval.steps.map((s) => s.approverId)).toEqual([emp.lead!.id]);
    expect(after.body.approval.templateVersion).toBe(edited.body.version);
    const old = await api<ApprovalDetail>(ctx.app, emp.staff!.cookie, 'GET', `/api/oa/approvals/${small.body.approval.id}`);
    expect(old.body.steps.map((s) => s.approverId)).toEqual([emp.lead!.id, emp.fin!.id]);
  });

  it('发起人自选：不选不让提交、不能选自己；选了的人审批', async () => {
    const t = (await create(emp.hrLead!, model('dispatch'), true)).body;
    const form = { title: '换灯泡', place: '男宾大堂', due: '2026-12-31T10:00', urgency: '一般' };
    expect(err(await submit(emp.staff!, t.id, form))).toBe('APPROVER_PICK');
    expect(err(await submit(emp.staff!, t.id, form, { n2: emp.staff!.id }))).toBe('APPROVER_PICK');
    const ok = await submit(emp.staff!, t.id, form, { n2: emp.eng!.id });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.approval.steps.map((s) => s.approverId)).toEqual([emp.lead!.id, emp.eng!.id]);
  });

  it('退回到之前通过过的一级：从那一级重新审；归档：结束了的单才行，归档后默认列表不显示', async () => {
    const t = (await create(emp.hrLead!, { ...model('transfer'), name: '调岗申请A' }, true)).body;
    const s = (await submit(emp.staff!, t.id, { from: '收银', to: '接待', date: '2027-01-01', reason: '个人意愿' })).body.approval;
    expect(s.steps.map((x) => x.approverId)).toEqual([emp.lead!.id, emp.hrLead!.id, emp.gmo!.id]);
    let d = (await act(emp.lead!, s.id, { action: 'approve', stepId: s.pendingStepId, comment: '' })).body.approval;
    d = (await act(emp.hrLead!, s.id, { action: 'approve', stepId: d.pendingStepId, comment: '' })).body.approval;
    expect(d.can.return).toBe(false);
    const gmoView = (await api<ApprovalDetail>(ctx.app, emp.gmo!.cookie, 'GET', `/api/oa/approvals/${s.id}`)).body;
    expect(gmoView.can.return).toBe(true);
    expect(gmoView.returnTargets.map((x) => x.seq)).toEqual([1, 2]);
    expect(err(await act(emp.gmo!, s.id, { action: 'return', stepId: gmoView.pendingStepId, toSeq: 1, comment: '' }))).toBe('BAD_REQUEST');
    const back = await act(emp.gmo!, s.id, { action: 'return', stepId: gmoView.pendingStepId, toSeq: 2, comment: '人事再核一下' });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    const pending = back.body.approval.steps.find((x) => x.status === 'pending')!;
    expect(pending).toMatchObject({ seq: 2, approverId: emp.hrLead!.id });
    expect(back.body.approval.steps.some((x) => x.status === 'returned')).toBe(true);
    expect(back.body.approval.events.at(-1)).toMatchObject({ kind: 'return', comment: '人事再核一下' });
    // 审批中不能归档
    expect(err(await act(emp.staff!, s.id, { action: 'archive' }))).toBe('ARCHIVE_PENDING');
    d = (await act(emp.hrLead!, s.id, { action: 'approve', stepId: back.body.approval.pendingStepId, comment: '' })).body.approval;
    d = (await act(emp.gmo!, s.id, { action: 'approve', stepId: d.pendingStepId, comment: '' })).body.approval;
    expect(d.status).toBe('approved');
    expect(d.can.archive).toBe(true); // 总经办有「全部审批单」
    expect((await api<ApprovalDetail>(ctx.app, emp.lead!.cookie, 'GET', `/api/oa/approvals/${s.id}`)).body.can.archive).toBe(false); // 链上的主管不是发起人
    const ar = await act(emp.staff!, s.id, { action: 'archive' });
    expect(ar.status, JSON.stringify(ar.body)).toBe(200);
    expect(ar.body.approval.archivedAt).not.toBeNull();
    const mine = (await api<{ items: { id: number }[] }>(ctx.app, emp.staff!.cookie, 'GET', '/api/oa/approvals?box=mine')).body.items;
    expect(mine.some((x) => x.id === s.id)).toBe(false);
    const archived = (await api<{ items: { id: number }[] }>(ctx.app, emp.staff!.cookie, 'GET', '/api/oa/approvals?box=mine&archived=1')).body.items;
    expect(archived.map((x) => x.id)).toEqual([s.id]);
  });

  it('可见部门：不在范围里的看不到、发不了；常用置顶；超时提醒只发一次', async () => {
    const t = (await create(emp.hrLead!, { ...model('certificate'), name: '证明开具A', scope: ['front'] }, true)).body;
    expect((await launchable(emp.staff!)).some((x) => x.id === t.id)).toBe(true);
    expect((await launchable(emp.eng!)).some((x) => x.id === t.id)).toBe(false);
    expect(err(await submit(emp.eng!, t.id, { kind: '在职证明', title: '办签证', copies: 1 }))).toBe('NOT_FOUND');
    expect((await api(ctx.app, emp.staff!.cookie, 'PUT', `/api/oa/approval/templates/${t.id}/favorite`, { favorite: true })).status).toBe(200);
    expect((await launchable(emp.staff!)).find((x) => x.id === t.id)?.favorite).toBe(true);
    expect((await launchable(emp.lead!)).find((x) => x.id === t.id)?.favorite).toBe(false);
    const s = (await submit(emp.staff!, t.id, { kind: '在职证明', title: '办签证', copies: 1 })).body.approval;
    expect(s.steps.map((x) => x.approverId)).toEqual([emp.hrLead!.id]);
    const later = new Date(Date.now() + 25 * 3600_000);
    const n1 = await runApprovalTimeoutReminders(ctx.sql, later);
    expect(n1).toBeGreaterThanOrEqual(1);
    const notes = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM oa_notifications WHERE staff_id = ${emp.hrLead!.id} AND title LIKE '超时提醒%' AND ref_id = ${s.id}`;
    expect(notes[0]!.n).toBe(1);
    expect(await runApprovalTimeoutReminders(ctx.sql, new Date(later.getTime() + 11 * 60_000))).toBe(0);
  });
});
