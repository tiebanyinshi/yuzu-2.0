// 8.2.46 staff 域名的微信「扫普通链接二维码打开小程序」校验文件（员工小程序线 2026-12-01）：
// 员工端口只挂配好的那一个路径、纯文本；没配不挂；别的 .txt 照旧落到页面兜底，不会读出别的文件；配置写错启动就报。

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadQrVerify } from '../src/server/config';
import { buildCanteenApp } from '../src/server/modules/canteen/portal';
import { setup, type TestContext } from './helpers';

const SECRET = 'staff-qr-verify-test-secret-0123456789abcdef-0123';
const base = { port: null, host: '127.0.0.1', codeSecret: SECRET, cookieSecure: false, trustProxy: [] };

let ctx: TestContext;
let withFile: FastifyInstance;
let without: FastifyInstance;

beforeAll(async () => {
  ctx = await setup();
  withFile = await buildCanteenApp(ctx.sql, { ...ctx.config, canteen: { ...base, qrVerify: { file: 'AbC123xyz.txt', content: '0f1e2d3c4b5a69788796a5b4c3d2e1f0' } } });
  without = await buildCanteenApp(ctx.sql, { ...ctx.config, canteen: base });
});
afterAll(async () => {
  await withFile.close();
  await without.close();
  await ctx.app.close();
  await ctx.sql.end();
});

describe('staff 域名的扫码校验文件（8.2.46）', () => {
  it('配好的路径回纯文本内容；没配、别的路径都不给', async () => {
    const ok = await withFile.inject({ method: 'GET', url: '/AbC123xyz.txt' });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toMatch(/^text\/plain/);
    expect(ok.body).toBe('0f1e2d3c4b5a69788796a5b4c3d2e1f0');
    for (const url of ['/other.txt', '/abc123xyz.txt']) expect((await withFile.inject({ method: 'GET', url })).body).not.toContain('0f1e2d3c');
    expect((await without.inject({ method: 'GET', url: '/AbC123xyz.txt' })).body).not.toContain('0f1e2d3c');
  });

  it('配置：都不配为空；只配一个、文件名带斜杠或不是 .txt、内容带空格都报错', () => {
    expect(loadQrVerify({})).toBeNull();
    expect(loadQrVerify({ STAFF_QR_VERIFY_FILE: ' a_b-1.txt ', STAFF_QR_VERIFY_CONTENT: ' abc ' })).toEqual({ file: 'a_b-1.txt', content: 'abc' });
    expect(() => loadQrVerify({ STAFF_QR_VERIFY_FILE: 'a.txt' })).toThrow(/一起配/);
    expect(() => loadQrVerify({ STAFF_QR_VERIFY_CONTENT: 'abc' })).toThrow(/一起配/);
    for (const f of ['../a.txt', 'dir/a.txt', 'a.html', '.txt']) expect(() => loadQrVerify({ STAFF_QR_VERIFY_FILE: f, STAFF_QR_VERIFY_CONTENT: 'abc' })).toThrow(/\.txt/);
    expect(() => loadQrVerify({ STAFF_QR_VERIFY_FILE: 'a.txt', STAFF_QR_VERIFY_CONTENT: 'a b' })).toThrow(/一行/);
  });
});
