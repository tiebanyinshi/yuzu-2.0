// 店主 2026-12-18（RF135「只给娱乐部」，docs/CRM_ROOM_FLOW.md 第 71 节）：娱乐部自己开休闲娱乐的轰趴房、派对房。
// 连数据库测服务端：按岗位建的娱乐部员工账号（默认岗位带「客房入住、退房」）开单计时成功；康美部员工账号照旧拒绝（403），房间不动。
// 页面上的「开房」按钮跟着同一项权限（roomDeskOps.ts 的 opensHere），见 tests/room-open-usage-unit.test.ts。迁移见 tests/upgrade-ent-room-operate.test.ts。
// 全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
const spaceId: Record<string, number> = {};

const ZONES_CSV = ['楼层,区域名(中文),区域名(英文),备注', 'L2,合成娱乐区,Sample Leisure,合成样例'].join('\r\n');
const SPACES_CSV = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', 'L2,P,P301,派对房,8,合成轰趴三号,,合成派对房 P301,'].join('\r\n');

const hire = async (username: string, position: string) => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: username, position, password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${username}`;
  return login(ctx.app, username);
};
const me = async (cookie: string) => (await api(ctx.app, cookie, 'GET', '/api/auth/me')).body as { permissions: string[] };
const room = async (cookie: string, code: string) => ((await api(ctx.app, cookie, 'GET', '/api/room-center')).body as RoomCenterBoard).rooms.find((r) => r.code === code)!;
const openUsage = (cookie: string, tagCode: string) => api(ctx.app, cookie, 'POST', `/api/room-center/rooms/${spaceId.P301}/usage`, { clientKey: randomUUID(), tagCode, guests: 4, note: '' });

beforeAll(async () => {
  ctx = await setup();
  for (const [kind, csv] of [
    ['zones', ZONES_CSV],
    ['spaces', SPACES_CSV],
  ] as const) {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/imports', { kind, fileName: `${kind}.csv`, csv, encoding: 'UTF-8', clientKey: randomUUID() });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
  for (const s of ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/spaces')).body as SpaceLedger).spaces) spaceId[s.code] = s.id;
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'F', from: 1, to: 5, width: 3, zone: 'female' })).status).toBe(200);
});
afterAll(async () => ctx.close());

test('娱乐部开轰趴房（RF135，店主 2026-12-18「只给娱乐部」）', async ({ step }) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'F001', zone: 'female' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const ent = await hire('ent_open', 'ent.staff');
  const km = await hire('km_open', 'kangmei.staff');

  await step('默认岗位：娱乐部员工有「客房入住、退房」，康美部员工没有', async () => {
    expect((await me(ent)).permissions).toContain('room.operate');
    expect((await me(km)).permissions).not.toContain('room.operate');
  });
  await step('康美部员工开派对房：拒绝（403），房间照旧空着', async () => {
    const no = await openUsage(km, 'F001');
    expect(no.status, JSON.stringify(no.body)).toBe(403);
    expect((await room(ctx.owner, 'P301')).status).toBe('free');
  });
  await step('娱乐部员工开派对房：开单计时，房间在用、挂开房的手牌', async () => {
    const ok = await openUsage(ent, 'F001');
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await room(ent, 'P301')).toMatchObject({ status: 'in_use', usage: { tagCode: 'F001', status: 'open' } });
  });
});
