// 全部在临时测试库中。两台电脑使用不同凭据，共用同一门店的娱乐价目表。
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { Station, Refused, type Host } from '../netcafe-shell/src/station';
import { checkStation } from '../netcafe-shell/src/setup';
import type { EndRequest } from '../src/shared/netcafe-games';
import { netcafeConfig } from '../src/server/config';
import type { NetcafeView, NetcafePoll, GameEntry } from '../src/shared/netcafe-games';
import type { UsageDetail } from '../src/shared/usages';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { api, ok, setup, type TestContext } from './helpers';
import { priceSheet } from './price-workbook';
import { enterWithBill, seqTag } from './desk-kit';

let ctx: TestContext;
const secret = () => randomBytes(32).toString('hex');
const siteKey = secret();
const siteHash = createHash('sha256').update(siteKey).digest('hex');
const pc = (n: number) => ({
  keys: { authorization: 'Bearer ' + siteKey, 'x-netcafe-device': secret(), 'x-netcafe-boot': secret() },
  report: { mac: '02:00:00:00:00:0' + n, hostname: 'NB0' + n, state: 'locked', shellVersion: '0.1.0' },
});
const one = pc(1),
  two = pc(2);
async function send(path: string, payload: object, headers: Record<string, string> = one.keys) {
  const res = await ctx.app.inject({ method: 'POST', url: '/api/netcafe/seat/' + path, headers: { 'x-netcafe-instance': ctx.config.instance, ...headers }, payload });
  return { status: res.statusCode, body: res.json() };
}
// 单独模拟装机电脑的请求来源，避免和已有装机限流用例互相消耗额度。
const installation = (which = one) =>
  ctx.app.inject({
    method: 'POST',
    url: '/api/netcafe/seat/check',
    remoteAddress: '127.0.0.7',
    headers: { 'x-netcafe-instance': ctx.config.instance, ...which.keys },
    payload: { mac: which.report.mac, hostname: which.report.hostname, storeId: 1, install: true },
  });
const report = (which = one) => ok<NetcafePoll>(send('poll', which.report, which.keys));
const admin = (path: string, data: object) => api(ctx.app, ctx.owner, 'POST', '/api/admin/netcafe/' + path, data);
const view = () => ok<NetcafeView>(api(ctx.app, ctx.owner, 'GET', '/api/admin/netcafe'));
const check = (pc: typeof one, storeId = 1) => send('check', { hostname: pc.report.hostname, mac: pc.report.mac, storeId }, pc.keys);

beforeAll(async () => {
  ctx = await setup();
  await ok(api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'N', from: 1, to: 5, width: 3, zone: 'male' }));
  const sheet = priceSheet('娱乐价格', [['合成门店'], ['类型', '数量', '价格', '备注'], ['网吧', 2, '39/2h', '加钟/19.9']]);
  const file = { fileName: 'synth.xlsx', xlsxBase64: buildWorkbook([sheet]).toString('base64'), sheet: 'entertainment' };
  const p = await ok(api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', file));
  await ok(api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { ...file, previewDigest: p.digest, opKey: randomUUID() }), 201);
  const catalog = await ok(api(ctx.app, ctx.owner, 'GET', '/api/admin/price-catalog'));
  await ok(api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/activate', { draftId: catalog.draft.id, opKey: randomUUID(), countReason: '合成机位' }));
  const plan = await ok(api(ctx.app, ctx.owner, 'GET', '/api/admin/leisure/plan'));
  await ok(api(ctx.app, ctx.owner, 'POST', '/api/admin/leisure/setup', { floorId: plan.floors[0].id, types: [{ name: '网吧', prefix: 'NB' }] }));
});
afterAll(async () => ctx?.close());

it('默认关闭，正式、影子及未知实例不能用；场地、电脑、启动、实例分别核对，管理页限后台设置', async () => {
  const env = { NETCAFE_SITE_SHA256: siteHash, NETCAFE_STORE_ID: '1', NETCAFE_OPERATOR_ID: String(ctx.clerkId) };
  for (const instance of ['prod', 'shadow', 'unset', 'trial'] as const) expect(netcafeConfig(env, instance)).toBeUndefined();
  expect(() => netcafeConfig({ ...env, NETCAFE_SITE_SHA256: 'no' }, 'test')).toThrow();
  expect((await send('poll', one.report)).status).toBe(404);
  ctx.config.netcafe = netcafeConfig(env, 'test')!;
  for (const headers of [
    {},
    { ...one.keys, 'x-netcafe-instance': 'prod' },
    { ...one.keys, cookie: ctx.owner },
    { ...one.keys, 'x-netcafe-device': siteKey },
    { ...one.keys, authorization: 'Bearer ' + secret() },
  ] as Record<string, string>[]) {
    expect((await send('poll', one.report, headers)).status).toBe(401);
  }
  expect((await api(ctx.app, ctx.clerk, 'GET', '/api/admin/netcafe')).status).toBe(403);
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/admin/netcafe/bind', {})).status).toBe(403);
  expect((await send('poll', { ...one.report, spaceId: 1 })).status).toBe(400);
  expect((await view()).machines).toHaveLength(0);
});

