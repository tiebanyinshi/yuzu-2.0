// 房费（「新房费计价」）集成用例共用的准备：足浴包房、技师、收费方案，以及用改库里的时刻模拟「过了多久」。全部是合成数据。

import { expect } from 'vitest';
import { frontdeskChecks } from '../src/server/modules/frontdesk/checks';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { RoomFeePlan } from '../src/shared/room-fees';
import type { RoomPricePlan } from '../src/shared/room-price-plan';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { addItem, addTechnician, checkinTags, seqTag } from './desk-kit';
import { api, type TestContext } from './helpers';
import { allowAllRoomMatrix, importSpaces, roomKit } from './room-kit';

/** 旧收费方案（第 3 批）：按小时 ¥88，起开 2 小时 */
const LEGACY_PLAN: RoomFeePlan = {
  mode: 'hourly',
  hourPrice: 8800,
  minHours: 2,
  graceMinutes: 10,
  autoPackage: false,
  nightPrice: null,
  packages: [],
  openAsk: 'ask',
  freeForService: true,
  corkage: false,
  capacityBlock: false,
};

export function roomFeeKit(ctx: () => TestContext) {
  const kit = roomKit(ctx);
  const { spaceId } = kit;
  const tech: Record<string, number> = {};
  let foot = 0;
  let categoryId = 0;
  let tagNo = 0;

  /** 导房间、建足疗项目与几位上了牌的技师、关掉到房核对手牌；返回足疗项目与足浴这个业态归的房型 */
  const start = async (csv: string, technicians: readonly string[] = ['01', '02', '03', '04']) => {
    await pinBusinessDayAwayFromNow(ctx());
    Object.assign(spaceId, await importSpaces(ctx(), { spaces: csv }));
    expect((await api(ctx().app, ctx().owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'F', from: 1, to: 60, width: 3, zone: 'female' })).status).toBe(200);
    foot = await addItem(ctx(), { name: '足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 });
    for (const no of technicians) tech[no] = await addTechnician(ctx(), { techNo: no, name: `技师${no}`, gender: 'female', grade: 'professional' });
    expect((await api(ctx().app, ctx().owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
    for (const id of Object.values(tech)) expect((await api(ctx().app, ctx().clerk, 'POST', `/api/clockroom/technicians/${id}/state`, { action: 'sign_in' })).status).toBe(200);
    // 开房即上钟（技师到房核对另见 room-center-v8237.test.ts）
    await kit.roomRules({ tagCheck: false });
    await allowAllRoomMatrix(ctx());
    const cats = ((await api(ctx().app, ctx().owner, 'GET', '/api/admin/room-categories')).body as RoomCategoriesAdmin).categories;
    const cat = cats.find((c) => c.active && c.businessTypes.includes('足浴'));
    expect(cat, JSON.stringify(cats.map((c) => [c.name, c.businessTypes]))).toBeTruthy();
    categoryId = cat!.id;
    return { foot, categoryId };
  };
  /** 足浴房型用旧收费方案 */
  const useLegacyPlan = async () => {
    const r = await api(ctx().app, ctx().owner, 'PUT', `/api/admin/room-categories/${categoryId}/fee-plan`, LEGACY_PLAN);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  /** 足浴房型归到「足浴包房」这一组（价格表的组头） */
  const joinFootGroup = async () => {
    const [owner] = await ctx().sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'owner'`;
    const [g] = await ctx().sql<{ id: number }[]>`INSERT INTO room_groups (name, department, created_by, updated_by) VALUES ('足浴包房', 'kangmei', ${owner!.id}, ${owner!.id}) RETURNING id`;
    await ctx().sql`UPDATE room_categories SET group_id = ${g!.id} WHERE id = ${categoryId}`;
  };
  /** 几位女宾入场 */
  const enter = (n = 1) =>
    checkinTags(
      ctx(),
      Array.from({ length: n }, () => seqTag('F', ++tagNo)),
      { zone: 'female' },
    );
  const register = async (code: string, tagCode: string, techNo: string, join = false) => {
    const r = await kit.registerRoom(code, { itemId: foot, expectedTotal: 19800, tagCode, technicianId: tech[techNo], ...(join ? { join: true } : {}) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  /** 价格表那一行设成这种收法（合成库里直接改格子；plan 为 null 时清掉，只剩旧收费方案） */
  const setPrice = async (plan: RoomPricePlan | null, revenueItem = '', id = categoryId) => {
    await ctx().sql`
      UPDATE room_category_fee_plans SET price_mode = ${plan?.mode ?? null}, free_minutes = ${plan?.freeMinutes ?? null}, plan_hour_price = ${plan?.hourPrice ?? null},
        start_price = ${plan?.startPrice ?? null}, start_hours = ${plan?.startHours ?? null}, cap_price = ${plan?.capPrice ?? null}, cap_hours = ${plan?.capHours ?? null},
        overnight_price = ${plan?.overnightPrice ?? null}, tiers = ${ctx().sql.json((plan?.tiers ?? []) as never)}, plan_grace_minutes = ${plan?.graceMinutes ?? null},
        revenue_item = ${revenueItem}
      WHERE category_id = ${id}`;
  };
  /** 开房、开始计费已经过了 minutes 分钟：登记、计费单开始与每段的时刻（按摩后计时快照里的上下钟、「还在」）、钟单一起往前挪 */
  const age = (code: string, minutes: number) =>
    ctx().sql.begin(async (tx) => {
      const ms = minutes * 60_000;
      await tx`ALTER TABLE room_registrations DISABLE TRIGGER USER`;
      await tx`UPDATE room_registrations SET opened_at = opened_at - make_interval(mins => ${minutes}) WHERE space_id = ${spaceId[code]!} AND status = 'open'`;
      await tx`ALTER TABLE room_registrations ENABLE TRIGGER USER`;
      await tx`UPDATE technician_sessions SET started_at = started_at - make_interval(mins => ${minutes}), ended_at = ended_at - make_interval(mins => ${minutes})
               WHERE space_id = ${spaceId[code]!} AND status = 'done'`;
      const rows = await tx<{ id: number; segments: Record<string, unknown>[] }[]>`SELECT id, segments FROM room_fee_runs WHERE space_id = ${spaceId[code]!} AND status = 'running'`;
      for (const r of rows) {
        const segments = r.segments.map((s) => {
          const price = s.price as { services?: { startMs: number; endMs: number | null }[]; stillHereAt?: number[] } | undefined;
          return {
            ...s,
            at: new Date(Date.parse(s.at as string) - ms).toISOString(),
            ...(price
              ? {
                  price: {
                    ...price,
                    ...(price.services ? { services: price.services.map((x) => ({ startMs: x.startMs - ms, endMs: x.endMs === null ? null : x.endMs - ms })) } : {}),
                    ...(price.stillHereAt ? { stillHereAt: price.stillHereAt.map((x) => x - ms) } : {}),
                  },
                }
              : {}),
          };
        });
        await tx`UPDATE room_fee_runs SET started_at = started_at - make_interval(mins => ${minutes}), segments = ${tx.json(segments as never)} WHERE id = ${r.id}`;
      }
    });
  /** 只把已下钟的钟往前挪（模拟下钟后过了多久） */
  const ageEnd = (code: string, minutes: number) =>
    ctx().sql`UPDATE technician_sessions SET ended_at = ended_at - make_interval(mins => ${minutes}), started_at = started_at - make_interval(mins => ${minutes})
              WHERE space_id = ${spaceId[code]!} AND status = 'done'`;
  /** 房费与账单对得上（前台自检里的那一条） */
  const roomChargesOk = async () => {
    const c = (await frontdeskChecks(ctx().sql)).find((x) => x.key === 'room_charges')!;
    expect(c.ok, c.detail).toBe(true);
  };
  return { ...kit, tech, start, useLegacyPlan, joinFootGroup, enter, register, setPrice, age, ageEnd, roomChargesOk };
}
