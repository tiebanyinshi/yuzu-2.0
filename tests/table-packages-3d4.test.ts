// 第 3 批 3d-4（店主 2026-12-16 FJ49「台位的套餐随第 3 批加」「第 3 批再从价目表『娱乐价格』挪到『房间 → 台位』」，FJ55 待确认）：
//   · 《台位与价格》的收费标准写「；满额转3H/49、5H/79」或收费方式「只卖套餐」，导入写进开单即占用的计费，导出写回一样的；
//   · 结束时按套餐挂（套餐一行、套餐以后接着收的一行、开台费一行），页面估算与挂的一样，原样重提不重复挂；
//   · 后台规则页保存带着套餐（不对的拒绝）；价目表切换生效不再改已经设了价的台位，一键建按价目表设时长价时套餐留着。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { PriceActivateResult, PriceCatalogOverview } from '../src/shared/price-catalog';
import type { DeviceImportResult, SpaceImportPreview } from '../src/shared/space-import';
import type { TablePriceType } from '../src/shared/table-price-sheet';
import { usageEstimate, type UsageDetail, type UsageRules } from '../src/shared/usages';
import type { Deps, OpContext } from '../src/server/lib/context';
import { readSheet } from '../src/server/lib/sheet-read';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { endUsage, openUsagesOf } from '../src/server/modules/usages';
import { api, setup, type TestContext } from './helpers';
import { priceSheet } from './price-workbook';
import { addItem, enterWithBill, seqTag } from './desk-kit';
import { clerkActor } from './usage-kit';

let ctx: TestContext;
let deps: Deps;
let tagNo = 0;
const item: Record<string, number> = {};

const HEADER = '台位类型,消费分区,台位号,收费方式,收费标准,收费项目,开台费';
const csvOf = (rows: string[]) => [HEADER, ...rows].join('\r\n');
const ZONES = [{ key: '合成台球@L3', later: true }];

const enter = () => enterWithBill(ctx, seqTag('K', ++tagNo));
const spaceId = async (code: string) => Number((await ctx.sql<{ id: number }[]>`SELECT id FROM spaces WHERE code = ${code}`)[0]!.id);
const open = async (code: string, tagCode: string) => {
  const r = await api(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId: await spaceId(code), tagCode, guests: 2 });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as UsageDetail;
};
const actor = () => clerkActor(ctx);
/** 开台以后过了 minutes 分钟结束（用操作时刻合成「用了多久」） */
const after = (u: UsageDetail, minutes: number) => new Date(new Date(u.openedAt).getTime() + minutes * 60_000);
const endAfter = (u: UsageDetail, minutes: number, clientKey = randomUUID()) => endUsage(deps, u.id, { clientKey }, { actor: actor(), at: after(u, minutes) } satisfies OpContext);
/** 结账核对（F12 预览、团队先离场）按此刻估的房费 */
const previewEstimate = async (visitId: number, u: UsageDetail, minutes: number) => (await openUsagesOf(ctx.sql, [visitId], after(u, minutes)))[0]!.estimate;
const linesOf = (billId: number) =>
  ctx.sql<{ name: string; quantity: number; unitPrice: number; amount: number }[]>`
    SELECT name, quantity, unit_price, amount FROM bill_lines WHERE bill_id = ${billId} AND status = 'active' ORDER BY id`;
const rules = async () => (await api<UsageRules>(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules')).body;
const saveRules = (r: UsageRules) => api(ctx.app, ctx.owner, 'PUT', '/api/admin/usage-rules', r);
const overview = async () => (await api<{ types: TablePriceType[] }>(ctx.app, ctx.owner, 'GET', '/api/admin/table-prices')).body.types;
/** 导出的《台位与价格》里这种台位的收费方式、收费标准 */
const exported = async (type: string) => {
  const res = await ctx.app.inject({ method: 'GET', url: '/api/admin/table-prices/sheet', headers: { cookie: ctx.owner } });
  expect(res.statusCode).toBe(200);
  const sheet = readSheet({ xlsxBase64: res.rawPayload.toString('base64') });
  const keys = sheet.header;
  const row = sheet.rows.find((r) => r.cells[keys.indexOf('台位类型')] === type)!;
  return [row.cells[keys.indexOf('收费方式')], row.cells[keys.indexOf('收费标准')]];
};

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  for (const [name, category, price] of [
    ['合成台费', '娱乐', 2000],
    ['合成开台', '娱乐', 500],
  ] as const) {
    item[name] = await addItem(ctx, { name, category, price });
  }
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 20, width: 3, zone: 'male' })).status).toBe(200);
});
afterAll(async () => ctx?.close());

