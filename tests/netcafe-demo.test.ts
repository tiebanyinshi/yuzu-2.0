import { createHash, randomBytes } from 'node:crypto';
import { beforeAll, afterAll, expect, it } from 'vitest';
import { netcafeConfig } from '../src/server/config';
import { FEATURES } from '../src/shared/netcafe-services';
import { api, ok, setup, type TestContext } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx?.close());
const secret = () => randomBytes(32).toString('hex');
const key = secret();
const siteHash = createHash('sha256').update(key).digest('hex');

it('仅演示实例默认开启本店及全部项目，明确指定的门店、范围和停用开关继续生效', () => {
  for (const instance of ['dev', 'test', 'prod', 'shadow', 'unset', 'trial'] as const) expect(netcafeConfig({}, instance)).toBeUndefined();
  const site = netcafeConfig({ NETCAFE_SITE_SHA256: '', NETCAFE_STORE_ID: '', NETCAFE_EXTENSIONS: '' }, 'demo');
  expect(site).toMatchObject({ storeId: 1, siteHash: null, features: FEATURES, remindMinutes: 5 });
  expect(netcafeConfig({ NETCAFE_DEMO_DEFAULTS: 'off' }, 'demo')).toBeUndefined();
  const manual = { NETCAFE_SITE_SHA256: siteHash, NETCAFE_STORE_ID: '2' };
  expect(netcafeConfig({ ...manual, NETCAFE_EXTENSIONS: 'food,service' }, 'demo')).toMatchObject({ storeId: 2, siteHash, features: ['service'] });
  expect(netcafeConfig({ ...manual, NETCAFE_EXTENSIONS: 'food' }, 'demo')?.features).toBeUndefined();
  expect(netcafeConfig({ ...manual, NETCAFE_DEMO_DEFAULTS: 'off' }, 'demo')?.features).toBeUndefined();
  expect(netcafeConfig(manual, 'test')?.features).toBeUndefined();
  expect(() => netcafeConfig({ ...manual, NETCAFE_SITE_SHA256: 'bad' }, 'demo')).toThrow();
});

it('演示店主首次配对前可看管理和值班页，客机凭据仍需校验，配对不覆盖已有场地', async () => {
  ctx.config.instance = 'demo';
  ctx.config.netcafe = netcafeConfig({}, 'demo')!;
  const view = () => ok(api(ctx.app, ctx.owner, 'GET', '/api/admin/netcafe'));
  const pair = (hash: string, storeId = 1, actor = ctx.owner) => api(ctx.app, actor, 'POST', '/api/admin/netcafe/demo-pair', { siteHash: hash, storeId });
  const check = (token: string) =>
    ctx.app.inject({
      method: 'POST',
      url: '/api/netcafe/seat/check',
      headers: {
        authorization: 'Bearer ' + token,
        'x-netcafe-device': secret(),
        'x-netcafe-boot': secret(),
        'x-netcafe-instance': 'demo',
      },
      payload: { storeId: 1, hostname: 'NB01', mac: '02:00:00:00:00:01' },
    });
  expect(await ok(api(ctx.app, ctx.owner, 'GET', '/api/auth/me'))).toMatchObject({ netcafeEnabled: true, netcafeDesk: true });
  expect(await view()).toMatchObject({ features: FEATURES, pairing: 'waiting', endEnabled: false });
  expect(await ok(api(ctx.app, ctx.owner, 'GET', '/api/netcafe/desk'))).toMatchObject({ features: FEATURES });
  expect(await ok(api(ctx.app, ctx.clerk, 'GET', '/api/netcafe/desk'))).toMatchObject({ features: ['service', 'transfer'] });
  expect((await check(key)).statusCode).toBe(401);
  expect((await pair(siteHash, 1, ctx.clerk)).status).toBe(403);
  expect((await pair(siteHash, 2)).status).toBe(409);
  expect((await pair('bad')).status).toBe(400);
  expect((await Promise.all([pair(siteHash), pair(siteHash)])).map((r) => r.status)).toEqual([200, 200]);
  expect((await pair(secret())).status).toBe(409);
  const audit = await ctx.sql`SELECT detail FROM audit_logs WHERE target_type='netcafe_demo_pair'`;
  expect(audit).toHaveLength(1);
  expect(JSON.stringify(audit)).not.toContain(siteHash);
  const result = await view();
  expect(result).toMatchObject({ pairing: 'ready', machines: [] });
  expect(JSON.stringify(result)).not.toContain(siteHash);
  expect((await check(siteHash)).statusCode).toBe(401);
  expect((await check(key)).statusCode).toBe(200);
  await ctx.sql`UPDATE staff SET username='xiaozhou' WHERE id=${ctx.clerkId}`;
  expect(await view()).toMatchObject({ endEnabled: true });
  await ctx.sql`UPDATE staff SET active=false WHERE id=${ctx.clerkId}`;
  expect(await view()).toMatchObject({ endEnabled: false });
  ctx.config.netcafe = netcafeConfig({ NETCAFE_SITE_SHA256: secret(), NETCAFE_STORE_ID: '1' }, 'demo')!;
  expect((await pair(siteHash)).status).toBe(404);
  expect((await check(key)).statusCode).toBe(401);
  ctx.config.netcafe = netcafeConfig({ NETCAFE_STORE_ID: '2' }, 'demo')!;
  expect((await pair(siteHash, 2)).status).toBe(404);
  ctx.config.instance = 'prod';
  expect((await pair(siteHash)).status).toBe(404);
});
