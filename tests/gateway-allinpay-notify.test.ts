// 小程序网关转通联统一支付的交易结果通知（docs/MP_RECHARGE.md 第 10 节、docs/DEPLOY_GATEWAY.md）：
// 表单不解析、一个字节不改（含 +、%2B、中文、重复字段），Base64 包一层转给门店系统；网关不验签、不放通联密钥（MP17）。
// 门店系统收下（2xx）才回通联纯文本 success；门店没收下、连不上都不回 success，通联按它的节奏重发。

import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildGateway } from '../src/gateway/app';
import type { GatewayConfig } from '../src/gateway/config';
import { UpstreamDown, type Upstream } from '../src/gateway/upstream';
import { createMockWechat } from '../src/gateway/wechat';

const config: GatewayConfig = {
  host: '127.0.0.1',
  port: 0,
  trustProxy: false,
  upstreamUrl: 'http://127.0.0.1:9',
  gatewayKey: 'test-gateway-key-0123456789abcdef-0123',
  sessionSecret: 'test-session-secret-0123456789abcdef-0123',
  sessionDays: 7,
  mockWechat: true,
  wechat: null,
  reminderSeconds: 0,
  subscribeState: 'developer',
  logLevel: 'silent',
};

interface Seen {
  method: string;
  path: string;
  openid?: string;
  body?: unknown;
}

let gw: FastifyInstance | null = null;
afterEach(async () => {
  await gw?.close();
  gw = null;
});

async function gateway(reply: (seen: Seen) => { status: number } | 'down'): Promise<{ app: FastifyInstance; seen: Seen[] }> {
  const seen: Seen[] = [];
  const upstream: Upstream = {
    call: async (method, path, o = {}) => {
      const s = { method, path, ...o };
      seen.push(s);
      const r = reply(s);
      if (r === 'down') throw new UpstreamDown('门店系统连不上');
      return { status: r.status, contentType: 'application/json', cacheControl: null, body: Buffer.alloc(0) };
    },
  };
  gw = await buildGateway({ config, wechat: createMockWechat(), upstream });
  return { app: gw, seen };
}

// 通联的通知：签名里有 + / =，金额、中文备注经过百分号编码；故意放一个重复字段，网关也不该替门店系统挑
const FORM = Buffer.from(
  'appid=00000051&cusid=990581007426001&cusorderid=MPR20261219ABCDEFGHJK&trxamt=30000&trxcode=VSP501&trxstatus=0000' +
    '&trxid=2612190000001&acct=oAbC%2Bxyz_-0&trxreserved=%E5%85%85%E5%80%BC+300%E5%85%83&signtype=RSA' +
    '&sign=Kq%2B%2Fab%3D%3D+cd&cusid=990581007426001',
  'utf8',
);

describe('网关转通联到账通知', () => {
  it('表单一个字节不改转给门店系统（Base64），不带 openid；门店收下回纯文本 success', async () => {
    const { app, seen } = await gateway(() => ({ status: 204 }));
    const r = await app.inject({ method: 'POST', url: '/v1/pay/allinpay-notify', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' }, payload: FORM });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toMatch(/^text\/plain/);
    expect(r.body).toBe('success');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: 'POST', path: '/api/mp/pay/allinpay-notify' });
    expect(seen[0]!.openid).toBeUndefined();
    const relayed = (seen[0]!.body as { body: string }).body;
    expect(Buffer.from(relayed, 'base64').equals(FORM)).toBe(true);
    expect(Object.keys(seen[0]!.body as object)).toEqual(['body']);
  });

  it('没写内容类型、写成别的也照样原样转（不靠网关解析）', async () => {
    const { app, seen } = await gateway(() => ({ status: 204 }));
    for (const headers of [{}, { 'content-type': 'text/plain' }, { 'content-type': 'application/json' }]) {
      const r = await app.inject({ method: 'POST', url: '/v1/pay/allinpay-notify', headers, payload: FORM });
      expect(r.body).toBe('success');
    }
    expect(seen.map((s) => Buffer.from((s.body as { body: string }).body, 'base64').equals(FORM))).toEqual([true, true, true]);
  });

  it('门店系统没收下（验签不过 401、查单还没付 503、出错 500）：照样回失败、不回 success', async () => {
    for (const status of [401, 409, 503, 500]) {
      const { app } = await gateway(() => ({ status }));
      const r = await app.inject({ method: 'POST', url: '/v1/pay/allinpay-notify', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: FORM });
      expect(r.statusCode).toBe(status);
      expect(r.body).not.toContain('success');
      await app.close();
      gw = null;
    }
  });

  it('门店系统回的不是 2xx 也不是错误码（302）：按失败回 500；连不上回 503，都不是 success', async () => {
    const { app } = await gateway(() => ({ status: 302 }));
    const r = await app.inject({ method: 'POST', url: '/v1/pay/allinpay-notify', payload: FORM });
    expect(r.statusCode).toBe(500);
    expect(r.body).not.toContain('success');
    await app.close();
    const down = await gateway(() => 'down');
    const d = await down.app.inject({ method: 'POST', url: '/v1/pay/allinpay-notify', payload: FORM });
    expect(d.statusCode).toBe(503);
    expect(d.body).not.toContain('success');
  });

  it('只收 POST；不要会话', async () => {
    const { app, seen } = await gateway(() => ({ status: 204 }));
    expect((await app.inject({ method: 'GET', url: '/v1/pay/allinpay-notify' })).statusCode).toBe(404);
    expect(seen).toHaveLength(0);
  });
});
