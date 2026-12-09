// 技师项目与提成 12.08 第 1 批（docs/TECH_COMMISSION_1208.md 第 3、4 节）：
//   · 等级两档：新建只收专业 / 资深；还没迁的「标准」技师批量改，原等级对不上的拒绝；
//   · 按分钟：实际分钟 × 板块单价（资深档用资深价），点钟不另加；同一张钟单的原钟与加钟按计划分钟分实际分钟；反结账正负相抵；
//   · 扩钟：建议金额待确认，报表另列「其中待确认」；改金额要原因、核对上一次确认、原样重提不重复记；确认后报表按确认金额；
//   · 提成导出带实际分钟与计算式；订单详情的计算式只给「看提成」；
//   · 新默认：点钟与轮钟一样派钟时排到队尾，加钟不记为点钟。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let spa = 0; // SPA身体：双价（专业 398 / 资深 498）、60 分钟
let foot = 0; // 足部疗愈：单价 128、90 分钟
let tagNo = 0;
const tech: Record<string, number> = {};
let date = '';

const board = async () => (await api(ctx.app, ctx.clerk, 'GET', '/api/clockroom')).body;
const queue = async () =>
  ((await board()).technicians as { techNo: string; position: number | null }[])
    .filter((t) => t.position !== null)
    .sort((a, b) => a.position! - b.position!)
    .map((t) => t.techNo);
