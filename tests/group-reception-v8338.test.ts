// 8.3.38 I09 团队接待（上）：管家套餐、团队预订、按预订分批发牌、负责人签字（docs/CASHIER_V8326.md 第 29 节；迁移 820 / 821）
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { masterCovers, type GroupBookingDetail, type GroupPackage } from '@shared/group-reception';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today: string;
let pkg: GroupPackage;

const booking = async (who: string, body: object) => api<GroupBookingDetail>(ctx.app, who, 'POST', '/api/group-bookings', { clientKey: randomUUID(), ...body });
const detail = async (id: number) => (await api<GroupBookingDetail>(ctx.app, ctx.clerk, 'GET', `/api/group-bookings/${id}`)).body;
const issue = (id: number | null, codes: string[], extra: object = {}) =>
  api<{ visits: { id: number; tagCode: string }[]; groupNo: string | null; error: { code: string; details?: unknown } }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: codes.map((tagCode) => ({ tagCode, zone: 'male' })),
    groupBookingId: id,
    ...extra,
  });

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'G', from: 1, to: 20, width: 3, zone: 'male' })).status).toBe(200);
  today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
}, 60_000);
afterAll(async () => ctx.close());

describe('主手牌付哪些（纯函数）', () => {
  it('门票看 coverTicket；自付的项目优先；按项目或分类挂主；手动金额自付', () => {
    const rules = { coverTicket: true, includedItemIds: [1, 2], includedCategories: ['洗浴'], selfPayItemIds: [2, 9] };
    expect(masterCovers(rules, { ticket: true, itemId: null, category: null })).toBe(true);
    expect(masterCovers({ ...rules, coverTicket: false }, { ticket: true, itemId: null, category: null })).toBe(false);
    expect(masterCovers(rules, { ticket: false, itemId: 1, category: '餐饮' })).toBe(true);
    expect(masterCovers(rules, { ticket: false, itemId: 2, category: '洗浴' })).toBe(false);
    expect(masterCovers(rules, { ticket: false, itemId: 5, category: '洗浴' })).toBe(true);
    expect(masterCovers(rules, { ticket: false, itemId: 9, category: '洗浴' })).toBe(false);
    expect(masterCovers(rules, { ticket: false, itemId: null, category: null })).toBe(false);
  });
});

describe('管家套餐', () => {
  it('值班经理以上能建、改；编号本店唯一；店员只看得到在用的', async () => {
    const body = { code: 'TJ-A', name: '团建 A 套餐', defaultPayMode: 'partial_self', rules: { coverTicket: true, includedCategories: ['洗浴'] }, perPersonPriceCents: 19800 };
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/group-packages', body)).status).toBe(403);
    const r = await api<GroupPackage[]>(ctx.app, ctx.owner, 'POST', '/api/group-packages', body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    pkg = r.body.find((p) => p.code === 'TJ-A')!;
    expect(pkg).toMatchObject({ name: '团建 A 套餐', defaultPayMode: 'partial_self', rules: { coverTicket: true, includedCategories: ['洗浴'], includedItemIds: [], selfPayItemIds: [] } });
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/group-packages', { ...body, name: '重复' })).body.error.code).toBe('PACKAGE_CODE_TAKEN');
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/group-packages', { ...body, code: 'B 1' })).status).toBe(400);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/group-packages', { code: 'OLD', name: '停用的', active: false })).status).toBe(200);
    const seen = (await api<GroupPackage[]>(ctx.app, ctx.clerk, 'GET', '/api/group-packages?all=1')).body.map((p) => p.code);
    expect(seen).toContain('TJ-A');
    expect(seen).not.toContain('OLD');
  });
});

