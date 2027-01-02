// 技师榜单（技师板块第 5 批，docs/TECH_1216.md 第 6、7 节；JF11–JF14、JF22、JF25）：对客屏读的三张榜与全部技师、技师详情、
// 后台「对客屏 → 技师榜单」的口径；名册的对客资料（简介、擅长标签、对客展示）与 3 张照片；照片的上传、去重、去掉、按文件头认、审计与取图。
// 窗口是今天之前的整营业日（钟单的营业日用 SQL 往前挪来造）；排法的细节在 tests/technician-ranking-rules.test.ts（不要数据库）。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { CustomerRankingView, CustomerTechDetail, TechnicianRankingAdmin } from '../src/shared/technician-ranking';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { checkinTag, seqTag, addItem, addTechnician } from './desk-kit';

let ctx: TestContext;
let backoffice: string;
let foot = 0;
const tech: Record<string, number> = {};

const ranking = async (cookie = ctx.clerk) => api<CustomerRankingView>(ctx.app, cookie, 'GET', '/api/technician-ranking');
const detail = async (no: string, cookie = ctx.clerk) => api<CustomerTechDetail>(ctx.app, cookie, 'GET', `/api/technician-ranking/techs/${tech[no]}`);
const adminView = async (cookie = ctx.owner) => api<TechnicianRankingAdmin>(ctx.app, cookie, 'GET', '/api/admin/technician-ranking');
const saveRules = async (body: unknown, cookie = ctx.owner) => api<TechnicianRankingAdmin>(ctx.app, cookie, 'PUT', '/api/admin/technician-ranking', body);
/** 名册上改对客资料（其余照建的时候） */
const facing = async (no: string, body: Record<string, unknown>) => {
  const r = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/technicians/${tech[no]}`, { name: names[no], gender: 'female', grade: 'professional', ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r;
};
const names: Record<string, string> = {};
const idsOf = (list: { techId: number }[]) => list.map((e) => Object.keys(tech).find((k) => tech[k] === e.techId));
const KEYED = ['leave', 'suspend', 'resume'];
const state = (no: string, action: string, reason?: string) =>
  api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, {
    action,
    ...(reason ? { reason } : {}),
    ...(KEYED.includes(action) ? { clientKey: randomUUID() } : {}),
  });
let tagNo = 0;
const checkin = async () => (await checkinTag(ctx, seqTag('R', ++tagNo), { zone: 'female' })).id;
const dispatch = async (no: string, opts: { startNow: boolean; callType: 'designated' | 'rotation' }) => {
  const d = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
    clientKey: randomUUID(),
    quantity: 1,
    startNow: opts.startNow,
    itemId: foot,
    expectedTotal: 12800,
    callType: opts.callType,
    ...(opts.callType === 'rotation' ? { skipReason: '合成跳过' } : {}),
    visitId: await checkin(),
    technicianId: tech[no],
  });
  expect(d.status, JSON.stringify(d.body)).toBe(200);
  const s = (d.body.sessions as { id: number; technicianId: number }[]).find((x) => x.technicianId === tech[no])!;
  return s.id;
};

// 最小的有效 PNG（1×1）；另一张换了一个字节的内容（仍以 PNG 文件头开头）
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const PNG2 = Buffer.concat([PNG, Buffer.from([0])]);
const photo = (no: string, body: unknown, cookie = ctx.owner) =>
  api<{ photoUrl: string | null; photoVersion: number; photoUrls: (string | null)[] }>(ctx.app, cookie, 'PUT', `/api/admin/technicians/${tech[no]}/photo`, body);
const png = (buf: Buffer, version: number) => ({ mime: 'image/png', data: buf.toString('base64'), version });

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'trhq', displayName: '后勤', role: 'backoffice', password: PASSWORD, mustChangePassword: false });
  // 人气值数「加钟记为点钟」的加钟：12.08 起默认不记为点钟（TK9），这里按保存过原设置的门店
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/clockroom-rules', { extensionAsDesignated: true })).status).toBe(200);
  backoffice = await login(ctx.app, 'trhq');
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'R', from: 1, to: 20, width: 3, zone: 'female' })).status).toBe(200);
  foot = await addItem(ctx, { name: '足疗', category: '足疗', durationMinutes: 60, technicianRequired: true, price: 12800 });
  for (const [no, name, kind, nickname] of [
    ['31', '张小明', '足浴', '小明'],
    ['32', '李婷', '按摩', ''],
    ['33', '王芳', '足浴', ''],
    ['34', '赵敏', 'SPA', ''],
    ['35', '钱多', '按摩', ''],
    ['36', '孙丽', '采耳', ''],
    ['37', '周红', '足浴', ''],
    ['39', '新来的', '足浴', ''],
    ['40', '不展示', '足浴', ''],
  ] as const) {
    tech[no] = await addTechnician(ctx, { techNo: no, name, gender: 'female', grade: 'professional', kind, nickname, hiredOn: '2020-03-01' });
    names[no] = name;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true, requireTechnician: false })).status).toBe(200);
  for (const no of ['31', '32', '33', '34', '35', '37', '39', '40']) expect((await state(no, 'sign_in')).status).toBe(200);
  // 37 先做一个点钟、下钟，再做一个轮钟、下钟（钟单的营业日下面挪到 7 天前）
  for (const callType of ['designated', 'rotation'] as const) {
    const id = await dispatch('37', { startNow: true, callType });
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${id}/finish`)).status).toBe(200);
  }
  // 32 做一个轮钟，加 2 钟，下钟（挪到昨天）
  const ext = await dispatch('32', { startNow: true, callType: 'rotation' });
  const e = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${ext}/extend`, { clientKey: randomUUID(), quantity: 2, expectedTotal: 25600 });
  expect(e.status, JSON.stringify(e.body)).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${ext}/finish`)).status).toBe(200);
  // 34 做一个点钟、下钟（挪到 3 天前），然后下牌：今天休息
  const s34 = await dispatch('34', { startNow: true, callType: 'designated' });
  expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s34}/finish`)).status).toBe(200);
  expect((await state('34', 'sign_out')).status).toBe(200);
  // 40 做一个点钟、下钟（挪到昨天），但不开对客展示
  const s40 = await dispatch('40', { startNow: true, callType: 'designated' });
  expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s40}/finish`)).status).toBe(200);
  await ctx.sql`UPDATE technician_sessions SET business_date = business_date - 1 WHERE technician_id IN (${tech['32']!}, ${tech['40']!})`;
  await ctx.sql`UPDATE technician_sessions SET business_date = business_date - 3 WHERE technician_id = ${tech['34']!}`;
  await ctx.sql`UPDATE technician_sessions SET business_date = business_date - 7 WHERE technician_id = ${tech['37']!}`;
  await dispatch('31', { startNow: true, callType: 'designated' }); // 在钟上（今天的不算进榜）
  await dispatch('35', { startNow: false, callType: 'rotation' }); // 已派待上
  expect((await state('33', 'rest')).status).toBe(200); // 暂离
  expect((await state('36', 'suspend', '合成停牌')).status).toBe(200); // 停牌
  // 停用一位：不在榜单上
  const gone = await addTechnician(ctx, { techNo: '38', name: '离职的', gender: 'female', grade: 'professional' });
  expect(
    (await api(ctx.app, ctx.owner, 'PUT', `/api/admin/technicians/${gone}`, { name: '离职的', gender: 'female', grade: 'professional', skills: [], active: false, sortOrder: 0, note: '' })).status,
  ).toBe(200);
});
afterAll(async () => ctx.close());

