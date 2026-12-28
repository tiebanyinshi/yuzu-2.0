// 包房钟控 APK 免账号登录 6 位设备码后台匹配（店主 2026-12-28，docs/ROOM_TERMINAL.md 第 12 节，迁移 1179–1180）：
//   1) 面板不登录：POST /api/room-terminal/panel-device/enroll 领 1 年期设备钥匙（Cookie yuzu_panel_device）和 6 位设备码；
//      未绑前调 /api/room-terminal 一律 409 TERMINAL_NOT_BOUND；伪造钥匙一律 401；
//   2) 路径与模式严格隔离：对客按摩（room/lounge）的钥匙即使塞进 yuzu_panel_device 也进不了 /api/room-terminal；
//      包房钟控（panel）的钥匙即使塞进 yuzu_gm_device 也进不了 /api/room-terminal/guest-massage，也不能自助换房或进后台；
//   3) 后台输 6 位码查到「包房钟控」、选房间绑定（支持幂等重放与并发防重），绑好后面板免登录直连 /api/room-terminal 与一键呼叫；
//   4) 改终端号密码、清空所有 sessions 后，包房钟控照常在线运行；
//   5) 同房多 APK 共存（包房钟控 + 包房按摩 + 休息按摩互不踢），同房第二台包房钟控须确认 replace 后替换旧面板；
//   6) 后台解绑单台 / 整房终端解绑 / 终端号账号停用联动；
//   7) 旧版 v2.0.0 终端号登录绑房设备可通过 POST /api/room-terminal/panel-device/adopt 平滑切换为设备钥匙。

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import {
  GM_DEVICE_COOKIE,
  PANEL_DEVICE_COOKIE,
  type GuestMassageDeviceLookup,
  type GuestMassageDeviceRow,
  type GuestMassageDevicesView,
  type GuestMassageDeviceState,
} from '../src/shared/guest-massage-device';
import type { TerminalView } from '../src/shared/room-terminal';
import type { SpaceLedger } from '../src/shared/spaces';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { enrollTv } from './guest-massage-pair';

const PANEL_DEVICE_URL = '/api/room-terminal/panel-device';

let ctx: TestContext;
const spaceId: Record<string, number> = {};
let accountId = 0;

const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L1,L,L101,客房,2,合成客房 L101,,合成客房 L101,',
  'L3,S,S301,SPA,1,合成 SPA 房 S301,,合成 S301,',
  'L3,S,S302,SPA,1,合成 SPA 房 S302,,合成 S302,',
].join('\r\n');

type Res<T> = { status: number; body: T & { error?: { code: string; message: string } } };
const call = <T = unknown>(cookie: string | null, method: 'GET' | 'POST', url: string, body?: unknown) => api(ctx.app, cookie, method, url, body) as Promise<Res<T>>;
const panelStateOf = async (cookie: string) => (await call<GuestMassageDeviceState>(cookie, 'GET', PANEL_DEVICE_URL)).body;
const codeOf = (s: GuestMassageDeviceState) => (s.state === 'pending' ? s.code : '');
const keyHash = (cookie: string) =>
  createHash('sha256')
    .update(cookie.slice(PANEL_DEVICE_COOKIE.length + 1))
    .digest('hex');

async function enrollPanel(cookie?: string, remoteAddress = '172.19.0.21') {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `${PANEL_DEVICE_URL}/enroll`,
    headers: cookie ? { cookie } : undefined,
    payload: {},
    remoteAddress,
  });
  expect(res.statusCode, res.body).toBe(200);
  const setCookie = res.cookies.find((c) => c.name === PANEL_DEVICE_COOKIE);
  const nextCookie = setCookie ? `${PANEL_DEVICE_COOKIE}=${setCookie.value}` : (cookie ?? '');
  return { cookie: nextCookie, setCookie, state: res.json() as GuestMassageDeviceState };
}

const bind = (code: string, space: string, opts: { key?: string; replace?: boolean; cookie?: string } = {}) =>
  call<GuestMassageDeviceRow>(opts.cookie ?? ctx.owner, 'POST', '/api/guest-massage/devices/bind', {
    clientKey: opts.key ?? randomUUID(),
    code,
    spaceId: spaceId[space],
    ...(opts.replace === undefined ? {} : { replace: opts.replace }),
  });

