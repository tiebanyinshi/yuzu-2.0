// 对客按摩双 APK 的设备绑定（店主 2026-12-23，docs/ROOM_TERMINAL.md 第 11 节，PENDING_DECISIONS GM10–GM14，迁移 1087–1088）：
//   1) 电视不登录：领一把设备钥匙（Cookie）和 6 位终端号；没绑之前对客接口一律「还没绑位置」；
//   2) 后台输入终端号、手动选位置绑定：按操作编号查回排在最前，同编号换位置明确拒绝，同编号并发只绑一次；
//   3) 绑好以后只凭钥匙：没有登录会话、改了终端号密码、会话全清掉都照样用；
//   4) 同一位置同种 APK 只留一台（换成这台要确认），两种 APK 共存；过期的号不能绑，电视自动换号、钥匙不变；
//   5) 后台解绑这只 APK、解绑这个位置的终端，电视都回到出号；背后的终端号账号停用 → 电视提示、接口拒绝；
//   6) 2026-12-23 以前用终端号登录、在电视上绑好的：登录还没过期时自己换成设备钥匙，位置不变；
//   7) 领号按来源地址限次。

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { GuestMassageView } from '../src/shared/guest-massage';
import type { GuestMassageDeviceLookup, GuestMassageDeviceRow, GuestMassageDevicesView, GuestMassageDeviceState, GuestMassagePositions } from '../src/shared/guest-massage-device';
import type { SpaceLedger } from '../src/shared/spaces';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { enrollTv, GM_DEVICE_COOKIE, GM_DEVICE_URL } from './guest-massage-pair';

let ctx: TestContext;
const spaceId: Record<string, number> = {};
let accountId = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L1,L,L101,客房,2,合成客房 L101,,合成客房 L101,',
  'L1,L,L102,客房,2,合成客房 L102,,合成客房 L102,',
  'L2,L,L105,休息大厅,1,合成床位 L105,,合成床位 L105,',
  'L3,S,S301,SPA,1,合成 SPA 房 S301,,合成 S301,',
].join('\r\n');

type Res<T> = { status: number; body: T & { error?: { code: string; message: string } } };
const call = <T = unknown>(cookie: string | null, method: 'GET' | 'POST', url: string, body?: unknown) => api(ctx.app, cookie, method, url, body) as Promise<Res<T>>;
const stateOf = async (cookie: string) => (await call<GuestMassageDeviceState>(cookie, 'GET', GM_DEVICE_URL)).body;
const snapshot = (cookie: string, mode = 'room') => call<GuestMassageView>(cookie, 'GET', `/api/room-terminal/guest-massage?mode=${mode}`);
const codeOf = (s: GuestMassageDeviceState) => (s.state === 'pending' ? s.code : '');
const bind = (code: string, space: string, opts: { key?: string; replace?: boolean; cookie?: string } = {}) =>
  call<GuestMassageDeviceRow>(opts.cookie ?? ctx.owner, 'POST', '/api/guest-massage/devices/bind', {
    clientKey: opts.key ?? randomUUID(),
    code,
    spaceId: spaceId[space],
    ...(opts.replace === undefined ? {} : { replace: opts.replace }),
  });
const keyHash = (cookie: string) =>
  createHash('sha256')
    .update(cookie.slice(GM_DEVICE_COOKIE.length + 1))
    .digest('hex');
const deviceRow = async (cookie: string) =>
  (
    await ctx.sql<{ id: number; status: string; spaceId: number | null; endReason: string }[]>`
  SELECT id, status, space_id, end_reason FROM guest_massage_devices WHERE key_hash = ${keyHash(cookie)}`
  )[0]!;

beforeAll(async () => {
  ctx = await setup();
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'spaces.csv', csv: SPACES_CSV, encoding: 'UTF-8', clientKey: randomUUID() });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
});

afterAll(async () => ctx?.close());

