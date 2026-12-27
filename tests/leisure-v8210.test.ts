// 8.2.20 休闲娱乐（docs/V82220_LEISURE.md）：网吧、桌球按「基础价含时长 + 加钟」计时；价目表「娱乐价格」一键建业态、计费、台位；
// 刷手牌开单就开始计时，结束按时长挂到手牌（各自的收银项目，部门「娱乐」）。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LeisurePlan, LeisureSetupResult } from '../src/shared/leisure';
import type { PriceActivateResult, PriceCatalogOverview, PriceCatalogSet, PriceImportPreview } from '../src/shared/price-catalog';
import type { RoomCard, RoomCategoriesAdmin, RoomCenterBoard } from '../src/shared/room-center';
import { blockUsageFee, usageEstimate, type UsageBoard, type UsageDetail, type UsageRules } from '../src/shared/usages';
import type { Deps } from '../src/server/lib/context';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { couponLines } from '../src/server/modules/coupon-checkout';
import { previewCheckout } from '../src/server/modules/frontdesk/checkout';
import { runInStore } from '../src/server/lib/store-context';
import { readSnapshot } from '../src/server/db';
import { usageBoard } from '../src/server/modules/usages';
import { readNetcafeSeat } from '../src/server/modules/netcafe-seat';
import { syncLeisureTables } from '../src/server/modules/leisure';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';
import { priceSheet } from './price-workbook';
import { enterWithBill, seqTag } from './desk-kit';
import { endUsageAfter } from './usage-kit';

let ctx: TestContext;
let deps: Deps;
let tagNo = 0;

const enter = () => enterWithBill(ctx, seqTag('G', ++tagNo));
const endAfter = (u: UsageDetail, minutes: number) => endUsageAfter(ctx, u, minutes);
const linesOf = (billId: number) =>
  ctx.sql<{ name: string; quantity: number; unitPrice: number; amount: number; category: string }[]>`
    SELECT l.name, l.quantity, l.unit_price, l.amount, si.category FROM bill_lines l LEFT JOIN service_items si ON si.id = l.item_id
    WHERE l.bill_id = ${billId} AND l.status = 'active' ORDER BY l.id`;

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'G', from: 1, to: 20, width: 3, zone: 'male' })).status).toBe(200);
  // 价目表只导「娱乐价格」一张：网吧 20 台 39/2h 加钟 19.9；桌球 2 台 49/1h 没写加钟；畅玩卷按次（不计时，不建）
  const sheet = priceSheet('娱乐价格', [['合成门店'], ['类型', '数量', '价格', '备注'], ['网吧', 20, '39/2h', '加钟/19.9'], ['桌球', 2, '49/1h', ''], ['畅玩卷', '', '99', '']]);
  const xlsxBase64 = buildWorkbook([sheet]).toString('base64');
  const p = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', { fileName: 'entertainment.xlsx', xlsxBase64, sheet: 'entertainment' })).body;
  expect(p.issues.filter((i: { level: string }) => i.level === 'error')).toEqual([]);
  const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', {
    fileName: 'entertainment.xlsx',
    xlsxBase64,
    sheet: 'entertainment',
    previewDigest: p.digest,
    opKey: randomUUID(),
  });
  expect(imp.status, JSON.stringify(imp.body)).toBe(201);
  const ov = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/price-catalog')).body as PriceCatalogOverview;
  // 店总切换生效（有「管理价目」、没有「系统设置」）：价目表照常生效，台位不自动建（店主 2026-12-11，改的是开单即占用的规则），下面「一键建」照旧
  await createStaff(ctx.sql, { username: 'boss', displayName: '店总', role: 'store_manager', password: PASSWORD, mustChangePassword: false });
  const act = await api<PriceActivateResult>(ctx.app, await login(ctx.app, 'boss'), 'POST', '/api/admin/price-catalog/activate', {
    draftId: ov.draft!.id,
    opKey: randomUUID(),
    countReason: '用例：只有娱乐价格',
  });
  expect(act.status, JSON.stringify(act.body)).toBe(200);
  expect(act.body.active?.id).toBe(ov.draft!.id);
  expect(act.body.leisure?.skippedAll).toContain('系统设置');
  expect(act.body.leisure?.created).toEqual([]);
  expect((await ctx.sql`SELECT 1 FROM spaces WHERE code = 'NB01'`).length).toBe(0);
});
afterAll(async () => ctx?.close());

