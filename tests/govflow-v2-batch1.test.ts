// 业财法 V2.0 第 1 批（店主 2026-12-08《Yuzu ERP 与 OA 开发需求》第三章第 1 批 A、B，docs/GF_V2_BATCH1.md；合成数据、测试库）：
//   · 必测反例 15「换户沿用旧授权」：特批 / 审批以后换收款账户，出纳不能按旧授权付；要部门负责人 → 财总 → CFO 重新授权；
//   · 必测反例 33「待批挤占普通额度」：超额待特批那一笔的超出部分记在专项特批池，后面的单不被算上别人的超额；
//   · 授权按 主体、部门、岗位、期限 解析：限定部门的只审本部门、到期 / 没到开始日 / 换岗的不算、在途单里到期的也不能再审；
//   · 权限管理员（gf.roles）不能代行财总、内控、章证管理员办事；本人不得特批；微信补登从确认日起 5 个工作日、过了期限不收（防倒签）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayIn } from '../src/server/lib/dates';
import { act, newDoc, okShot, setupPeople, yuan, type People } from './govflow-helpers';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let p: People;
const c = (u: string) => p.cookies[u]!;
const doc = async (id: number, cookie = c('gf_clerk')) => (await api(ctx.app, cookie, 'GET', `/api/gf/docs/${id}`)).body;
const labels = (d: { nodes: { label: string }[] }) => d.nodes.map((x) => x.label);
const today = () => todayIn(ctx.config.timezone);
const shift = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
let deptSeq = 0;
async function dept(headUser = 'gf_head') {
  const [d] = await ctx.sql<{ id: number }[]>`INSERT INTO departments (name, sort_order, head_id) VALUES (${`V2合成部门${deptSeq++}`}, 99, ${p.ids[headUser]!}) RETURNING id`;
  return Number(d!.id);
}
const pay = (body: Record<string, unknown>, cookie = c('gf_clerk')) =>
  api(ctx.app, cookie, 'POST', '/api/gf/payments', {
    clientKey: randomUUID(),
    title: '合成付款',
    departmentId: p.deptId,
    category: 'service',
    invoice: 'received',
    acceptanceBasis: '验收单 YS-001',
    ...body,
  });
const special = (body: Record<string, unknown>, cookie = c('gf_clerk')) =>
  api(ctx.app, cookie, 'POST', '/api/gf/specials', {
    clientKey: randomUUID(),
    title: '设备抢修',
    amountCents: yuan(20_000),
    reason: '设备停机，供应商未入库',
    confirmerIds: [p.ids.gf_cfo, p.ids.gf_ceo],
    confirmedAt: new Date(Date.now() - 60_000).toISOString(),
    payeeAccount: '6222777788880001',
    okScreenshot: okShot(randomUUID()),
    ...body,
  });
const cashierPay = (id: number, account: string, amountCents: number) =>
  api(ctx.app, c('gf_cash'), 'POST', `/api/gf/payments/${id}/pay`, { clientKey: randomUUID(), amountCents, bankRef: `YH-${randomUUID().slice(0, 8)}`, accountConfirm: account });
const addRole = (body: Record<string, unknown>) => api(ctx.app, ctx.owner, 'POST', '/api/gf/roles', body);

beforeAll(async () => {
  ctx = await setup();
  p = await setupPeople(ctx);
});
afterAll(async () => {
  await ctx.app.close();
  await ctx.sql.end();
});