test('对客屏的技师榜单', async ({ step }) => {
  await step('没开对客展示、没照片的谁都不上；后台列出原因', async () => {
    const r = await ranking();
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.techs).toEqual([]);
    expect(r.body.boards).toEqual({ popular: [], overall: [], newcomer: [] });
    expect(r.body.all).toEqual([]);
    expect(r.body.window.days).toBe(7);
    const a = await adminView();
    expect(a.status).toBe(200);
    expect(a.body.technicians.map((t) => t.techNo)).toEqual(['31', '32', '33', '34', '35', '36', '37', '39', '40']);
    expect(a.body.technicians.every((t) => !t.customerVisible && t.photoCount === 0)).toBe(true);
    expect(a.body).toMatchObject({ canEdit: true, canEditRoster: true, updatedAt: null });
  });
  await step('名册的对客资料：简介、擅长标签、对客展示；超长、超量拒绝；记审计', async () => {
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/technicians/${tech['31']}`, { name: names['31'], gender: 'female', grade: 'professional', intro: '字'.repeat(41) })).status).toBe(400);
    expect(
      (await api(ctx.app, ctx.owner, 'PUT', `/api/admin/technicians/${tech['31']}`, { name: names['31'], gender: 'female', grade: 'professional', skillTags: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }))
        .status,
    ).toBe(400);
    expect(
      (await api(ctx.app, ctx.owner, 'PUT', `/api/admin/technicians/${tech['31']}`, { name: names['31'], gender: 'female', grade: 'professional', skillTags: ['九个字的擅长标签啊'] })).status,
    ).toBe(400);
    const r = await facing('31', { intro: '  手法细腻  ', skillTags: ['肩颈', '足底', '肩颈'], customerVisible: true, nickname: '小明', kind: '足浴' });
    const saved = (r.body.technicians as { techNo: string; intro: string; skillTags: string[]; customerVisible: boolean }[]).find((t) => t.techNo === '31')!;
    expect(saved).toMatchObject({ intro: '手法细腻', skillTags: ['肩颈', '足底'], customerVisible: true });
    // 不带的不动
    await facing('31', { nickname: '小明', kind: '足浴' });
    const [row] = await ctx.sql<{ intro: string; customerVisible: boolean }[]>`SELECT intro, customer_visible FROM technicians WHERE id = ${tech['31']!}`;
    expect(row).toMatchObject({ intro: '手法细腻', customerVisible: true });
    const [audit] = await ctx.sql<{ detail: { before: { customerVisible: boolean }; after: { customerVisible: boolean } } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'technician_saved' AND target_id = ${tech['31']!} AND detail->'after' ? 'customerVisible' ORDER BY id LIMIT 1`;
    expect(audit!.detail.before.customerVisible).toBe(false);
    expect(audit!.detail.after.customerVisible).toBe(true);
  });
  await step('开了对客展示、有照片的上榜；窗口是今天之前的 7 个营业日（第 7 天算）；今天的钟不算', async () => {
    for (const no of ['32', '33', '34', '35', '36', '37', '39', '40']) {
      if (no !== '35') expect((await photo(no, png(PNG, 0))).status).toBe(200);
    }
    expect((await photo('31', png(PNG, 0))).status).toBe(200);
    for (const no of ['32', '33', '34', '35', '36', '37']) await facing(no, { customerVisible: true, kind: undefined });
    await facing('39', { customerVisible: true, hiredOn: null });
    const r = await ranking();
    // 37：点钟 1 + 轮钟 1（7 天前）；32：轮钟 1 + 加钟 2（昨天）；34：点钟 1（3 天前，今天休息）；31 的钟还在钟上
    expect(idsOf(r.body.boards.overall)).toEqual(['32', '37', '34']);
    // 人气：32 加钟 2；37、34 各点钟 1（同分点钟一样多，按名册顺序）
    expect(idsOf(r.body.boards.popular)).toEqual(['32', '34', '37']);
    expect(r.body.boards.popular.map((e) => e.value)).toEqual([2, 1, 1]);
    expect(r.body.boards.overall.map((e) => e.podium)).toEqual([1, 2, 3]);
    // 7 天前那天的钟算，再往前一天就不算
    const clock = (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as { businessDate: string };
    expect(r.body.businessDate).toBe(clock.businessDate);
    expect(r.body.window.to).toBe(new Date(Date.parse(`${clock.businessDate}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10));
    await ctx.sql`UPDATE technician_sessions SET business_date = business_date - 1 WHERE technician_id = ${tech['37']!}`;
    expect(idsOf((await ranking()).body.boards.overall)).toEqual(['32', '34']);
    // 统计周期改成 14 天：又算进来
    expect((await saveRules({ windowDays: 14 })).status).toBe(200);
    expect(idsOf((await ranking()).body.boards.overall)).toEqual(['32', '37', '34']);
    expect((await saveRules({ windowDays: 7 })).status).toBe(200);
    await ctx.sql`UPDATE technician_sessions SET business_date = business_date + 1 WHERE technician_id = ${tech['37']!}`;
  });
  await step('状态：在钟上 = 服务中（约几分钟后空）、待上钟与暂离 = 服务中、没上牌 = 今天休息（三张榜照列、全部技师不列）；停牌、没照片、离职的不上', async () => {
    const r = await ranking();
    const by = new Map(r.body.techs.map((t) => [t.techNo, t]));
    expect([...by.keys()].sort()).toEqual(['31', '32', '33', '34', '37', '39']);
    expect(by.get('31')).toMatchObject({ status: 'busy', name: '小明', kind: '足浴', intro: '手法细腻', skillTags: ['肩颈', '足底'] });
    expect(by.get('31')!.freeInMinutes).toBeGreaterThanOrEqual(59);
    expect(by.get('31')!.freeInMinutes).toBeLessThanOrEqual(60);
    expect(by.get('33')).toMatchObject({ status: 'busy', freeInMinutes: null });
    expect(by.get('34')).toMatchObject({ status: 'rest' });
    expect(by.get('32')).toMatchObject({ status: 'idle', grade: 'professional', gradeLabel: '专业技师', photos: [expect.stringMatching(/^\/api\/technician-photos\/\d+$/)] });
    expect(idsOf(r.body.all.map((techId) => ({ techId })))).toEqual(['32', '37', '39', '31', '33']);
    // 不给客人看的：姓名（有花名时）、手机、客人、手牌、房间
    const json = JSON.stringify(r.body);
    expect(json).not.toContain('张小明');
    expect(json).not.toMatch(/R0\d\d/);
    expect(json).not.toContain('phone');
    // 停牌、没照片的详情也看不到
    expect((await detail('36')).status).toBe(404);
    expect((await detail('35')).status).toBe(404);
    expect((await detail('40')).status).toBe(404);
  });
  await step('新人榜：入职 90 天以内、按钟数；0 钟的不上；置顶最多 3 位写店长推荐，不受钟数限制；置顶要在职', async () => {
    const today = (await ranking()).body.businessDate;
    const daysAgo = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
    await facing('39', { hiredOn: daysAgo(9), customerVisible: true });
    await facing('32', { hiredOn: daysAgo(30), customerVisible: true });
    let r = await ranking();
    expect(idsOf(r.body.boards.newcomer)).toEqual(['32']);
    expect(r.body.boards.newcomer[0]).toMatchObject({ rank: 1, podium: 1, pinned: false, value: 31 });
    expect((await saveRules({ pinnedNewcomers: [tech['39'], tech['39']] })).status).toBe(400);
    expect((await saveRules({ pinnedNewcomers: [tech['31'], tech['32'], tech['33'], tech['39']] })).status).toBe(400);
    expect((await saveRules({ pinnedNewcomers: [999999] })).status).toBe(400);
    const saved = await saveRules({ pinnedNewcomers: [tech['39']] });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    r = await ranking();
    expect(r.body.boards.newcomer.map((e) => [idsOf([e])[0], e.pinned, e.rank, e.value])).toEqual([
      ['39', true, null, 10],
      ['32', false, 1, 31],
    ]);
    const d = await detail('39');
    expect(d.status).toBe(200);
    expect(d.body.ranks).toEqual([{ board: 'newcomer', rank: null, pinned: true }]);
    expect(d.body.tech).toMatchObject({ hiredDays: 10, yearsInStore: 0 });
    expect((await detail('32')).body.ranks.map((x) => x.board).sort()).toEqual(['newcomer', 'overall', 'popular']);
  });
  await step('人气值权重与综合榜算不算加钟；同分规则；后台关掉的数不给', async () => {
    // 加钟权重 0：32 的人气值 0，不上人气榜；37 点钟 1 = 1，34 点钟 1 = 1（同分点钟一样多，按名册顺序）
    let s = await saveRules({ weights: { designated: 1, call: 1, extension: 0 } });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    let r = await ranking();
    expect(idsOf(r.body.boards.popular)).toEqual(['34', '37']);
    // 综合榜不算加钟：32 只剩 1 钟，与 34 同为 1 钟、人气 0 < 1，排到最后
    s = await saveRules({ overallIncludesExtension: false });
    r = await ranking();
    expect(idsOf(r.body.boards.overall)).toEqual(['37', '34', '32']);
    expect(r.body.boards.overall.map((e) => e.value)).toEqual([null, null, null]); // 取消星级后默认不给数
    // 即使旧请求传 star: true，服务端也归为 false 且不返回星级
    s = await saveRules({ display: { star: true, status: true, popularity: false, overallClocks: true } });
    expect(s.body.rules.display.star).toBe(false);
    r = await ranking();
    expect(r.body.boards.overall.map((e) => e.value)).toEqual([2, 1, 1]);
    expect(r.body.boards.popular.every((e) => e.value === null)).toBe(true);
    expect(r.body.techs.every((t) => t.popularity === null && t.star === null)).toBe(true);
    // 上榜至少 2 钟、每榜 3 位
    s = await saveRules({ minClocks: 2 });
    expect(idsOf((await ranking()).body.boards.overall)).toEqual(['37']);
    expect((await saveRules({ boardSize: 2 })).status).toBe(400);
    expect((await saveRules({ windowDays: 10 })).status).toBe(400);
    expect((await saveRules({ weights: { designated: 11, call: 1, extension: 1 } })).status).toBe(400);
    expect((await saveRules({ extra: 1 })).status).toBe(400);
    // 恢复默认
    s = await saveRules(s.body.defaults);
    expect(s.status).toBe(200);
    expect(s.body.rules).toEqual(s.body.defaults);
    expect(s.body.updatedAt).not.toBeNull();
    const [log] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'settings_updated' AND detail->>'key' = 'technician_ranking'`;
    expect(log!.n).toBeGreaterThan(3);
  });
  await step('权限：钟房、维护名册能读榜；改口径要「修改门店规则」；都没有的 403；没登录 401', async () => {
    expect((await ranking(ctx.owner)).status).toBe(200);
    expect((await ranking(backoffice)).status).toBe(403);
    expect((await api(ctx.app, null, 'GET', '/api/technician-ranking')).status).toBe(401);
    expect((await detail('32', backoffice)).status).toBe(403);
    expect((await adminView(ctx.clerk)).status).toBe(403);
    expect((await saveRules({ minClocks: 0 }, ctx.clerk)).status).toBe(403);
  });
  await step('刷新间隔：技师规则里改（10–300 秒，默认 30），榜单接口跟着给', async () => {
    expect((await ranking()).body.refreshSeconds).toBe(30);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { rankingRefreshSeconds: 5 })).status).toBe(400);
    const ok = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { rankingRefreshSeconds: 60 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await ranking()).body.refreshSeconds).toBe(60);
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { rankingRefreshSeconds: 30 })).status).toBe(200);
  });
  await step('第 2、3 张照片：各自上传、去掉，共用版本号；名册带三张的地址；详情按顺序给', async () => {
    const roster = async () =>
      ((await api(ctx.app, ctx.owner, 'GET', '/api/technician-admin')).body.technicians as { techNo: string; photoUrls: (string | null)[]; photoVersion: number }[]).find((t) => t.techNo === '37')!;
    let t = await roster();
    expect(t.photoUrls[1]).toBeNull();
    const v = t.photoVersion;
    expect((await photo('37', { ...png(PNG2, v), slot: 4 })).status).toBe(400);
    const two = await photo('37', { ...png(PNG2, v), slot: 3 });
    expect(two.status, JSON.stringify(two.body)).toBe(200);
    expect(two.body.photoVersion).toBe(v + 1);
    expect(two.body.photoUrls[0]).toBe(t.photoUrls[0]);
    expect(two.body.photoUrls[1]).toBeNull();
    expect(two.body.photoUrls[2]).toMatch(/^\/api\/technician-photos\/\d+$/);
    // 重提：原样返回；拿旧版本号改第 2 张被拒绝（第 3 张刚改过）
    expect((await photo('37', { ...png(PNG2, v), slot: 3 })).body).toEqual(two.body);
    expect((await photo('37', { ...png(PNG2, v), slot: 2 })).body).toMatchObject({ error: { code: 'PHOTO_CHANGED' } });
    t = await roster();
    expect(t.photoUrls).toEqual(two.body.photoUrls);
    expect((await detail('37')).body.tech.photos).toEqual([two.body.photoUrls[0], two.body.photoUrls[2]]);
    // 去掉封面：第 3 张顶上来当封面，照样能上榜
    const off = await photo('37', { remove: true, version: v + 1 });
    expect(off.body.photoUrls).toEqual([null, null, two.body.photoUrls[2]]);
    expect((await detail('37')).body.tech.photos).toEqual([two.body.photoUrls[2]]);
    const [audit] = await ctx.sql<{ detail: { summary: string; slot: number } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'technician_saved' AND target_id = ${tech['37']!} AND (detail->>'slot')::int = 3`;
    expect(audit!.detail.summary).toBe('上传技师照片（第 3 张） 37 周红');
  });
});

test('技师照片', async ({ step }) => {
  // 自己的三位（上面的用例已经给别人传过照片）
  for (const no of ['51', '52', '53']) {
    tech[no] = await addTechnician(ctx, { techNo: no, name: no === '51' ? '李婷' : `照片${no}`, gender: 'female', grade: 'professional' });
  }
  await step('照片：上传、同一张不重存、换、去掉；按文件头认；要维护名册权限；审计；取图带长期缓存，只给本店', async () => {
    expect((await photo('51', png(PNG, 0), ctx.clerk)).status).toBe(403);
    expect((await photo('51', { mime: 'image/jpeg', data: PNG.toString('base64'), version: 0 })).body).toMatchObject({ error: { code: 'IMAGE_INVALID' } });
    expect((await photo('51', { mime: 'image/png', data: Buffer.from('not an image at all, just text').toString('base64'), version: 0 })).status).toBe(422);
    expect((await photo('51', { ...png(PNG, 0), extra: 1 })).status).toBe(400);
    expect((await photo('51', { mime: 'image/png', data: PNG.toString('base64') })).status).toBe(400); // 没带版本号
    const a = await photo('51', png(PNG, 0));
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body).toMatchObject({ photoVersion: 1 });
    expect(a.body.photoUrl).toMatch(/^\/api\/technician-photos\/\d+$/);
    const stored = (await ctx.sql`SELECT count(*)::int AS n FROM technician_photos`)[0]!.n;
    const b = await photo('52', png(PNG, 0)); // 同一张图给另一位：只存一份
    expect(b.body.photoUrl).toBe(a.body.photoUrl);
    expect((await ctx.sql`SELECT count(*)::int AS n FROM technician_photos`)[0]!.n).toBe(stored);
    const img = await ctx.app.inject({ method: 'GET', url: a.body.photoUrl!, headers: { cookie: ctx.clerk } });
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['cache-control']).toContain('immutable');
    expect(img.rawPayload.equals(PNG)).toBe(true);
    expect((await ctx.app.inject({ method: 'GET', url: a.body.photoUrl!, headers: { cookie: backoffice } })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/technician-photos/999999', headers: { cookie: ctx.clerk } })).statusCode).toBe(404);
    // 没收到结果的原样重提（版本 0、同一张）：返回现在的，不再记审计
    expect((await photo('51', png(PNG, 0))).body).toEqual(a.body);
    // 换一张（版本 1 → 2）；之后迟到的「版本 0 传第一张」、「版本 1 去掉」都被拒绝，不覆盖
    const c = await photo('51', png(PNG2, 1));
    expect(c.body).toMatchObject({ photoVersion: 2 });
    expect(c.body.photoUrl).not.toBe(a.body.photoUrl);
    expect((await photo('51', png(PNG, 0))).body).toMatchObject({ error: { code: 'PHOTO_CHANGED' } });
    expect((await photo('51', { remove: true, version: 0 })).body).toMatchObject({ error: { code: 'PHOTO_CHANGED' } });
    expect((await photo('51', png(PNG2, 2))).body).toEqual(c.body); // 与现在的一样：不算改动
    const d = await photo('51', { remove: true, version: 2 });
    expect(d.body).toMatchObject({ photoUrl: null, photoVersion: 3 });
    expect((await photo('51', { remove: true, version: 2 })).body).toEqual(d.body); // 去掉的重提
    expect((await photo('51', png(PNG2, 1))).body).toMatchObject({ error: { code: 'PHOTO_CHANGED' } }); // 换照片的迟到重提不会把去掉的改回来
    // 技师管理的名册带着照片地址与版本号（新打开的页面按它提交）
    const roster = (await api(ctx.app, ctx.owner, 'GET', '/api/technician-admin')).body.technicians as { techNo: string; photoUrl: string | null; photoVersion: number }[];
    expect(roster.find((t) => t.techNo === '51')).toMatchObject({ photoUrl: null, photoVersion: 3 });
    expect(roster.find((t) => t.techNo === '52')).toMatchObject({ photoUrl: a.body.photoUrl, photoVersion: 1 });
    expect(roster.find((t) => t.techNo === '53')).toMatchObject({ photoUrl: null, photoVersion: 0 });
    const audit = await ctx.sql<{ detail: { summary: string } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'technician_saved' AND target_id = ${tech['51']!} AND detail->>'summary' LIKE '%照片%' ORDER BY id`;
    expect(audit.map((x) => x.detail.summary)).toEqual(['上传技师照片 51 李婷', '更换技师照片 51 李婷', '去掉技师照片 51 李婷']);
    // 照片只追加
    const deleted = await ctx.sql`DELETE FROM technician_photos`.then(
      () => 'deleted',
      () => 'refused',
    );
    expect(deleted).toBe('refused');
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/999999/photo', png(PNG, 0))).status).toBe(404);
  });
});