describe('基础价 + 加钟', () => {
  it('起步以内只收基础价；之后每个计费单位（不足按一个）收加钟价；估算与说明跟着走', () => {
    const p = { minMinutes: 120, stepMinutes: 60 };
    expect(blockUsageFee(0, p, 3900, 1990)).toMatchObject({ extraSteps: 0, amount: 3900, chargedMinutes: 120 });
    expect(blockUsageFee(120, p, 3900, 1990)).toMatchObject({ extraSteps: 0, amount: 3900 });
    expect(blockUsageFee(121, p, 3900, 1990)).toMatchObject({ extraSteps: 1, amount: 5890, chargedMinutes: 180 });
    expect(blockUsageFee(185, p, 3900, 1990)).toMatchObject({ extraSteps: 2, extraAmount: 3980, amount: 7880 });
    expect(usageEstimate(185, { hourPrice: 3900, minMinutes: 120, stepMinutes: 60, openFee: 0, extraPrice: 1990 })).toBe(7880);
    // 旧的每小时价照旧
    expect(usageEstimate(90, { hourPrice: 6000, minMinutes: 60, stepMinutes: 30, openFee: 0 })).toBe(9000);
  });
});

describe('按价目表一键建', () => {
  it('列出按时长收费的娱乐；建业态、计费、台位；再建不重复；只有后台设置权限能建', async () => {
    const plan = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/leisure/plan')).body as LeisurePlan;
    expect(plan.rows.map((r) => r.name)).toEqual(['网吧', '桌球']);
    expect(plan.rows[0]).toMatchObject({ basePrice: 3900, minMinutes: 120, extraPrice: 1990, stepMinutes: 60, extraGuessed: false, units: 20, existing: 0, prefix: 'NB', problem: null });
    expect(plan.rows[0]!.itemId).not.toBeNull();
    // 桌球没写加钟：按基础价折算每小时
    expect(plan.rows[1]).toMatchObject({ basePrice: 4900, minMinutes: 60, extraPrice: 4900, extraGuessed: true, units: 2, prefix: 'ZQ' });
    const floorId = plan.floors[0]!.id;
    const body = {
      floorId,
      types: [
        { name: '网吧', prefix: 'NB' },
        { name: '桌球', prefix: 'ZQ' },
      ],
    };
    expect((await api(ctx.app, ctx.clerk, 'POST', '/api/admin/leisure/setup', body)).status).toBe(403);
    // 一种业态只能是房间或台位（店主 2026-12-10）：网吧还在一个在用的房型里时，一键建拒绝、什么都不建；停用那个房型以后照常
    const cat = await api(ctx.app, ctx.owner, 'POST', '/api/admin/room-categories', { name: '网吧房', source: 'party', businessTypes: ['网吧'], sortOrder: 9000 });
    expect(cat.status, JSON.stringify(cat.body)).toBe(200);
    const blocked = await api(ctx.app, ctx.owner, 'POST', '/api/admin/leisure/setup', body);
    expect(blocked.status, JSON.stringify(blocked.body)).toBe(409);
    expect(blocked.body.error.code).toBe('TABLE_TYPE_IN_CATEGORY');
    expect(blocked.body.error.message).toContain('网吧房');
    expect((await ctx.sql`SELECT 1 FROM spaces WHERE code = 'NB01'`).length).toBe(0);
    const c = (cat.body as RoomCategoriesAdmin).categories.find((x) => x.name === '网吧房')!;
    const off = await api(ctx.app, ctx.owner, 'PUT', `/api/admin/room-categories/${c.id}`, {
      name: c.name,
      source: c.source,
      businessTypes: c.businessTypes,
      sortOrder: c.sortOrder,
      active: false,
      version: c.version,
    });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    const r = await api<LeisureSetupResult>(ctx.app, ctx.owner, 'POST', '/api/admin/leisure/setup', body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.created).toHaveLength(22);
    expect(r.body.created.slice(0, 2)).toEqual(['NB01', 'NB02']);
    const rules = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body as UsageRules;
    expect(rules.businessTypes).toEqual(expect.arrayContaining(['网吧', '桌球']));
    expect(rules.leisureTypes).toEqual(['网吧', '桌球']);
    expect(rules.pricing['网吧']).toMatchObject({ feeItemId: plan.rows[0]!.itemId, minMinutes: 120, stepMinutes: 60, extraPrice: 1990, openFeeItemId: null });
    // 再建一次：台位都有了，不重复
    const again = await api<LeisureSetupResult>(ctx.app, ctx.owner, 'POST', '/api/admin/leisure/setup', body);
    expect(again.body.created).toEqual([]);
    // 前缀一样的拒绝
    expect(
      (
        await api(ctx.app, ctx.owner, 'POST', '/api/admin/leisure/setup', {
          floorId,
          types: [
            { name: '网吧', prefix: 'NB' },
            { name: '桌球', prefix: 'NB' },
          ],
        })
      ).status,
    ).toBe(400);
    const board = (await api(ctx.app, ctx.clerk, 'GET', '/api/usages/board')).body as UsageBoard;
    expect(board.leisureTypes).toEqual(['网吧', '桌球']);
    expect(board.spaces.filter((s) => s.businessType === '网吧')).toHaveLength(20);
    expect(board.spaces.find((s) => s.code === 'NB01')!.pricing).toMatchObject({ hourPrice: 3900, extraPrice: 1990 });
  });
});