describe('必测反例 15：换户不能沿用旧授权', () => {
  it('紧急特批付款：换收款账户后出纳不能付；经办人发起重新授权，部门负责人 → 财总 → CFO 都同意后才按新账户付', async () => {
    const sp = await special({});
    expect(sp.status, JSON.stringify(sp.body)).toBe(200);
    const r = await pay({ payeeName: '合成抢修队', payeeAccount: '6222777788880001', specialId: sp.body.id, amountCents: yuan(5_000), acceptanceBasis: '' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await act(ctx, c('gf_cash'), r.body.docId, 1);
    // 换户：特批时确认的是 0001，要付到 0002
    expect((await api(ctx.app, c('gf_clerk'), 'POST', `/api/gf/payments/${r.body.docId}/reauthorize`, { reason: '对方换账户' })).body.error.code).toBe('GF_PAYEE');
    const ra = await api(ctx.app, c('gf_clerk'), 'POST', `/api/gf/payments/${r.body.docId}/reauthorize`, { reason: '对方换账户', payeeAccount: '6222777788880002' });
    expect(ra.status, JSON.stringify(ra.body)).toBe(200);
    expect(ra.body).toMatchObject({ needsReconfirm: true, reauth: { status: 'pending' } });
    const d = await doc(r.body.docId);
    expect(labels(d)).toEqual(['部门负责人', '财总', 'CFO']);
    expect(d.round).toBe(2);
    // 详情里的账号只给尾号
    expect(String(d.payload.payeeAccount)).not.toContain('62227777');
    // 授权没齐：新旧账户都付不出去
    expect((await cashierPay(r.body.docId, '6222777788880001', yuan(100))).body.error.code).toBe('GF_NOT_APPROVED');
    expect((await cashierPay(r.body.docId, '6222777788880002', yuan(100))).body.error.code).toBe('GF_NOT_APPROVED');
    await act(ctx, c('gf_head'), r.body.docId, 1);
    // 财总、CFO 两席：发起重新授权的经办人不在里面；财总审完还要 CFO
    await act(ctx, c('gf_chief'), r.body.docId, 2);
    expect((await cashierPay(r.body.docId, '6222777788880002', yuan(100))).body.error.code).toBe('GF_NOT_APPROVED');
    await act(ctx, c('gf_cfo'), r.body.docId, 3);
    expect((await cashierPay(r.body.docId, '6222777788880001', yuan(100))).body.error.code).toBe('GF_ACCOUNT_MISMATCH');
    const ok = await cashierPay(r.body.docId, '6222777788880002', yuan(5_000));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ paidCents: yuan(5_000), authStale: null, reauth: { status: 'approved' } });
  });

  it('付款发起人本人是特批确认人的不收（本人不得特批）；关联事项的发起人也不能当确认人', async () => {
    const sp = await special({}, c('gf_clerk'));
    const self = await pay({ payeeName: '合成抢修队', payeeAccount: '6222777788880001', specialId: sp.body.id, amountCents: yuan(100), acceptanceBasis: '' }, c('gf_cfo'));
    expect(self.body.error.code).toBe('GF_SPECIAL_SELF');
    const g = await newDoc(ctx, c('gf_cfo'), { departmentId: p.deptId, amountCents: yuan(100), submit: false });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    const linked = await special({ docId: g.body.id }, c('gf_cfo'));
    // 登记人不能是确认人在先：换个登记人
    expect(linked.body.error.code).toBe('GF_SELF_CONFIRM');
  });
});

describe('微信特批补登：从确认日起 5 个工作日；期限过了不收（防倒签）', () => {
  it('今天确认的补登期限是 5 个工作日以后；20 天前确认的期限早过了，不能补登记', async () => {
    const ok = await special({});
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const [row] = await ctx.sql<{ dueOn: string }[]>`SELECT due_on::text AS due_on FROM gf_specials WHERE id = ${ok.body.id}`;
    expect(row!.dueOn > shift(today(), 4)).toBe(true);
    const late = await special({ confirmedAt: new Date(Date.now() - 20 * 86_400_000).toISOString() });
    expect(late.body.error.code).toBe('GF_SPECIAL_LATE');
  });
});

