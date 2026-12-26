// C19 只在隔离合成库中运行。用门店自然日切换模拟跨日，不改到期日和已发生流水。
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import * as dates from '../src/server/lib/dates';
import { prepareReceipt } from './govflow-stock-helpers';
import { offsetPettyAdvance } from '../src/server/modules/govflow/advances';
import { pettyAccountChecks } from '../src/server/modules/petty-accounts';
import type { AdvanceBoard } from '../src/shared/govflow-advances';
import { act, setupPeople, type People } from './govflow-helpers';
import { api, setup, type TestContext } from './helpers';
import { postAdvance } from './erp-kit';

let ctx: TestContext;
let p: People;
let today: string;
const url = '/api/gf/advances';
const c = (user: string) => p.cookies['gf_' + user]!;
const staff = (user: string) => p.ids['gf_' + user]!;
const post = (who: string, path: string, input: Record<string, unknown>) => api(ctx.app, c(who), 'POST', path, input);
const apply = (who: string, input: Record<string, unknown> = {}) =>
  post(who, url, { storeId: 1, clientKey: randomUUID(), departmentId: p.deptId, kind: 'loan', amountCents: 10501, purpose: '合成采购差旅', dueOn: today, ...input });
const op = (who: string, input: Record<string, unknown>) => post(who, url + '/operations', { storeId: 1, clientKey: randomUUID(), evidence: randomUUID(), ...input });
const board = async (who: string) => {
  const r = await api(ctx.app, c(who), 'GET', url);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as AdvanceBoard;
};
const view = async (id: number, who = 'clerk') => (await board(who)).rows.find((x) => x.docId === id)!;
const state = async (id: number) => (await api(ctx.app, c('clerk'), 'GET', '/api/gf/docs/' + id)).body;
const approve = async (docId: number, last = 'fin') => {
  const h = await act(ctx, c('head'), docId, 1);
  expect(h.status, JSON.stringify(h.body)).toBe(200);
  const r = await act(ctx, c(last), docId, 2);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const fund = (handlerId: number, amountCents = 50000) =>
  postAdvance(ctx, ctx.owner, { handlerId, departmentId: p.deptId, advanceDate: today, amountCents, method: 'bank_transfer', evidence: randomUUID() });
const leave = (who: string) => api(ctx.app, ctx.owner, 'POST', '/api/oa/employees/' + staff(who) + '/leave', { version: 0, leaveDate: today });
const shift = (delta: number) => new Date(Date.parse(today + 'T00:00:00Z') + delta * 86400000).toISOString().slice(0, 10);

beforeAll(async () => {
  ctx = await setup();
  p = await setupPeople(ctx);
  today = dates.todayIn(ctx.config.timezone);
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => ctx?.close());

async function rollback() {
  const down = (name: string) => readFile(new URL(`../docs/rollback/${name}.down.sql`, import.meta.url), 'utf8');
  // 1081 以后的迁移会接着在同一作废类型约束末尾追加类型：先按编号从大到小把它们全部撤回，再验证 1050 对原约束的保护。
  // 照库里装着的迁移取，以后再加的不用来这里补。有的脚本自带 BEGIN / COMMIT，去掉才不会把演练提交了
  const inner = async (name: string) => (await down(name)).replace(/^(BEGIN|COMMIT);$/gm, '');
  const installed = await ctx.sql<{ version: string }[]>`SELECT version FROM schema_migrations`;
  const laterVersions = installed
    .map((r) => r.version)
    .filter((v) => Number.parseInt(v, 10) > 1082)
    .sort((a, b) => Number.parseInt(b, 10) - Number.parseInt(a, 10));
  const later = await Promise.all(laterVersions.map((v) => inner(v.replace(/\.sql$/, ''))));
  const unvalidateBoard = await down('1082_board_releases_validate');
  const dropBoard = await down('1081_board_releases');
  const undo = await down('1051_gf_advances_validate');
  const drop = await down('1050_gf_advances');
  return ctx.sql.begin(async (tx) => {
    for (const s of later) await tx.unsafe(s);
    const [dept] =
      await tx`SELECT to_regclass('virtual_assets') IS NULL AND to_regclass('dept_returns') IS NULL AND to_regclass('request_line_stops') IS NULL AS dropped, (SELECT count(*)::int FROM schema_migrations WHERE version IN ${tx(laterVersions)}) AS n`;
    expect(dept).toMatchObject({ dropped: true, n: 0 });
    await tx.unsafe(unvalidateBoard);
    await tx.unsafe(dropBoard);
    const [board] =
      await tx`SELECT to_regclass('board_releases') IS NULL AS dropped, (SELECT count(*)::int FROM schema_migrations WHERE version IN ('1081_board_releases.sql','1082_board_releases_validate.sql')) AS n`;
    expect(board).toMatchObject({ dropped: true, n: 0 });
    await tx.unsafe(undo);
    await tx.unsafe(drop);
    const [row] =
      await tx`SELECT to_regclass('gf_advance_events') IS NULL AS dropped, (SELECT count(*)::int FROM schema_migrations WHERE version IN ('1050_gf_advances.sql','1051_gf_advances_validate.sql')) AS n`;
    expect(row).toMatchObject({ dropped: true, n: 0 });
    throw new Error('仅测试空库回退，恢复原事务');
  });
}
it('空库按逆序回退可移除新表和版本登记，验证后恢复', async () => {
  await expect(rollback()).rejects.toThrow('仅测试空库回退');
  expect(await ctx.sql`SELECT id FROM gf_advance_events`).toHaveLength(0);
  expect(await ctx.sql`SELECT id FROM board_releases`).toHaveLength(0);
});

it('用途、部门、门店及日期真实有效；同号不同内容并发只收一次，审批前不放款，通用执行不能绕过', async () => {
  for (const body of [{ purpose: ' ' }, { dueOn: '2027-02-29' }, { dueOn: undefined }, { amountCents: 0.5 }, { holderId: staff('clerk2') }]) {
    expect((await apply('clerk', body)).status).toBe(400);
  }
  expect((await apply('clerk', { departmentId: p.dept2Id })).status).toBe(403);
  expect((await apply('clerk', { storeId: 2 })).status).toBe(409);
  expect((await apply('clerk', { dueOn: shift(-1) })).body.error.code).toBe('GF_LOAN_DATE');
  const clientKey = randomUUID();
  const pair = await Promise.all([apply('clerk', { clientKey }), apply('clerk', { clientKey, amountCents: 200 })]);
  expect(pair.map((r) => r.status).sort(), JSON.stringify(pair)).toEqual([200, 409]);
  const docId = pair.find((r) => r.status === 200)!.body.docId;
  const d = await state(docId);
  expect(d.payload).toMatchObject({ kind: 'loan', appliedOn: today });
  expect((await apply('clerk', { clientKey, amountCents: d.amountCents })).body).toMatchObject({ docId, replayed: true });
  expect((await apply('clerk2', { clientKey, amountCents: d.amountCents })).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  expect((await op('cash', { docId, kind: 'issue' })).body.error.code).toBe('GF_NOT_APPROVED');
  await approve(docId);
  const approved = await state(docId);
  expect(approved.canExecute).toBe(false);
  expect((await post('clerk', `/api/gf/docs/${docId}/execute`, { version: approved.version, step: 'complete' })).body.error.code).toBe('GF_ADVANCE_STEP');
  expect((await op('clerk', { docId, kind: 'issue' })).status).toBe(403);
  expect(await view(docId, 'clerk2')).toBeUndefined();
  expect((await view(docId, 'cash')).actions).toEqual(['issue']);
  const cancel = await op('chief', { docId, kind: 'cancel', evidence: '申请人取消出差' });
  expect(cancel.status, JSON.stringify(cancel.body)).toBe(200);
  expect((await state(docId)).status).toBe('withdrawn');
  expect((await op('cash', { docId, kind: 'issue' })).status).toBe(409);
});

it('跨日仍保留申请日，到期日当天可借，逾期阻断申请、待发放与旧 ERP 新打款；核销后财总逐单复核', async () => {
  const first = { clientKey: randomUUID(), dueOn: shift(1) };
  const docId = (await apply('clerk', first)).body.docId;
  const clock = vi.spyOn(dates, 'todayIn').mockReturnValue(shift(1));
  await approve(docId);
  const body = { docId, kind: 'issue', clientKey: randomUUID(), evidence: '合成转账流水001' };
  const issued = await Promise.all([op('cash', body), op('cash', body)]);
  expect(
    issued.map((r) => r.status),
    JSON.stringify(issued),
  ).toEqual([200, 200]);
  expect(issued.map((r) => r.body.replayed).sort()).toEqual([false, true]);
  expect(await view(docId)).toMatchObject({ appliedOn: today, dueOn: shift(1), balanceCents: 10501, status: '待还款或核销' });
  const other = (await apply('clerk', { dueOn: shift(3) })).body.docId;
  await approve(other);
  clock.mockReturnValue(shift(2));
  expect((await apply('clerk', first)).body).toMatchObject({ docId, replayed: true });
  expect((await op('cash', body)).body.replayed).toBe(true);
  expect((await op('cash', { ...body, evidence: '另一回单' })).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  expect((await op('cash', { docId: other, kind: 'issue' })).body.error.code).toBe('GF_LOAN_BLOCKED');
  expect((await apply('clerk', { dueOn: shift(4) })).body.error.code).toBe('GF_LOAN_BLOCKED');
  expect((await fund(staff('clerk'))).body.error.code).toBe('GF_LOAN_BLOCKED');
  expect((await leave('clerk')).body.error.code).toBe('GF_LOAN_OPEN');
  expect((await op('chief', { docId, kind: 'release' })).status).toBe(409);
  const payments = await Promise.all([op('cash', { docId, kind: 'repay', amountCents: 6000 }), op('cash', { docId, kind: 'repay', amountCents: 6000 })]);
  expect(payments.map((r) => r.status).sort()).toEqual([200, 409]);
  expect((await view(docId)).balanceCents).toBe(4501);
  expect((await op('fin', { docId, kind: 'writeoff', amountCents: 4501, evidence: 'GF-FP-001' })).status).toBe(200);
  expect((await post('clerk', '/api/gf/expenses', { departmentId: p.deptId, amountCents: 4501, clientKey: randomUUID(), title: '重复报销', invoiceNo: 'gf-fp-001' })).body.error.code).toBe(
    'GF_DUPLICATE_CLAIM',
  );
  expect((await apply('clerk', { dueOn: shift(4) })).body.error.code).toBe('GF_LOAN_BLOCKED');
  expect((await op('cfo', { docId, kind: 'release' })).status).toBe(403);
  const release = { clientKey: randomUUID(), docId, kind: 'release', evidence: '核对清偿流水' };
  expect((await op('chief', release)).status).toBe(200);
  expect((await op('chief', release)).body.replayed).toBe(true);
  expect((await view(docId)).events.map((e) => e.kind)).toEqual(['release', 'writeoff', 'repay', 'issue']);
  expect((await apply('clerk', { dueOn: shift(4) })).status).toBe(200);
  expect((await api(ctx.app, c('chief'), 'GET', '/api/erp/ops/' + release.clientKey + '?type=gf_advance')).body.found).toBe(true);
  expect((await api(ctx.app, c('clerk2'), 'GET', '/api/erp/ops/' + release.clientKey + '?type=gf_advance')).status).toBe(403);
  await expect(ctx.sql`UPDATE gf_advance_events SET evidence='篡改' WHERE doc_id=${docId}`).rejects.toThrow();
});

it('结果待确认可作废；流水已写后若第二步失败，申请状态、流水与编号一起回滚', async () => {
  const docId = (await apply('clerk2')).body.docId;
  await approve(docId);
  const clientKey = randomUUID();
  expect((await post('cash', '/api/erp/ops/' + clientKey + '/abandon', { type: 'gf_advance', summary: '取消待确认' })).body.abandoned).toBe(true);
  expect((await op('cash', { kind: 'issue', docId, clientKey })).body.error.code).toBe('OP_ABANDONED');
  const request = { docId, kind: 'issue', clientKey: randomUUID(), evidence: '合成故障流水' };
  await ctx.sql`CREATE FUNCTION fail_c19() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '合成写入错误'; END $$`;
  await ctx.sql`CREATE TRIGGER c19_injected BEFORE INSERT ON idempotency_keys FOR EACH ROW WHEN (NEW.op_type='gf_advance') EXECUTE FUNCTION fail_c19()`;
  try {
    const r = await op('cash', request);
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.error.code).toBe('IMMUTABLE');
    expect(await view(docId, 'clerk2')).toMatchObject({ events: [], status: '待出纳发放', balanceCents: 0 });
    expect(await ctx.sql`SELECT id FROM gf_docs WHERE id=${docId} AND exec_started_at IS NOT NULL`).toHaveLength(0);
  } finally {
    await ctx.sql`DROP TRIGGER c19_injected ON idempotency_keys`;
    await ctx.sql`DROP FUNCTION fail_c19()`;
  }
  expect((await op('cash', request)).status).toBe(200);
  expect((await op('cash', { docId, kind: 'repay', amountCents: 10501 })).status).toBe(200);
  expect((await view(docId, 'clerk2')).status).toBe('已结清');
});

it('常设开立财总独立复核，金额不自动发放。交接按实际净额重读并留痕，离职及停用先校验', async () => {
  const account = '/api/erp/petty/accounts/' + p.deptId;
  const direct = (custodianId: number | null, version: number) => api(ctx.app, ctx.owner, 'PUT', account, { custodianId, limitCents: 30000, version });
  expect((await direct(null, 0)).body.error.code).toBe('GF_CUSTODIAN_REQUIRED');
  expect((await direct(staff('perf'), 0)).status).toBe(403);
  const req = { clientKey: randomUUID(), storeId: 1, departmentId: p.deptId, kind: 'standing', holderId: staff('perf'), amountCents: 50000, purpose: '部门长期采购周转' };
  expect((await post('clerk', url, { ...req, holderId: staff('chief') })).body.error.code).toBe('GF_NO_APPROVER');
  const create = await post('clerk', url, req);
  expect(create.status, JSON.stringify(create.body)).toBe(200);
  const docId = create.body.docId;
  expect(await ctx.sql`SELECT 1 FROM petty_accounts WHERE department_id=${p.deptId}`).toHaveLength(0);
  await approve(docId, 'chief');
  expect(await view(docId, 'chief')).toMatchObject({ holderId: staff('perf'), balanceCents: 0, amountCents: 50000, version: 1 });
  expect((await direct(staff('clerk2'), 1)).body.error.code).toBe('GF_HANDOVER_REQUIRED');
  expect((await leave('perf')).body.error.code).toBe('GF_HANDOVER_REQUIRED');
  const disabled = await api(ctx.app, ctx.owner, 'PUT', '/api/staff/' + staff('perf'), { displayName: '合成履约执行人', active: false });
  expect(disabled.body.error.code).toBe('GF_HANDOVER_REQUIRED');
  expect((await fund(staff('perf'))).status).toBe(201);
  const transfer = { kind: 'handover', version: 1, successorId: staff('clerk2'), balanceCents: 50000, departmentId: p.deptId, evidence: '合成双方交接签收单', clientKey: randomUUID() };
  expect((await op('cash', transfer)).status).toBe(403);
  expect((await op('chief', { ...transfer, balanceCents: 0 })).body.error.code).toBe('VERSION_CONFLICT');
  expect((await op('chief', transfer)).status).toBe(200);
  expect((await op('chief', transfer)).body.replayed).toBe(true);
  expect(await view(docId, 'chief')).toMatchObject({ holderId: staff('clerk2'), balanceCents: 50000, version: 2 });
  expect((await view(docId, 'chief')).events.map((e) => e.kind)).toEqual(['handover', 'fund', 'open']);
  expect((await leave('perf')).status).toBe(200);
  expect((await board('chief')).candidates.some((s) => s.id === staff('perf'))).toBe(false);
});

it('41 已验收自购只冲抵原打款一次，部门账、每日平账及采购台账同额，历史归属和未验收单拒绝', async () => {
  if (!(await ctx.sql`SELECT 1 FROM petty_accounts WHERE department_id=${p.deptId}`).length) {
    const standing = await apply('clerk', { kind: 'standing', holderId: staff('clerk2'), amountCents: 50000, dueOn: undefined });
    expect(standing.status, JSON.stringify(standing.body)).toBe(200);
    await approve(standing.body.docId, 'chief');
  }
  const fundResult = await fund(staff('head'), 30000);
  const advanceId = fundResult.body.advance.id;
  const r = await post('head', '/api/gf/petty', { clientKey: randomUUID(), departmentId: p.deptId, supplierName: '合成自购供货商', items: '合成毛巾', qty: 1, amountCents: 12000 });
  const docId = r.body.docId;
  const approved = await act(ctx, c('fin'), docId, 2);
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  const input = { docId, advanceId, amountCents: 11500, invoiceNo: 'FP-合成-41', actorId: staff('clerk2') };
  const offset = () => ctx.sql.begin((tx) => offsetPettyAdvance(tx, input));
  await expect(offset()).rejects.toMatchObject({ code: 'GF_OFFSET_DOC' });
  const [material] = await ctx.sql`INSERT INTO materials(code,name,inventory_unit,purchase_unit,purchase_factor_milli) VALUES ('FP041','合成布巾','包','箱',10000) RETURNING id`;
  const materialId = Number(material!.id);
  const delivery = async (advanceId: number) => prepareReceipt(ctx, p, docId, { advanceId, materialId }, input.amountCents);
  const accept = (payload: object) => post('clerk2', `/api/gf/petty/${docId}/accept`, { ...payload, invoiceNo: input.invoiceNo });
  const [legacy] = await ctx.sql`INSERT INTO petty_advances (doc_no,department_id,handler_id,advance_date,amount_cents,method,evidence,created_by)
    VALUES('合成旧账',${p.deptId},${staff('head')},${today},30000,'cash','旧账经办',${staff('fin')}) RETURNING id`;
  const withFund = (advanceId?: number) => ctx.sql.begin((tx) => offsetPettyAdvance(tx, { ...input, advanceId }));
  await expect(withFund()).resolves.toBeNull();
  const version = (await api(ctx.app, c('head'), 'GET', '/api/gf/docs/' + docId)).body.version;
  const missing = await post('head', `/api/gf/petty/${docId}/delivery`, { version, clientKey: randomUUID(), advanceId: Number(legacy!.id), receiverId: staff('clerk2'), capacity: 'receiver' });
  expect(missing.body.error.code).toBe('GF_PETTY_ADVANCE');
  const small = await fund(staff('head'), 100);
  const tiny = await delivery(small.body.advance.id);
  expect((await accept(tiny.payload)).body.error.code).toBe('GF_PETTY_FUNDS');
  const { payload } = await delivery(advanceId);
  expect((await api(ctx.app, ctx.owner, 'POST', `/api/erp/petty/advances/${small.body.advance.id}/void`, { reason: '合成误录冲销' })).status).toBe(200);
  const rows = (await board('chief')).rows;
  expect(rows.flatMap((x) => x.events).find((e) => e.advanceId === small.body.advance.id)).toMatchObject({ kind: 'fund', voided: true });
  await ctx.sql`CREATE FUNCTION fail_offset() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '合成验收后续写入失败'; END $$`;
  await ctx.sql`CREATE TRIGGER rollback_offset AFTER INSERT ON gf_advance_events FOR EACH ROW WHEN(NEW.kind='offset') EXECUTE FUNCTION fail_offset()`;
  try {
    const failed = await accept(payload);
    expect(failed.status, JSON.stringify(failed.body)).toBe(409);
    expect(failed.body.error.code).toBe('IMMUTABLE');
    expect(await ctx.sql`SELECT 1 FROM gf_docs WHERE id=${docId} AND completed_at IS NOT NULL`).toHaveLength(0);
    expect(await ctx.sql`SELECT 1 FROM stock_moves WHERE material_id=${materialId}`).toHaveLength(0);
    expect(await ctx.sql`SELECT 1 FROM gf_advance_events WHERE kind='offset' AND doc_id=${docId}`).toHaveLength(0);
    expect(await ctx.sql`SELECT 1 FROM gf_petty_receipts WHERE doc_id=${docId}`).toHaveLength(0);
    expect(await ctx.sql`SELECT 1 FROM gf_petty_offsets WHERE doc_id=${docId}`).toHaveLength(0);
  } finally {
    await ctx.sql`DROP TRIGGER rollback_offset ON gf_advance_events`;
    await ctx.sql`DROP FUNCTION fail_offset()`;
  }
  const a = await accept(payload);
  expect(a.status, JSON.stringify(a.body)).toBe(200);
  expect((await accept(payload)).status).toBe(200);
  expect(await ctx.sql`SELECT 1 FROM gf_advance_events WHERE kind='offset' AND doc_id=${docId}`).toHaveLength(1);
  const [one, two] = await Promise.all([offset(), offset()]);
  expect(one).toBe(two);
  const duplicate = await post('clerk', '/api/gf/expenses', { departmentId: p.deptId, amountCents: 11500, clientKey: randomUUID(), title: '已冲抵的自购发票', invoiceNo: 'fp-合 成-41' });
  expect(duplicate.body.error.code).toBe('GF_DUPLICATE_CLAIM');
  const range = `?from=${today}&to=${today}&departmentId=${p.deptId}`;
  const ledger = await api(ctx.app, ctx.owner, 'GET', '/api/erp/ledger' + range);
  expect(ledger.body.totals.pettySpentCents).toBe(11500);
  expect((await api(ctx.app, ctx.owner, 'GET', '/api/erp/petty/advances/' + advanceId)).body.outstandingCents).toBe(18500);
  expect((await api(ctx.app, ctx.owner, 'POST', `/api/erp/petty/advances/${advanceId}/void`, { reason: '合成冲销' })).body.error.code).toBe('GF_PETTY_LINKED');
  expect((await pettyAccountChecks(ctx.sql))[0]!.ok).toBe(true);
});

it('两笔借款逾期期间没有尝试新借，事后还清仍须逐一解除。管辖外出纳无法看账或发放，调离原店须结清', async () => {
  const scoped = await api(ctx.app, ctx.owner, 'POST', '/api/gf/roles', { staffId: staff('sc'), role: 'cashier', scopeDepartmentId: p.dept2Id });
  expect(scoped.status, JSON.stringify(scoped.body)).toBe(200);
  const a = (await apply('legal')).body.docId;
  const b = (await apply('legal')).body.docId;
  await approve(a);
  await approve(b);
  expect(await view(a, 'sc')).toBeUndefined();
  expect((await op('sc', { kind: 'issue', docId: a })).status).toBe(403);
  expect((await op('cash', { kind: 'issue', docId: a, evidence: 'QX-CASE-001' })).status).toBe(200);
  expect((await op('cash', { kind: 'issue', docId: b, evidence: 'qx-Case- 001' })).body.error.code).toBe('GF_ADVANCE_DUPLICATE');
  expect((await op('cash', { kind: 'issue', docId: b })).status).toBe(200);
  const store = await api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'C19', name: '合成备用店', entityId: 1 });
  expect(store.status, JSON.stringify(store.body)).toBe(201);
  const move = () => api(ctx.app, ctx.owner, 'PUT', `/api/staff/${staff('legal')}/stores`, { storeIds: [store.body.id] });
  expect((await move()).body.error.code).toBe('GF_LOAN_OPEN');
  vi.spyOn(dates, 'todayIn').mockReturnValue(shift(1));
  for (const docId of [a, b]) expect((await op('cash', { kind: 'repay', docId, amountCents: 10501 })).status).toBe(200);
  const reapply = () => apply('legal', { dueOn: shift(2) });
  expect((await reapply()).body.error.code).toBe('GF_LOAN_BLOCKED');
  expect((await op('chief', { kind: 'release', docId: a })).status).toBe(200);
  expect((await reapply()).body.error.code).toBe('GF_LOAN_BLOCKED');
  expect((await op('chief', { kind: 'release', docId: b })).status).toBe(200);
  expect((await reapply()).status).toBe(200);
  expect((await move()).status).toBe(200);
  await expect(rollback()).rejects.toThrow('拒绝回退 1050');
  expect((await view(b, 'chief')).status).toBe('财总已解除禁借');
});

it('历史备用金未指定部门保管人时不能留下在手余额离职', async () => {
  await ctx.sql`INSERT INTO petty_advances (doc_no,department_id,handler_id,advance_date,amount_cents,method,evidence,created_by)
    VALUES('原记账单',${p.dept2Id},${staff('hr')},${today},30000,'cash','合成旧账经办',${staff('fin')})`;
  expect((await leave('hr')).body.error.code).toBe('GF_HANDOVER_REQUIRED');
});

it('申请日有效的跨日单可审批，已过到期日不可发放，不挂欠款，原申请日保留', async () => {
  const docId = (await apply('gm')).body.docId;
  vi.spyOn(dates, 'todayIn').mockReturnValue(shift(1));
  await approve(docId);
  expect(await view(docId, 'cash')).toMatchObject({ status: '已过期，禁止发放', actions: [], balanceCents: 0, appliedOn: today });
  expect((await op('cash', { kind: 'issue', docId })).body.error.code).toBe('GF_LOAN_STATE');
  expect((await op('chief', { kind: 'cancel', docId })).status).toBe(200);
  expect((await apply('gm', { dueOn: shift(2) })).status).toBe(200);
});
