// 店主 2026-12-15 第 3 批 3d-3（docs/ROOM_BILLING_1215.md 第 6、10 节，FJ26、FJ45，迁移 702）：开瓶费与消费项目「不收服务费」接上数据库走一遍。
//   · 消费项目的「不收服务费」：新建、改都能勾；旧页面、商品库导入不带这一项时保持原值；店员改不了；
//   · 手牌结账：勾了的项目照价收，服务费的基数不算它（核对与结账一样），改了勾选，还没结账的单跟着变；
//   · 开瓶费：房型收费没勾「能挂开瓶费」的房挂不了（服务端按这一刻的收费方案核对），勾上以后在房态挂到房里客人的手牌，
//     原样重提同一个编号不重复挂；卡片上带「能挂开瓶费」；
//   · 自检照常通过。全部是合成数据。
// 团员结账、套餐抵掉的见 team-leave-service-fee-cx94.test.ts，桌台结账见 dining-v8139.test.ts。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { checkoutServiceFee } from '../src/shared/frontdesk-billing';
import type { RoomCategoriesAdmin, RoomHistory } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import type { RoomFeePlan } from '../src/shared/room-fees';
import type { RoomPriceTableView } from '../src/shared/room-groups';
import type { ServiceItem } from '../src/shared/types';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, setup, type TestContext } from './helpers';
import { checkinTag, seqTag, checkoutPreview, frontdeskChecksOk, addTechnician, chargeVisit } from './desk-kit';
import { allowAllRoomMatrix, roomKit, importSpaces } from './room-kit';

let ctx: TestContext;
let foot = 0;
let scrub = 0;
let baijiu = 0;
let hongjiu = 0;
let catId = 0;
let tech = 0;
const { spaceId, room } = roomKit(() => ctx);
let tagNo = 0;

const SPACES_CSV = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', 'L2,H,H203,足浴,4,合成足浴房,,合成 H203,', 'L2,P,P204,派对房,8,合成派对房,,合成 P204,'].join('\r\n');

/** 合成的房型：按小时 ¥88、起开 2 小时（收费方式与开瓶费无关）；能不能挂开瓶费按用例切换 */
const PARTY: RoomFeePlan = {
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

const items = async () => ((await api(ctx.app, ctx.owner, 'GET', '/api/catalog?all=1')).body as { items: ServiceItem[] }).items;
const itemOf = async (id: number) => (await items()).find((i) => i.id === id)!;
const saveItem = (id: number, patch: Record<string, unknown>, cookie = ctx.owner) =>
  api(ctx.app, cookie, 'PUT', `/api/items/${id}`, { name: '开瓶费·白酒', category: '开瓶费', price: 80000, ...patch });
const enter = () => checkinTag(ctx, seqTag('H', ++tagNo));
const charge = async (visitId: number, itemId: number, expectedTotal: number, quantity = 1) => {
  await chargeVisit(ctx, visitId, [{ itemId, quantity }], expectedTotal);
};
const preview = (ids: number[]) => checkoutPreview(ctx, ids);
const baseOf = async (visitId: number) => (await preview([visitId])).serviceFee!.visits.find((v) => v.visitId === visitId)!.base;
const goods = (code: string, body: Record<string, unknown>) => api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId[code]}/goods`, body);
const errOf = (r: { body: unknown }) => (r.body as { error?: { code?: string; message?: string } }).error;
const checks = () => frontdeskChecksOk(ctx);
let planVersion: number | undefined;
const plan = async (patch: Partial<RoomFeePlan>) => {
  const r = await api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${catId}/fee-plan`, { ...PARTY, ...patch, version: planVersion });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  planVersion = r.body.feePlans.find((p) => p.categoryId === catId)!.version;
};

