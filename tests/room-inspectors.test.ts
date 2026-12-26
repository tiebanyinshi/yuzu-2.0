// 查房员（店主 2026-12-14，docs/CRM_ROOM_FLOW.md 第 49 节、docs/PENDING_DECISIONS.md RF60–RF64）的服务端用例。
// 同一天第二次（第 50 节，RF65–RF70）分成清房员、查房员两套、一样的逻辑：待清的房派给清房员，这里照第 49 节的用例改成清房员那一套
// （duty: 'clean'）；待查与查房员那一套、两套互不相干的用例在 tests/room-inspect.test.ts。
//   先设今天的清房员（只能是本店康美部的员工；带操作编号，同编号原样重提只返回不再改，别人刚改过的拒绝），手动指派只派给清房员，
//   一键分配按床位均匀分给清房员（今天清完的 + 手上的床位都算），清完的记进他今天的间数、床位数；撤掉的人手上的房照旧挂着；
//   一键分配算好以后、落库以前被撤掉的清房员不再派（清房员咨询锁上核对）。
// 这里关着「待查」（tests/helpers.ts 的 setup），清洁完成直接空闲。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { InspectorBoard } from '../src/shared/room-center-1211';
import type { PositionKey } from '../src/shared/positions';
import { createStaff } from '../src/server/modules/staff';
import { DEFAULT_STORE_ID } from '../src/server/lib/store-context';
import { api, setup, type TestContext } from './helpers';
import { roomKit, importSpaces } from './room-kit';

let ctx: TestContext;
const { spaceId, board, room, on, act } = roomKit(() => ctx);
const who: Record<string, number> = {};

// 床位（容量）不一样的五间：4 + 2 + 2 + 1 + 1 = 10 床
const SPACES_CSV = [
  '楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注',
  'L3,K,K601,SPA,4,合成四人间,,合成 K601,',
  'L3,K,K602,SPA,2,合成双人甲,,合成 K602,',
  'L3,K,K603,SPA,2,合成双人乙,,合成 K603,',
  'L3,K,K604,SPA,1,合成单人甲,,合成 K604,',
  'L3,K,K605,SPA,1,合成单人乙,,合成 K605,',
].join('\r\n');

const assign = (code: string, staffId: number) => api(ctx.app, ctx.clerk, 'POST', on(code, 'clean-assign'), { clientKey: randomUUID(), staffId });
const auto = () => api(ctx.app, ctx.clerk, 'POST', '/api/room-center/clean-assign/auto', { clientKey: randomUUID(), duty: 'clean' });
const inspectors = async () => {
  const r = await api(ctx.app, ctx.clerk, 'GET', '/api/room-center/inspectors?duty=clean');
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as InspectorBoard;
};
const one = async (id: number) => (await inspectors()).staff.find((s) => s.id === id)!;
const setTeam = (staffIds: number[], seen: number[], clientKey: string = randomUUID()) => api(ctx.app, ctx.clerk, 'POST', '/api/room-center/inspectors', { clientKey, duty: 'clean', staffIds, seen });
const team = async () => (await inspectors()).staff.filter((s) => s.inspector).map((s) => s.id);
const audits = async () => (await ctx.sql<{ detail: { inspectors: string[] } }[]>`SELECT detail FROM audit_logs WHERE action = 'room_inspectors_set' ORDER BY id`).map((x) => x.detail.inspectors);
const dirty = async (code: string) => {
  if ((await room(code)).status === 'free') expect((await act(code, 'dirty')).status).toBe(200);
  expect((await room(code)).status).toBe('dirty');
};

