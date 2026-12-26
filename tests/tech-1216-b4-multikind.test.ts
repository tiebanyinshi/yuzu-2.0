// 技师板块第 4 批：多工种与总排位（店主 2026-12-16，docs/TECH_1216.md 第 3.1、3.3、4、9、10 节，JF1 待确认默认做法）。
//   · 名册加兼做工种：可多个、不含主工种、要在工种清单里；没设主工种不能兼做；主工种改成原来兼做的那个，兼做里自动去掉
//   · 排位一条总队：兼做技师在几列都出现，各列排位 = 总队里会这个工种的人依次数
//   · 派走一次各列都到队尾；轮钟核对「排在前面的人」看有共同工种的人（兼做的也算）
//   · 跨工种调排位与撤销；并发派钟不重复派同一人

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { rankQueue, queueRankText } from '../src/shared/technicians';
import { api, setup, type TestContext } from './helpers';
import { checkinTag, seqTag, addItem, addTechnician } from './desk-kit';

let ctx: TestContext;
let gua: number; // 刮痧 128，一个价，谁都能做
let tagNo = 0;
const tech: Record<string, number> = {};

interface BoardTech {
  id: number;
  techNo: string;
  kind: string;
  extraKinds: string[];
  position: number | null;
  totalPosition: number | null;
  kindPositions: Record<string, number>;
}
const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body as { technicians: BoardTech[]; sessions: { id: number; techNo: string; visitId: number }[] };
const techOf = async (no: string) => (await board()).technicians.find((t) => t.techNo === no)!;
/** 某一列（工种）的队：按这一列的排位 */
const column = async (kind: string) =>
  (await board()).technicians
    .filter((t) => t.kindPositions?.[kind] !== undefined)
    .sort((a, b) => a.kindPositions[kind]! - b.kindPositions[kind]!)
    .map((t) => t.techNo);
const total = async () =>
  (await board()).technicians
    .filter((t) => t.totalPosition !== null)
    .sort((a, b) => a.totalPosition! - b.totalPosition!)
    .map((t) => t.techNo);
const state = (no: string, action: string, reason?: string) => api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action, ...(reason ? { reason } : {}) });
const lineUp = async (nos: string[]) => {
  for (const no of nos) expect((await state(no, 'to_end', '排回用例的顺序')).status).toBe(200);
};
const enter = async () => (await checkinTag(ctx, seqTag('K', ++tagNo), { zone: 'female' })).id;
const dispatch = async (no: string, extra: Record<string, unknown> = {}) =>
  api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', {
    clientKey: randomUUID(),
    visitId: await enter(),
    itemId: gua,
    quantity: 1,
    technicianId: tech[no],
    callType: 'rotation',
    startNow: true,
    expectedTotal: 12800,
    ...extra,
  });
const save = (no: string, body: Record<string, unknown>) =>
  api(ctx.app, ctx.owner, 'PUT', `/api/admin/technicians/${tech[no]}`, { name: `技师${no}`, gender: 'female', grade: 'professional', skills: [], note: '', active: true, sortOrder: 0, ...body });