describe('台位不是房间（店主 2026-12-10）', () => {
  it('房态接口把台位单独列在 tables：不进 rooms、房型页签与总数；后台不提醒「还没归到房型」、给出台位的业态', async () => {
    const rc = (await api(ctx.app, ctx.clerk, 'GET', '/api/room-center')).body as RoomCenterBoard;
    const isTable = (r: RoomCard) => r.businessType === '网吧' || r.businessType === '桌球';
    expect(rc.rooms.filter(isTable)).toEqual([]);
    expect(rc.tables).toHaveLength(22);
    expect(rc.tables.every(isTable)).toBe(true);
    expect(rc.tables.find((r) => r.code === 'NB01')).toMatchObject({ kind: 'party', status: 'free', usagePriced: true });
    expect(rc.total.total).toBe(rc.rooms.length);
    expect(rc.categories.reduce((n, c) => n + c.counts.total, 0)).toBeLessThanOrEqual(rc.rooms.length);
    const admin = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories')).body as RoomCategoriesAdmin;
    expect(admin.tableTypes).toEqual(['网吧', '桌球']);
    expect(admin.unmapped).not.toContain('网吧');
    expect(admin.unmapped).not.toContain('桌球');
  });
});

describe('刷手牌计时', () => {
  it('开单就计时；结束按基础价 + 加钟挂到手牌（部门「娱乐」）；没超过起步只收基础价', async () => {
    const board = (await api(ctx.app, ctx.clerk, 'GET', '/api/usages/board')).body as UsageBoard;
    const sid = (code: string) => board.spaces.find((s) => s.code === code)!.id;
    const g = await enter();
    const open = await api<UsageDetail>(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: sid('NB01'), tagCode: g.tagCode });
    expect(open.status, JSON.stringify(open.body)).toBe(200);
    // 只有绑定过电脑的休闲业态带电脑状态，不把报到资料、本机来源和凭据发到看板。
    expect(board.spaces.find((s) => s.code === 'NB01')).not.toHaveProperty('machine');
    await ctx.sql.begin(async (tx) => {
      await tx`INSERT INTO netcafe_machines (mac, hostname, space_id, bound_by, bound_at, last_seen_at, last_state, last_ip, boot_key_hash)
        VALUES ('020000000001', 'NB01', ${sid('NB01')}, ${ctx.ownerId}, now(), now() - interval '10 minutes', 'active', '127.0.0.1', repeat('a', 64))`;
    });
    const machines = await usageBoard(ctx.sql);
    const nb = machines.spaces.find((s) => s.code === 'NB01')!;
    expect(nb.machine).toBe('active_offline');
    expect(Object.keys(nb).sort()).toEqual([...Object.keys(board.spaces.find((s) => s.code === 'NB01')!), 'machine'].sort());
    expect(machines.spaces.find((s) => s.code === 'NB02')?.machine).toBe('unbound');
    expect(machines.spaces.filter((s) => s.businessType === '桌球').map((s) => s.machine)).toEqual([undefined, undefined]);
    // 收银台结账框的「房费约」也按基础价 + 加钟估（8.3.72：原来按每小时价算成 4 × ¥39 = ¥156）
    const at185 = new Date(new Date(open.body.openedAt).getTime() + 185 * 60_000);
    expect((await previewCheckout(deps, [g.visitId], at185)).usages).toEqual([expect.objectContaining({ spaceCode: 'NB01', priced: true, minutes: 185, estimate: 7880 })]);
    // 网吧 N1：在同一时刻，绑定电脑、结账预览、真实挂账必须一致。另一台空闲，不能读到本台客人的信息。
    const poll = (id: number | null) => readSnapshot(ctx.sql, (tx) => readNetcafeSeat(tx, id, at185));
    expect(await poll(null)).toEqual({ status: 'unbound', serverTime: at185.toISOString() });
    expect(await poll(sid('NB02'))).toEqual({ status: 'locked', spaceCode: 'NB02', serverTime: at185.toISOString() });
    expect(await runInStore(2, () => poll(sid('NB01')))).toEqual({ status: 'unbound', serverTime: at185.toISOString() });
    const playing = await poll(sid('NB01'));
    expect(playing).toMatchObject({ status: 'active', usageId: open.body.id, tagCode: g.tagCode, minutes: 185, estimate: 7880 });
    const endKey = randomUUID();
    const done = await endUsageAfter(ctx, open.body, 185, endKey);
    expect((await endUsageAfter(ctx, open.body, 185, endKey)).fee).toEqual(done.fee);
    expect(await poll(sid('NB01'))).toEqual({ status: 'locked', spaceCode: 'NB01', serverTime: at185.toISOString() });
    expect(done.fee).toEqual({ amount: 7880, chargedMinutes: 240, openFee: 0 });
    expect(await linesOf(g.billId)).toEqual([
      { name: '网吧 NB01 2 小时', quantity: 1, unitPrice: 3900, amount: 3900, category: '娱乐' },
      { name: '网吧 NB01 加钟（每 60 分钟）', quantity: 2, unitPrice: 1990, amount: 3980, category: '娱乐' },
    ]);
    const kinds = await ctx.sql<{ kind: string }[]>`SELECT kind FROM space_usage_charges WHERE usage_id = ${open.body.id} ORDER BY kind`;
    expect(kinds.map((k) => k.kind)).toEqual(['extra', 'fee']);
    // Codex 审查（P1）：休闲娱乐的基础价也记成 fee，但周一至周四不打包房房费折扣（只认派对房房费）——结束在周二或周三
    const k = await enter();
    const mid = await api<UsageDetail>(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: sid('NB02'), tagCode: k.tagCode });
    expect(mid.status, JSON.stringify(mid.body)).toBe(200);
    const shDay = (t: number) => new Date(t + 8 * 3_600_000).getUTCDay();
    let days = 1;
    while (![2, 3].includes(shDay(new Date(mid.body.openedAt).getTime() + days * 86_400_000))) days += 1;
    await endAfter(mid.body, days * 1440);
    const cl = await couponLines(ctx.sql, [k.billId]);
    const [dow] = await ctx.sql<{ d: number }[]>`SELECT extract(isodow FROM business_date)::int AS d FROM bill_lines WHERE bill_id = ${k.billId} LIMIT 1`;
    expect([1, 2, 3, 4]).toContain(Number(dow!.d));
    expect(cl.map((l) => [l.usageCharge, l.partyRoomDay])).toEqual([
      ['fee', false],
      ['extra', false],
    ]);

    const h = await enter();
    const short = await api<UsageDetail>(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: sid('ZQ01'), tagCode: h.tagCode });
    expect(short.status, JSON.stringify(short.body)).toBe(200);
    expect((await endAfter(short.body, 30)).fee).toEqual({ amount: 4900, chargedMinutes: 60, openFee: 0 });
    expect((await linesOf(h.billId)).map((l) => [l.name, l.amount])).toEqual([['桌球 ZQ01 1 小时', 4900]]);
  });
});

