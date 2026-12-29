// 全部在临时测试库中。两台电脑使用不同凭据，共用同一门店的娱乐价目表。
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { netcafeConfig } from '../src/server/config';
import type { NetcafeView, NetcafePoll } from '../src/shared/netcafe-games';
import type { UsageDetail } from '../src/shared/usages';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { api, ok, runRollback, setup, type TestContext } from './helpers';
import { priceSheet } from './price-workbook';
import { readNetcafeSeat } from '../src/server/modules/netcafe-seat';
import { readSnapshot } from '../src/server/db';
import { ageUsage } from './usage-kit';
import { enterWithBill, seqTag } from './desk-kit';

let ctx: TestContext;
const secret = () => randomBytes(32).toString('hex');
const siteKey = secret();
const siteHash = createHash('sha256').update(siteKey).digest('hex');
const pc = (n: number) => ({
  keys: { authorization: 'Bearer ' + siteKey, 'x-netcafe-device': secret(), 'x-netcafe-boot': secret() },
  report: { mac: '02:00:00:00:00:0' + n, hostname: 'NB0' + n, state: 'locked', shellVersion: '0.1.0' },
});
const one = pc(1),
  two = pc(2);
async function send(path: string, payload: object, headers: Record<string, string> = one.keys) {
  const res = await ctx.app.inject({ method: 'POST', url: '/api/netcafe/seat/' + path, headers: { 'x-netcafe-instance': ctx.config.instance, ...headers }, payload });
  return { status: res.statusCode, body: res.json() };
}
const report = (which = one) => ok<NetcafePoll>(send('poll', which.report, which.keys));
const admin = (path: string, data: object) => api(ctx.app, ctx.owner, 'POST', '/api/admin/netcafe/' + path, data);
const view = () => ok<NetcafeView>(api(ctx.app, ctx.owner, 'GET', '/api/admin/netcafe'));

beforeAll(async () => {
  ctx = await setup();
  await ok(api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'N', from: 1, to: 5, width: 3, zone: 'male' }));
  const sheet = priceSheet('娱乐价格', [['合成门店'], ['类型', '数量', '价格', '备注'], ['网吧', 2, '39/2h', '加钟/19.9']]);
  const file = { fileName: 'synth.xlsx', xlsxBase64: buildWorkbook([sheet]).toString('base64'), sheet: 'entertainment' };
  const p = await ok(api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import/preview', file));
  await ok(api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/import', { ...file, previewDigest: p.digest, opKey: randomUUID() }), 201);
  const catalog = await ok(api(ctx.app, ctx.owner, 'GET', '/api/admin/price-catalog'));
  await ok(api(ctx.app, ctx.owner, 'POST', '/api/admin/price-catalog/activate', { draftId: catalog.draft.id, opKey: randomUUID(), countReason: '合成机位' }));
  const plan = await ok(api(ctx.app, ctx.owner, 'GET', '/api/admin/leisure/plan'));

  await ok(api(ctx.app, ctx.owner, 'POST', '/api/admin/leisure/setup', { floorId: plan.floors[0].id, types: [{ name: '网吧', prefix: 'NB' }] }));
  ctx.config.netcafe = netcafeConfig({ NETCAFE_SITE_SHA256: siteHash, NETCAFE_STORE_ID: '1', NETCAFE_OPERATOR_ID: String(ctx.clerkId), NETCAFE_EXTENSIONS: 'food,service,transfer,power' }, 'test')!;
  await report();
  await report(two);
  const v = await view();
  for (const [i, m] of v.machines.entries()) await ok(admin('bind', { id: m.id, spaceId: v.spaces[i]!.id, bindingVersion: 1, clientKey: randomUUID() }));
});
afterAll(async () => ctx?.close());

const board = (employee = ctx.clerk) => ok(api(ctx.app, employee, 'GET', '/api/netcafe/desk'));
const act = (id: number, action: string, version = 1, clientKey = randomUUID(), employee = ctx.clerk) => api(ctx.app, employee, 'POST', '/api/netcafe/desk/handle', { id, action, version, clientKey });
const power = (body: object, employee = ctx.owner) => api(ctx.app, employee, 'POST', '/api/netcafe/desk/power', body);
const open = (spaceId: number, tagCode: string) => api(ctx.app, ctx.clerk, 'POST', '/api/usages', { clientKey: randomUUID(), spaceId, tagCode });
const off = () => ctx.sql`UPDATE netcafe_machines SET last_seen_at=now()-interval '3 minutes' WHERE hostname='NB01'`;
const active = () => ok<NetcafePoll>(send('poll', { ...one.report, state: 'active' }));
const prompt = (usageId: number, body: object) => ({ usageId, bindingVersion: 2, body, offer: { clientKey: randomUUID() } });

