// WCP 需求文档（店主 2026-11-29，RD-01–RD-06，docs/V8232_WCP.md）里要服务端兜底的部分：
//   RD-05 打卡：页面置灰只是引导，提交时服务端按打卡点再算一次距离——伪造的范围外位置、没带位置一律拒绝且不落库；
//         边界按后台配置的半径（距离 = 半径算范围内，半径 + 1 米算范围外）。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { distanceMeters, type AttendanceSetup } from '../src/shared/oa';
import { DEFAULT_STORE_ID } from '../src/server/lib/store-context';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const HERE = { lat: 31.230416, lng: 121.473701 };

let ctx: TestContext;
type Emp = { id: number; cookie: string };

const hire = async (username: string, position = 'front.staff'): Promise<Emp> => {
  const r = await api(ctx.app, ctx.owner, 'POST', '/api/staff', { username, displayName: username, position, password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await ctx.sql`UPDATE staff SET must_change_password = false WHERE username = ${username}`;
  return { id: (r.body as { id: number }).id, cookie: await login(ctx.app, username) };
};
const create = async (path: string, body: object) => {
  const r = await api(ctx.app, ctx.owner, 'POST', `/api/oa/attendance/${path}`, { clientKey: randomUUID(), storeId: DEFAULT_STORE_ID, ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as AttendanceSetup;
};

beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => {
  await ctx.close();
});

describe('RD-05 打卡：服务端二次校验距离', () => {
  let emp: Emp;
  const punch = (body: object, clientKey = randomUUID()) => api(ctx.app, emp.cookie, 'POST', '/api/oa/attendance/punch', { clientKey, storeId: DEFAULT_STORE_ID, ...body });
  const count = async () => Number((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM oa_punches WHERE staff_id = ${emp.id}`)[0]!.n);
  /** 正北方向离 HERE 恰好 meters 米（按服务端同一个算法取整）的点 */
  const north = (meters: number) => {
    let lat = HERE.lat;
    while (distanceMeters(HERE, { lat, lng: HERE.lng }) < meters) lat += 0.000001;
    expect(distanceMeters(HERE, { lat, lng: HERE.lng })).toBe(meters);
    return { lat: Number(lat.toFixed(6)), lng: HERE.lng };
  };

  beforeAll(async () => {
    emp = await hire('wcp_punch');
    const s = await create('locations', { name: '围栏点', lat: HERE.lat, lng: HERE.lng, radiusM: 100 });
    const loc = s.locations.find((x) => x.name === '围栏点')!.id;
    await create('groups', { name: '围栏组', gpsRequired: true, locationIds: [loc], memberIds: [emp.id] });
  });

  it('伪造范围外的位置提交：拒绝（LOCATION_OUT，写明最近的打卡点与距离），不落库', async () => {
    const before = await count();
    const far = north(850);
    const r = await punch({ ...far, accuracy: 5 });
    expect(r.status).toBe(422);
    expect(code(r)).toBe('LOCATION_OUT');
    expect((r.body as { error: { message: string } }).error.message).toContain('「围栏点」850 米（范围 100 米）');
    expect(await count()).toBe(before);
  });

  it('没带位置（定位失败时绕过页面直接提交）：拒绝（LOCATION_REQUIRED），不落库', async () => {
    const before = await count();
    expect(code(await punch({}))).toBe('LOCATION_REQUIRED');
    expect(code(await punch({ lat: HERE.lat }))).toBe('BAD_REQUEST'); // 只带纬度：输入校验就拦下
    expect(await count()).toBe(before);
  });

  it('边界与后台半径一致：101 米拒绝，100 米通过（记下距离与打卡点）', async () => {
    expect(code(await punch(north(101)))).toBe('LOCATION_OUT');
    const ok = await punch(north(100));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((ok.body as { punch: { locationOk: boolean; distanceM: number; locationName: string } }).punch).toMatchObject({ locationOk: true, distanceM: 100, locationName: '围栏点' });
  });

  it('被拒的操作编号换成范围内的位置重提：按新请求重新校验（拒绝不占用编号），范围内才落库', async () => {
    const key = randomUUID();
    expect(code(await punch(north(300), key))).toBe('LOCATION_OUT');
    const before = await count();
    const r = await punch(HERE, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await count()).toBe(before + 1);
  });
});