beforeAll(async () => {
  ctx = await setup();
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', {
    kind: 'spaces',
    fileName: 'panel-spaces.csv',
    csv: SPACES_CSV,
    encoding: 'UTF-8',
    clientKey: randomUUID(),
  });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  accountId = await createStaff(ctx.sql, { username: 'rt_panel01', displayName: '包房钟控终端号', role: 'room_terminal', password: PASSWORD, mustChangePassword: false });
});

afterAll(async () => ctx?.close());

test('包房钟控 APK：免登 6 位码领号、路径隔离、后台绑定、改密不掉线、同房共存与旧版平滑迁移', async ({ step }) => {
  let panelS301 = '';
  let tvRoomS301 = '';
  let firstCode = '';

  await step('面板免登录领 6 位设备码：签发 yuzu_panel_device（365 天，path=/api/room-terminal），未绑前调业务接口报未绑定', async () => {
    const p = await enrollPanel();
    panelS301 = p.cookie;
    expect(p.setCookie).toMatchObject({ path: '/api/room-terminal', httpOnly: true, sameSite: 'Strict', maxAge: 365 * 86_400 });
    expect(p.state).toMatchObject({ state: 'pending', mode: 'panel' });
    firstCode = codeOf(p.state);
    expect(firstCode).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);
    expect(await ctx.sql`SELECT 1 FROM guest_massage_devices WHERE key_hash = ${keyHash(panelS301)} AND mode = 'panel' AND first_ip = '172.19.0.21'`).toHaveLength(1);

    // 重复领号（码未过期）原样返回、不换钥匙
    const again = await enrollPanel(panelS301);
    expect(again.setCookie).toBeUndefined();
    expect(codeOf(again.state)).toBe(firstCode);

    // 未绑前调 /api/room-terminal 被拒；伪造随机钥匙当未带回 401
    expect((await call(panelS301, 'GET', '/api/room-terminal')).body.error?.code).toBe('TERMINAL_NOT_BOUND');
    expect((await call(`${PANEL_DEVICE_COOKIE}=${randomBytes(32).toString('base64url')}`, 'GET', '/api/room-terminal')).status).toBe(401);
  });

  await step('后台输入 6 位设备码查到「包房钟控」并绑定 S301（幂等重放 + 同编号换房拒绝）', async () => {
    const found = await call<GuestMassageDeviceLookup>(ctx.owner, 'GET', `/api/guest-massage/devices/lookup?code=${firstCode.slice(0, 3).toLowerCase()} ${firstCode.slice(3)}`);
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    expect(found.body).toMatchObject({ code: firstCode, mode: 'panel', firstIp: '172.19.0.21' });

    const key = randomUUID();
    const [a, b] = await Promise.all([bind(firstCode, 'S301', { key }), bind(firstCode, 'S301', { key })]);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    expect(b.body.id).toBe(a.body.id);
    expect(a.body).toMatchObject({ mode: 'panel', spaceLabel: expect.stringContaining('S301') });
    expect((await bind(firstCode, 'S302', { key })).body.error?.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  await step('绑好后免登录直连 /api/room-terminal、顺延 365 天 Cookie、发起一键呼叫，且改终端号密码/清会话不掉线', async () => {
    expect(await panelStateOf(panelS301)).toMatchObject({ state: 'bound', mode: 'panel', staffId: accountId, label: expect.stringContaining('S301') });

    const viewRes = await ctx.app.inject({ method: 'GET', url: '/api/room-terminal', headers: { cookie: panelS301 } });
    expect(viewRes.statusCode, viewRes.body).toBe(200);
    const view = viewRes.json() as TerminalView;
    expect(view.room?.code).toBe('S301');
    expect(viewRes.cookies.find((c) => c.name === PANEL_DEVICE_COOKIE)).toMatchObject({ path: '/api/room-terminal', maxAge: 365 * 86_400 });

    // 免登录直接发起一键呼叫服务
    const callRes = await call<TerminalView>(panelS301, 'POST', '/api/room-terminal/calls', { clientKey: randomUUID(), target: 'service', note: '包房钟控测试呼叫' });
    expect(callRes.status, JSON.stringify(callRes.body)).toBe(200);
    expect(callRes.body.calls.some((c) => c.status === 'pending')).toBe(true);

    // 终端号改密码并清空全部 sessions 后，面板依然完全在线
    const s = await login(ctx.app, 'rt_panel01');
    expect((await call(s, 'POST', '/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'Yuzu-Panel-2026!x' })).status).toBe(200);
    await ctx.sql`DELETE FROM sessions WHERE staff_id = ${accountId}`;
    expect((await call<TerminalView>(panelS301, 'GET', '/api/room-terminal')).status).toBe(200);
  });

  await step('严格隔离：panel 不能进对客按摩/自助换房/后台；room 钥匙伪装成 yuzu_panel_device 也进不了 /api/room-terminal', async () => {
    const panelRawKey = panelS301.slice(PANEL_DEVICE_COOKIE.length + 1);
    // panel 钥匙不能访问自助绑房接口、后台接口、或伪装成对客按摩 Cookie 访问 guest-massage
    expect((await call(panelS301, 'GET', '/api/room-terminal/rooms')).status).toBe(401);
    expect((await call(panelS301, 'POST', '/api/room-terminal/bind', { deviceKey: randomBytes(32).toString('base64url'), spaceId: spaceId.S302 })).status).toBe(401);
    expect((await call(panelS301, 'GET', '/api/room-terminals')).status).toBe(401);
    expect((await call(`${GM_DEVICE_COOKIE}=${panelRawKey}`, 'GET', '/api/room-terminal/guest-massage?mode=room')).status).toBe(401);

    // 对客按摩（room）绑在同一间 S301 共存，但其钥匙即便冒充 yuzu_panel_device 也进不了 /api/room-terminal
    const tv = await enrollTv(ctx.app, 'room');
    tvRoomS301 = tv.cookie;
    expect((await bind(codeOf(tv.state), 'S301')).status).toBe(200);
    const tvRawKey = tvRoomS301.slice(GM_DEVICE_COOKIE.length + 1);
    expect((await call(`${PANEL_DEVICE_COOKIE}=${tvRawKey}`, 'GET', '/api/room-terminal')).status).toBe(401);
    expect((await call(tvRoomS301, 'GET', '/api/room-terminal')).status).toBe(401);
    // 两者在 S301 各自正常运行
    expect((await call(tvRoomS301, 'GET', '/api/room-terminal/guest-massage?mode=room')).status).toBe(200);
    expect((await call(panelS301, 'GET', '/api/room-terminal')).status).toBe(200);
  });

  await step('同房第二台包房钟控须确认替换；替换后旧面板失效、同房包房按摩不受影响', async () => {
    const p2 = await enrollPanel(undefined, '172.19.0.22');
    const taken = await bind(codeOf(p2.state), 'S301');
    expect(taken.body.error?.code).toBe('GM_DEVICE_TAKEN');
    const replaced = await bind(codeOf(p2.state), 'S301', { replace: true });
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);

    expect(await panelStateOf(panelS301)).toMatchObject({ state: 'ended' });
    expect((await call(panelS301, 'GET', '/api/room-terminal')).body.error?.code).toBe('TERMINAL_NOT_BOUND');
    expect((await call<TerminalView>(p2.cookie, 'GET', '/api/room-terminal')).body.room?.code).toBe('S301');
    expect((await call(tvRoomS301, 'GET', '/api/room-terminal/guest-massage?mode=room')).status).toBe(200);
    panelS301 = p2.cookie;
  });

  await step('后台停用终端号账号 → 面板提示 account_off 且接口 403；恢复后立即正常', async () => {
    await ctx.sql`UPDATE staff SET active = false WHERE id = ${accountId}`;
    expect(await panelStateOf(panelS301)).toMatchObject({ state: 'account_off' });
    expect((await call(panelS301, 'GET', '/api/room-terminal')).body.error?.code).toBe('TERMINAL_ACCOUNT_OFF');
    await ctx.sql`UPDATE staff SET active = true WHERE id = ${accountId}`;
    expect((await call(panelS301, 'GET', '/api/room-terminal')).status).toBe(200);
  });

  await step('后台解绑联动：单解绑包房钟控保留同房包房按摩；再解绑包房按摩自动收掉该房虚拟终端', async () => {
    const list = (await call<GuestMassageDevicesView>(ctx.owner, 'GET', '/api/guest-massage/devices')).body;
    const panelRow = list.devices.find((d) => d.spaceLabel.includes('S301') && d.mode === 'panel')!;
    const roomRow = list.devices.find((d) => d.spaceLabel.includes('S301') && d.mode === 'room')!;
    expect(panelRow).toBeTruthy();
    expect(roomRow).toBeTruthy();

    expect((await call(ctx.owner, 'POST', `/api/guest-massage/devices/${panelRow.id}/unbind`, {})).status).toBe(200);
    expect(await panelStateOf(panelS301)).toMatchObject({ state: 'ended' });
    expect((await call(tvRoomS301, 'GET', '/api/room-terminal/guest-massage?mode=room')).status).toBe(200);
    expect(await ctx.sql`SELECT 1 FROM room_terminals WHERE active AND space_id = ${spaceId.S301!}`).toHaveLength(1);

    expect((await call(ctx.owner, 'POST', `/api/guest-massage/devices/${roomRow.id}/unbind`, {})).status).toBe(200);
    expect(await ctx.sql`SELECT 1 FROM room_terminals WHERE active AND space_id = ${spaceId.S301!}`).toHaveLength(0);
  });

  await step('旧版 v2.0.0 终端号登录绑房设备：POST /panel-device/adopt 支持同 clientKey 回包丢失重取恢复，并拒绝异 clientKey 抢占', async () => {
    const oldKey = randomBytes(32).toString('base64url');
    const s = await login(ctx.app, 'rt_panel01', 'Yuzu-Panel-2026!x');
    expect((await call(s, 'POST', '/api/room-terminal/bind', { deviceKey: oldKey, spaceId: spaceId.S302 })).status).toBe(200);
    const legacyCookie = `${s}; yuzu_room_terminal=${oldKey}`;

    expect(await panelStateOf(legacyCookie)).toMatchObject({ state: 'legacy', staffId: accountId });
    const adoptClientKey = randomUUID();
    // 第一次 adopt 提交落库（模拟网络回包中断，客户端没拿到 Set-Cookie）
    const firstAdopt = await ctx.app.inject({ method: 'POST', url: `${PANEL_DEVICE_URL}/adopt`, headers: { cookie: legacyCookie }, payload: { clientKey: adoptClientKey } });
    expect(firstAdopt.statusCode, firstAdopt.body).toBe(200);
    const lostKey = firstAdopt.cookies.find((c) => c.name === PANEL_DEVICE_COOKIE)!.value;

    // 客户端保留旧凭证并用同一个 clientKey 原样重提：成功轮换钥匙并恢复，不会报 GM_DEVICE_TAKEN，也不会产生重复绑定行
    const retryAdopt = await ctx.app.inject({ method: 'POST', url: `${PANEL_DEVICE_URL}/adopt`, headers: { cookie: legacyCookie }, payload: { clientKey: adoptClientKey } });
    expect(retryAdopt.statusCode, retryAdopt.body).toBe(200);
    expect(retryAdopt.json()).toMatchObject({ state: 'bound', mode: 'panel', label: expect.stringContaining('S302') });
    const recoveredKey = retryAdopt.cookies.find((c) => c.name === PANEL_DEVICE_COOKIE)!.value;
    expect(recoveredKey).not.toBe(lostKey);
    expect(await ctx.sql`SELECT id FROM guest_massage_devices WHERE space_id = ${spaceId.S302!} AND mode = 'panel' AND status = 'bound'`).toHaveLength(1);
    // 被轮换掉的丢失旧钥匙立即失效，防止泄漏复用
    expect(await panelStateOf(`${PANEL_DEVICE_COOKIE}=${lostKey}`)).toMatchObject({ state: 'none' });

    // 用不同的 clientKey 尝试 adopt 同房：明确被拒 GM_DEVICE_TAKEN
    const otherAdopt = await ctx.app.inject({ method: 'POST', url: `${PANEL_DEVICE_URL}/adopt`, headers: { cookie: legacyCookie }, payload: { clientKey: randomUUID() } });
    expect(otherAdopt.statusCode).toBe(409);
    expect(otherAdopt.json()).toMatchObject({ error: { code: 'GM_DEVICE_TAKEN' } });

    const migrated = `${PANEL_DEVICE_COOKIE}=${recoveredKey}`;

    // 清掉旧登录会话，迁移后的面板纯凭设备钥匙照常工作
    await ctx.sql`DELETE FROM sessions WHERE staff_id = ${accountId}`;
    expect((await call<TerminalView>(migrated, 'GET', '/api/room-terminal')).body.room?.code).toBe('S302');

    // 后台解绑该房 room_terminals：面板同步失效回到 ended
    const [rt] = await ctx.sql<{ id: number }[]>`SELECT id FROM room_terminals WHERE active AND space_id = ${spaceId.S302!}`;
    expect((await call(ctx.owner, 'POST', `/api/room-terminals/${rt!.id}/unbind`, {})).status).toBe(200);
    expect(await panelStateOf(migrated)).toMatchObject({ state: 'ended' });
  });
});