test('台位套餐：导入导出、结束时挂、规则页保存、价目表切换生效与一键建都带着套餐', async ({ step }) => {
  {
    await step('《台位与价格》写满额转：导入写进计费，导出写回一样的', async () => {
      // 拦的缺陷：套餐写了导不进去、导进去丢了，或导出写不回原样
      const rows = ['合成台球,三楼,"TQ91—TQ93",按小时,"20/1H/1H起开，每30分钟；满额转3H/49、5H/79",合成台费,合成开台'];
      const pv = await api<SpaceImportPreview>(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/import/preview', { fileName: '台位与价格.csv', csv: csvOf(rows) });
      expect(pv.status, JSON.stringify(pv.body)).toBe(200);
      expect(pv.body.kind).toBe('tablePrices');
      expect((pv.body as Extract<SpaceImportPreview, { kind: 'tablePrices' }>).fees).toEqual([
        { row: 2, type: '合成台球', before: '不收', after: '20/1H/1H起开，每30分钟；满额转3H/49、5H/79 · 记到「合成台费」 · 开台费「合成开台」', changed: true },
      ]);
      const w = await api<DeviceImportResult>(ctx.app, ctx.owner, 'POST', '/api/admin/spaces/devices/imports', {
        fileName: '台位与价格.csv',
        csv: csvOf(rows),
        zones: ZONES,
        clientKey: randomUUID(),
      });
      expect(w.status, JSON.stringify(w.body)).toBe(201);
      expect((await rules()).pricing['合成台球']).toEqual({
        feeItemId: item['合成台费'],
        minMinutes: 60,
        stepMinutes: 30,
        openFeeItemId: item['合成开台'],
        packages: [
          { hours: 3, price: 4900 },
          { hours: 5, price: 7900 },
        ],
      });
      expect(await exported('合成台球')).toEqual(['按小时', '20/1H/1H起开，每30分钟；满额转3H/49、5H/79']);
      expect((await overview()).find((t) => t.type === '合成台球')!.text).toContain('满额转3H/49、5H/79');
    });

    await step('结束时按满额转挂：没够套餐价照时长；够了套餐一行、套餐以后一行；页面估算与挂的一样；重提不重复挂', async () => {
      // 拦的缺陷：结束时没按套餐收（多收）、套餐以后没接着收（少收），或页面估算与挂的不一样（R36）
      const a = await enter();
      const u = await open('TQ91', a.tagCode);
      expect(u.pricing).toMatchObject({
        hourPrice: 2000,
        packages: [
          { hours: 3, price: 4900 },
          { hours: 5, price: 7900 },
        ],
        packageOnly: false,
      });
      expect(await previewEstimate(a.visitId, u, 200)).toBe(6400);
      const key = randomUUID();
      const done = await endAfter(u, 200, key);
      expect(done.fee).toEqual({ amount: 5900, chargedMinutes: 210, openFee: 500 });
      expect(await linesOf(a.billId)).toEqual([
        { name: '合成台球 TQ91 3 小时套餐', quantity: 1, unitPrice: 4900, amount: 4900 },
        { name: '合成台球 TQ91 套餐后（每 30 分钟）', quantity: 1, unitPrice: 1000, amount: 1000 },
        { name: '合成台球 TQ91 开台费', quantity: 1, unitPrice: 500, amount: 500 },
      ]);
      expect(usageEstimate(200, u.pricing!)).toBe(6400);
      await endAfter(u, 200, key);
      expect(await linesOf(a.billId)).toHaveLength(3);

      const b = await enter();
      const v = await open('TQ92', b.tagCode);
      expect(await previewEstimate(b.visitId, v, 90)).toBe(3500);
      expect((await endAfter(v, 90)).fee).toEqual({ amount: 3000, chargedMinutes: 90, openFee: 500 });
      expect((await linesOf(b.billId))[0]).toEqual({ name: '合成台球 TQ92 房费（每 30 分钟）', quantity: 3, unitPrice: 1000, amount: 3000 });
      expect(usageEstimate(90, v.pricing!)).toBe(3500);
    });

    await step('规则页改成只卖套餐：套餐不对的拒绝；结束时按盖得住的一档挂；导出写「只卖套餐」', async () => {
      // 拦的缺陷：规则页保存把套餐冲掉，或收下不成样的套餐
      const r = await rules();
      const p = r.pricing['合成台球']!;
      const bad = await saveRules({
        ...r,
        pricing: {
          ...r.pricing,
          合成台球: {
            ...p,
            packages: [
              { hours: 6, price: 16900 },
              { hours: 3, price: 9900 },
            ],
          },
        },
      });
      expect(bad.status).toBe(400);
      expect(JSON.stringify(bad.body)).toContain('从少到多');
      const empty = await saveRules({ ...r, pricing: { ...r.pricing, 合成台球: { ...p, packages: null, packageOnly: true } } });
      expect(empty.status).toBe(400);
      expect(JSON.stringify(empty.body)).toContain('至少填一档套餐');
      expect((await api(ctx.app, ctx.clerk, 'PUT', '/api/admin/usage-rules', r)).status).toBe(403);
      // 原样存回：套餐留着
      expect((await saveRules(r)).status).toBe(200);
      expect((await rules()).pricing['合成台球']!.packages).toHaveLength(2);
      const only = {
        ...p,
        packages: [
          { hours: 3, price: 9900 },
          { hours: 6, price: 16900 },
        ],
        packageOnly: true,
      };
      const ok = await saveRules({ ...r, pricing: { ...r.pricing, 合成台球: only } });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect((await rules()).pricing['合成台球']).toMatchObject({ packages: only.packages, packageOnly: true });
      expect(await exported('合成台球')).toEqual(['只卖套餐', '3H/99、6H/169']);

      const c = await enter();
      const u = await open('TQ93', c.tagCode);
      expect(await previewEstimate(c.visitId, u, 181)).toBe(17400);
      expect((await endAfter(u, 181)).fee).toEqual({ amount: 16900, chargedMinutes: 360, openFee: 500 });
      expect((await linesOf(c.billId)).map((l) => [l.name, l.amount])).toEqual([
        ['合成台球 TQ93 6 小时套餐', 16900],
        ['合成台球 TQ93 开台费', 500],
      ]);
      expect(usageEstimate(181, u.pricing!)).toBe(17400);
    });

    await step('价目表「娱乐价格」切换生效：已经设了价的台位不改、写明到「房间 → 台位」改；一键建按价目表设时长价，套餐留着', async () => {
      // 拦的缺陷：价目表切换生效把「房间 → 台位」设的价与套餐冲掉（FJ49 第 3 批起台位的价只在「房间 → 台位」改）
      const before = (await rules()).pricing['合成台球'];
      /** 导入一份只有「娱乐价格」的价目表并切换生效，回台位那一段 */
      const activate = async (rows: (string | number)[][]) => {
        const sheet = priceSheet('娱乐价格', [['合成门店'], ['类型', '数量', '价格', '备注'], ...rows]);
        const xlsxBase64 = buildWorkbook([sheet]).toString('base64');
        const body = { fileName: 'entertainment.xlsx', xlsxBase64, sheet: 'entertainment' };
        const p = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', body)).body;
        const imp = await api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { ...body, previewDigest: p.digest, opKey: randomUUID() });
        expect(imp.status, JSON.stringify(imp.body)).toBe(201);
        const ov = (await api(ctx.app, ctx.owner, 'GET', '/api/admin/price-catalog')).body as PriceCatalogOverview;
        const act = await api<PriceActivateResult>(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/activate', { draftId: ov.draft!.id, opKey: randomUUID(), countReason: '用例：台位套餐' });
        expect(act.status, JSON.stringify(act.body)).toBe(200);
        expect(act.body.leisure).toMatchObject({ skippedAll: null });
        return act.body.leisure!;
      };
      const first = await activate([['合成台球', 3, '59/2h', '加钟/29.9']]);
      expect(first.types).toEqual([]);
      expect(first.blocked).toEqual([{ name: '合成台球', reason: expect.stringContaining('「房间 → 台位」') }]);
      expect((await rules()).pricing['合成台球']).toEqual(before);

      // 店主自己点「按价目表一键建」：时长价跟价目表，只卖套餐与几档留着
      const floorId = Number((await ctx.sql<{ floorId: number }[]>`SELECT floor_id FROM spaces WHERE code = 'TQ91'`)[0]!.floorId);
      const setupRes = await api(ctx.app, ctx.owner, 'POST', '/api/admin/leisure/setup', { floorId, types: [{ name: '合成台球', prefix: 'TQ' }] });
      expect(setupRes.status, JSON.stringify(setupRes.body)).toBe(200);
      const set = (await rules()).pricing['合成台球']!;
      expect(set).toMatchObject({ minMinutes: 120, stepMinutes: 60, extraPrice: 2990, packages: before!.packages, packageOnly: true });
      expect(set.hourPrice ?? null).toBeNull();

      // 拦的缺陷（#710 审查 P1）：台位的价就是对接了价目表的收银项目的价（一键建设的），切换生效时收银项目的价跟着价目表变了，
      // 时长、加钟却留着旧的——按新价、旧时长收。这种照旧整份跟价目表，套餐留着
      const next = await activate([['合成台球', 3, '69/3h', '加钟/19.9']]);
      expect(next.blocked).toEqual([]);
      const synced = (await rules()).pricing['合成台球']!;
      expect(synced).toMatchObject({ feeItemId: set.feeItemId, minMinutes: 180, stepMinutes: 60, extraPrice: 1990, packages: before!.packages, packageOnly: true });
      expect(synced.hourPrice ?? null).toBeNull();
      const [fee] = await ctx.sql<{ price: number }[]>`SELECT price FROM service_items WHERE id = ${set.feeItemId}`;
      expect(Number(fee!.price)).toBe(6900);
    });
  }
});