it('装机预检不登记机位，门店、实例、凭据与下机权限均须核对', async () => {
  expect((await installation()).statusCode).toBe(401);
  expect(await ok(check(one))).toEqual({ instance: ctx.config.instance, registered: false, spaceCode: null, tariff: null, endEnabled: true });
  expect((await check(one, 2)).status).toBe(401);
  expect((await check({ ...one, keys: { ...one.keys, authorization: 'Bearer ' + secret() } })).status).toBe(401);
  expect((await send('check', {}, { ...one.keys, 'x-netcafe-instance': 'prod' })).status).toBe(401);
  expect((await send('check', { ...one.report, storeId: 1 })).status).toBe(400);
  ctx.config.netcafe!.operatorId = ctx.ownerId;
  expect((await ok(check(one))).endEnabled).toBe(false);
  expect((await view()).endEnabled).toBe(false);
  ctx.config.netcafe!.operatorId = ctx.clerkId;
  expect((await view()).machines).toHaveLength(0);
});

it('两个机位分别报到，重复与冒名不能改变原绑定，同一台位只允许绑定一次', async () => {
  const polling = await Promise.all([report(), report(), report(two)]);
  expect(polling.map((p) => p.seat.status)).toEqual(['unbound', 'unbound', 'unbound']);
  const v = await view();
  expect(v.machines).toHaveLength(2);
  expect(JSON.stringify(v)).not.toMatch(/keyHash|deviceKey|bootKey/i);
  const [a, b] = v.machines;
  const bind = { id: a!.id, bindingVersion: 1, spaceId: v.spaces[0]!.id, clientKey: randomUUID() };
  const saved = await ok(admin('bind', bind));
  const before = await view();
  const probe = { ...one, keys: { ...one.keys, 'x-netcafe-boot': secret() } };
  expect(await ok(check(probe))).toMatchObject({ registered: true, spaceCode: 'NB01', tariff: expect.stringContaining('39'), endEnabled: true });
  const result = await checkStation(
    {
      origin: 'https://lab.invalid',
      instance: ctx.config.instance as 'dev',
      storeId: 1,
      siteKey,
      deviceKey: one.keys['x-netcafe-device'],
      mac: one.report.mac,
      gamesRoot: 'D:\\Games',
      mode: 'simulate',
      reboot: false,
      startDesktop: false,
    },
    one.report.hostname,
    async (url, opts) => {
      const response = await ctx.app.inject({
        method: opts?.method === 'POST' ? 'POST' : 'GET',
        url: new URL(String(url)).pathname,
        headers: opts?.headers as Record<string, string>,
        payload: opts?.body as string | undefined,
      });
      return new Response(response.body, { status: response.statusCode });
    },
  );
  expect(result).toEqual({ instance: ctx.config.instance, registered: true, spaceCode: 'NB01', tariff: expect.stringContaining('39'), endEnabled: true });
  expect((await check({ ...probe, keys: { ...probe.keys, 'x-netcafe-device': secret() } })).status).toBe(409);
  expect((await view()).machines).toEqual(before.machines);
  expect(await ok(admin('bind', bind))).toEqual(saved);
  expect((await admin('bind', { ...bind, id: b!.id, clientKey: randomUUID() })).status).toBe(409);
  expect((await admin('bind', { ...bind, spaceId: null, clientKey: randomUUID() })).status).toBe(409);
  await ok(admin('bind', { ...bind, id: b!.id, spaceId: v.spaces[1]!.id, clientKey: randomUUID() }));
  expect((await send('poll', one.report, two.keys)).status).toBe(409);
  expect((await send('poll', one.report, { ...one.keys, 'x-netcafe-boot': secret() })).status).toBe(409);
  expect((await view()).machines[0]!.conflictAt).toBeTruthy();
  const locked = await report();
  expect(locked.seat).toMatchObject({ status: 'locked', spaceCode: 'NB01' });
  expect(locked.tariff).toContain('39');
  expect((await send('games', { usageId: 1, bindingVersion: 2 })).status).toBe(409);
});

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const game = {
  version: 0,
  name: '合成游戏',
  category: '单机',
  cover: 'data:image/png;base64,' + png,
  executable: 'Play/Game.exe',
  launchArgs: ['-windowed', '中文'],
  sortOrder: 10,
  active: true,
  recommended: true,
  clientKey: randomUUID(),
};
it('游戏库拒绝任意路径、指令或伪造封面，重复保存只新增一次', async () => {
  for (const fields of [{ executable: '../Play.exe' }, { executable: 'C:/Play.exe' }, { executable: 'Play/cmd.exe' }, { launchArgs: ['-x;start'] }, { cover: 'data:image/jpeg;base64,QQ==' }]) {
    expect((await admin('games', { ...game, ...fields })).status).toBe(400);
  }
  const wrongType = await admin('games', { ...game, cover: 'data:image/jpeg;base64,' + png });
  expect(wrongType).toMatchObject({ status: 400, body: { error: { code: 'NETCAFE_COVER' } } });
  expect((await view()).games).toHaveLength(0);
  const add = await ok(admin('games', game));
  expect(await ok(admin('games', game))).toEqual(add);
  expect((await admin('games', { ...game, name: '改名' })).status).toBe(409);
  const machines = (await view()).machines;
  expect((await installation()).json()).toEqual({ instance: ctx.config.instance, registered: true, spaceCode: 'NB01', executables: [game.executable] });
  expect((await installation({ ...one, keys: two.keys })).statusCode).toBe(409);
  expect((await view()).machines).toEqual(machines);
  const files = await ok(send('inventory', { bindingVersion: 2 }));
  expect(files).toEqual([{ id: add.id, version: 1, executable: game.executable }]);
  const games = (await view()).games;
  expect(games).toHaveLength(1);
  expect(games[0]).toMatchObject({ ...add, version: 1, cover: game.cover, launchArgs: game.launchArgs, launches: 0 });
});

