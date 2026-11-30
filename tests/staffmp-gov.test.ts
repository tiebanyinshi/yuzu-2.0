// 员工小程序 1.5.0：业财法审批（店主 2026-11-30「员工个人功能都放进小程序」，docs/STAFF_MP.md 第 11.2 节）。
// 员工小程序端口放行员工用的那几条 /api/gf/*（规则全在门店系统）：
//   · 「我是谁」给「业财法审批」入口；取得到元数据（部门、法人、同事）；
//   · 发起报销、一般事项带操作编号，原样重提回原来那一张；
//   · 部门负责人在小程序上看到待我审批、同意，原样重提不多审一次；发起人撤回；
//   · 角色映射、用印证照、微信特批这些不放行。
//   · 1.8.1（主线 8.2.46）：「结果待确认」以后原样重提被拒时，小程序能作废发起（gf_create）、处理（gf_act）的原编号；
//     办过的回 found 与事项编号，作废以后原编号再交回 409 OP_ABANDONED，别人的编号作废不了。

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GfDocCard, GfDocDetail, GfMeta } from '../src/shared/govflow';
import { buildStaffMpApp } from '../src/server/modules/staffmp';
import { PASSWORD, setup, type TestContext } from './helpers';
import { setupPeople, yuan, type People } from './govflow-helpers';

let ctx: TestContext;
let staffApp: FastifyInstance;
let p: People;

