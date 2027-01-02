// 桌台送菜（赠送）一律要值班经理及以上点一下（店主 2027-01-02 定 JD4，并入 QY6）。
// 拦的是：赠送借退菜的「¥50 以内直接退」「本人 15 分钟内」不经经理就送掉（一行 ¥480 要授权，分 10 行 ¥48 就能全送）；
// 也拦两头走不通：小额的送菜申请不到当场授权。同时拦误伤：退菜的规矩一点不变、经理直接送、送的菜照常出品。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { createStaff } from '../src/server/modules/staff';
import { api, errCode, login, mapItems, ok, PASSWORD, setup, type TestContext } from './helpers';
import { addItem } from './desk-kit';

let ctx: TestContext;
let duty: string;
let today = '';
let session = 0;
const item: Record<string, number> = {};

type Line = { id: number; name: string; amount: number; status: string; voidReason: string | null };
const PRICE: Record<string, number> = { 虾饺: 4800, 清蒸鱼: 16800 };

const lines = async () => ((await ok(api(ctx.app, ctx.clerk, 'GET', `/api/dining/tables/sessions/${session}`))) as { lines: Line[] }).lines;
/** 点一份，给回这一行 */
const order = async (name: string, cookie = ctx.clerk): Promise<Line> => {
  await ok(api(ctx.app, cookie, 'POST', `/api/dining/tables/sessions/${session}/orders`, { clientKey: randomUUID(), lines: [{ itemId: item[name], quantity: 1 }], expectedTotal: PRICE[name] }));
  return (await lines()).filter((l) => l.name === name).at(-1)!;
};
const send = (lineId: number, body: Record<string, unknown>, cookie = ctx.clerk) => api(ctx.app, cookie, 'POST', `/api/dining/tables/lines/${lineId}/void`, { reason: '客户经理招待', ...body });
const gift = (lineId: number, extra: Record<string, unknown> = {}, cookie = ctx.clerk) => send(lineId, { gift: true, ...extra }, cookie);
const authorize = (lineId: number, extra: Record<string, unknown> = {}, username = 'duty', cookie = ctx.clerk) =>
  api(ctx.app, cookie, 'POST', '/api/auth/authorize', { username, password: PASSWORD, purpose: 'line_void', scope: { lineId, reason: '客户经理招待', ...extra } });
const statusOf = async (lineId: number) => (await lines()).find((l) => l.id === lineId)!.status;
const auditOf = async (lineId: number) => (await ctx.sql<{ detail: unknown }[]>`SELECT detail FROM audit_logs WHERE action = 'table_void' AND detail ->> 'lineId' = ${String(lineId)}`)[0]!.detail;
const kitchenOf = async (lineId: number) => (await ctx.sql<{ status: string }[]>`SELECT status FROM kitchen_items WHERE bill_line_id = ${lineId}`)[0]!.status;

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'duty', displayName: '值班经理', role: 'duty_manager', password: PASSWORD, mustChangePassword: false });
  await createStaff(ctx.sql, { username: 'clerk2', displayName: '另一位店员', role: 'clerk', password: PASSWORD, mustChangePassword: false });
  duty = await login(ctx.app, 'duty');
  today = (await ok(api(ctx.app, ctx.clerk, 'GET', '/api/business-day'))).today;
  await ok(api(ctx.app, ctx.owner, 'PUT', '/api/admin/dining/rules', { enabled: true, tablesEnabled: true }));
  const st = await ok(api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/stations', { name: '中厨' }));
  const stationId = st.stations.find((s: { name: string }) => s.name === '中厨').id;
  for (const [name, price] of Object.entries(PRICE)) item[name] = await addItem(ctx, { name, category: '热菜', price });
  await mapItems(
    ctx,
    Object.values(item).map((id) => ({ id, stationId, slot: 'restaurant:餐饮' })),
  );
  const t = await ok(api(ctx.app, ctx.owner, 'POST', '/api/admin/dining/tables', { name: 'A1', area: '大厅', seats: 8 }));
  session = (await ok(api(ctx.app, ctx.clerk, 'POST', '/api/dining/tables/open', { clientKey: randomUUID(), tableId: t.tables[0].id, guests: 4 }))).id;
});
afterAll(async () => ctx.close());