it('只能操作自己的在用单，机位核对后才可启动，重复报数不重计，下架立即失效', async () => {
  const v = await view();
  const guest = await enterWithBill(ctx, seqTag('N', 1));
  const open = await ok<UsageDetail>(api(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: v.spaces[0]!.id, tagCode: guest.tagCode }));
  expect((await installation()).statusCode).toBe(409);
  const context = { usageId: open.id, bindingVersion: 2 };
  ctx.config.netcafe!.operatorId = ctx.ownerId;
  expect((await report()).endEnabled).toBe(false);
  ctx.config.netcafe!.operatorId = ctx.clerkId;
  expect((await report()).endEnabled).toBe(true);
  expect((await report()).seat).toMatchObject({ status: 'active', estimate: 3900, tagCode: guest.tagCode });
  expect((await report(two)).seat.status).toBe('locked');
  expect((await admin('bind', { id: v.machines[0]!.id, bindingVersion: 2, spaceId: null, clientKey: randomUUID() })).status).toBe(409);
  expect((await send('games', context, two.keys)).status).toBe(409);
  const games = await ok<GameEntry[]>(send('games', context));
  expect(games).toEqual(v.games);
  const permit = { ...context, gameId: games[0]!.id, version: 1 };
  await ok(send('permit', permit));
  const launched = { ...permit, clientKey: randomUUID() };
  await Promise.all([ok(send('launched', launched)), ok(send('launched', launched))]);
  await ok(send('poll', { ...one.report, state: 'active', installed: [permit.gameId, 12345] }));
  const after = await view();
  expect(after.machines[0]!.installedGames).toEqual([permit.gameId]);
  expect(after.games[0]!.launches).toBe(1);
  const [local] = await ctx.sql`SELECT to_char(launched_at AT TIME ZONE ${ctx.config.timezone},'YYYY-MM-DD') AS day FROM netcafe_game_launches`;
  const counts = '/api/admin/netcafe/daily?date=';
  expect(await ok(api(ctx.app, ctx.owner, 'GET', counts + local!.day))).toEqual([{ gameId: permit.gameId, launches: 1 }]);
  expect(await ok(api(ctx.app, ctx.owner, 'GET', counts + '2001-01-01'))).toEqual([]);
  expect((await api(ctx.app, ctx.owner, 'GET', counts + '2001-02-29')).status).toBe(400);
  await ok(admin('games', { ...game, id: permit.gameId, version: 1, active: false, clientKey: randomUUID() }));
  expect((await send('permit', permit)).status).toBe(404);
  // 下架以后重提原来的新增请求，仍返回原游戏编号，不重新上架。
  expect(await ok(admin('games', game))).toEqual({ id: permit.gameId });
  expect((await admin('bind', { id: v.machines[0]!.id, bindingVersion: 2, spaceId: null, clientKey: game.clientKey })).status).toBe(409);
  expect(await ok(send('games', context))).toEqual([]);
  const end = { ...context, clientKey: randomUUID() };
  expect((await send('end', end, two.keys)).status).toBe(409);
  expect((await send('end', { ...end, bindingVersion: 1 })).status).toBe(401);
  ctx.config.netcafe!.operatorId = null;
  expect((await send('end', end)).status).toBe(403);
  ctx.config.netcafe!.operatorId = ctx.clerkId;
  expect(await ok(send('end-result', end))).toEqual({ ended: false });
  await Promise.all([ok(send('end', end)), ok(send('end', end))]);
  expect(await ok(send('end-result', end))).toEqual({ ended: true });
  expect((await report()).seat.status).toBe('locked');
  const lines = await ctx.sql`SELECT amount FROM bill_lines WHERE bill_id=${guest.billId} AND status='active'`;
  expect(lines.map((l) => Number(l.amount))).toEqual([3900]);
  const next = await enterWithBill(ctx, seqTag('N', 2));
  const nextUsage = await ok<UsageDetail>(api(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: v.spaces[0]!.id, tagCode: next.tagCode }));
  expect(await ok(send('end', end))).toEqual({ ended: true });
  expect((await send('end', { ...end, clientKey: randomUUID() })).status).toBe(409);
  expect((await report()).seat).toMatchObject({ usageId: nextUsage.id, status: 'active' });
});

