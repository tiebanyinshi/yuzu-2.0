// 重点观察：饭堂终端核餐用例在门店 23:59 跑时误报不在饭点；到期 2027-01-19；来源 PR #229
// 饭堂门口的扫码终端（8.2.43，店主 2026-11-30，docs/V8243_CANTEEN_TERMINAL.md）：后台登记终端与配对码、终端用设备钥匙核餐、
// 只能扫码（不能手动登记）、记成「终端：某某」、重新配对与停用后旧钥匙作废、配对码只能用一次、模块关着不能用。

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CanteenTerminalMe, CanteenTerminalPairCode, CanteenTerminalRow } from '../src/shared/canteen-terminal';
import { buildApp } from '../src/server/app';
import { makeCanteenCode } from '../src/server/modules/canteen/code';
import { api, setup, type TestContext } from './helpers';

const SECRET = 'canteen-terminal-secret-0123456789abcdef-0123456789';

let ctx: TestContext;
let app: FastifyInstance;
let emp: { id: number; epoch: number };

/** 终端发请求：只带设备钥匙的 Cookie（没有员工登录） */
async function term<T = any>(key: string | null, method: 'GET' | 'POST', url: string, payload?: unknown) {
  const res = await app.inject({ method, url, headers: key ? { cookie: `yuzu_canteen_terminal=${key}` } : {}, ...(payload === undefined ? {} : { payload: payload as object }) });
  const set = res.cookies.find((k) => k.name === 'yuzu_canteen_terminal');
  return { status: res.statusCode, body: res.json() as T, key: set?.value ?? null, cookie: set };
}
const admin = <T = any>(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => api<T>(app, ctx.owner, method, url, payload);
const scan = (key: string, body: Record<string, unknown>) => term(key, 'POST', '/api/canteen-terminal/checkins', { clientKey: randomUUID(), ...body });

beforeAll(async () => {
  ctx = await setup();
  app = await buildApp(ctx.sql, { ...ctx.config, timezone: 'Asia/Shanghai', canteen: { ...ctx.config.canteen, codeSecret: SECRET } });
});
afterAll(async () => {
  await app?.close();
  await ctx?.close();
});

describe('饭堂门口终端（8.2.43）', () => {
  let pair: CanteenTerminalPairCode;
  let key: string;

  it('员工食堂模块关着：终端配对不了', async () => {
    const r = await term(null, 'POST', '/api/canteen-terminal/pair', { code: 'ABCDEFGH' });
    expect([r.status, r.body.error.code]).toEqual([403, 'ERP_MODULE_DISABLED']);
  });

  it('打开模块、设定午餐时段；后台登记终端拿到配对码；店员管不了终端', async () => {
    expect((await admin('PUT', '/api/erp/modules', { modules: { canteen: true } })).status).toBe(200);
    const s = (await admin('GET', '/api/erp/canteen/settings')).body;
    const lunchOnly = { ...s, meals: s.meals.map((m: any) => (m.meal === 'lunch' ? { ...m, enabled: true, start: '11:00', end: '14:00' } : { ...m, enabled: false })) };
    expect((await admin('PUT', '/api/erp/canteen/settings', lunchOnly)).status).toBe(200);
    const made = await admin('POST', '/api/erp/canteen/employees', { empNo: 'T001', name: '小陈', role: 'staff', departmentId: null });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const id = made.body.employee.id as number;
    const [row] = await ctx.sql<{ codeEpoch: number }[]>`SELECT code_epoch FROM canteen_employees WHERE id = ${id}`;
    emp = { id, epoch: row!.codeEpoch };

    expect((await api(app, ctx.clerk, 'GET', '/api/erp/canteen/terminals')).status).toBe(403);
    const createKey = randomUUID();
    const first = await admin<CanteenTerminalPairCode>('POST', '/api/erp/canteen/terminals', { clientKey: createKey, name: '门口一号' });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    // 回复没收到、原样重提：同一台，换一个新的配对码（旧的作废），不多登记
    const r = await admin<CanteenTerminalPairCode>('POST', '/api/erp/canteen/terminals', { clientKey: createKey, name: '门口一号' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.terminal.id).toBe(first.body.terminal.id);
    expect(r.body.pairCode).not.toBe(first.body.pairCode);
    expect((await admin<CanteenTerminalRow[]>('GET', '/api/erp/canteen/terminals')).body).toHaveLength(1);
    expect((await admin('POST', '/api/erp/canteen/terminals', { clientKey: createKey, name: '别的' })).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    pair = r.body;
    expect((await term(null, 'POST', '/api/canteen-terminal/pair', { code: first.body.pairCode })).body.error.code).toBe('PAIR_CODE_INVALID');
    expect(pair.pairCode).toMatch(/^[2-9A-HJKMNP-Z]{8}$/);
    expect(pair.terminal).toMatchObject({ name: '门口一号', paired: false });
    const [stored] = await ctx.sql<{ pairCodeHash: string }[]>`SELECT pair_code_hash FROM canteen_terminals WHERE id = ${pair.terminal.id}`;
    expect(stored!.pairCodeHash).not.toContain(pair.pairCode);
  });

  it('配对：码不对拒绝；对了发设备钥匙（HttpOnly，只给终端接口）；同一个码不能再用', async () => {
    expect((await term(null, 'POST', '/api/canteen-terminal/pair', { code: 'ZZZZZZZZ' })).body.error.code).toBe('PAIR_CODE_INVALID');
    const ok = await term<CanteenTerminalMe>(null, 'POST', '/api/canteen-terminal/pair', { code: pair.pairCode.toLowerCase().replace(/(....)/, '$1-') });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.terminal).toEqual({ id: pair.terminal.id, name: '门口一号' });
    expect(ok.cookie).toMatchObject({ httpOnly: true, path: '/api/canteen-terminal' });
    key = ok.key!;
    expect((await term(null, 'POST', '/api/canteen-terminal/pair', { code: pair.pairCode })).body.error.code).toBe('PAIR_CODE_INVALID');
    expect((await term(null, 'GET', '/api/canteen-terminal/me')).status).toBe(401);
    const list = (await admin<CanteenTerminalRow[]>('GET', '/api/erp/canteen/terminals')).body;
    expect(list.find((t) => t.id === pair.terminal.id)).toMatchObject({ paired: true, pairExpiresAt: null });
  });

  it('核餐：扫员工的饭卡码记上，登记人写「终端：门口一号」；同一餐再扫是已打过；码不对拒绝；不能手动登记', async ({ onTestFinished }) => {
    // 核餐按门店时间判断，结束分钟不在供餐时段内。制码、扫码和名单查询共用同一个午餐时刻。
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-05T12:00:00+08:00') });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const code = makeCanteenCode(SECRET, emp.id, emp.epoch);
    const r = await scan(key, { code });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ status: 'ok', checkin: { name: '小陈', empNo: 'T001', recorderName: '终端：门口一号', method: 'scan' } });
    const [row] = await ctx.sql<{ recorderId: number | null; terminalId: number }[]>`SELECT recorder_id, terminal_id FROM canteen_checkins WHERE id = ${r.body.checkin.id}`;
    expect(row).toEqual({ recorderId: null, terminalId: pair.terminal.id });
    expect((await scan(key, { code: makeCanteenCode(SECRET, emp.id, emp.epoch) })).body.status).toBe('already');
    expect((await scan(key, { code: 'YZ1.nope' })).body.error.code).toBe('CODE_INVALID');
    expect((await scan(key, { employeeId: emp.id })).status).toBe(400);
    // 终端的名单：这台终端今天记上的
    const me = (await term<CanteenTerminalMe>(key, 'GET', '/api/canteen-terminal/me')).body;
    expect(me.recent.map((x) => x.id)).toEqual([r.body.checkin.id]);
    expect(me.current?.meal).toBe('lunch');
    expect(me.counts.lunch).toBe(1);
    // 后台的「今天扫了几人次」按饭堂的今天（meal_date）数，与终端的名单一致（Codex 审查 #94）
    expect((await admin<CanteenTerminalRow[]>('GET', '/api/erp/canteen/terminals')).body.find((t) => t.id === pair.terminal.id)?.todayCount).toBe(1);
    // 打卡记录保护照旧：终端这一列也不能改
    await expect(ctx.sql`UPDATE canteen_checkins SET terminal_id = NULL WHERE id = ${r.body.checkin.id}`).rejects.toThrow();
    // 后台撤销了的不再算在终端的名单里（Codex 审查 #94）
    expect((await admin('POST', `/api/erp/canteen/checkins/${r.body.checkin.id}/void`, { reason: '扫错人了' })).status).toBe(200);
    expect((await term<CanteenTerminalMe>(key, 'GET', '/api/canteen-terminal/me')).body.recent).toEqual([]);
  });

  it('重新配对：旧钥匙立即作废；停用：新钥匙也不认、不能再重新配对', async () => {
    const re = await admin<CanteenTerminalPairCode>('POST', `/api/erp/canteen/terminals/${pair.terminal.id}/repair`);
    expect(re.status).toBe(200);
    expect((await term(key, 'GET', '/api/canteen-terminal/me')).status).toBe(401);
    const again = await term(null, 'POST', '/api/canteen-terminal/pair', { code: re.body.pairCode });
    expect(again.status).toBe(200);
    const key2 = again.key!;
    expect((await term(key2, 'GET', '/api/canteen-terminal/me')).status).toBe(200);
    const off = await admin<CanteenTerminalRow>('POST', `/api/erp/canteen/terminals/${pair.terminal.id}/revoke`);
    expect(off.body.revokedAt).not.toBeNull();
    expect((await term(key2, 'GET', '/api/canteen-terminal/me')).status).toBe(401);
    expect((await admin('POST', `/api/erp/canteen/terminals/${pair.terminal.id}/repair`)).body.error.code).toBe('TERMINAL_REVOKED');
  });
});