it('开台唤醒与闭店复核仅模拟，客机不能开台、指定餐品或操作电源；点餐已撤销，三类服务不挂账', async () => {
  const { machines, spaces } = await view();
  const picks = machines.map((m) => ({ id: m.id, version: m.bindingVersion }));
  const close = { clientKey: randomUUID(), direction: 'shutdown', machines: picks };
  expect((await power(close, ctx.clerk)).status).toBe(403);
  expect((await send('request', prompt(1, { kind: 'open' }))).status).toBe(400);
  expect((await send('request', prompt(1, { kind: 'power' }))).status).toBe(400);
  await off();
  const guest = await enterWithBill(ctx, seqTag('N', 1));
  const usage = await ok<UsageDetail>(open(spaces[0]!.id, guest.tagCode));
  const session = { usageId: usage.id, bindingVersion: 2 };
  expect(await board()).toMatchObject({ history: [], power: [] });
  expect((await board(ctx.owner)).history[0]).toMatchObject({ code: 'NB01', direction: 'wake', eligible: true });
  await active();
  for (let i = 0; i < 2; i++) expect(await ok(power(close))).toEqual({ eligible: 1, skipped: 1 });
  expect((await board(ctx.owner)).history).toHaveLength(3);
  const list = await ok(send('options', session));
  expect(list.targets).toMatchObject([{ code: 'NB02' }]);
  expect((await send('request', prompt(usage.id, { kind: 'food', price: 1 }))).status).toBe(400);
  expect((await send('request', prompt(usage.id, { kind: 'food' }))).status).toBe(400);
  expect(list.features).toEqual(['service', 'transfer']);
  const help = { ...session, offer: list.offer, body: { kind: 'service', category: '清洁' } };
  expect((await send('request', help, two.keys)).status).toBe(409);
  const [first, second] = await Promise.all([ok(send('request', help)), ok(send('request', help))]);
  expect(second).toEqual(first);
  expect((await send('request', { ...help, body: { kind: 'service', category: '服务' } })).status).toBe(409);
  expect(await ok(send('request', prompt(usage.id, help.body)))).toEqual(first);
  const key = randomUUID();
  // 新的重复请求回执正在核对外键时，员工仍能接单，不形成反向等待。
  await ctx.sql.begin(async (tx) => {
    await tx`SELECT id FROM netcafe_requests WHERE id=${first.id} FOR KEY SHARE`;
    await ok(act(first.id, 'accept', 1, key));
  });
  expect((await act(first.id, 'accept')).status).toBe(409);
  expect((await act(first.id, 'finish', 2, randomUUID(), ctx.owner)).status).toBe(403);
  await ok(act(first.id, 'finish', 2));
  expect((await ok(act(first.id, 'accept', 1, key))).status).toBe('accepted');
  for (const category of ['服务', '设备故障', '清洁']) {
    const body = { kind: 'service', category };
    const ticket = await ok(send('request', prompt(usage.id, body)));
    expect(await ok(send('request', prompt(usage.id, body)))).toEqual(ticket);
  }
  expect((await board()).tickets).toHaveLength(4);
  expect(await ctx.sql`SELECT amount FROM bill_lines WHERE bill_id=${guest.billId} AND status='active'`).toHaveLength(0);
  await ok(send('end', { ...session, clientKey: randomUUID() }));
  expect((await send('options', session)).status).toBe(409);
  for (const row of (await board()).tickets) {
    if (row.status === 'waiting') {
      expect(row.stale).toBe(true);
      expect((await act(row.id, 'accept')).status).toBe(409);
      await ok(act(row.id, 'cancel'));
    }
  }
});
it('离线原机和无回执的换机均拒绝，换机锁住两台、保留原计时，只有新机能下机且账单仅一笔', async () => {
  const v = await view();
  const guest = await enterWithBill(ctx, seqTag('N', 2));
  const other = await enterWithBill(ctx, seqTag('N', 3));
  const usage = await ok<UsageDetail>(open(v.spaces[0]!.id, guest.tagCode));
  const session = { usageId: usage.id, bindingVersion: 2 };
  const prior = (await active()).seat;
  const target = v.machines[1]!;
  const request = prompt(usage.id, { kind: 'transfer', target: target.id, version: 2 });
  // 升级前未处理的旧请求仍有历史记录，但不能显示、操作或挡住换机。
  const [retired] = await ctx.sql`INSERT INTO netcafe_requests(store_id,machine_id,binding_version,space_id,visit_id,usage_id,kind,details)
    SELECT store_id,${v.machines[0]!.id},2,space_id,visit_id,id,'food','{}' FROM space_usages WHERE id=${usage.id} RETURNING id`;
  expect((await board()).tickets.map((t: { id: number }) => t.id)).not.toContain(Number(retired!.id));
  expect((await ok(send('options', session))).recent).toEqual([]);
  expect((await act(Number(retired!.id), 'cancel')).status).toBe(409);
  const ticket = await ok(send('request', request));
  await off();
  expect((await act(ticket.id, 'accept')).status).toBe(409);
  await active();
  await ok(act(ticket.id, 'accept'));
  const spaces = (await ok(api(ctx.app, ctx.clerk, 'GET', '/api/usages/board'))).spaces;
  expect(spaces.map((s: { transfer: object }) => s.transfer)).toEqual(Array(2).fill({ source: 'NB01', destination: 'NB02', done: false }));
  const waiting = await active();
  expect(waiting.handoff).toBe(ticket.id);
  expect(waiting.transferHold).toBe('source');
  expect(waiting.seat.status).toBe('maintenance');
  expect(await report(two)).toMatchObject({ seat: { status: 'maintenance' }, transferHold: 'destination' });
  expect((await act(ticket.id, 'finish', 2)).status).toBe(409);
  expect((await open(v.spaces[1]!.id, other.tagCode)).status).toBe(409);
  expect((await admin('bind', { id: target.id, spaceId: null, bindingVersion: 2, clientKey: randomUUID() })).status).toBe(409);
  await ok(send('poll', { ...one.report, state: 'restarting', lockedTransfer: ticket.id }));
  expect((await board()).tickets.find((r: { id: number }) => r.id === ticket.id)).toMatchObject({ locked: true });
  await ok(act(ticket.id, 'finish', 2));
  expect((await report()).seat.status).toBe('maintenance');
  expect((await report(two)).seat).toMatchObject({ status: 'active', usageId: usage.id, tagCode: guest.tagCode, spaceCode: 'NB02', openedAt: usage.openedAt, estimate: 3900 });
  expect(prior).toMatchObject({ openedAt: usage.openedAt, usageId: usage.id });
  expect((await send('end', { ...session, clientKey: randomUUID() })).status).toBe(409);
  const end = { ...session, clientKey: randomUUID() };
  expect(await ok(send('end', end, two.keys))).toEqual({ ended: true });
  expect(await ok(send('end', end, two.keys))).toEqual({ ended: true });
  expect((await report(two)).seat.status).toBe('locked');
  const lines = await ctx.sql`SELECT amount FROM bill_lines WHERE bill_id=${guest.billId} AND status='active'`;
  expect(lines.map((l) => Number(l.amount))).toEqual([3900]);
  await ok(open(v.spaces[1]!.id, other.tagCode));
});