test('店员送菜：不管金额大小、是不是自己刚点的，都要当场请经理授权', async ({ step }) => {
  await step('自己刚点的 ¥48、¥168 都送不了，写明找谁；分几行点，每一行都一样', async () => {
    for (const name of ['虾饺', '虾饺', '清蒸鱼']) {
      const l = await order(name);
      const no = await gift(l.id);
      expect([no.status, errCode(no)]).toEqual([403, 'VOID_NEEDS_GRANT']);
      expect(no.body.error.message).toBe(`送菜都要值班经理及以上点一下：「${name}」${name === '虾饺' ? '¥48.00' : '¥168.00'}，请他们当场授权后再送`);
      expect(await statusOf(l.id)).toBe('active');
    }
  });
  await step('小额的也申请得到授权；授权了送出去：这一行不收钱、菜照常出品、记着谁点的头，台账记赠送', async () => {
    const l = await order('虾饺');
    const g = await authorize(l.id, { gift: true });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    expect(g.body.scope).toMatchObject({ lineId: l.id, amount: 4800, name: '虾饺', gift: true });
    await ok(gift(l.id, { grantId: g.body.grantId }));
    expect((await lines()).find((x) => x.id === l.id)).toMatchObject({ status: 'voided', voidReason: '赠送：客户经理招待' });
    expect(await kitchenOf(l.id)).toBe('queued');
    expect(await auditOf(l.id)).toMatchObject({ gift: true, approval: 'grant', approverName: '值班经理' });
    const ledger = await ok(api(ctx.app, ctx.owner, 'GET', `/api/dining/ledger?from=${today}&to=${today}&type=gift`));
    expect(ledger.rows.map((r: { id: number }) => r.id)).toEqual([l.id]);
    // 一次授权只管这一行
    const other = await order('虾饺');
    expect(errCode(await gift(other.id, { grantId: g.body.grantId }))).toMatch(/^GRANT_/);
    expect(await statusOf(other.id)).toBe('active');
  });
  await step('退菜的授权不能拿去送，送菜的授权不能拿去退（经理看到的是哪一种就只管哪一种）；店员不能给店员授权', async () => {
    const l = await order('清蒸鱼', ctx.owner);
    const back = await ok(authorize(l.id));
    expect(back.scope.gift).toBeUndefined();
    expect(errCode(await gift(l.id, { grantId: back.grantId }))).toBe('GRANT_SCOPE');
    const give = await ok(authorize(l.id, { gift: true }));
    expect(errCode(await send(l.id, { grantId: give.grantId }))).toBe('GRANT_SCOPE');
    expect(await statusOf(l.id)).toBe('active');
    const peer = await authorize(l.id, { gift: true }, 'clerk2');
    expect([errCode(peer), peer.body.error.message]).toEqual(['AUTH_NOT_ALLOWED', '「另一位店员」的岗位不能授权送菜，请值班经理、店总或店主授权']);
    // 两份都没用掉：各管各的照常能用
    await ok(gift(l.id, { grantId: give.grantId }));
  });
});

test('不误伤：经理直接送，退菜的规矩一点不变', async ({ step }) => {
  await step('值班经理及以上直接送，不用再授权；菜照常出品', async () => {
    const l = await order('清蒸鱼');
    const asked = await authorize(l.id, { gift: true }, 'duty', duty);
    expect([errCode(asked), asked.body.error.message]).toEqual(['GRANT_NOT_NEEDED', '你的岗位可以直接送，不需要授权']);
    await ok(gift(l.id, {}, duty));
    expect(await kitchenOf(l.id)).toBe('queued');
    expect(await auditOf(l.id)).toMatchObject({ gift: true, approval: 'manager' });
  });
  await step('店员退菜：¥50 以内直接退（别人点的也行，F11）、自己 15 分钟内点的 ¥168 直接退，出品单跟着退', async () => {
    const small = await order('虾饺', ctx.owner);
    const notNeeded = await authorize(small.id);
    expect([errCode(notNeeded), notNeeded.body.error.message]).toEqual(['GRANT_NOT_NEEDED', '「虾饺」¥48.00 没有超过小额退菜上限 ¥50.00，可以直接退']);
    await ok(send(small.id, {}));
    expect(await auditOf(small.id)).toMatchObject({ approval: 'small' });
    expect(await kitchenOf(small.id)).toBe('cancelled');
    const mine = await order('清蒸鱼');
    await ok(send(mine.id, {}));
    expect(await auditOf(mine.id)).toMatchObject({ approval: 'self' });
  });
  await step('别人点的 ¥168：照旧提示超过小额上限，请经理当场授权以后能退', async () => {
    const l = await order('清蒸鱼', ctx.owner);
    const no = await send(l.id, {});
    expect([errCode(no), no.body.error.message]).toEqual(['VOID_NEEDS_GRANT', '「清蒸鱼」¥168.00 超过小额退菜上限 ¥50.00，请值班经理及以上当场授权后再退']);
    await ok(send(l.id, { grantId: (await ok(authorize(l.id))).grantId }));
    expect(await auditOf(l.id)).toMatchObject({ approval: 'grant', approverName: '值班经理' });
  });
});