beforeAll(async () => {
  ctx = await setup();
  await pinBusinessDayAwayFromNow(ctx);
  Object.assign(spaceId, await importSpaces(ctx, { spaces: SPACES_CSV }));
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'H', from: 1, to: 30, width: 3, zone: 'male' })).status).toBe(200);
  const add = async (body: Record<string, unknown>) => {
    const r = await api(ctx.app, ctx.owner, 'POST', '/api/items', body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return (r.body.items as ServiceItem[]).find((i) => i.name === body.name)!;
  };
  foot = (await add({ name: '足疗', category: '足疗', durationMinutes: 90, technicianRequired: true, price: 19800 })).id;
  scrub = (await add({ name: '搓澡', category: '洗浴', price: 6800 })).id;
  baijiu = (await add({ name: '开瓶费·白酒', category: '开瓶费', price: 80000, noServiceFee: true })).id;
  hongjiu = (await add({ name: '开瓶费·红酒', category: '开瓶费', price: 30000, noServiceFee: true })).id;
  tech = await addTechnician(ctx, { techNo: '01', name: '技师01', gender: 'female', grade: 'professional' });
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/technicians/rules', { enabled: true })).status).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', `/api/clockroom/technicians/${tech}/state`, { action: 'sign_in' })).status).toBe(200);
  const cur = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-center-rules')).body as RoomCenterRules;
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-center-rules', { ...cur, tagCheck: false })).status).toBe(200);
  const cats = ((await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body as RoomCategoriesAdmin).categories;
  catId = cats.find((c) => c.active && c.businessTypes.includes('足浴'))!.id;
  await plan({});
  await allowAllRoomMatrix(ctx);
});
afterAll(async () => ctx?.close());