describe('团队预订', () => {
  it('管家录入要「团队预订」权限；店员能现场新建今天的；选了套餐带出买单方式；同一编号重提是同一张', async () => {
    expect((await booking(ctx.clerk, { businessDate: today, teamName: '店员录的', leaderName: '甲', expectedCount: 3 })).status).toBe(403);
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    expect((await booking(ctx.clerk, { source: 'walkin', businessDate: tomorrow, teamName: '明天的', leaderName: '甲', expectedCount: 3 })).status).toBe(400);
    const key = randomUUID();
    const r = await api<GroupBookingDetail>(ctx.app, ctx.owner, 'POST', '/api/group-bookings', {
      clientKey: key,
      businessDate: today,
      teamName: '柚子科技',
      leaderName: '王总',
      expectedCount: 3,
      packageId: pkg.id,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ teamName: '柚子科技', source: 'butler', status: 'reserved', payMode: 'partial_self', issuedCount: 0, packageName: '团建 A 套餐' });
    expect(r.body.bookingNo).toMatch(/^TD\d{8}-\d{4}$/);
    const again = await api<GroupBookingDetail>(ctx.app, ctx.owner, 'POST', '/api/group-bookings', {
      clientKey: key,
      businessDate: today,
      teamName: '柚子科技',
      leaderName: '王总',
      expectedCount: 3,
      packageId: pkg.id,
    });
    expect(again.body.id).toBe(r.body.id);
    // 同一编号换了内容（只改负责人、人数）或换了经办人：拒绝，不悄悄返回原来那张（Codex 审查 c9f0843）
    const same = { clientKey: key, businessDate: today, teamName: '柚子科技', leaderName: '王总', expectedCount: 3, packageId: pkg.id };
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/group-bookings', { ...same, leaderName: '王经理' })).body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/group-bookings', { ...same, expectedCount: 4 })).body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    const wbody = { clientKey: randomUUID(), source: 'walkin', businessDate: today, teamName: '换人团', leaderName: '甲', expectedCount: 2 };
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/group-bookings', wbody)).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/group-bookings', wbody)).body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    const walk = await booking(ctx.clerk, { source: 'walkin', businessDate: today, teamName: '现场团', leaderName: '李', expectedCount: 2 });
    expect(walk.status, JSON.stringify(walk.body)).toBe(200);
    expect(walk.body).toMatchObject({ source: 'walkin', payMode: 'all_master' });
    const list = (await api<{ bookings: { teamName: string }[] }>(ctx.app, ctx.clerk, 'GET', `/api/group-bookings?q=${encodeURIComponent('王')}`)).body.bookings;
    expect(list.map((b) => b.teamName)).toEqual(['柚子科技']);
  });

  it('按预订分批发牌：第一批建组、第一位是主手牌；续发并进同一组；超人数拒绝，调人数以后再发；不能少于已发的', async () => {
    const b = (await booking(ctx.owner, { businessDate: today, teamName: '分批团', leaderName: '赵', expectedCount: 3 })).body;
    const first = await issue(b.id, ['G001', 'G002']);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.groupNo).toBeTruthy();
    let d = await detail(b.id);
    expect(d).toMatchObject({ status: 'in_progress', issuedCount: 2, openCount: 2, masterTagCode: 'G001' });
    expect(d.visits.find((v) => v.tagCode === 'G001')!.master).toBe(true);
    const [g] = await ctx.sql<{ payMode: string; groupBookingId: number }[]>`SELECT pay_mode, group_booking_id FROM visit_groups WHERE id = ${d.visitGroupId}`;
    expect(g).toMatchObject({ payMode: 'all_master', groupBookingId: b.id });

    const over = await issue(b.id, ['G003', 'G004']);
    expect(over.body.error.code).toBe('GROUP_COUNT_EXCEEDED');
    expect(over.body.error.details).toMatchObject({ expected: 3, issued: 2, remaining: 1 });
    // 续发一位：并进同一组
    const second = await issue(b.id, ['G003']);
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect(second.body.groupNo).toBe(first.body.groupNo);
    // 多来了一位：先调人数（写原因）
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/group-bookings/${b.id}/count`, { expectedCount: 4, reason: '' })).status).toBe(400);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/group-bookings/${b.id}/count`, { expectedCount: 2, reason: '少来了' })).body.error.code).toBe('GROUP_COUNT_BELOW_ISSUED');
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/group-bookings/${b.id}/count`, { expectedCount: 4, reason: '现场多来一位' })).status).toBe(200);
    expect((await issue(b.id, ['G004'])).status).toBe(201);
    d = await detail(b.id);
    expect(d).toMatchObject({ expectedCount: 4, issuedCount: 4 });
    // 误开撤销：不算已发，能再发一张
    const g4 = d.visits.find((v) => v.tagCode === 'G004')!;
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${g4.visitId}/cancel`, { reason: '发错了' })).status).toBe(200);
    expect((await detail(b.id)).issuedCount).toBe(3);
    const [log] = await ctx.sql<{ detail: { from: number; to: number; reason: string } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'group_booking_count' AND target_id = ${String(b.id)}`;
    expect(log!.detail).toMatchObject({ from: 3, to: 4, reason: '现场多来一位' });
  });

  it('团队的同行组不在发卡台「同行」里加人、退出；按预订发牌不能补录、不能另选同行', async () => {
    const b = (await booking(ctx.owner, { businessDate: today, teamName: '锁组团', leaderName: '钱', expectedCount: 5 })).body;
    const r = await issue(b.id, ['G005', 'G006']);
    const [master] = r.body.visits;
    const join = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'G007', zone: 'male' }], joinVisitId: master!.id });
    expect(join.body.error.code).toBe('TEAM_GROUP');
    const leave = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${r.body.visits[1]!.id}/group`, { action: 'leave' });
    expect(leave.body.error.code).toBe('TEAM_GROUP');
    expect((await issue(b.id, ['G007'], { joinVisitId: master!.id })).status).toBe(400);
    expect((await issue(b.id, ['G007'], { backfill: { slipNo: 'P1', at: new Date().toISOString() } })).status).toBe(400);
  });

  it('结束接待以后不能续发；发过牌的不能取消；不是今天的不能发；改预订：发过牌的买单方式不能改', async () => {
    const b = (await booking(ctx.owner, { businessDate: today, teamName: '结束团', leaderName: '孙', expectedCount: 5 })).body;
    expect((await issue(b.id, ['G008'])).status).toBe(201);
    const put = (body: object) =>
      api(ctx.app, ctx.owner, 'PUT', `/api/group-bookings/${b.id}`, { businessDate: today, teamName: '结束团', leaderName: '孙', expectedCount: 5, payMode: 'all_master', ...body });
    expect((await put({ payMode: 'partial_self' })).body.error.code).toBe('GROUP_BOOKING_ISSUED');
    expect((await put({ leaderName: '孙总', specialRequirements: '要包间' })).status).toBe(200);
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/group-bookings/${b.id}/close`, { action: 'cancel', reason: '不来了' })).body.error.code).toBe('GROUP_BOOKING_ISSUED');
    // 取消要「团队预订」权限
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/group-bookings/${b.id}/close`, { action: 'cancel', reason: '不来了' })).status).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/group-bookings/${b.id}/close`, { action: 'complete' })).status).toBe(200);
    expect((await issue(b.id, ['G009'])).body.error.code).toBe('GROUP_BOOKING_CLOSED');
    // 明天的：今天不能发
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const t = (await booking(ctx.owner, { businessDate: tomorrow, teamName: '明天团', leaderName: '周', expectedCount: 2 })).body;
    expect((await issue(t.id, ['G009'])).body.error.code).toBe('GROUP_BOOKING_NOT_TODAY');
    const c = await api<GroupBookingDetail>(ctx.app, ctx.owner, 'POST', `/api/group-bookings/${t.id}/close`, { action: 'cancel', reason: '改期了' });
    expect(c.body).toMatchObject({ status: 'cancelled', closeReason: '改期了' });
  });

  it('负责人签字：只收笔画路径；确认内容由服务端按预订生成；同一编号重提不重复记；只追加', async () => {
    const b = (await booking(ctx.owner, { businessDate: today, teamName: '签字团', leaderName: '吴', expectedCount: 2, specialRequirements: '两间包房' })).body;
    const sign = (body: object) => api<GroupBookingDetail>(ctx.app, ctx.clerk, 'POST', `/api/group-bookings/${b.id}/signatures`, { signerName: '吴', width: 600, height: 200, ...body });
    expect((await sign({ clientKey: randomUUID(), path: '<svg onload="x()"></svg>' })).status).toBe(400);
    const key = randomUUID();
    const ok = await sign({ clientKey: key, path: 'M10 10 L20 20 L30 25.5' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.signed).toBe(true);
    expect(ok.body.signatures).toHaveLength(1);
    expect(ok.body.signatures[0]!.terms).toContain('团队「签字团」');
    expect(ok.body.signatures[0]!.terms).toContain('两间包房');
    expect((await sign({ clientKey: key, path: 'M10 10 L20 20 L30 25.5' })).body.signatures).toHaveLength(1);
    // 同一编号换了签名或签字人：拒绝（Codex 审查 c9f0843）
    const resign = (body: object) => api(ctx.app, ctx.clerk, 'POST', `/api/group-bookings/${b.id}/signatures`, { clientKey: key, signerName: '吴', width: 600, height: 200, ...body });
    expect((await resign({ path: 'M10 10 L40 40' })).body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    expect((await resign({ signerName: '吴总', path: 'M10 10 L20 20 L30 25.5' })).body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    await expect(ctx.sql`UPDATE visit_signatures SET signer_name = '改' WHERE id = ${ok.body.signatures[0]!.id}`).rejects.toThrow();
  });

  it('批量导入：一行不对整批不写并报第几行；对的一起写；同一编号重提返回同一批', async () => {
    const rows = [
      { businessDate: today, teamName: '导入一', leaderName: '郑', expectedCount: 10, packageCode: 'TJ-A' },
      { businessDate: today, teamName: '导入二', leaderName: '冯', expectedCount: 6, packageCode: 'NOPE' },
    ];
    const bad = await api(ctx.app, ctx.owner, 'POST', '/api/group-bookings/import', { clientKey: randomUUID(), rows });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toContain('第 2 行');
    const [cnt] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM group_bookings WHERE team_name LIKE '导入%'`;
    expect(cnt!.n).toBe(0);
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/group-bookings/import', { clientKey: randomUUID(), rows: [rows[0]] })).status).toBe(403);
    const key = randomUUID();
    const good = [rows[0], { ...rows[1], packageCode: '' }];
    const ok = await api<{ replayed: boolean; bookings: { teamName: string; payMode: string }[] }>(ctx.app, ctx.owner, 'POST', '/api/group-bookings/import', { clientKey: key, rows: good });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.bookings.map((b) => [b.teamName, b.payMode])).toEqual([
      ['导入一', 'partial_self'],
      ['导入二', 'all_master'],
    ]);
    const again = await api<{ replayed: boolean; bookings: unknown[] }>(ctx.app, ctx.owner, 'POST', '/api/group-bookings/import', { clientKey: key, rows: good });
    expect(again.body.replayed).toBe(true);
    expect(again.body.bookings).toHaveLength(2);
    // 同一编号换了内容、少了一行、多了一行：拒绝，一张也不多写（Codex 审查 c9f0843）
    const imp = (rows: unknown[]) => api(ctx.app, ctx.owner, 'POST', '/api/group-bookings/import', { clientKey: key, rows });
    expect((await imp([rows[0], { ...rows[1], packageCode: '', expectedCount: 7 }])).body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    expect((await imp([rows[0]])).body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    expect((await imp([...good, { businessDate: today, teamName: '导入三', leaderName: '陈', expectedCount: 2 }])).body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    const [after] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM group_bookings WHERE team_name LIKE '导入%'`;
    expect(after!.n).toBe(2);
  });
});