async function s<T = any>(method: 'GET' | 'POST', url: string, token?: string | null, payload?: unknown) {
  const res = await staffApp.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { status: res.statusCode, body: res.json() as T };
}
const login = async (username: string) => {
  const r = await s('POST', '/api/staffmp/auth/login', null, { username, password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as { token: string; me: { entries: string[] } };
};

beforeAll(async () => {
  ctx = await setup();
  staffApp = await buildStaffMpApp(ctx.sql, ctx.config, { code2session: async () => 'openid-x', openCacheMs: 0 });
  p = await setupPeople(ctx);
});

afterAll(async () => {
  await staffApp?.close();
  await ctx?.close();
});

describe('员工小程序 1.5.0：业财法审批', () => {
  it('入口与元数据：员工看得到「业财法审批」，取得到部门与同事', async () => {
    const clerk = await login('gf_clerk');
    expect(clerk.me.entries).toContain('gov');
    const meta = await s<GfMeta>('GET', '/api/staffmp/gf/meta', clerk.token);
    expect(meta.status, JSON.stringify(meta.body)).toBe(200);
    expect(meta.body.departments.map((d) => d.id)).toContain(p.deptId);
    expect(meta.body.staff.length).toBeGreaterThan(0);
  });

  it('发起报销 → 部门负责人在小程序上审 → 发起人看到进度；原样重提都不重复', async () => {
    const clerk = await login('gf_clerk');
    const body = { clientKey: randomUUID(), departmentId: p.deptId, title: '小程序报销', amountCents: yuan(88), invoiceNo: 'INV-MP-1', travelDocId: null };
    const created = await s<{ docId: number }>('POST', '/api/staffmp/gf/expenses', clerk.token, body);
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const again = await s<{ docId: number }>('POST', '/api/staffmp/gf/expenses', clerk.token, body);
    expect([again.status, again.body.docId]).toEqual([200, created.body.docId]);
    const id = created.body.docId;

    const head = await login('gf_head');
    const todo = await s<GfDocCard[]>('GET', '/api/staffmp/gf/docs?box=todo', head.token);
    expect(todo.body.find((d) => d.id === id)).toMatchObject({ canAct: true, docType: 'expense' });
    const detail = await s<GfDocDetail>('GET', `/api/staffmp/gf/docs/${id}`, head.token);
    expect(detail.body.mySeats.length).toBeGreaterThan(0);
    const level = detail.body.currentLevel!;
    const actBody = { clientKey: randomUUID(), action: 'approve', level, comment: '同意' };
    const acted = await s<GfDocDetail>('POST', `/api/staffmp/gf/docs/${id}/act`, head.token, actBody);
    expect(acted.status, JSON.stringify(acted.body)).toBe(200);
    expect(acted.body.currentLevel).not.toBe(level);
    const actAgain = await s<GfDocDetail>('POST', `/api/staffmp/gf/docs/${id}/act`, head.token, actBody);
    expect(actAgain.status).toBe(200);
    expect(actAgain.body.actions.filter((a) => a.action === 'approve' && a.level === level)).toHaveLength(1);

    const mine = await s<GfDocCard[]>('GET', '/api/staffmp/gf/docs?box=mine', clerk.token);
    expect(mine.body.find((d) => d.id === id)).toMatchObject({ status: 'reviewing', canAct: false });

    // 发起人撤回（带页面上看到的版本号）
    const mineDetail = await s<GfDocDetail>('GET', `/api/staffmp/gf/docs/${id}`, clerk.token);
    expect(mineDetail.body.canWithdraw).toBe(true);
    const withdrawn = await s<GfDocDetail>('POST', `/api/staffmp/gf/docs/${id}/withdraw`, clerk.token, { version: mineDetail.body.version });
    expect(withdrawn.status, JSON.stringify(withdrawn.body)).toBe(200);
    expect(withdrawn.body.status).toBe('withdrawn');
  });

  it('发起一般事项：带操作编号，原样重提回原来那一张；别人的事项看不到', async () => {
    const clerk = await login('gf_clerk');
    const body = {
      clientKey: randomUUID(),
      docType: 'general',
      title: '小程序一般事项',
      note: '',
      entityId: null,
      departmentId: p.deptId,
      amountCents: null,
      flags: [],
      performerId: null,
      subjectStaffId: null,
      payload: { contractLike: false },
    };
    const created = await s<GfDocDetail>('POST', '/api/staffmp/gf/docs', clerk.token, body);
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.body.status).toBe('reviewing');
    const again = await s<GfDocDetail>('POST', '/api/staffmp/gf/docs', clerk.token, body);
    expect(again.body.id).toBe(created.body.id);
    const other = await login('gf_clerk2');
    expect((await s('GET', `/api/staffmp/gf/docs/${created.body.id}`, other.token)).status).toBe(403);
  });

  it('1.8.1：作废发起、处理的原编号——办过的回 found 与事项编号；作废了的原编号再交回 OP_ABANDONED；别人的作废不了', async () => {
    const clerk = await login('gf_clerk');
    const head = await login('gf_head');
    const abandon = (tk: string, key: string, type: string) => s<{ found: boolean; abandoned: boolean; refId?: number }>('POST', `/api/staffmp/ops/${key}/abandon`, tk, { type });

    // 办过的发起：回 found 与事项编号；别人拿这个编号作废不了
    const key = randomUUID();
    const made = await s<{ docId: number }>('POST', '/api/staffmp/gf/expenses', clerk.token, {
      clientKey: key,
      departmentId: p.deptId,
      title: '作废核对',
      amountCents: yuan(12),
      invoiceNo: 'INV-MP-9',
      travelDocId: null,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect((await abandon(clerk.token, key, 'gf_create')).body).toMatchObject({ found: true, refId: made.body.docId });
    expect((await abandon(head.token, key, 'gf_create')).status).toBe(403);

    // 没办过的发起：登记作废；之后原编号再交回 409 OP_ABANDONED，不建事项
    const lost = randomUUID();
    expect((await abandon(clerk.token, lost, 'gf_create')).body).toMatchObject({ found: false, abandoned: true });
    const late = await s<{ error: { code: string } }>('POST', '/api/staffmp/gf/expenses', clerk.token, {
      clientKey: lost,
      departmentId: p.deptId,
      title: '晚到的',
      amountCents: yuan(5),
      invoiceNo: 'INV-MP-10',
      travelDocId: null,
    });
    expect([late.status, late.body.error.code]).toEqual([409, 'OP_ABANDONED']);

    // 处理：负责人同意一步，原编号作废回 found 与事项编号；发起人拿负责人的编号作废不了
    const level = (await s<GfDocDetail>('GET', `/api/staffmp/gf/docs/${made.body.docId}`, head.token)).body.currentLevel!;
    const actKey = randomUUID();
    const acted = await s('POST', `/api/staffmp/gf/docs/${made.body.docId}/act`, head.token, { clientKey: actKey, action: 'approve', level, comment: '同意' });
    expect(acted.status, JSON.stringify(acted.body)).toBe(200);
    expect((await abandon(head.token, actKey, 'gf_act')).body).toMatchObject({ found: true, refId: made.body.docId });
    expect((await abandon(clerk.token, actKey, 'gf_act')).status).toBe(403);
  });

  it('员工用不到的不放行：角色映射、流程配置、用印证照、微信特批、预算设置', async () => {
    const { token } = await login('gf_clerk');
    for (const [method, url] of [
      ['GET', '/api/staffmp/gf/roles'],
      ['GET', '/api/staffmp/gf/specials'],
      ['POST', '/api/staffmp/gf/seals'],
      ['POST', '/api/staffmp/gf/travel-budgets'],
      ['GET', '/api/staffmp/gf/licenses'],
    ] as const) {
      const r = await s(method, url, token, method === 'POST' ? {} : undefined);
      expect([url, r.status]).toEqual([url, 404]);
    }
  });
});