test('开瓶费与「不收服务费」（3d-3）', async ({ step }) => {
  // 拦的缺陷：「不收服务费」存不上、旧页面或导入保存时被冲掉、店员能改
  await step('消费项目的「不收服务费」：新建、改都能勾，不带这一项的保存保持原值，店员改不了', async () => {
    expect(await itemOf(baijiu)).toMatchObject({ category: '开瓶费', noServiceFee: true });
    expect(await itemOf(scrub)).toMatchObject({ noServiceFee: false });
    // 旧页面（不带这一项）保存：保持勾着
    expect((await saveItem(baijiu, {})).status).toBe(200);
    expect((await itemOf(baijiu)).noServiceFee).toBe(true);
    expect((await saveItem(baijiu, { noServiceFee: false })).status).toBe(200);
    expect((await itemOf(baijiu)).noServiceFee).toBe(false);
    expect((await saveItem(baijiu, { noServiceFee: 'yes' })).status).toBe(400);
    expect((await saveItem(baijiu, { noServiceFee: true }, ctx.clerk)).status).toBe(403);
    expect((await saveItem(baijiu, { noServiceFee: true })).status).toBe(200);
    const [a] = await ctx.sql<{ detail: { noServiceFee?: boolean } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'item_saved' AND target_id = ${baijiu} ORDER BY id DESC LIMIT 1`;
    expect(a!.detail.noServiceFee).toBe(true);
  });

  // 拦的缺陷：开瓶费照样算进服务费（多收客人）；或核对与结账算的不一样
  await step('手牌结账：勾了的照价收，服务费不算它；改了勾选，没结账的跟着变；结账的服务费那一行与核对一致', async () => {
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { serviceFeeBp: 1000, roundOff: 'none' })).status).toBe(200);
    const { visitId } = await enter();
    await charge(visitId, scrub, 6800);
    const before = await baseOf(visitId);
    await charge(visitId, baijiu, 160000, 2);
    expect(await baseOf(visitId)).toBe(before);
    // 店主把勾去掉：还没结账的单按这一刻的勾选算
    expect((await saveItem(baijiu, { noServiceFee: false })).status).toBe(200);
    expect(await baseOf(visitId)).toBe(before + 160000);
    expect((await saveItem(baijiu, { noServiceFee: true })).status).toBe(200);
    const p = await preview([visitId]);
    expect(p.serviceFee!.visits[0]!.base).toBe(before);
    const fee = Math.round(before / 10);
    const total = p.totalAmount + fee;
    expect(checkoutServiceFee(p.serviceFee!, [{ method: 'cash', amount: total }]).amount).toBe(fee);
    // 按开瓶费也收服务费的金额确认：拒绝
    const over = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [visitId],
      expectedTotal: total + 16000,
      expectedLineDiscount: 0,
      payments: [{ method: 'cash', amount: total + 16000 }],
    });
    expect(over.status).toBe(409);
    const done = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [visitId],
      expectedTotal: total,
      expectedLineDiscount: 0,
      payments: [{ method: 'cash', amount: total }],
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const lines = await ctx.sql<{ name: string; amount: number }[]>`
      SELECT l.name, l.amount::int FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id
      WHERE v.id = ${visitId} AND l.status = 'active' AND (l.charge_kind = 'service_fee' OR l.item_id = ${baijiu}) ORDER BY l.id`;
    expect(lines).toEqual([
      { name: '开瓶费·白酒', amount: 160000 },
      { name: '服务费 10%', amount: fee },
    ]);
    await checks();
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { serviceFeeBp: 0 })).status).toBe(200);
  });

  // 拦的缺陷：没勾「能挂开瓶费」的房也能挂开瓶费（只靠页面藏按钮）；勾了的房挂不上；重提重复挂
  await step('开瓶费：房型没勾「能挂开瓶费」挂不了，勾上以后挂到房里客人的手牌，原样重提不重复挂', async () => {
    const { visitId, tagCode } = await enter();
    const reg = await api(ctx.app, ctx.clerk, 'POST', `/api/room-center/rooms/${spaceId.H203}/register`, {
      clientKey: randomUUID(),
      itemId: foot,
      tier: 'standard',
      quantity: 1,
      callType: 'designated',
      sellerNo: 'clerk',
      note: '',
      start: 'now',
      expectedTotal: 19800,
      tagCode,
      technicianId: tech,
    });
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);
    expect((await room('H203')).corkage).toBe(false);
    const body = (key: string) => ({
      clientKey: key,
      visitId,
      lines: [
        { itemId: baijiu, quantity: 1 },
        { itemId: hongjiu, quantity: 2 },
      ],
      customLines: [],
      expectedTotal: 140000,
    });
    const no = await goods('H203', body(randomUUID()));
    expect([no.status, errOf(no)?.code]).toEqual([422, 'GOODS_NOT_ALLOWED']);
    expect(errOf(no)?.message).toContain('能挂开瓶费');

    await plan({ corkage: true });
    expect((await room('H203')).corkage).toBe(true);
    const key = randomUUID();
    const ok = await goods('H203', body(key));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await goods('H203', body(key))).status).toBe(200);
    const posted = await ctx.sql<{ name: string; quantity: number; amount: number }[]>`
      SELECT l.name, l.quantity::int, l.amount::int FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id
      WHERE v.id = ${visitId} AND l.status = 'active' AND l.item_id IN (${baijiu}, ${hongjiu}) ORDER BY l.id`;
    expect(posted).toEqual([
      { name: '开瓶费·白酒', quantity: 1, amount: 80000 },
      { name: '开瓶费·红酒', quantity: 2, amount: 60000 },
    ]);
    // 合计对不上的拒绝（价格以服务端为准）
    expect((await goods('H203', { ...body(randomUUID()), expectedTotal: 100 })).status).toBe(409);
    const hist = (await api(ctx.app, ctx.clerk, 'GET', `/api/room-center/rooms/${spaceId.H203}/history`)).body as RoomHistory;
    expect(JSON.stringify(hist)).toContain('开瓶费·白酒');
    // 开瓶费以外、不在零售分类里的项目照旧拒绝
    const other = await goods('H203', { clientKey: randomUUID(), visitId, lines: [{ itemId: scrub, quantity: 1 }], customLines: [], expectedTotal: 6800 });
    expect([other.status, errOf(other)?.code]).toEqual([422, 'GOODS_NOT_ALLOWED']);
    expect(errOf(other)?.message).not.toContain('能挂开瓶费');
    await checks();
  });
});

// 试营业前排查 2026-12-31（leisure-2）：轰趴房在价格表里勾了「能挂开瓶费」照样说没勾——价格表建的行没有旧收费方式（mode 为空），
// 读开瓶费时被一起滤掉；看板也只给技师服务房这一样，轰趴房页面上没有「开瓶费」
test('轰趴房：价格表里勾了「能挂开瓶费」的能挂，没勾的照旧不能', async ({ step }) => {
  const plan = { mode: 'package', tiers: [{ hours: 6, price: 99900 }], graceMinutes: 10 };
  const more = { openAsk: 'ask', freeForService: true, corkage: false, capacityBlock: false, orderOutlets: null, revenueItem: '' };
  const table = async () => (await api<RoomPriceTableView>(ctx.app, ctx.owner, 'GET', '/api/admin/room-price-table')).body;
  const g = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/groups', {
    name: '合成轰趴房',
    department: 'leisure',
    boardTab: '',
    productCategoryCode: '',
    dispatchTechnician: false,
    businessType: '派对房',
  });
  expect(g.status, JSON.stringify(g.body)).toBe(200);
  const added = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/admin/room-price-table/rows', { groupId: g.body.id, name: '合成大轰趴房', capacity: 8, remark: '', plan, more });
  expect(added.status, JSON.stringify(added.body)).toBe(200);
  // 房间直接归进这一行（价格表「房号」那一格做的事）
  await ctx.sql`UPDATE spaces SET room_category_id = ${added.body.id} WHERE id = ${spaceId.P204!}`;
  const { visitId, tagCode } = await enter();
  const opened = await api(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: spaceId.P204, tagCode, guests: 4, tierHours: 6 });
  expect(opened.status, JSON.stringify(opened.body)).toBe(200);
  const body = (key: string) => ({ clientKey: key, visitId, lines: [{ itemId: baijiu, quantity: 1 }], customLines: [], expectedTotal: 80000 });
  const [row] = await ctx.sql<{ mode: string | null; priceMode: string }[]>`SELECT mode, price_mode FROM room_category_fee_plans WHERE category_id = ${added.body.id}`;
  expect(row).toEqual({ mode: null, priceMode: 'package' });

  await step('没勾：看板不给，挂不了', async () => {
    expect((await room('P204')).corkage).toBe(false);
    const no = await goods('P204', body(randomUUID()));
    expect([no.status, errOf(no)?.code]).toEqual([422, 'GOODS_NOT_ALLOWED']);
    expect(errOf(no)?.message).toContain('能挂开瓶费');
  });
  await step('价格表里勾上：看板给出「能挂开瓶费」，挂到主手牌', async () => {
    const r = (await table()).groups.flatMap((x) => x.rows).find((x) => x.categoryId === added.body.id)!;
    const saved = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-price-table/rows/${r.categoryId}`, {
      name: r.name,
      capacity: r.capacity,
      remark: r.remark,
      plan,
      more: { ...more, corkage: true },
      groupId: g.body.id,
      version: r.version,
      planVersion: r.planVersion,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await room('P204')).corkage).toBe(true);
    const ok = await goods('P204', body(randomUUID()));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const posted = await ctx.sql<{ name: string; quantity: number; amount: number }[]>`
      SELECT l.name, l.quantity::int, l.amount::int FROM bill_lines l JOIN visits v ON v.bill_id = l.bill_id WHERE v.id = ${visitId} AND l.item_id = ${baijiu}`;
    expect(posted).toEqual([{ name: '开瓶费·白酒', quantity: 1, amount: 80000 }]);
    await checks();
  });
});