const voidAll = async () => {
  for (const s of (await board()).sessions) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${s.id}/void`, { reason: '用例取消' })).status).toBe(200);
};

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 60, width: 3, zone: 'female' })).status).toBe(200);
  gua = await addItem(ctx, { technicianRequired: true, name: '刮痧', category: '理疗', price: 12800 });
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/technician-admin/kinds', { kinds: ['足浴', '按摩', 'SPA'] })).status).toBe(200);
  for (const [no, kind] of [
    ['01', '足浴'],
    ['02', '按摩'],
    ['03', '足浴'],
    ['04', '按摩'],
  ] as const) {
    tech[no] = await addTechnician(ctx, { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional', kind });
  }
});
afterAll(async () => ctx.close());

test('总排位与各工种排位的算法', async ({ step }) => {
  await step('兼做的人在几列都有号；各列是总队里会这个工种的人依次数', () => {
    const kinds: Record<number, string[]> = { 1: ['足浴'], 2: ['按摩'], 3: ['足浴', '按摩'], 4: ['按摩'] };
    const r = rankQueue([1, 2, 3, 4], (id) => kinds[id]!);
    expect(Object.fromEntries([...r].map(([id, x]) => [id, x]))).toEqual({
      1: { total: 1, byKind: { 足浴: 1 } },
      2: { total: 2, byKind: { 按摩: 1 } },
      3: { total: 3, byKind: { 足浴: 2, 按摩: 2 } },
      4: { total: 4, byKind: { 按摩: 3 } },
    });
    expect(queueRankText('足浴', r.get(3))).toBe('足浴第 2 · 总第 3');
    // 不分工种的店只写总的
    expect(queueRankText('', { total: 5, byKind: { '': 5 } })).toBe('第 5 位');
    expect(queueRankText('足浴', null)).toBe('');
  });
});

test('名册的兼做工种', async ({ step }) => {
  await step('存兼做工种：去重、去掉主工种；不在清单里的拒绝；没设主工种不能兼做', async () => {
    const r = await save('03', { kind: '足浴', extraKinds: ['按摩', '按摩', '足浴'] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.technicians.find((t: { techNo: string }) => t.techNo === '03').extraKinds).toEqual(['按摩']);
    const bad = await save('03', { kind: '足浴', extraKinds: ['中医'] });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toContain('不在清单里');
    const noMain = await save('04', { kind: '', extraKinds: ['足浴'] });
    expect(noMain.status).toBe(400);
    expect(noMain.body.error.message).toContain('先设主工种');
    // 不带 extraKinds 的（旧页面）不动
    expect((await save('03', { kind: '足浴' })).status).toBe(200);
    expect((await techOf('03')).extraKinds).toEqual(['按摩']);
    // 审计里记了前后
    const [audit] = await ctx.sql<{ detail: { before: { extraKinds: string[] }; after: { extraKinds: string[] } } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'technician_saved' AND target_id = ${String(tech['03'])} ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.before.extraKinds).toEqual(['按摩']);
    expect(audit!.detail.after.extraKinds).toEqual(['按摩']);
  });
  await step('主工种改成原来兼做的那一个：兼做里自动去掉，库里的约束不许兼做含主工种', async () => {
    expect((await save('03', { kind: '按摩' })).status).toBe(200);
    expect(await techOf('03')).toMatchObject({ kind: '按摩', extraKinds: [] });
    expect((await save('03', { kind: '足浴', extraKinds: ['按摩'] })).status).toBe(200);
    await expect(ctx.sql`UPDATE technicians SET extra_kinds = '{足浴}' WHERE id = ${tech['03']!}`).rejects.toThrow(/technicians_extra_kinds_check/);
  });
});

test('一条总队：兼做技师在多列、派走后各列都到队尾', async ({ step }) => {
  await step('上牌顺序 01 02 03 04：03 足浴兼按摩，在足浴、按摩两列都有号', async () => {
    for (const no of ['01', '02', '03', '04']) expect((await state(no, 'sign_in')).status).toBe(200);
    await lineUp(['01', '02', '03', '04']);
    expect(await total()).toEqual(['01', '02', '03', '04']);
    expect(await column('足浴')).toEqual(['01', '03']);
    expect(await column('按摩')).toEqual(['02', '03', '04']);
    expect(await techOf('03')).toMatchObject({ position: 2, totalPosition: 3, kindPositions: { 足浴: 2, 按摩: 2 } });
  });
  await step('轮钟按共同工种核对：03 前面有足浴的 01、按摩的 02，不写原因不能跳过', async () => {
    const r = await dispatch('03');
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('SKIP_REASON_REQUIRED');
    expect(r.body.error.message).toContain('01 号');
    // 04 只做按摩：前面的按摩队里有 02、兼做按摩的 03
    const r4 = await dispatch('04');
    expect(r4.body.error.code).toBe('SKIP_REASON_REQUIRED');
    expect(r4.body.error.message).toContain('02 号');
  });
  await step('派走 01、02 以后轮到 03；03 派走一次，足浴、按摩两列都排到队尾', async () => {
    expect((await dispatch('01')).status).toBe(200);
    expect((await dispatch('02')).status).toBe(200);
    expect(await total()).toEqual(['03', '04', '01', '02']);
    expect(await column('按摩')).toEqual(['03', '04', '02']);
    const r = await dispatch('03');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await total()).toEqual(['04', '01', '02', '03']);
    expect(await column('足浴')).toEqual(['01', '03']);
    expect(await column('按摩')).toEqual(['04', '02', '03']);
  });
  await step('并发派钟：两张手牌同时把轮钟派给 04，只有一笔成功，另一笔说他在钟上', async () => {
    const [a, b] = await Promise.all([dispatch('04'), dispatch('04')]);
    const codes = [a.status, b.status].sort();
    expect(codes, JSON.stringify([a.body, b.body])).toEqual([200, 409]);
    expect([a, b].find((x) => x.status === 409)!.body.error.code).toBe('TECHNICIAN_BUSY');
    expect((await board()).sessions.filter((s) => s.techNo === '04')).toHaveLength(1);
  });
});

test('跨工种调排位与撤销', async ({ step }) => {
  await step('把按摩的 04 调到足浴的 01 前面（总队里调），原因必填，各列跟着变', async () => {
    await voidAll();
    await lineUp(['01', '02', '03', '04']);
    const noReason = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech['04']}/move-before`, { clientKey: randomUUID(), beforeId: tech['01'], reason: '' });
    expect(noReason.body.error.code).toBe('REASON_REQUIRED');
    const r = await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech['04']}/move-before`, { clientKey: randomUUID(), beforeId: tech['01'], reason: '客人点名在等' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await total()).toEqual(['04', '01', '02', '03']);
    expect(await column('按摩')).toEqual(['04', '02', '03']);
    expect(await column('足浴')).toEqual(['01', '03']);
    const [ev] = await ctx.sql<{ id: number; detail: { fromPosition: number; toPosition: number; total: boolean } }[]>`
      SELECT id, detail FROM technician_events WHERE kind = 'queue' AND technician_id = ${tech['04']!} ORDER BY id DESC LIMIT 1`;
    expect(ev!.detail).toMatchObject({ fromPosition: 4, toPosition: 1, total: true });
    // 撤销一次：回到原来的顺序；再撤不行
    const u = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/queue-undo', { clientKey: randomUUID(), eventId: Number(ev!.id) });
    expect(u.status, JSON.stringify(u.body)).toBe(200);
    expect(await total()).toEqual(['01', '02', '03', '04']);
    expect(await column('按摩')).toEqual(['02', '03', '04']);
    const again = await api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/queue-undo', { clientKey: randomUUID(), eventId: Number(ev!.id) });
    expect(again.body.error.code).toBe('UNDO_DONE');
  });
  await step('前台选技师、候钟大屏都带总排位；候钟大屏排钟顺序按总排位', async () => {
    const fd = await api(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/technicians');
    const t3 = fd.body.technicians.find((t: { techNo: string }) => t.techNo === '03');
    expect(t3.queue.rank).toEqual({ total: 3, byKind: { 足浴: 2, 按摩: 2 } });
    const tb = await api(ctx.app, ctx.owner, 'GET', '/api/tech-board');
    expect(tb.status, JSON.stringify(tb.body)).toBe(200);
    expect((tb.body.techs as { techNo: string }[]).map((t) => t.techNo)).toEqual(['01', '02', '03', '04']);
    expect(tb.body.techs.find((t: { techNo: string }) => t.techNo === '03')).toMatchObject({ totalPosition: 3, extraKinds: ['按摩'], kindPositions: { 足浴: 2, 按摩: 2 } });
  });
});
