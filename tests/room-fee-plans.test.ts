// 店主 2026-12-15 第 2 批（docs/ROOM_BILLING_1215.md 第 3.2 节，迁移 688）：房型的收费方案接上数据库走一遍：
//   · 第一次设不带版本号、再改带看到的版本号，对不上拒绝；每类房间只能选对应的收费方式，几样数字按 @shared/room-fees 核对；
//   · 只有能管房型的岗位能改；房型不存在、已删除的拒绝；存不了的一样都没存上；
//   · 后台房型接口带上收费方案（价格总览、房型详情用）；改前、改后记进操作记录，后台首页「最近改动」看得到一句话。
// 全部是合成数据。

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { RoomFeePlan } from '../src/shared/room-fees';
import { api, setup, type TestContext, errCode as code } from './helpers';

let ctx: TestContext;
let foot = 0;
let party = 0;
let hotel = 0;
let hall = 0;

const admin = async () => (await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body;
const put = (id: number, body: Partial<RoomFeePlan> & { version?: number }, cookie = ctx.owner) => api<RoomCategoriesAdmin>(ctx.app, cookie, 'PUT', `/api/admin/room-categories/${id}/fee-plan`, body);

const base: RoomFeePlan = {
  mode: 'none',
  hourPrice: null,
  minHours: 0,
  graceMinutes: 10,
  autoPackage: false,
  nightPrice: null,
  packages: [],
  openAsk: 'ask',
  freeForService: true,
  corkage: false,
  capacityBlock: false,
};
const hourly: RoomFeePlan = { ...base, mode: 'hourly', hourPrice: 8800, minHours: 2, autoPackage: true, packages: [{ hours: 12, price: 69900 }] };

beforeAll(async () => {
  ctx = await setup();
  const cats = (await admin()).categories;
  const id = (name: string) => cats.find((c) => c.name === name)!.id;
  foot = id('足浴房');
  party = id('派对房');
  hotel = id('客房');
  hall = id('休息大厅');
});
afterAll(async () => ctx?.close());

describe('房型的收费方案', () => {
  it('第一次设、再改要带版本号；对不上拒绝；接口带上收费方案；改前改后留痕', async () => {
    expect((await admin()).feePlans).toEqual([]);
    expect((await put(foot, hourly, ctx.clerk)).status).toBe(403);
    // 第一次设带了版本号：当成别人已经设过（看到的是旧的）
    const early = await put(foot, { ...hourly, version: 1 });
    expect([early.status, code(early)]).toEqual([409, 'FEE_PLAN_STALE']);

    const first = await put(foot, hourly);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const plan = first.body.feePlans.find((p) => p.categoryId === foot)!;
    expect(plan).toMatchObject({ ...hourly, version: 1, updatedByName: expect.any(String) });

    // 没带版本号（以为还没设）、带了旧版本号都拒绝
    const again = await put(foot, hourly);
    expect([again.status, code(again)]).toEqual([409, 'FEE_PLAN_STALE']);
    const raised = { ...hourly, hourPrice: 9800, packages: [{ hours: 12, price: 79900 }] };
    const second = await put(foot, { ...raised, version: 1 });
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    expect(second.body.feePlans.find((p) => p.categoryId === foot)).toMatchObject({ hourPrice: 9800, version: 2 });
    const stale = await put(foot, { ...hourly, version: 1 });
    expect([stale.status, code(stale)]).toEqual([409, 'FEE_PLAN_STALE']);
    expect((await admin()).feePlans.find((p) => p.categoryId === foot)).toMatchObject({ hourPrice: 9800, version: 2 });

    const audit = await ctx.sql<{ detail: { name: string; summary: string; before: RoomFeePlan | null; after: RoomFeePlan } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'room_fee_plan' AND target_id = ${String(foot)} ORDER BY id`;
    expect(audit.map((a) => a.detail.before?.hourPrice ?? null)).toEqual([null, 8800]);
    expect(audit.map((a) => a.detail.after.hourPrice)).toEqual([8800, 9800]);
    expect(audit[1]!.detail.summary).toBe('房型「足浴房」收费：按小时 ¥88，起开 2 小时；12 小时 ¥699 满额转 → 按小时 ¥98，起开 2 小时；12 小时 ¥799 满额转');
    const overview = (await api<{ recentChanges: { action: string; summary: string }[] | null }>(ctx.app, ctx.owner, 'GET', '/api/admin/overview')).body;
    expect(overview.recentChanges?.find((c) => c.action === 'room_fee_plan')?.summary).toBe(audit[1]!.detail.summary);
  });

  it('每类房间只能选对应的收费方式；几样数字不对拒绝，一样都没存上', async () => {
    const reject = async (id: number, body: RoomFeePlan, status = 422) => {
      const r = await put(id, body);
      expect(r.status, JSON.stringify(r.body)).toBe(status);
      return code(r);
    };
    // 客房只有过夜 + 钟点；休息大厅不收房费；只卖套餐只给开房计时房
    expect(await reject(hotel, hourly)).toBe('FEE_PLAN_INVALID');
    expect(await reject(hall, hourly)).toBe('FEE_PLAN_INVALID');
    expect(await reject(foot, { ...base, mode: 'package', packages: [{ hours: 6, price: 99900 }] })).toBe('FEE_PLAN_INVALID');
    // 按小时没填价、满额转没有套餐、套餐越长越便宜、同样的小时数两档、只卖套餐一档都没有
    expect(await reject(party, { ...hourly, hourPrice: null })).toBe('FEE_PLAN_INVALID');
    expect(await reject(party, { ...hourly, packages: [] })).toBe('FEE_PLAN_INVALID');
    expect(
      await reject(party, {
        ...base,
        mode: 'package',
        packages: [
          { hours: 6, price: 99900 },
          { hours: 12, price: 89900 },
        ],
      }),
    ).toBe('FEE_PLAN_INVALID');
    expect(
      await reject(party, {
        ...base,
        mode: 'package',
        packages: [
          { hours: 6, price: 99900 },
          { hours: 6, price: 109900 },
        ],
      }),
    ).toBe('FEE_PLAN_INVALID');
    expect(await reject(party, { ...base, mode: 'package' })).toBe('FEE_PLAN_INVALID');
    // 金额不是整数分、超过 10 万元；起开超过 24 小时
    expect(await reject(party, { ...hourly, hourPrice: 88.5 }, 400)).toBeDefined();
    expect(await reject(party, { ...hourly, hourPrice: 10_000_001 })).toBe('FEE_PLAN_INVALID');
    expect(await reject(party, { ...hourly, minHours: 25 })).toBe('FEE_PLAN_INVALID');
    expect((await put(999999, hourly)).status).toBe(404);
    expect((await admin()).feePlans.map((p) => p.categoryId)).toEqual([foot]);

    // 只卖套餐：几档填的先后不要紧，存的按小时数排好
    const pkg = await put(party, {
      ...base,
      mode: 'package',
      corkage: true,
      packages: [
        { hours: 12, price: 159900 },
        { hours: 6, price: 99900 },
      ],
    });
    expect(pkg.status, JSON.stringify(pkg.body)).toBe(200);
    expect(pkg.body.feePlans.find((p) => p.categoryId === party)?.packages).toEqual([
      { hours: 6, price: 99900 },
      { hours: 12, price: 159900 },
    ]);
    const night = await put(hotel, { ...base, mode: 'hotel', nightPrice: 59900, graceMinutes: 15, packages: [{ hours: 3, price: 39900 }] });
    expect(night.status, JSON.stringify(night.body)).toBe(200);
    expect((await put(hall, base)).status).toBe(200);
  });

  it('删掉的房型不能再设', async () => {
    const created = await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'POST', '/api/admin/room-categories', { name: '合成试用房', source: 'party', businessTypes: [], active: false });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const c = created.body.categories.find((x) => x.name === '合成试用房')!;
    const gone = await api(ctx.app, ctx.owner, 'POST', '/api/admin/room-categories/delete', { categories: [{ id: c.id, version: c.version }] });
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
    expect((await put(c.id, hourly)).status).toBe(404);
  });
});
