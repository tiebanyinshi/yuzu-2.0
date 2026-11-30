// 8.2.46 业财法审批接上「确认作废」（员工小程序线 2026-12-01 提的）：发起（gf_create）与处理（gf_act）的操作编号
// 回复丢了时，先查编号；查不到就作废，作废以后带同一编号的原样重提被拒（OP_ABANDONED），不会晚到生效。
// 只能查、作废自己的（SELF_OPS）；合成数据、测试库。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupPeople, type People } from './govflow-helpers';
import { fenceKey } from '../src/server/lib/fences';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let p: People;
const c = (u: string) => p.cookies[u]!;
const create = (clientKey: string, cookie = c('gf_clerk')) => api(ctx.app, cookie, 'POST', '/api/gf/docs', { clientKey, docType: 'general', title: '合成事项', departmentId: p.deptId });
const lookup = (key: string, type: string, cookie: string) => api(ctx.app, cookie, 'GET', `/api/erp/ops/${key}?type=${type}`);
const abandon = (key: string, type: string, cookie: string) => api(ctx.app, cookie, 'POST', `/api/erp/ops/${key}/abandon`, { type });

beforeAll(async () => {
  ctx = await setup();
  p = await setupPeople(ctx);
});
afterAll(async () => {
  await ctx.app.close();
  await ctx.sql.end();
});

describe('业财法审批的确认作废（8.2.46）', () => {
  it('发起：查得到自己发起的；别人查、作废都是 403；作废了的编号再提被拒', async () => {
    const key = randomUUID();
    const made = await create(key);
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect((await lookup(key, 'gf_create', c('gf_clerk'))).body).toMatchObject({ found: true, abandoned: false, refId: made.body.id });
    expect((await abandon(key, 'gf_create', c('gf_clerk'))).body).toMatchObject({ found: true, abandoned: false });
    expect((await lookup(key, 'gf_create', c('gf_clerk2'))).status).toBe(403);
    expect((await abandon(key, 'gf_create', c('gf_clerk2'))).status).toBe(403);

    const lost = randomUUID();
    expect((await abandon(lost, 'gf_create', c('gf_clerk'))).body).toMatchObject({ found: false, abandoned: true });
    const late = await create(lost);
    expect(late.body.error?.code, JSON.stringify(late.body)).toBe('OP_ABANDONED');
    // 作废记在谁名下：别人不能借这个编号查
    expect((await lookup(lost, 'gf_create', c('gf_clerk2'))).status).toBe(403);
  });

  it('处理：查得到自己处理的那一步；作废了的编号再提被拒', async () => {
    const made = await create(randomUUID());
    const docId = made.body.id as number;
    const key = randomUUID();
    const done = await api(ctx.app, c('gf_head'), 'POST', `/api/gf/docs/${docId}/act`, { clientKey: key, action: 'approve', level: 1, comment: '' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect((await lookup(key, 'gf_act', c('gf_head'))).body).toMatchObject({ found: true, abandoned: false, refId: docId });
    expect((await lookup(key, 'gf_act', c('gf_clerk'))).status).toBe(403);

    const lost = randomUUID();
    expect((await abandon(lost, 'gf_act', c('gf_fin'))).body).toMatchObject({ found: false, abandoned: true });
    const late = await api(ctx.app, c('gf_fin'), 'POST', `/api/gf/docs/${docId}/act`, { clientKey: lost, action: 'approve', level: 2, comment: '' });
    expect(late.body.error?.code, JSON.stringify(late.body)).toBe('OP_ABANDONED');
  });

  it('作废登记在编号锁里认已提交的审批单与处理记录：不登记、回已有结果（Codex 审查 #102）', async () => {
    const key = randomUUID();
    const made = await create(key);
    const actKey = randomUUID();
    await api(ctx.app, c('gf_head'), 'POST', `/api/gf/docs/${made.body.id}/act`, { clientKey: actKey, action: 'approve', level: 1, comment: '' });
    await ctx.sql.begin(async (tx) => {
      expect(await fenceKey(tx, key, 'gf_create', p.ids.gf_clerk!)).toEqual({ existingOpType: 'gf_create' });
      expect(await fenceKey(tx, actKey, 'gf_act', p.ids.gf_head!)).toEqual({ existingOpType: 'gf_act' });
    });
    const [n] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM op_fences WHERE key IN (${key}, ${actKey})`;
    expect(n!.n).toBe(0);
  });
});
