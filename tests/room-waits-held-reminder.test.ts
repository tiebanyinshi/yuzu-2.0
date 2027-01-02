// 等房留好的房没人安排（店主 2027-01-02，JD11；docs/ROOM_WAITS.md 第 4 节）：留满 30 分钟还没安排的，站内提醒负责安排的员工一次，不自动放。全部是合成数据。拦的是：
//   · 房留给了客人，没人去安排、也没人知道，房一直空着锁着；
//   · 反过来每分钟提醒一遍、已经安排进去或客人走了还提醒、一条发不出去把别的也拖住。

import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import type { ServiceItem } from '../src/shared/types';
import { remindHeldWaits, sweepRoomWaits } from '../src/server/modules/room-waits';
import { createStaff } from '../src/server/modules/staff';
import { api, PASSWORD, setup, type TestContext } from './helpers';
import { checkinTag, payInCash, seqTag } from './desk-kit';
import { importSpaces, roomKit } from './room-kit';

let ctx: TestContext;
let item = 0;
let tagNo = 0;
const staff: Record<string, number> = {};
const { spaceId, board, act } = roomKit(() => ctx);
const MINUTE = 60_000;

const enter = () => checkinTag(ctx, seqTag('W', ++tagNo), { zone: 'female' });
const wait = (visitId: number) => api(ctx.app, ctx.clerk, 'POST', '/api/room-center/waits', { clientKey: randomUUID(), visitId, itemId: item, tier: null });
const waitOf = async (visitId: number) => (await board()).waits.find((w) => w.visitId === visitId);
/** 排队、床位空着，马上留好一间 */
const hold = async () => {
  const g = await enter();
  expect((await wait(g.visitId)).status).toBe(200);
  const w = (await waitOf(g.visitId))!;
  expect(w.status).toBe('held');
  return { ...g, id: w.id, code: Object.keys(spaceId).find((c) => spaceId[c] === w.heldSpaceId)! };
};
const cancel = async (id: number) => expect((await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/waits/${id}/cancel`, {})).status).toBe(200);
const rest = (code: string, tagCode: string) => api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId[code]}/rest`, { clientKey: randomUUID(), tagCode });
/** 每分钟的任务，跑在此刻以后 minutes 分钟 */
const remind = (minutes: number) => remindHeldWaits({ sql: ctx.sql }, new Date(Date.now() + minutes * MINUTE));
/** 这一位的排队提醒了谁几条 */
const told = async (waitId: number) => {
  const rows = await ctx.sql<{ username: string; n: number }[]>`
    SELECT s.username, count(*)::int AS n FROM oa_notifications n JOIN staff s ON s.id = n.staff_id
    WHERE n.ref_type = 'room_wait_held' AND n.ref_id = ${waitId} GROUP BY s.username ORDER BY s.username`;
  return Object.fromEntries(rows.map((r) => [r.username, r.n]));
};

beforeAll(async () => {
  ctx = await setup();
  const beds = [201, 202, 203].map((n) => `L2,H,H${n},休息大厅,1,合成大厅床位 ${n},,合成 H${n},`);
  Object.assign(spaceId, await importSpaces(ctx, { spaces: ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', ...beds].join('\r\n') }));
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'W', from: 1, to: 30, width: 3, zone: 'female' })).status).toBe(200);
  const made = await api<{ items: ServiceItem[] }>(ctx.app, ctx.owner, 'POST', '/api/items', {
    name: '合成大厅采耳',
    category: '合成',
    technicianRequired: true,
    price: 19800,
    roomSpaceIds: Object.values(spaceId),
  });
  item = made.body.items.find((i) => i.name === '合成大厅采耳')!.id;
  for (const [username, position] of [
    ['kangmei1', 'kangmei.staff'],
    ['kangmei2', 'kangmei.staff'],
    ['diner1', 'dining.staff'],
  ] as const)
    staff[username] = await createStaff(ctx.sql, { username, displayName: `合成${username}`, role: 'clerk', position, password: PASSWORD, mustChangePassword: false });
});
// 床位只有三张：每条用例完了把还留着的收掉
afterEach(async () => {
  for (const w of (await board()).waits) await cancel(w.id);
});
afterAll(async () => ctx?.close());