test('对客按摩电视：领号、后台绑定、不靠登录、换绑与解绑', async ({ step }) => {
  let tvRoom = '';
  let tvLounge = '';
  let firstCode = '';

  await step('电视领号：发一把只给对客接口的设备钥匙和 6 位终端号；没绑之前对客接口说「还没绑位置」', async () => {
    const tv = await enrollTv(ctx.app, 'room');
    tvRoom = tv.cookie;
    expect(tv.setCookie).toMatchObject({ path: '/api/room-terminal/guest-massage', httpOnly: true, sameSite: 'Strict', maxAge: 365 * 86_400 });
    expect(tv.state).toMatchObject({ state: 'pending', mode: 'room' });
    firstCode = codeOf(tv.state);
    expect(firstCode).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);
    // 库里只存钥匙的摘要
    expect(await ctx.sql`SELECT 1 FROM guest_massage_devices WHERE key_hash = ${keyHash(tvRoom)} AND first_ip = '172.10.0.6'`).toHaveLength(1);
    // 再领一次（刷新页面）：号还没过期，原样返回，不换钥匙
    const again = await enrollTv(ctx.app, 'room', tvRoom);
    expect(again.setCookie).toBeUndefined();
    expect(codeOf(again.state)).toBe(firstCode);
    // 没绑之前：对客接口拒绝；随手编的钥匙当没带
    expect((await snapshot(tvRoom)).body.error?.code).toBe('TERMINAL_NOT_BOUND');
    expect((await snapshot(`${GM_DEVICE_COOKIE}=${randomBytes(32).toString('base64url')}`)).status).toBe(401);
    expect((await stateOf(`${GM_DEVICE_COOKIE}=${randomBytes(32).toString('base64url')}`)).state).toBe('none');
  });

  await step('后台查号：格式不对、没有这个号明确拒绝；查到的给出 APK 与来源地址；要「维护技师名册」', async () => {
    expect((await call(ctx.owner, 'GET', '/api/guest-massage/devices/lookup?code=12')).status).toBe(400);
    expect((await call(ctx.owner, 'GET', '/api/guest-massage/devices/lookup?code=ZZZZZZ')).status).toBe(404);
    const found = await call<GuestMassageDeviceLookup>(ctx.owner, 'GET', `/api/guest-massage/devices/lookup?code=${firstCode.slice(0, 3).toLowerCase()} ${firstCode.slice(3)}`);
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    expect(found.body).toMatchObject({ code: firstCode, mode: 'room', firstIp: '172.10.0.6' });
    expect((await call(ctx.clerk, 'GET', `/api/guest-massage/devices/lookup?code=${firstCode}`)).status).toBe(403);
    expect((await bind(firstCode, 'L101', { cookie: ctx.clerk })).status).toBe(403);
    expect((await call(null, 'POST', '/api/guest-massage/devices/bind', { clientKey: randomUUID(), code: firstCode, spaceId: spaceId.L101 })).status).toBe(401);
    // 能绑的位置：客房、休息大厅床位、技师房都在
    const pos = (await call<GuestMassagePositions>(ctx.owner, 'GET', '/api/guest-massage/devices/positions')).body;
    const codes = pos.types.flatMap((t) => t.rooms.map((r) => r.code));
    expect(codes).toEqual(expect.arrayContaining(['L101', 'L102', 'L105', 'S301']));
  });

  await step('本店还没有终端号账号：绑定明确拒绝，什么都没写', async () => {
    const r = await bind(firstCode, 'L101');
    expect(r.body.error?.code).toBe('NO_TERMINAL_ACCOUNT');
    expect(await ctx.sql`SELECT 1 FROM room_terminals`).toHaveLength(0);
    expect((await deviceRow(tvRoom)).status).toBe('pending');
  });

  await step('绑定：同一操作编号原样重提拿回原来那一台；同编号换位置明确拒绝；同编号并发只绑一次', async () => {
    accountId = await createStaff(ctx.sql, { username: 'rt_gmd01', displayName: '对客终端号', role: 'room_terminal', password: PASSWORD, mustChangePassword: false });
    const key = randomUUID();
    const [a, b] = await Promise.all([bind(firstCode, 'L101', { key }), bind(firstCode, 'L101', { key })]);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    expect(b.body.id).toBe(a.body.id);
    expect(a.body).toMatchObject({ mode: 'room', spaceLabel: expect.stringContaining('L101') });
    const replay = await bind(firstCode, 'L101', { key });
    expect(replay.body.id).toBe(a.body.id);
    expect((await bind(firstCode, 'L102', { key })).body.error?.code).toBe('IDEMPOTENCY_CONFLICT');
    // 号绑完就清掉：换一个编号再用这个号是「没有这个号」
    expect((await bind(firstCode, 'L101')).status).toBe(404);
    expect(await ctx.sql`SELECT 1 FROM room_terminals WHERE active AND space_id = ${spaceId.L101!} AND staff_id = ${accountId}`).toHaveLength(1);
    expect(await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'guest_massage_device_bind'`).toHaveLength(1);
  });

  await step('绑好以后只凭钥匙：没有登录、改终端号密码、它的会话全清掉都照样用', async () => {
    expect(await stateOf(tvRoom)).toMatchObject({ state: 'bound', mode: 'room', staffId: accountId, label: expect.stringContaining('L101') });
    const v = await snapshot(tvRoom);
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(v.body.space.code).toBe('L101');
    // 每次打开页面顺延钥匙的 Cookie
    const res = await ctx.app.inject({ method: 'GET', url: GM_DEVICE_URL, headers: { cookie: tvRoom } });
    expect(res.cookies.find((c) => c.name === GM_DEVICE_COOKIE)).toMatchObject({ maxAge: 365 * 86_400 });
    // 终端号账号登录、改密码（全部会话作废）：电视不受影响
    const s = await login(ctx.app, 'rt_gmd01');
    expect((await call(s, 'POST', '/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'Yuzu-Test-2026!x' })).status).toBe(200);
    await ctx.sql`DELETE FROM sessions WHERE staff_id = ${accountId}`;
    expect((await snapshot(tvRoom)).status).toBe(200);
    // 同一台电视上还带着员工登录的：对客接口以设备为准，经办人是终端号账号
    expect((await snapshot(`${ctx.owner}; ${tvRoom}`)).status).toBe(200);
    // 不在对客接口上的地址不认钥匙
    expect((await call(tvRoom, 'GET', '/api/room-terminal')).status).toBe(401);
  });

  await step('同一位置：两种 APK 共存；同种第二台要确认换成它，原来那台回到出号', async () => {
    const lounge = await enrollTv(ctx.app, 'lounge');
    tvLounge = lounge.cookie;
    const r = await bind(codeOf(lounge.state), 'L101');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await snapshot(tvLounge, 'lounge')).body.space.code).toBe('L101');
    expect((await snapshot(tvRoom)).status).toBe(200);

    const second = await enrollTv(ctx.app, 'room');
    const taken = await bind(codeOf(second.state), 'L101');
    expect(taken.body.error?.code).toBe('GM_DEVICE_TAKEN');
    expect((await deviceRow(second.cookie)).status).toBe('pending');
    const replaced = await bind(codeOf(second.state), 'L101', { replace: true });
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
    expect(await deviceRow(tvRoom)).toMatchObject({ status: 'ended', endReason: '换成了另一台' });
    expect(await stateOf(tvRoom)).toMatchObject({ state: 'ended' });
    expect((await snapshot(tvRoom)).body.error?.code).toBe('TERMINAL_NOT_BOUND');
    // 原来那台重新领号：新钥匙、新号
    const fresh = await enrollTv(ctx.app, 'room', tvRoom);
    expect(fresh.setCookie).toBeDefined();
    expect(fresh.state.state).toBe('pending');
    tvRoom = second.cookie;
    // 休息按摩那只不受影响
    expect((await snapshot(tvLounge, 'lounge')).status).toBe(200);
  });

  await step('过期的号：查、绑都拒绝；电视再领号只换号、不换钥匙', async () => {
    const tv = await enrollTv(ctx.app, 'room');
    const code = codeOf(tv.state);
    await ctx.sql`UPDATE guest_massage_devices SET pair_expires_at = now() - interval '1 second' WHERE pair_code = ${code}`;
    expect((await call(ctx.owner, 'GET', `/api/guest-massage/devices/lookup?code=${code}`)).body).toMatchObject({ error: { code: 'PAIR_CODE_EXPIRED' } });
    expect((await bind(code, 'L102')).body.error?.code).toBe('PAIR_CODE_EXPIRED');
    const again = await enrollTv(ctx.app, 'room', tv.cookie);
    expect(again.setCookie).toBeUndefined();
    expect(again.state.state).toBe('pending');
    expect(codeOf(again.state)).not.toBe(code);
    expect((await bind(codeOf(again.state), 'L102')).status).toBe(200);
    expect((await snapshot(tv.cookie)).body.space.code).toBe('L102');
  });

  await step('后台列表与解绑：解绑这只 APK 回到出号；这个位置没有别的电视了，绑定时建的那台终端一起解绑', async () => {
    const list = (await call<GuestMassageDevicesView>(ctx.owner, 'GET', '/api/guest-massage/devices')).body;
    expect(list.canManage).toBe(true);
    expect(list.devices.map((d) => `${d.spaceLabel.slice(0, 4)}:${d.mode}`).sort()).toEqual(['L101:lounge', 'L101:room', 'L102:room']);
    expect(list.devices.every((d) => d.online)).toBe(true);
    expect((await call<GuestMassageDevicesView>(ctx.clerk, 'GET', '/api/guest-massage/devices')).body.canManage).toBe(false);

    const l102 = list.devices.find((d) => d.spaceLabel.startsWith('L102'))!;
    expect((await call(ctx.clerk, 'POST', `/api/guest-massage/devices/${l102.id}/unbind`, {})).status).toBe(403);
    const after = await call<GuestMassageDevicesView>(ctx.owner, 'POST', `/api/guest-massage/devices/${l102.id}/unbind`, {});
    expect(after.status).toBe(200);
    expect(after.body.devices.some((d) => d.id === l102.id)).toBe(false);
    expect(await ctx.sql`SELECT 1 FROM room_terminals WHERE active AND space_id = ${spaceId.L102!}`).toHaveLength(0);
    // 再点一次解绑：什么都不改
    expect((await call(ctx.owner, 'POST', `/api/guest-massage/devices/${l102.id}/unbind`, {})).status).toBe(200);
    // L101 解绑包房按摩那只：休息按摩还在，终端那一行留着
    const roomL101 = list.devices.find((d) => d.spaceLabel.startsWith('L101') && d.mode === 'room')!;
    await call(ctx.owner, 'POST', `/api/guest-massage/devices/${roomL101.id}/unbind`, {});
    expect(await ctx.sql`SELECT 1 FROM room_terminals WHERE active AND space_id = ${spaceId.L101!}`).toHaveLength(1);
    expect((await snapshot(tvLounge, 'lounge')).status).toBe(200);
    expect((await snapshot(tvRoom)).body.error?.code).toBe('TERMINAL_NOT_BOUND');
  });

  await step('背后的终端号账号停用：电视提示、接口拒绝；恢复后照常', async () => {
    await ctx.sql`UPDATE staff SET active = false WHERE id = ${accountId}`;
    expect((await stateOf(tvLounge)).state).toBe('account_off');
    expect((await snapshot(tvLounge, 'lounge')).body.error?.code).toBe('TERMINAL_ACCOUNT_OFF');
    await ctx.sql`UPDATE staff SET active = true WHERE id = ${accountId}`;
    expect((await snapshot(tvLounge, 'lounge')).status).toBe(200);
  });

  await step('后台解绑这个位置的终端：这里的对客按摩电视一起回到出号', async () => {
    const [rt] = await ctx.sql<{ id: number }[]>`SELECT id FROM room_terminals WHERE active AND space_id = ${spaceId.L101!}`;
    expect((await call(ctx.owner, 'POST', `/api/room-terminals/${rt!.id}/unbind`, {})).status).toBe(200);
    expect(await deviceRow(tvLounge)).toMatchObject({ status: 'ended', endReason: '位置的终端在后台解绑' });
    expect((await stateOf(tvLounge)).state).toBe('ended');
    expect((await snapshot(tvLounge, 'lounge')).body.error?.code).toBe('TERMINAL_NOT_BOUND');
  });

  await step('2026-12-23 以前用终端号登录绑好的：登录没过期时自己换成设备钥匙，位置不变；同一位置已有同种的不换', async () => {
    const oldKey = randomBytes(32).toString('base64url');
    const s = await login(ctx.app, 'rt_gmd01', 'Yuzu-Test-2026!x');
    const legacyBind = await call(s, 'POST', '/api/room-terminal/bind', { deviceKey: oldKey, spaceId: spaceId.S301 });
    expect(legacyBind.status, JSON.stringify(legacyBind.body)).toBe(200);
    const legacy = `${s}; yuzu_room_terminal=${oldKey}`;
    expect(await stateOf(legacy)).toMatchObject({ state: 'legacy', staffId: accountId });
    // 换钥匙以前，旧做法照旧能用
    expect((await snapshot(legacy)).body.space.code).toBe('S301');
    const res = await ctx.app.inject({ method: 'POST', url: `${GM_DEVICE_URL}/adopt`, headers: { cookie: legacy }, payload: { mode: 'room' } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ state: 'bound', mode: 'room', label: expect.stringContaining('S301') });
    const c = res.cookies.find((x) => x.name === GM_DEVICE_COOKIE)!;
    const adopted = `${GM_DEVICE_COOKIE}=${c.value}`;
    // 只凭钥匙：不用登录
    expect((await snapshot(adopted)).body.space.code).toBe('S301');
    // 第二台旧电视、同一位置同种 APK：不换，照旧用登录
    const s2 = await login(ctx.app, 'rt_gmd01', 'Yuzu-Test-2026!x');
    const legacy2 = `${s2}; yuzu_room_terminal=${oldKey}`;
    const res2 = await ctx.app.inject({ method: 'POST', url: `${GM_DEVICE_URL}/adopt`, headers: { cookie: legacy2 }, payload: { mode: 'room' } });
    expect(res2.json()).toMatchObject({ error: { code: 'GM_DEVICE_TAKEN' } });
    // 没登录的不能换
    expect((await call(null, 'POST', `${GM_DEVICE_URL}/adopt`, { mode: 'room' })).body.error?.code).toBe('TERMINAL_NOT_BOUND');
  });

  await step('领号按来源地址限次：同一个地址 10 分钟最多 120 个', async () => {
    for (let i = 0; i < 120; i += 1) await enrollTv(ctx.app, 'lounge', undefined, '198.51.100.7');
    const res = await ctx.app.inject({ method: 'POST', url: `${GM_DEVICE_URL}/enroll`, payload: { mode: 'lounge' }, remoteAddress: '198.51.100.7' });
    expect(res.statusCode).toBe(429);
    // 别的地址不受影响
    expect((await enrollTv(ctx.app, 'lounge', undefined, '198.51.100.8')).state.state).toBe('pending');
  });
});
