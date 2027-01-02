// 询价定标的家数只数有凭据的报价（店主 2027-01-02，JD6，docs/ERP_PURCHASING.md 第 6 节）：供应商自己在报价链接里报的，或采购登记时附了报价截图的。
// 拦三件事：采购自己补登一家没凭据的凑够家数就能定标；没凭据时负责人反而定不了标，或被逼着标「单一来源」；报价截图挂到别家、被看不到单价的人看到。
// 不能误伤：两家都从链接报的、升级前已经定标的、家数设成别的数、供应商在链接里重报、旧页面不带截图的重提。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { todayIn } from '../src/server/modules/inventory/common';
import { createStaff } from '../src/server/modules/staff';
import { seedInventoryDemo } from '../src/server/seed-inventory';
import { awardGate, type SourcingEvent } from '../src/shared/purchasing';
import { quoteImage } from './erp-kit';
import { api, login, milli as q, PASSWORD, setup, type TestContext } from './helpers';
import { test } from './steps';

type Ref = { id: number; name: string };
let ctx: TestContext, today: string;
/** 采购、负责人（只有「负责人确认」）、库管（看不到单价） */
let buyer: string, lead: string, keeper: string;
let a: Ref, b: Ref, c: Ref, mat: Ref;

const at = (ev: { id: number }) => `/api/purchase-sourcing/${ev.id}`;
const open = async (title: string): Promise<SourcingEvent> => {
  const r = await api(ctx.app, buyer, 'POST', '/api/purchase-sourcing', { clientKey: randomUUID(), title, needBy: today, lines: [{ materialId: mat.id, purchaseQtyMilli: q(20) }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.event;
};
const read = async (ev: { id: number }, cookie = buyer): Promise<SourcingEvent> => (await api(ctx.app, cookie, 'GET', at(ev))).body;
const quoteOf = (ev: SourcingEvent, s: Ref) => ev.quotes.find((x) => x.supplier.id === s.id && x.status === 'active')!;
const quoteBody = (ev: SourcingEvent, s: Ref, priceCents: number, more: Record<string, unknown> = {}) => ({
  clientKey: randomUUID(),
  payTerms: '月结 30 天',
  supplierId: s.id,
  prices: [{ lineId: ev.lines[0]!.id, priceCents }],
  ...more,
});
/** 采购登记一家的报价 */
const quote = (ev: SourcingEvent, s: Ref, priceCents: number, more: Record<string, unknown> = {}) => api(ctx.app, buyer, 'POST', `${at(ev)}/quotes`, quoteBody(ev, s, priceCents, more));
const registered = async (ev: SourcingEvent, s: Ref, priceCents: number, more: Record<string, unknown> = {}) => {
  const r = await quote(ev, s, priceCents, more);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return quoteOf(r.body, s);
};
/** 供应商自己在报价链接里报 */
const viaLink = async (ev: SourcingEvent, s: Ref, priceCents: number) => {
  const made = await api(ctx.app, buyer, 'POST', `${at(ev)}/supplier-links`, { supplierId: s.id });
  const r = await ctx.app.inject({
    method: 'POST',
    url: `/api/public/supplier/${made.body.token}/reply`,
    payload: { clientKey: randomUUID(), name: '王经理', prices: [{ lineId: ev.lines[0]!.id, priceCents }], freightCents: 0, payTerms: '月结 30 天' },
  });
  expect(r.statusCode, r.body).toBe(200);
};
const award = (cookie: string, ev: { id: number }, x: { id: number }, more: Record<string, unknown> = {}) =>
  api(ctx.app, cookie, 'POST', `${at(ev)}/award`, { quoteId: x.id, reason: '综合到价最低', ...more });
const attach = (x: { id: number }, imageIds: number[], cookie = buyer) => api(ctx.app, cookie, 'POST', `/api/purchase-sourcing/quotes/${x.id}/images`, { imageIds });
const minQuotes = async (n: number) => {
  const r = await api(ctx.app, ctx.owner, 'PUT', '/api/inventory/purchase-rules', { minQuotes: n });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};

beforeAll(async () => {
  ctx = await setup();
  today = todayIn(ctx.config.timezone);
  expect((await seedInventoryDemo(ctx.sql, ctx.config)).skipped).toBe(false);
  buyer = await login(ctx.app, 'zhouyi', 'yuzu2026');
  keeper = await login(ctx.app, 'lixiao', 'yuzu2026');
  await createStaff(ctx.sql, { username: 'lead', displayName: '负责人', role: 'backoffice', duties: ['approve'], password: PASSWORD, mustChangePassword: false });
  lead = await login(ctx.app, 'lead');
  const suppliers = (await api(ctx.app, ctx.owner, 'GET', '/api/inventory/suppliers?all=1')).body as (Ref & { code: string })[];
  const supplier = (code: string): Ref => suppliers.find((s) => s.code === code)!;
  [a, b, c] = [supplier('S001'), supplier('S002'), supplier('S003')];
  mat = ((await api(ctx.app, ctx.owner, 'GET', '/api/inventory/materials?all=1')).body as (Ref & { code: string })[]).find((m) => m.code === 'M016')!;
}, 120_000);
afterAll(async () => ctx.close());

test('家数只数有凭据的报价：不够的由负责人定标', async ({ step }) => {
  await step('两家都是采购登记、都没有截图：采购定不了标，提示写清是哪几家和两条路；负责人直接定标，不用标单一来源，记录里写明哪几份没有截图', async () => {
    const ev = await open('两家都没有截图');
    const qa = await registered(ev, a, 45_000);
    await registered(ev, b, 46_000);
    const denied = await award(buyer, ev, qa);
    expect([denied.status, denied.body.error?.code]).toEqual([422, 'QUOTES_NO_PROOF']);
    expect(denied.body.error.message).toContain(a.name);
    expect(denied.body.error.message).toContain(b.name);
    expect(denied.body.error.message).toContain('补附报价截图');
    expect(denied.body.error.message).toContain('请负责人');
    expect((await read(ev)).status).toBe('open');
    // 标了单一来源也一样要负责人：采购不能靠勾一下绕过去
    expect((await award(buyer, ev, qa, { singleSource: true })).body.error.code).toBe('QUOTES_NO_PROOF');
    const done = await award(lead, ev, qa);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ status: 'awarded', awardedQuoteId: qa.id, singleSource: false, awardedByName: '负责人' });
    const [log] = await ctx.sql<{ detail: { noProof: string[] } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'sourcing_doc' AND target_type = 'sourcing_event' AND target_id = ${String(ev.id)} AND detail->>'action' = 'award'`;
    expect(log!.detail.noProof.sort()).toEqual([a.name, b.name].sort());
    // 采购没收到结果、照原样再点一次：已经定好了的照旧回结果
    expect((await award(buyer, ev, qa)).body.status).toBe('awarded');
  });

  await step('一家有截图、另一家补登的没有：采购定不了；给它补附截图以后采购就能定', async () => {
    const ev = await open('补登一家');
    const qa = await registered(ev, a, 45_000, { imageIds: [await quoteImage(ctx, buyer)] });
    const qb = await registered(ev, b, 99_000);
    const denied = await award(buyer, ev, qa);
    expect(denied.body.error?.code).toBe('QUOTES_NO_PROOF');
    expect(denied.body.error.message).toContain(b.name);
    expect(denied.body.error.message).not.toContain(a.name);
    const shot = await quoteImage(ctx, buyer);
    const r = await attach(qb, [shot]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(quoteOf(r.body, b).images.map((i) => i.id)).toEqual([shot]);
    const done = await award(buyer, ev, qa);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ status: 'awarded', singleSource: false });
  });

  await step('不能误伤：两家都从报价链接报的、一家链接一家附了截图的，采购照旧定标', async () => {
    const both = await open('两家都从链接报');
    await viaLink(both, a, 45_000);
    await viaLink(both, b, 46_000);
    expect((await award(buyer, both, quoteOf(await read(both), a))).body).toMatchObject({ status: 'awarded', singleSource: false });
    const mixed = await open('一家链接一家截图');
    await viaLink(mixed, a, 45_000);
    await registered(mixed, b, 46_000, { imageIds: [await quoteImage(ctx, buyer)] });
    expect((await award(buyer, mixed, quoteOf(await read(mixed), a))).body).toMatchObject({ status: 'awarded', singleSource: false });
  });

  await step('总共只有一家报价的照旧：有截图也要标单一来源、写原因、由负责人定标', async () => {
    const ev = await open('只有一家');
    const qa = await registered(ev, a, 45_000, { imageIds: [await quoteImage(ctx, buyer)] });
    expect((await award(buyer, ev, qa)).body.error.code).toBe('QUOTES_NOT_ENOUGH');
    expect((await award(buyer, ev, qa, { singleSource: true })).status).toBe(403);
    expect((await award(lead, ev, qa)).body.error.code).toBe('QUOTES_NOT_ENOUGH');
    expect((await award(lead, ev, qa, { singleSource: true, reason: '品牌指定只此一家' })).body).toMatchObject({ status: 'awarded', singleSource: true });
  });

  await step('店里把家数设成别的数：3 家要三家都有凭据；1 家只要一家有凭据，没有的负责人定、不用标单一来源', async () => {
    await minQuotes(3);
    const three = await open('要三家');
    const qa = await registered(three, a, 45_000, { imageIds: [await quoteImage(ctx, buyer)] });
    await viaLink(three, b, 46_000);
    // 一共才两家：照旧是家数不够
    expect((await award(buyer, three, qa)).body.error.code).toBe('QUOTES_NOT_ENOUGH');
    const qc = await registered(three, c, 47_000);
    expect((await award(buyer, three, qa)).body.error.code).toBe('QUOTES_NO_PROOF');
    await attach(qc, [await quoteImage(ctx, buyer)]);
    expect((await award(buyer, three, qa)).body.status).toBe('awarded');

    await minQuotes(1);
    const linked = await open('要一家');
    await viaLink(linked, a, 45_000);
    expect((await award(buyer, linked, quoteOf(await read(linked), a))).body).toMatchObject({ status: 'awarded', singleSource: false });
    const bare = await open('要一家、没截图');
    const qb = await registered(bare, b, 45_000);
    expect((await award(buyer, bare, qb)).body.error.code).toBe('QUOTES_NO_PROOF');
    expect((await award(lead, bare, qb)).body).toMatchObject({ status: 'awarded', singleSource: false });
  });

  await step('不能误伤：升级前采购已经定标的老询价单照旧转采购单、提交；撤销定标重来的照新规则', async () => {
    await minQuotes(2);
    const ev = await open('升级前已定标');
    const qa = await registered(ev, a, 45_000);
    await registered(ev, b, 46_000);
    const [who] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username = 'zhouyi'`;
    await ctx.sql`UPDATE sourcing_events SET status = 'awarded', awarded_quote_id = ${qa.id}, award_reason = '单价最低', awarded_by = ${who!.id}, awarded_at = now() WHERE id = ${ev.id}`;
    const po = (await api(ctx.app, buyer, 'POST', `${at(ev)}/order`, { clientKey: randomUUID() })).body.po;
    const sent = await api(ctx.app, buyer, 'POST', `/api/purchase-orders/${po.id}/submit`, {});
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect((await api(ctx.app, buyer, 'POST', `/api/purchase-orders/${po.id}/cancel`, { reason: '重新询价' })).body.status).toBe('cancelled');
    expect((await api(ctx.app, buyer, 'POST', `${at(ev)}/reopen`, { reason: '重新询价' })).body.status).toBe('open');
    expect((await award(buyer, ev, qa)).body.error.code).toBe('QUOTES_NO_PROOF');
  });
});

test('报价截图：附在哪份、谁能附、谁能看', async ({ step }) => {
  await step('撤下重报、供应商在链接里重报：截图留在原来那份上，不带到新的，更不能挂到别家；选错供应商撤下重登的，用得回原来的图', async () => {
    const ev = await open('截图不串');
    const shot = await quoteImage(ctx, buyer);
    const first = await registered(ev, a, 45_000, { imageIds: [shot] });
    // 别家用不了这张图：登记时、补附时都不行
    const crossed = await quote(ev, b, 46_000, { imageIds: [shot] });
    expect([crossed.status, crossed.body.error?.code]).toEqual([422, 'QUOTE_IMAGE_TAKEN']);
    expect(crossed.body.error.message).toContain(a.name);
    const qb = await registered(ev, b, 46_000);
    expect((await attach(qb, [shot])).body.error.code).toBe('QUOTE_IMAGE_TAKEN');
    // 撤下重报：新的一份没有截图，撤下的那份还留着；同一家可以把原来的图附回来，附回来以后别家照旧用不了
    await api(ctx.app, buyer, 'POST', `/api/purchase-sourcing/quotes/${first.id}/withdraw`, { reason: '供应商改价' });
    const again = await registered(ev, a, 44_000);
    expect(again.images).toEqual([]);
    expect((await read(ev)).quotes.find((x) => x.id === first.id)!.images.map((i) => i.id)).toEqual([shot]);
    expect(quoteOf((await attach(again, [shot])).body, a).images.map((i) => i.id)).toEqual([shot]);
    expect((await attach(qb, [shot])).body.error.code).toBe('QUOTE_IMAGE_TAKEN');
    // 不能误伤：丙的报价选成了乙家登记，撤下以后换成丙、用同一张图重登
    const wrong = await open('选错供应商');
    const paper = await quoteImage(ctx, buyer);
    const mistaken = await registered(wrong, b, 46_000, { imageIds: [paper] });
    await api(ctx.app, buyer, 'POST', `/api/purchase-sourcing/quotes/${mistaken.id}/withdraw`, { reason: '选错供应商' });
    expect((await registered(wrong, c, 46_000, { imageIds: [paper] })).images.map((i) => i.id)).toEqual([paper]);
    // 供应商自己在链接里重报：顶掉采购登记的，算一家有凭据的，不带原来的截图
    await viaLink(ev, a, 43_000);
    const now = await read(ev);
    expect(quoteOf(now, a)).toMatchObject({ viaLink: true, images: [], goodsCents: 860_000 });
    expect(now.quotes.filter((x) => x.status === 'active')).toHaveLength(2);
    expect((await award(buyer, ev, quoteOf(now, a))).body.error.code).toBe('QUOTES_NO_PROOF');
  });

  await step('补附只给采购登记的、还有效的报价，询价单要还开着；补错图、重复点都不出错', async () => {
    const ev = await open('补附的规矩');
    const qa = await registered(ev, a, 45_000);
    await viaLink(ev, b, 46_000);
    const [one, two] = [await quoteImage(ctx, buyer), await quoteImage(ctx, buyer)];
    expect((await attach(qa, [one], keeper)).status).toBe(403);
    expect((await attach(quoteOf(await read(ev), b), [one])).body.error.code).toBe('QUOTE_VIA_LINK');
    expect((await attach(qa, [])).status).toBe(400);
    expect((await attach(qa, [999_999])).body.error.code).toBe('IMAGE_INVALID');
    // 需求单、采购单的图片是另一类，不能当报价截图
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f', 'hex').toString('base64');
    const general = (await api(ctx.app, buyer, 'POST', '/api/erp/images', { mime: 'image/png', data: png })).body;
    expect((await attach(qa, [general.id])).body.error.code).toBe('IMAGE_INVALID');
    // 分两次附、没收到结果再点一次：每张只记一次，不冲掉前面附的
    await attach(qa, [one]);
    await attach(qa, [two]);
    expect(quoteOf((await attach(qa, [two])).body, a).images.map((i) => i.id)).toEqual([one, two]);
    const logs = await ctx.sql`SELECT 1 FROM audit_logs WHERE action = 'sourcing_doc' AND target_type = 'sourcing_quote' AND target_id = ${String(qa.id)} AND detail->>'action' = 'attach'`;
    expect(logs).toHaveLength(2);
    const more = await Promise.all(Array.from({ length: 8 }, () => quoteImage(ctx, buyer)));
    expect((await attach(qa, more)).body.error.code).toBe('QUOTE_IMAGES_FULL');
    expect((await award(buyer, ev, qa)).body.status).toBe('awarded');
    expect((await attach(qa, [await quoteImage(ctx, buyer)])).body.error.code).toBe('INVALID_STATE');
    expect((await attach({ id: 999_999 }, [one])).status).toBe(404);
  });

  await step('截图上有价：能看单价的（采购、负责人）看得到，看不到单价的库管看不到；别人传了还没附上的也看不到', async () => {
    const ev = await open('谁能看');
    const shot = await quoteImage(ctx, buyer);
    const url = `/api/purchase-sourcing/quote-images/${shot}`;
    const get = (cookie: string) => ctx.app.inject({ method: 'GET', url, headers: { cookie } });
    expect((await get(buyer)).statusCode).toBe(200);
    expect((await get(lead)).statusCode).toBe(404);
    const qa = await registered(ev, a, 45_000, { imageIds: [shot] });
    expect(qa.images).toEqual([{ id: shot, url }]);
    const seen = await get(lead);
    expect([seen.statusCode, seen.headers['content-type']]).toEqual([200, 'image/png']);
    expect((await get(keeper)).statusCode).toBe(403);
    expect((await api(ctx.app, keeper, 'POST', '/api/purchase-sourcing/quote-images', { mime: 'image/png', data: 'AAAAAAAAAAAAAAAAAAAA' })).status).toBe(403);
  });

  await step('不能误伤：旧页面不带截图的登记，没收到结果照原样重提只记一份；同一编号换了截图的拒绝', async () => {
    const ev = await open('原样重提');
    const body = quoteBody(ev, a, 45_000);
    const send = (x: object) => api(ctx.app, buyer, 'POST', `${at(ev)}/quotes`, x);
    expect((await send(body)).status).toBe(200);
    const twice = await send({ ...body, imageIds: [] });
    expect([twice.status, twice.body.quotes?.length]).toEqual([200, 1]);
    expect((await send({ ...body, imageIds: [await quoteImage(ctx, buyer)] })).status).toBe(409);
  });
});

test('该走哪条路：页面与服务端同一个结论', () => {
  const x = (name: string, viaLink: boolean, images = 0) => ({ supplier: { id: 1, name }, viaLink, images: Array.from({ length: images }) });
  expect(awardGate([], 2)).toMatchObject({ route: 'single', proved: 0 });
  expect(awardGate([x('甲', true)], 2)).toMatchObject({ route: 'single', proved: 1, bare: [] });
  expect(awardGate([x('甲', false), x('乙', false)], 2)).toEqual({ route: 'lead', proved: 0, bare: ['甲', '乙'] });
  expect(awardGate([x('甲', true), x('乙', false)], 2)).toEqual({ route: 'lead', proved: 1, bare: ['乙'] });
  expect(awardGate([x('甲', true), x('乙', false, 2)], 2)).toEqual({ route: 'open', proved: 2, bare: [] });
  // 有凭据的够了，多出来没截图的不拦，记录里照写
  expect(awardGate([x('甲', true), x('乙', true), x('丙', false)], 2)).toEqual({ route: 'open', proved: 2, bare: ['丙'] });
  expect(awardGate([x('甲', false)], 1)).toEqual({ route: 'lead', proved: 0, bare: ['甲'] });
});