describe('必测反例 33：待批特批不挤占普通额度', () => {
  it('超额那一笔只把超出部分记在专项特批池；后面一笔只算自己超的那一分；验收先占普通额度；驳回一起释放', async () => {
    const d = await dept();
    const month = today().slice(0, 7);
    const [g] = await ctx.sql<{ id: number }[]>`SELECT id FROM gf_docs ORDER BY id LIMIT 1`;
    await ctx.sql`INSERT INTO gf_dept_quotas (department_id, effective_month, daily_cents, monthly_cents, doc_id) VALUES (${d}, ${`${month}-01`}, ${yuan(1000)}, ${yuan(1000)}, ${g!.id})`;
    const petty = (amountCents: number, supplierName: string) =>
      api(ctx.app, c('gf_clerk'), 'POST', '/api/gf/petty', { clientKey: randomUUID(), departmentId: d, supplierName, items: '合成物资', qty: 1, amountCents, quoteNote: '三家比价' });
    const big = await petty(yuan(1200), '合成五金甲');
    expect(big.status, JSON.stringify(big.body)).toBe(200);
    const quota = async () => (await api(ctx.app, c('gf_ic'), 'GET', `/api/gf/petty/quota/${d}`)).body;
    // 待批：普通额度占满 1,000（不是 1,200、剩余不是负数），超出的 200 在专项特批池
    expect(await quota()).toMatchObject({ dayFrozen: yuan(1000), specialDay: yuan(200), dayRemaining: 0, monthRemaining: 0 });
    const next = await petty(1, '合成五金乙');
    expect(next.status, JSON.stringify(next.body)).toBe(200);
    const [sp] = await ctx.sql<{ overCents: number }[]>`SELECT over_cents FROM gf_quota_specials WHERE doc_id = ${next.body.docId}`;
    // 原来是 201（把上一笔待批的超额也算到这一笔头上）
    expect(Number(sp!.overCents)).toBe(1);
    // 上一笔：特批通过、验收实际 1,100：普通额度 1,000、专项 100，差额释放
    expect(labels(await doc(big.body.docId))).toEqual(['部门负责人', '财务审核人', '财总＋CFO 合并特批']);
    await act(ctx, c('gf_head'), big.body.docId, 1);
    await act(ctx, c('gf_fin'), big.body.docId, 2);
    await act(ctx, c('gf_chief'), big.body.docId, 3);
    const sp3 = await act(ctx, c('gf_cfo'), big.body.docId, 3);
    expect(sp3.body.status).toBe('to_execute');
    // 验收要费用承担部门里的另一名员工：临时把经办二调进这个部门
    await ctx.sql`UPDATE staff SET department_id = ${d} WHERE id = ${p.ids.gf_clerk2!}`;
    const acc = await api(ctx.app, c('gf_clerk2'), 'POST', `/api/gf/petty/${big.body.docId}/accept`, { clientKey: randomUUID(), actualCents: yuan(1100), invoiceNo: 'FP-33', stockIn: true });
    await ctx.sql`UPDATE staff SET department_id = ${p.deptId} WHERE id = ${p.ids.gf_clerk2!}`;
    expect(acc.status, JSON.stringify(acc.body)).toBe(200);
    const l = (await api(ctx.app, c('gf_clerk'), 'GET', `/api/gf/petty/${big.body.docId}/ledger`)).body;
    expect(l).toMatchObject({ frozen: 0, used: yuan(1100), normalUsed: yuan(1000), specialUsed: yuan(100) });
    // 下一笔驳回：普通、专项两池一起释放
    await act(ctx, c('gf_head'), next.body.docId, 1, 'reject', '不需要了');
    expect(await quota()).toMatchObject({ dayUsed: yuan(1000), dayFrozen: 0, specialDay: yuan(100), dayRemaining: 0 });
    // 冲正先冲专项那部分
    const rv = await api(ctx.app, c('gf_chief'), 'POST', `/api/gf/petty/${big.body.docId}/reverse`, { clientKey: randomUUID(), amountCents: yuan(150), reason: '退货' });
    expect(rv.body).toMatchObject({ normalUsed: yuan(950), specialUsed: 0 });
    expect(await quota()).toMatchObject({ dayUsed: yuan(950), dayRemaining: yuan(50) });
  });
});