it('留满 30 分钟提醒能安排的员工一次（看过了也不再提醒），写哪间、哪张手牌、怎么办；不打扰店主与安排不了的；房照样留着', async () => {
  const g = await hold();
  expect(await remind(29)).toBe(0);
  expect(await told(g.id)).toEqual({});
  expect(await remind(31)).toBe(1);
  const clerk = (await ctx.sql<{ username: string }[]>`SELECT username FROM staff WHERE id = ${ctx.clerkId}`)[0]!.username;
  const everyone = { [clerk]: 1, kangmei1: 1, kangmei2: 1 };
  expect(await told(g.id)).toEqual(everyone);
  const [n] = await ctx.sql<{ title: string; body: string; link: string }[]>`SELECT title, body, link FROM oa_notifications WHERE ref_type = 'room_wait_held' AND staff_id = ${staff.kangmei1!}`;
  expect(n!.title).toContain(g.tagCode);
  expect(n!.title).toContain(g.code);
  expect(n!.body).toMatch(/已留 31 分钟.*合成大厅采耳.*「安排进房」.*「取消」/);
  expect(n!.link).toBe('/crm/room-center/waits');

  expect(await remind(32)).toBe(0);
  await ctx.sql`UPDATE oa_notifications SET read_at = now() WHERE ref_type = 'room_wait_held'`;
  expect(await remind(90)).toBe(0);
  expect(await told(g.id)).toEqual(everyone);

  // 不自动放：还是留给他的，别的客人照拦
  expect(await waitOf(g.visitId)).toMatchObject({ status: 'held', heldSpaceId: spaceId[g.code] });
  const other = await enter();
  expect((await rest(g.code, other.tagCode)).body.error?.code).toBe('ROOM_HELD');
});

it('房间又不空了放回排队、再留的：重新算 30 分钟，再提醒一次', async () => {
  // 另外两张也留着，放回来的没有别的床可留
  await hold();
  await hold();
  const g = await hold();
  expect(await remind(31)).toBe(3);
  const until = new Date(Date.now() + 3 * 3600_000).toISOString();
  expect((await act(g.code, 'maintenance', { reason: '合成：灯坏了', expectedAt: until })).status).toBe(200);
  await sweepRoomWaits({ sql: ctx.sql, config: ctx.config });
  expect((await waitOf(g.visitId))!.status).toBe('waiting');
  expect(await remind(60)).toBe(0);
  expect((await act(g.code, 'restore')).status).toBe(200);
  await sweepRoomWaits({ sql: ctx.sql, config: ctx.config });
  expect((await waitOf(g.visitId))!.status).toBe('held');
  expect(await remind(29)).toBe(0);
  expect(await remind(31)).toBe(1);
  expect(await remind(32)).toBe(0);
});

it('已经安排进去的、取消了的、客人离店的：不提醒', async () => {
  const [arranged, cancelled, left] = [await hold(), await hold(), await hold()];
  expect((await rest(arranged.code, arranged.tagCode)).status).toBe(200);
  await cancel(cancelled.id);
  await payInCash(ctx, [left.visitId]);
  expect(await remind(60)).toBe(0);
  for (const x of [arranged, cancelled, left]) expect(await told(x.id)).toEqual({});
});

it('一条提醒写不进去，不耽误别的；下一分钟补上', async () => {
  const [bad, good] = [await hold(), await hold()];
  await ctx.sql.unsafe(`
    CREATE FUNCTION test_block_notice() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '合成：这一条写不进'; END $$;
    CREATE TRIGGER test_block_notice BEFORE INSERT ON oa_notifications FOR EACH ROW WHEN (NEW.ref_type = 'room_wait_held' AND NEW.ref_id = ${Number(bad.id)}) EXECUTE FUNCTION test_block_notice()`);
  try {
    await expect(remind(31)).rejects.toThrow('合成：这一条写不进');
    expect(await told(bad.id)).toEqual({});
    expect(Object.keys(await told(good.id))).toContain('kangmei1');
  } finally {
    await ctx.sql.unsafe('DROP TRIGGER test_block_notice ON oa_notifications; DROP FUNCTION test_block_notice()');
  }
  expect(await remind(31)).toBe(1);
  expect(Object.keys(await told(bad.id))).toContain('kangmei1');
});