const enter = async () => {
  tagNo += 1;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: `M${String(tagNo).padStart(3, '0')}`, zone: 'female' }] });
  expect(r.status).toBe(201);
  return r.body.visits[0].id as number;
};
const dispatch = (body: Record<string, unknown>) => api(ctx.app, ctx.clerk, 'POST', '/api/clockroom/dispatch', { clientKey: randomUUID(), quantity: 1, startNow: true, ...body });
const sessionOf = async (visitId: number) => ((await board()).sessions as { id: number; visitId: number; techNo: string }[]).find((s) => s.visitId === visitId)!;
/** 上钟时刻往前拨 n 分钟（实际做了多久） */
const served = (sessionId: number, minutes: number) => ctx.sql`UPDATE technician_sessions SET started_at = now() - make_interval(mins => ${minutes}) WHERE id = ${sessionId}`;
const pay = async (visitId: number) => {
  const preview = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${visitId}`)).body;
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: [visitId],
    expectedTotal: preview.totalAmount,
    payments: [{ method: 'cash', amount: preview.totalAmount }],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as { id: number };
};
const report = async () => (await api(ctx.app, ctx.owner, 'GET', `/api/reports/technicians?from=${date}&to=${date}`)).body;
const commissionOf = async (no: string) => (await report()).rows.find((r: { techNo: string }) => r.techNo === no).commission as { base: number; bonus: number; total: number; pending?: number };
const calls = async (cookie = ctx.owner) => api(ctx.app, cookie, 'GET', `/api/admin/technicians/commission/calls?from=${date}&to=${date}`);

const PER_MINUTE = {
  boards: [
    { key: 'spa', name: 'SPA·采耳·中医', professional: 190, premium: 210 },
    { key: 'care', name: '康养·足疗', professional: 140, premium: 160 },
  ],
  categories: { SPA身体: 'spa', 足部疗愈: 'care' },
  items: {},
};

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'M', from: 1, to: 60, width: 3, zone: 'female' })).status).toBe(200);
  const add = async (body: Record<string, unknown>) => {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', { technicianRequired: true, ...body });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body.items.find((i: { name: string }) => i.name === body.name).id as number;
  };
  spa = await add({ name: '瑞典按摩', category: 'SPA身体', durationMinutes: 60, prices: { professional: 39800, premium: 49800 } });
  foot = await add({ name: '足部疗愈', category: '足部疗愈', durationMinutes: 90, price: 12800 });
  for (const [no, grade] of [
    ['61', 'professional'],
    ['62', 'premium'],
    ['63', 'professional'],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: no, name: `技师${no}`, gender: 'female', grade });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    tech[no] = r.body.technicians.find((t: { techNo: string }) => t.techNo === no).id;
  }
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  for (const no of ['61', '62', '63']) expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'sign_in' })).status).toBe(200);
  date = (await board()).businessDate;
}, 90_000);
afterAll(async () => ctx.close());

describe('等级两档（TK1）', () => {
  it('新建、修改只收专业 / 资深；还没迁的「标准」技师批量改，原等级对不上的拒绝', async () => {
    const bad = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: '69', name: '标准的', gender: 'female', grade: 'standard' }); // 旧等级：核对它被拒 / 留着不动
    expect(bad.status).toBe(400);
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/technicians', { techNo: '68', name: '老技师', gender: 'female', grade: 'professional' });
    const id = r.body.technicians.find((t: { techNo: string }) => t.techNo === '68').id as number;
    await ctx.sql`UPDATE technicians SET grade = 'standard' WHERE id = ${id}`;
    // 改别的资料时等级留着不动可以；改成标准不行
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/technicians/${id}`, { name: '老技师甲', gender: 'female', grade: 'standard' })).status).toBe(200); // 旧等级：核对它被拒 / 留着不动
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/admin/technicians/${tech['61']}`, { name: '技师61', gender: 'female', grade: 'standard' })).status).toBe(400); // 旧等级：核对它被拒 / 留着不动
    // 批量改：页面看到的原等级对不上的整批拒绝
    const stale = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/grades', { grade: 'premium', technicians: [{ id, from: 'professional' }] });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('TECH_GRADE_STALE');
    expect((await api(ctx.app, ctx.clerk, 'PUT', '/api/admin/technicians/grades', { grade: 'premium', technicians: [{ id, from: 'standard' }] })).status).toBe(403);
    const ok = await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/grades', { grade: 'premium', technicians: [{ id, from: 'standard' }] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.technicians.find((t: { id: number }) => t.id === id).grade).toBe('premium');
    // 原样重提（超时以后再点一次）：已经是这一档的不动、不报「被别人改过」，不多记审计
    const auditCount = async () => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'technician_saved' AND target_id = ${String(id)}`)[0]!.n;
    const n = await auditCount();
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/grades', { grade: 'premium', technicians: [{ id, from: 'standard' }] })).status).toBe(200);
    expect(await auditCount()).toBe(n);
    const [audit] = await ctx.sql<{ detail: { summary: string } }[]>`SELECT detail FROM audit_logs WHERE action = 'technician_saved' AND target_id = ${String(id)} ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.summary).toContain('标准');
    await ctx.sql`UPDATE technicians SET active = false WHERE id = ${id}`;
  });
});

describe('按分钟提成', () => {
  it('规则写错的拒绝：归到不存在的板块、单价超上限', async () => {
    const put = (perMinute: unknown) =>
      api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/commission', { rules: { base: { kind: 'percent', rateBp: 4000 }, designatedBonus: 0, items: {}, perMinute } });
    expect((await put({ ...PER_MINUTE, categories: { SPA身体: 'nope' } })).status).toBe(400);
    expect((await put({ ...PER_MINUTE, boards: [{ key: 'spa', name: 'SPA', professional: 100_001, premium: 0 }] })).status).toBe(400);
    expect((await put({ ...PER_MINUTE, items: { '999999': 'spa' } })).status).toBe(400);
    const ok = await put(PER_MINUTE);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.current.rules.perMinute.boards).toHaveLength(2);
  });

  it('实际分钟 × 板块单价；资深档用资深价；点钟不另加；原钟与加钟按计划分钟分；反结账正负相抵；导出带计算式', async () => {
    const before61 = await commissionOf('61');
    const before62 = await commissionOf('62');
    // 61 专业 · 瑞典点钟，做了 70 分钟：70 × 1.90 = 133.00，点钟不另加
    const a = await enter();
    expect((await dispatch({ visitId: a, itemId: spa, tier: 'professional', technicianId: tech['61'], callType: 'designated', expectedTotal: 39800 })).status).toBe(200);
    await served((await sessionOf(a)).id, 70);
    const paidA = await pay(a);
    const c61 = await commissionOf('61');
    expect(c61.base - before61.base).toBe(13300);
    expect(c61.bonus - before61.bonus).toBe(0);
    // 62 资深 · 足部疗愈（单价项目，按专业价）加一钟：计划 90 + 90，做了 181 分钟 → 91 / 90，181 × 1.40 = 253.40
    const b = await enter();
    expect((await dispatch({ visitId: b, itemId: foot, technicianId: tech['62'], callType: 'rotation', expectedTotal: 12800 })).status).toBe(200);
    const sb = await sessionOf(b);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sb.id}/extend`, { clientKey: randomUUID(), quantity: 1, expectedTotal: 12800 })).status).toBe(200);
    await served(sb.id, 181);
    expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/sessions/${sb.id}/finish`)).status).toBe(200);
    await pay(b);
    const c62 = await commissionOf('62');
    expect(c62.base - before62.base).toBe(25340);
    // 加钟不记为点钟（TK9 新默认）
    const ext = await ctx.sql<{ callType: string }[]>`SELECT call_type FROM bill_lines WHERE session_id = ${sb.id} ORDER BY id`;
    expect(ext.map((l) => l.callType)).toEqual(['rotation', 'rotation']);
    // 导出：实际分钟与计算式
    const csv = await ctx.app.inject({ method: 'GET', url: `/api/reports/technicians/commission.csv?from=${date}&to=${date}`, headers: { cookie: ctx.owner } });
    expect(csv.body).toContain('实际分钟,计算式,扩钟确认');
    expect(csv.body).toContain('70 分钟 × ¥1.90（SPA·采耳·中医 · 专业）= ¥133.00');
    expect(csv.body).toContain('91 分钟 × ¥1.40（康养·足疗 · 专业）= ¥127.40');
    expect(csv.body).toContain('90 分钟 × ¥1.40（康养·足疗 · 专业）= ¥126.00');
    // 订单详情的计算式：只给看提成的
    const detail = await api(ctx.app, ctx.owner, 'GET', `/api/ledger/orders/checkouts/${paidA.id}/commission`);
    expect(detail.status).toBe(200);
    expect(detail.body).toEqual([expect.objectContaining({ technician: '61 号 技师61', minutes: 70, amount: 13300, callStatus: null })]);
    expect((await api(ctx.app, ctx.clerk, 'GET', `/api/ledger/orders/checkouts/${paidA.id}/commission`)).status).toBe(403);
    // 反结账：按同一份分钟数冲回
    expect((await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${paidA.id}/void`, { reason: '用例反结账' })).status).toBe(200);
    expect((await commissionOf('61')).base).toBe(before61.base);
  });

  it('扩钟：建议金额待确认，报表另列；改金额要原因、核对上一次确认、原样重提不重复记；确认后按确认金额', async () => {
    const before = await commissionOf('63');
    const v = await enter();
    expect((await dispatch({ visitId: v, itemId: spa, tier: 'professional', technicianId: tech['63'], callType: 'call', expectedTotal: 39800 })).status).toBe(200);
    await served((await sessionOf(v)).id, 60);
    await pay(v);
    // 60 × 1.90 = 114.00，待确认
    const c = await commissionOf('63');
    expect(c.base - before.base).toBe(11400);
    expect(c.pending).toBe(11400);
    const list = await calls();
    expect(list.status).toBe(200);
    const row = list.body.rows.find((r: { techNo: string }) => r.techNo === '63');
    expect(row).toMatchObject({ status: 'pending', suggested: 11400, minutes: 60, reviewId: null });
    expect(list.body.totals).toMatchObject({ pending: 1, pendingAmount: 11400 });
    expect(list.body.canConfirm).toBe(true);
    expect((await calls(ctx.clerk)).status).toBe(403);
    const confirm = (body: Record<string, unknown>, cookie = ctx.owner) => api(ctx.app, cookie, 'POST', `/api/admin/technicians/commission/calls/${row.lineId}/confirm`, body);
    // 金额与建议不同没写原因：拒绝
    expect((await confirm({ clientKey: randomUUID(), amount: 15000, reason: '', previousId: null })).status).toBe(400);
    expect((await confirm({ clientKey: randomUUID(), amount: 15000, reason: '客人加了项目', previousId: null }, ctx.clerk)).status).toBe(403);
    const key = randomUUID();
    const first = await confirm({ clientKey: key, amount: 15000, reason: '客人加了项目', previousId: null });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    // 原样重提拿回原来那一行
    const again = await confirm({ clientKey: key, amount: 15000, reason: '客人加了项目', previousId: null });
    expect(again.body.id).toBe(first.body.id);
    // 同一个编号换了内容：拒绝
    expect((await confirm({ clientKey: key, amount: 16000, reason: '客人加了项目', previousId: null })).status).toBe(409);
    // 页面还停在第一次之前：拒绝
    const stale = await confirm({ clientKey: randomUUID(), amount: 11400, reason: '', previousId: null });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('COMMISSION_CALL_STALE');
    const n = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM commission_call_reviews WHERE bill_line_id = ${row.lineId}`;
    expect(n[0]!.n).toBe(1);
    const after = await commissionOf('63');
    expect(after.base - before.base).toBe(15000);
    expect(after.pending).toBeUndefined();
    const listed = (await calls()).body.rows.find((r: { lineId: number }) => r.lineId === row.lineId);
    expect(listed).toMatchObject({ status: 'confirmed', confirmed: 15000, reason: '客人加了项目', reviewId: first.body.id });
    // 再改一次带上一次的编号；历次都看得到
    expect((await confirm({ clientKey: randomUUID(), amount: 11400, reason: '', previousId: first.body.id })).status).toBe(200);
    const history = await api(ctx.app, ctx.owner, 'GET', `/api/admin/technicians/commission/calls/${row.lineId}/history`);
    expect(history.body.map((h: { confirmed: number }) => h.confirmed)).toEqual([11400, 15000]);
    const [audit] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'commission_call_confirmed'`;
    expect(audit!.n).toBe(2);
  });

  it('同一个操作编号并发提交不同内容：只记一笔，另一笔 409（验收 commission-confirm-concurrent-replay-different-amount）', async () => {
    const seen = new Set<number>();
    const pendingLine = async () => {
      const v = await enter();
      expect((await dispatch({ visitId: v, itemId: spa, tier: 'professional', technicianId: tech['63'], callType: 'call', expectedTotal: 39800 })).status).toBe(200);
      await served((await sessionOf(v)).id, 60);
      await pay(v);
      const row = (await calls()).body.rows.find((r: { lineId: number; techNo: string; status: string }) => r.techNo === '63' && r.status === 'pending' && !seen.has(r.lineId));
      seen.add(row.lineId);
      return row.lineId as number;
    };
    const confirm = (lineId: number, clientKey: string, amount: number) =>
      api(ctx.app, ctx.owner, 'POST', `/api/admin/technicians/commission/calls/${lineId}/confirm`, { clientKey, amount, reason: '并发核对', previousId: null });
    /** 先把这几条明细的锁拿住，等两笔请求都过了锁外的核对、排在锁后面再放 */
    const race = async (lineIds: number[], fire: () => Promise<{ status: number; body: { id?: number; error?: { code: string } } }[]>) => {
      const conn = await ctx.sql.reserve();
      await conn.unsafe('BEGIN');
      for (const id of lineIds) await conn`SELECT pg_advisory_xact_lock(hashtextextended(${`commission_call:${id}`}, 0))`;
      const both = fire();
      for (let i = 0; ; i++) {
        const [w] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event = 'advisory'`;
        if (w!.n >= 2) break;
        if (i > 200) throw new Error('两笔请求没排到锁后面');
        await new Promise((r) => setTimeout(r, 25));
      }
      await conn.unsafe('ROLLBACK');
      conn.release();
      return (await both).sort((a, b) => a.status - b.status);
    };
    const count = async (key: string) => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM commission_call_reviews WHERE client_key = ${key}`)[0]!.n;

    // 同一条明细、同一个编号、两个金额：后一笔在锁里才看见前一笔，按内容核对拒绝（原来拿回前一笔的编号、双返 200）
    const a = await pendingLine();
    const k1 = randomUUID();
    const [ok, clash] = await race([a], () => Promise.all([confirm(a, k1, 15000), confirm(a, k1, 16000)]));
    expect([ok!.status, clash!.status]).toEqual([200, 409]);
    expect(clash!.body.error!.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(await count(k1)).toBe(1);
    const [stored] = await ctx.sql<{ id: number }[]>`SELECT id FROM commission_call_reviews WHERE client_key = ${k1}`;
    expect(Number(stored!.id)).toBe(ok!.body.id);

    // 两条明细、同一个编号（两把不同的锁）：唯一索引拦下后一笔，按内容核对拒绝，不报 500
    const b = await pendingLine();
    const c = await pendingLine();
    const k2 = randomUUID();
    const [ok2, clash2] = await race([b, c], () => Promise.all([confirm(b, k2, 11400), confirm(c, k2, 11400)]));
    expect([ok2!.status, clash2!.status]).toEqual([200, 409]);
    expect(clash2!.body.error!.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(await count(k2)).toBe(1);
  });
});

describe('点钟、加钟的新默认（TK9）', () => {
  it('点钟与轮钟一样派钟时排到队尾', async () => {
    for (const no of ['61', '62', '63']) await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech[no]}/state`, { action: 'to_end', reason: '排回用例的顺序' });
    expect(await queue()).toEqual(['61', '62', '63']);
    const v = await enter();
    expect((await dispatch({ visitId: v, itemId: foot, technicianId: tech['62'], callType: 'designated', expectedTotal: 12800 })).status).toBe(200);
    expect(await queue()).toEqual(['61', '63', '62']);
    const rules = (await board()).rules;
    expect(rules).toMatchObject({ afterDesignated: 'rotation', extensionAsDesignated: false });
  });
});