describe('授权按主体、部门、岗位、期限解析', () => {
  it('只管某个部门的授权：别的部门的单不算；部门对得上的才能审', async () => {
    const d = await dept();
    // 给这个部门单独授一位业态总经理（知会角色）：只在这个部门的单上出现
    const scoped = await addRole({ role: 'business_gm', staffId: p.ids.gf_clerk2, scopeDepartmentId: d });
    expect(scoped.status, JSON.stringify(scoped.body)).toBe(200);
    const row = scoped.body.find((m: { role: string; staffId: number }) => m.role === 'business_gm' && m.staffId === p.ids.gf_clerk2);
    expect(row).toMatchObject({ scopeDepartmentId: d, inForce: true });
    // 店主试算：本部门能找到这位业态总经理，别的部门找不到
    const cfg = async (departmentId: number) =>
      (
        await api(ctx.app, ctx.owner, 'POST', '/api/gf/config/preview', {
          docType: 'general',
          amountCents: yuan(100),
          departmentId,
          submittedBy: p.ids.gf_clerk,
          payload: { contractLike: false },
        })
      ).body;
    const inDept = await cfg(d);
    const outDept = await cfg(p.deptId);
    const gm = (r: { cc: { role: string; names: string[] }[] }) => r.cc.find((x) => x.role === 'business_gm')?.names ?? [];
    expect(gm(inDept)).toEqual(expect.arrayContaining(['合成经办二', '合成业态总经理']));
    expect(gm(outDept)).toEqual(['合成业态总经理']);
  });

  it('到期、没到开始日、换了岗位的授权不算：唯一的审批人不算了就拦着提交（GF_NO_APPROVER），不拿店主顶替', async () => {
    const d = await dept();
    // 把财总换成只在这个部门、昨天就到期的一位：先撤掉全公司的财总
    const list = (await api(ctx.app, ctx.owner, 'GET', '/api/gf/roles')).body as { id: number; role: string; staffId: number }[];
    const chief = list.find((m) => m.role === 'finance_chief' && m.staffId === p.ids.gf_chief)!;
    await api(ctx.app, ctx.owner, 'POST', `/api/gf/roles/${chief.id}/revoke`, { reason: '测试：改成限定' });
    try {
      const expired = await addRole({ role: 'finance_chief', staffId: p.ids.gf_chief, validUntil: shift(today(), -1) });
      expect(expired.status, JSON.stringify(expired.body)).toBe(200);
      expect(expired.body.find((m: { role: string }) => m.role === 'finance_chief').inForce).toBe(false);
      const blocked = await newDoc(ctx, c('gf_clerk'), { departmentId: d, amountCents: yuan(100) });
      expect(blocked.body.error.code).toBe('GF_NO_APPROVER');
      // 没到开始日
      const e = (await api(ctx.app, ctx.owner, 'GET', '/api/gf/roles')).body.find((m: { role: string }) => m.role === 'finance_chief');
      await api(ctx.app, ctx.owner, 'POST', `/api/gf/roles/${e.id}/edit`, { staffId: p.ids.gf_chief, validFrom: shift(today(), 1), reason: '下周起' });
      expect((await newDoc(ctx, c('gf_clerk'), { departmentId: d, amountCents: yuan(100) })).body.error.code).toBe('GF_NO_APPROVER');
      // 要求岗位：这个人不在这个岗位
      const f = (await api(ctx.app, ctx.owner, 'GET', '/api/gf/roles')).body.find((m: { role: string }) => m.role === 'finance_chief');
      await api(ctx.app, ctx.owner, 'POST', `/api/gf/roles/${f.id}/edit`, { staffId: p.ids.gf_chief, position: 'finance.lead', reason: '按岗位授权' });
      expect((await newDoc(ctx, c('gf_clerk'), { departmentId: d, amountCents: yuan(100) })).body.error.code).toBe('GF_NO_APPROVER');
      await ctx.sql`UPDATE staff SET position = 'finance.lead' WHERE id = ${p.ids.gf_chief!}`;
      const ok = await newDoc(ctx, c('gf_clerk'), { departmentId: d, amountCents: yuan(100) });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      // 提交以后换岗：在途单里这一席也不算了（不能再审）
      await act(ctx, c('gf_head'), ok.body.id, 1);
      await ctx.sql`UPDATE staff SET position = 'finance.staff' WHERE id = ${p.ids.gf_chief!}`;
      const moved = await act(ctx, c('gf_chief'), ok.body.id, 2);
      expect(moved.status).toBe(403);
      // 店主（权限管理员）也不能替他审
      expect((await act(ctx, ctx.owner, ok.body.id, 2)).status).toBe(403);
    } finally {
      await ctx.sql`UPDATE staff SET position = NULL WHERE id = ${p.ids.gf_chief!}`;
      const now = (await api(ctx.app, ctx.owner, 'GET', '/api/gf/roles')).body.filter((m: { role: string }) => m.role === 'finance_chief');
      for (const m of now) await api(ctx.app, ctx.owner, 'POST', `/api/gf/roles/${m.id}/revoke`, { reason: '测试还原' });
      await addRole({ role: 'finance_chief', staffId: p.ids.gf_chief });
    }
  });

  it('有效期写反了拒绝', async () => {
    const r = await addRole({ role: 'legal', staffId: p.ids.gf_clerk2, validFrom: shift(today(), 3), validUntil: shift(today(), 1) });
    expect(r.status).toBe(400);
  });
});

describe('权限管理员不能代行角色办事', () => {
  it('店主（gf.roles）不能替财总冲正、做逾期复核，不能替财总设差旅额度、替章证管理员维护证照；只看的照旧看得到', async () => {
    const d = await dept();
    const r = await api(ctx.app, c('gf_clerk'), 'POST', '/api/gf/petty', { clientKey: randomUUID(), departmentId: d, supplierName: '合成五金丙', items: '合成物资', qty: 1, amountCents: yuan(100) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/gf/petty/${r.body.docId}/reverse`, { clientKey: randomUUID(), amountCents: 1, reason: '代行' })).status).toBe(403);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/gf/petty/overdue-reviews', { staffId: p.ids.gf_clerk, note: '代行复核' })).status).toBe(403);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/gf/travel-budgets', { departmentId: d, month: today().slice(0, 7), budgetCents: yuan(100) })).status).toBe(403);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/gf/licenses', { name: '合成营业执照', kind: 'paper' })).status).toBe(403);
    expect((await api(ctx.app, ctx.owner, 'GET', `/api/gf/petty/quota/${d}`)).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'GET', '/api/gf/petty/board')).status).toBe(200);
  });
});