it('已有请求或电源演练记录时回退不得删除资料及建表版本登记', async () => {
  await expect(runRollback(ctx.sql, '1173_netcafe_requests')).rejects.toThrow('拒绝删除');
  expect(await ctx.sql`SELECT version FROM schema_migrations WHERE version='1173_netcafe_requests.sql'`).toHaveLength(1);
  expect(await ctx.sql`SELECT id FROM netcafe_power_events LIMIT 1`).toHaveLength(1);
});

it('同项目误填开台费，按小时和按时长都只挂计时费，后台禁止重新填回', async () => {
  const path = '/api/admin/usage-rules';
  const rules = await ok(api(ctx.app, ctx.owner, 'GET', path));
  const { feeItemId } = rules.pricing['网吧'];
  const guest = await enterWithBill(ctx, seqTag('N', 5));
  const v = await view();
  let expected = 0;
  for (const [min, extraPrice, total] of [
    [1, null, 3900],
    [60, 3900, 3900],
    [61, null, 7800],
    [121, 3900, 11700],
  ] as const) {
    const rule = { feeItemId, openFeeItemId: feeItemId, minMinutes: 60, stepMinutes: 60, hourPrice: 3900, extraPrice };
    const invalid = { ...rules, pricing: { ...rules.pricing, 网吧: rule } };
    expect((await api(ctx.app, ctx.owner, 'PUT', path, invalid)).status).toBe(400);
    await ctx.sql`UPDATE settings SET value=${ctx.sql.json(invalid)} WHERE key='usage_rules'`;
    const usage = await ok<UsageDetail>(open(v.spaces[0]!.id, guest.tagCode));
    expect(usage.pricing?.openFee).toBe(0);
    await ageUsage(ctx, usage.id, min);
    expect(await readSnapshot(ctx.sql, (tx) => readNetcafeSeat(tx, usage.spaceId, new Date()))).toMatchObject({ status: 'active', estimate: total });
    const end = { usageId: usage.id, bindingVersion: 2, clientKey: randomUUID() };
    for (let i = 0; i < 2; i++) expect(await ok(send('end', end))).toEqual({ ended: true });
    const [sum] = await ctx.sql`SELECT sum(amount) AS amount FROM bill_lines WHERE bill_id=${guest.billId} AND status='active'`;
    expected += total;
    expect(Number(sum!.amount)).toBe(expected);
  }
  await ctx.sql`UPDATE settings SET value=${ctx.sql.json(rules)} WHERE key='usage_rules'`;
  await report();
});