it('第二台外壳接实际接口，员工开台，确认启动后统计一次，下机丢回复也只挂一笔', async () => {
  const v = await view();
  const bound = v.machines.find((m) => m.hostname === 'NB02')!;
  const g = v.games[0]!;
  const save = { ...game, version: g.version, id: g.id, clientKey: randomUUID() };
  await Promise.all([ok(admin('games', save)), ok(admin('games', save))]);
  const attempts: string[] = [];
  let pending: EndRequest | null = null;
  let locked = true;
  let ran = 0;
  let restarted = 0;
  let clock = 0;
  const host: Host = {
    instance: ctx.config.instance,
    simulation: false,
    report: { hostname: two.report.hostname, mac: two.report.mac, shellVersion: '0.1.0' },
    async post<T>(path: string, payload: object): Promise<T> {
      const result = await send(path, payload, two.keys);
      if (result.status !== 200) throw new Refused();
      if (path === 'end') {
        attempts.push((payload as EndRequest).clientKey);
        throw new Error('模拟服务端已经完成但响应丢失');
      }
      return result.body as T;
    },
    now: () => clock,
    key: randomUUID,
    lock: (value) => {
      locked = value;
    },
    restart: () => restarted++,
    read: () => pending,
    write: (value) => {
      pending = value;
    },
    installed: async (file) => file.executable === game.executable,
    run: async (file) => {
      expect(file.id).toBe(g.id);
      ran++;
    },
  };
  const station = new Station(host);
  await station.poll();
  expect(locked).toBe(true);
  expect(station.screen().seat.status).toBe('locked');
  const guest = await enterWithBill(ctx, seqTag('N', 3));
  await ok(api(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: bound.spaceId, tagCode: guest.tagCode }));
  await station.poll();
  expect(locked).toBe(false);
  expect(station.screen().seat).toMatchObject({ status: 'active', spaceCode: 'NB02', tagCode: guest.tagCode, estimate: 3900 });
  expect(station.screen().games).toHaveLength(1);
  await station.launch(g.id);
  expect(ran).toBe(1);
  expect((await view()).games[0]!.launches).toBe(g.launches + 1);
  await station.end();
  expect(station.screen().pending).toBe(true);
  await station.poll();
  expect(station.screen().seat).toEqual({ status: 'ended', remaining: 30 });
  expect(station.screen().pending).toBe(false);
  expect(locked).toBe(true);
  await station.end();
  expect(attempts).toHaveLength(1);
  clock = 30_000;
  station.tick();
  expect(restarted).toBe(1);
  const charges = await ctx.sql`SELECT amount FROM bill_lines WHERE bill_id=${guest.billId} AND status='active'`;
  expect(charges.map((line) => Number(line.amount))).toEqual([3900]);
  const unbind = { id: bound.id, spaceId: null, bindingVersion: bound.bindingVersion, clientKey: randomUUID() };
  await ok(admin('bind', unbind));
  expect((await report(two)).seat.status).toBe('unbound');
  expect((await send('inventory', { bindingVersion: bound.bindingVersion }, two.keys)).status).toBe(401);
});