describe('一张手牌只开一台（8.3.47 休1，店主按原型）', () => {
  it('开着一台的再开别的台被拒（写那一台）；两台电脑同时开只成一张；结束了能开下一台；不在休闲娱乐业态里的不管', async () => {
    const board = (await api(ctx.app, ctx.clerk, 'GET', '/api/usages/board')).body as UsageBoard;
    const sid = (code: string) => board.spaces.find((s) => s.code === code)!.id;
    const openOn = (code: string, tagCode: string) => api<UsageDetail>(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: sid(code), tagCode });
    const g = await enter();
    const first = await openOn('NB03', g.tagCode);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const again = await openOn('NB04', g.tagCode);
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ error: { code: 'TAG_USAGE_OPEN', details: { spaceCode: 'NB03', usageNo: first.body.usageNo } } });
    expect((again.body as unknown as { error: { message: string } }).error.message).toContain('NB03');
    // 桌球也是休闲娱乐的业态：一样拦
    expect((await openOn('ZQ02', g.tagCode)).body).toMatchObject({ error: { code: 'TAG_USAGE_OPEN' } });
    // 两台电脑同时给同一张牌开两台：只成一张
    const h = await enter();
    const both = await Promise.all([openOn('NB05', h.tagCode), openOn('NB06', h.tagCode)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.body).toMatchObject({ error: { code: 'TAG_USAGE_OPEN' } });
    expect((await ctx.sql`SELECT 1 FROM space_usages WHERE visit_id = ${h.visitId} AND status = 'open'`).length).toBe(1);
    // 结束了那一台就能开下一台
    await endAfter(first.body, 30);
    expect((await openOn('NB04', g.tagCode)).status).toBe(200);
    // 后台只把网吧放在休闲娱乐页上：桌球不算，开着网吧的照样能开桌球
    const rules = (await api<UsageRules>(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body;
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', { ...rules, leisureTypes: ['网吧'] })).status).toBe(200);
    try {
      expect((await openOn('ZQ02', g.tagCode)).status).toBe(200);
    } finally {
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', rules)).status).toBe(200);
    }
  });
});