beforeAll(async () => {
  ctx = await setup();
  Object.assign(spaceId, await importSpaces(ctx, { spaces: SPACES_CSV }));
  const hire = async (username: string, displayName: string, position: PositionKey) => {
    await createStaff(ctx.sql, { username, displayName, role: 'clerk', position, password: 'unused-Pass-1214', mustChangePassword: false });
    who[username] = Number((await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = ${username}`)[0]!.id);
  };
  await hire('km-an', '小安', 'kangmei.staff');
  await hire('km-bai', '小白', 'kangmei.staff');
  await hire('km-chen', '小陈', 'kangmei.lead');
  await hire('dn-he', '小何', 'dining.staff');
});
afterAll(async () => ctx?.close());

test('清房员（店主 2026-12-14，第 49 节的查房员改成待清派清房员）', async ({ step }) => {
  await step('名单只列本店康美部的员工；没设清房员时手动、一键都不派', async () => {
    const b = await inspectors();
    expect(b.duty).toBe('clean');
    expect(b.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(b.staff.map((s) => s.name).sort()).toEqual(['小安', '小白', '小陈']);
    expect(b.staff.every((s) => !s.inspector && s.onDuty && s.doneRooms === 0 && s.openRooms === 0)).toBe(true);
    // 没用考勤的店：康美部的都算在班
    expect(b.attendance).toBe(false);
    for (const code of ['K601', 'K602', 'K603', 'K604', 'K605']) await dirty(code);
    expect((await auto()).body.error.code).toBe('NO_INSPECTOR');
    expect((await assign('K601', who['km-an']!)).body.error.code).toBe('NOT_INSPECTOR');
  });
  await step('设清房员：同编号原样重提只返回；同编号换内容拒绝；别人刚改过的拒绝；不是康美部的不能设；记审计', async () => {
    const a = who['km-an']!;
    const b = who['km-bai']!;
    const key = randomUUID();
    const r = await setTeam([a, b], [], key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ replayed: false });
    expect((r.body as InspectorBoard).staff.filter((s) => s.inspector).map((s) => s.id)).toEqual([a, b]);
    // 断网重提（同一个编号、同样的勾选，先后不同不算变）：原样返回，不再记一次
    const again = await setTeam([b, a], [], key);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body).toMatchObject({ replayed: true });
    // 同一个编号换了内容：拒绝
    const other = await setTeam([a], [], key);
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    // 新编号、库里已经是这两位（别人刚好也设成这样）：照样成功，不改名单、不记审计
    expect((await setTeam([b, a], [])).body).toMatchObject({ replayed: false });
    // 打开时看到的是空名单，库里已经是两位了：拒绝
    const stale = await setTeam([a], []);
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('INSPECTORS_CHANGED');
    expect((await setTeam([a, b, who['dn-he']!], [a, b])).body.error.code).toBe('NOT_KANGMEI');
    expect(await team()).toEqual([a, b]);
    expect(await audits()).toEqual([['小安', '小白']]);
    expect(Number((await ctx.sql<{ n: string }[]>`SELECT count(*) AS n FROM room_inspector_saves`)[0]!.n)).toBe(2);
  });
  await step('一键分配按床位均分：10 床两人各 5 床；手动改派只能给清房员', async () => {
    const a = who['km-an']!;
    const b = who['km-bai']!;
    const r = await auto();
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ assigned: 5, staff: 2 });
    const [x, y] = [await one(a), await one(b)];
    expect([x.openBeds, y.openBeds]).toEqual([5, 5]);
    expect(x.openRooms + y.openRooms).toBe(5);
    // 四人间给了先设的那位（床位一样少、按名单先后）
    expect((await room('K601')).cleanTask).toMatchObject({ assigneeId: a, mode: 'auto' });
    expect((await assign('K601', who['km-chen']!)).body.error.code).toBe('NOT_INSPECTOR');
    expect((await assign('K601', a)).body.error.code).toBe('CLEAN_SAME');
  });
  await step('清完的记进今天的间数、床位；撤掉的人手上的房照旧挂着；新来的清房员下一次一键分配先拿', async () => {
    const a = who['km-an']!;
    const b = who['km-bai']!;
    const c = who['km-chen']!;
    expect((await act('K601', 'cleaned')).status).toBe(200);
    expect(await one(a)).toMatchObject({ doneRooms: 1, doneBeds: 4, openBeds: 1 });
    // 撤掉小白、加上小陈
    expect((await setTeam([a, c], [a, b])).status).toBe(200);
    const now = await inspectors();
    expect(now.staff.filter((s) => s.inspector).map((s) => s.id)).toEqual([a, c]);
    const bai = now.staff.find((s) => s.id === b)!;
    // 撤掉的人手动也派不了（哪怕那间原来就是他在清）
    expect((await assign('K605', b)).body.error.code).toBe('NOT_INSPECTOR');
    expect(bai).toMatchObject({ inspector: false, openBeds: 5 });
    // 四人间又待清：小陈今天 0 床，给他
    await dirty('K601');
    expect((await auto()).body).toMatchObject({ assigned: 1, staff: 1 });
    expect((await room('K601')).cleanTask).toMatchObject({ assigneeId: c });
    // 小白手上的照旧能清洁完成，记进他今天清完的
    const mine = (await board()).rooms.filter((x) => x.cleanTask?.assigneeId === b);
    expect(mine.length).toBeGreaterThan(0);
    for (const x of mine) expect((await act(x.code, 'cleaned')).status).toBe(200);
    expect(await one(b)).toMatchObject({ doneBeds: 5, openRooms: 0 });
    // 都撤掉：一键分配又不派
    expect((await setTeam([], [a, c])).status).toBe(200);
    await dirty('K602');
    expect((await auto()).body.error.code).toBe('NO_INSPECTOR');
  });
  await step('回应丢了、别人又改过：同编号重提不会把名单改回去', async () => {
    const a = who['km-an']!;
    const key = randomUUID();
    // 甲设成小安（回应没收到）
    expect((await setTeam([a], [], key)).status).toBe(200);
    // 乙看到小安、把他撤了
    expect((await setTeam([], [a])).status).toBe(200);
    // 甲的窗口原样重提：只返回现在的名单（空），不再设
    const again = await setTeam([a], [], key);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body).toMatchObject({ replayed: true });
    expect(await team()).toEqual([]);
    expect((await assign('K602', a)).body.error.code).toBe('NOT_INSPECTOR');
  });
  await step('一键分配算好以后清房员被撤掉：落库前在清房员锁上核对，不再派给他', async () => {
    const a = who['km-an']!;
    expect((await setTeam([a], [])).status).toBe(200);
    await dirty('K602');
    expect((await room('K602')).cleanTask).toBeFalsy();
    const day = (await inspectors()).date;
    const lockKey = `yuzu.room_cleaners:${DEFAULT_STORE_ID}:${day}`;
    let running: ReturnType<typeof auto> | undefined;
    // 模拟「设清房员」拿着独占锁正在撤人：一键分配读完名单、到落库那一步等锁
    await ctx.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
      running = auto();
      await expect
        .poll(
          async () => {
            const [row] = await ctx.sql<{ waiting: boolean }[]>`
              SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted) AS waiting`;
            return row!.waiting;
          },
          { timeout: 5000 },
        )
        .toBe(true);
      await tx`UPDATE room_inspectors SET removed_by = ${a}, removed_at = now()
        WHERE business_date = ${day} AND duty = 'clean' AND staff_id = ${a} AND removed_at IS NULL`;
    });
    const r = await running!;
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ assigned: 0 });
    expect((await room('K602')).cleanTask).toBeFalsy();
  });
});