describe('价目表切换生效只设台位计费（店主 2026-12-11；2026-12-13 起不建台位）', () => {
  it('只追加：原来有的不动、只加新的；「其他备注」的设备号照记；切换生效不建台位，台账里有了台位的业态才设计费，再做一遍不写', async () => {
    // 新模版：类型、数量、价格、备注、其他备注。网吧原来就有（这里写了别的价，只追加时不动）；PS5 按设备号（号里多打了空格），乒乓球没写设备号按数量
    const sheet = priceSheet('娱乐价格', [
      ['合成门店'],
      ['类型', '数量', '价格', '备注', '其他备注'],
      ['网吧', 20, '59/2h', '加钟/29.9', null],
      ['PS5游戏机', 3, '39/2h', '加钟/19.9', '设备号：PS01～P S03'],
      ['乒乓球', 1, '39/2h', '加钟/19.9', null],
    ]);
    const xlsxBase64 = buildWorkbook([sheet]).toString('base64');
    const body = { fileName: 'entertainment-append.xlsx', xlsxBase64, sheet: 'entertainment' };
    const p = (await api<PriceImportPreview & { digest: string }>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', { ...body, mode: 'append' })).body;
    expect(p.errorCount).toBe(0);
    expect(p.append).toMatchObject({ added: 2, existing: ['网吧'] });
    expect(p.entries.find((e) => e.name === 'PS5游戏机')!.roomNumbers).toEqual(['PS01', 'PS02', 'PS03']);
    // 预览时选的只追加，导入时换成以新表为准：摘要对不上，拒绝
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { ...body, mode: 'replace', previewDigest: p.digest, opKey: randomUUID() })).status).toBe(422);
    const imp = await api<PriceCatalogSet>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { ...body, mode: 'append', previewDigest: p.digest, opKey: randomUUID() });
    expect(imp.status, JSON.stringify(imp.body)).toBe(201);
    const ent = imp.body.entries.filter((e) => e.sheet === 'entertainment' && e.active);
    expect(ent.map((e) => e.name)).toEqual(['网吧', '桌球', '畅玩卷', 'PS5游戏机', '乒乓球']);
    expect(ent.find((e) => e.name === '网吧')).toMatchObject({ priceCents: 3900, extraPriceCents: 1990 });
    expect(imp.body.title).toContain('追加');

    // 新表里全是原来有的：没有要追加的，拒绝（不生成一份一样的草稿）
    const same = buildWorkbook([priceSheet('娱乐价格', [['合成门店'], ['类型', '数量', '价格', '备注'], ['网吧', 20, '39/2h', '加钟/19.9']])]).toString('base64');
    const sameBody = { fileName: 'same.xlsx', xlsxBase64: same, sheet: 'entertainment', mode: 'append' };
    const sp = (await api<PriceImportPreview & { digest: string }>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', sameBody)).body;
    expect(sp.append).toMatchObject({ added: 0, existing: ['网吧'] });
    const none = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { ...sameBody, previewDigest: sp.digest, opKey: randomUUID() });
    expect(none.status).toBe(422);
    expect(none.body.error.code).toBe('IMPORT_NOTHING');

    // 店主切换生效（店主 2026-12-13 起价目表只管价格，TZ2、TZ12）：台账里还没有 PS5、乒乓球的台位，不建、计费也不设，写明到「房间 → 导入导出」导入《台位与价格》（第 4 批以前是《娱乐设备》，FJ25）；
    // 网吧、桌球原来就是台位、计费一样，不动
    const spacesBefore = (await ctx.sql`SELECT count(*)::int AS n FROM spaces`)[0]!.n;
    const act = await api<PriceActivateResult>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/activate', { draftId: imp.body.id, opKey: randomUUID(), countReason: '用例：只有娱乐价格' });
    expect(act.status, JSON.stringify(act.body)).toBe(200);
    expect(act.body.leisure).toMatchObject({ skippedAll: null, types: [], created: [] });
    expect(act.body.leisure!.blocked.map((b) => b.name).sort()).toEqual(['PS5游戏机', '乒乓球'].sort());
    // 拦的缺陷：《娱乐设备》不收了（FJ25），提示还叫门店去导它
    expect(act.body.leisure!.blocked[0]!.reason).toContain('导入《台位与价格》（台位类型写「');
    expect((await ctx.sql`SELECT count(*)::int AS n FROM spaces`)[0]!.n).toBe(spacesBefore);
    const rules = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body as UsageRules;
    expect(rules.leisureTypes).not.toContain('PS5游戏机');

    // 台账里有了 PS5 的台位（导入《台位与价格》建的，见 tests/space-import.test.ts）以后，对一遍只设计费、不建台位
    const floor = (await ctx.sql<{ id: number }[]>`SELECT id FROM floors WHERE active ORDER BY sort_order, code LIMIT 1`)[0]!.id;
    await ctx.sql`INSERT INTO spaces (code, floor_id, business_type, capacity, display_name) VALUES ('PS01', ${floor}, 'PS5游戏机', 1, 'PS5游戏机 PS01')`;
    const owner = { actor: { id: ctx.ownerId, username: 'owner', displayName: '测试店主', role: 'owner' as const, duties: [], mustChangePassword: false } };
    const priced = await syncLeisureTables(deps, owner, { pricingOnly: true });
    expect(priced).toMatchObject({ types: ['PS5游戏机'], created: [], skippedAll: null });
    expect(priced.blocked.map((b) => b.name)).toEqual(['乒乓球']);
    const after = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body as UsageRules;
    expect(after.leisureTypes).toEqual(expect.arrayContaining(['网吧', '桌球', 'PS5游戏机']));
    expect(after.pricing['PS5游戏机']).toMatchObject({ minMinutes: 120, stepMinutes: 60, extraPrice: 1990 });
    expect((await ctx.sql`SELECT count(*)::int AS n FROM spaces WHERE business_type = 'PS5游戏机'`)[0]!.n).toBe(1);
    // 房态的「台位」里出来（休闲娱乐板块）
    const rc = (await api(ctx.app, ctx.owner, 'GET', '/api/room-center')).body as RoomCenterBoard;
    expect(rc.tables.map((t) => t.code)).toContain('PS01');

    // 再做一遍：什么都不写
    const settings = await ctx.sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'settings_updated'`;
    const again = await syncLeisureTables(deps, owner, { pricingOnly: true });
    expect(again).toMatchObject({ types: [], created: [], skippedAll: null });
    expect((await ctx.sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'settings_updated'`)[0]!.n).toBe(settings[0]!.n);
  });
});
