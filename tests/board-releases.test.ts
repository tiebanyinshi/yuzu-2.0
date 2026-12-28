import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, expect, it } from 'vitest';
import { buildXlsx } from '../src/server/lib/xlsx';
import { api, login, setup, type TestContext } from './helpers';
import { createStaff } from '../src/server/modules/staff';
import { PASSWORD } from './helpers';
import { shiftDate } from '../src/shared/labels';

let ctx: TestContext, day: string, storeId: number, submitter: string, review: string, reader: string;
const url = '/api/erp/revenue/board';
const feed = () => api(ctx.app, reader, 'GET', url + '?storeId=' + storeId);
const post = (who: string, body: object) => api(ctx.app, who, 'POST', url + '/actions', { clientKey: randomUUID(), checked: true, businessDate: day, storeId, note: '合成凭证已核对', ...body });
async function preview(n: number, who = ctx.owner, targetDay = day) {
  const xlsxBase64 = buildXlsx({
    name: '单日',
    columns: ['营业日期', '订单号', '手牌号', '项目名称', '销售收入', '销售金额', '优惠'].map((header) => ({ header })),
    rows: [[targetDay, 'X0001', '0003', '示例', n, n, 0]],
  }).toString('base64');
  const result = await api(ctx.app, who, 'POST', url + '-preview', { storeId, businessDate: targetDay, xlsxBase64 });
  expect(result.status).toBe(200);
  return { clientKey: randomUUID(), businessDate: targetDay, action: 'publish', evidence: '外部日结凭据示例', ticket: result.body.ticket, expectedId: result.body.expectedId };
}
beforeAll(async () => {
  ctx = await setup();
  const me = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body;
  day = shiftDate(me.today, -2);
  storeId = me.store.id;
  for (const [user, permission] of [
    ['submitter', 'board.submit'],
    ['reviewer', 'board.review'],
    ['reader', 'board.read'],
  ] as const) {
    await createStaff(ctx.sql, { username: user, displayName: user, role: 'backoffice', password: PASSWORD, mustChangePassword: false });
    await ctx.sql`UPDATE staff SET permission_adjust=${ctx.sql.json({ add: [permission], remove: [] })} WHERE username=${user}`;
  }
  submitter = await login(ctx.app, 'submitter');
  review = await login(ctx.app, 'reviewer');
  reader = await login(ctx.app, 'reader');
});
afterAll(async () => ctx.close());

it('董事只见有效汇总，预检后一步直接发布、冲突保护、本人回退与撤下均保留历史', async () => {
  expect((await api(ctx.app, reader, 'GET', url + '/history?storeId=' + storeId)).status).toBe(403);
  expect((await api(ctx.app, ctx.clerk, 'GET', url + '?storeId=' + storeId)).status).toBe(403);
  expect((await api(ctx.app, reader, 'GET', url + '?storeId=' + (storeId + 1))).status).toBe(403);

  const draft = await preview(40);
  expect((await post(reader, draft)).status).toBe(403);
  // 已取消复核二审：不再接受新送审
  expect((await post(ctx.owner, { ...draft, action: 'submit' })).status).toBe(400);
  // 传了不符的核对数仍拦截
  expect((await post(ctx.owner, { ...draft, clientKey: randomUUID(), totals: { orders: 1, visits: 1, revenue: 3800 } })).status).toBe(400);

  // 并发一步直接发布（不同 clientKey，相同 expectedId）：仅一条生效，另一条冲突
  const second = await preview(40);
  const race = await Promise.all([post(ctx.owner, draft), post(ctx.owner, { ...second, clientKey: randomUUID() })]);
  expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
  const winner = race.find((r) => r.status === 200)!;
  const initial = winner.body.refId as number;

  // 同一操作编号重放幂等，改内容则报冲突
  const wonReq = winner === race[0] ? draft : second;
  if (winner === race[0]) {
    expect((await post(ctx.owner, wonReq)).body).toEqual({ refId: initial, replayed: true });
    expect((await post(ctx.owner, { ...wonReq, note: '不同内容' })).status).toBe(409);
  }
  expect((await api(ctx.app, review, 'GET', '/api/erp/ops/' + draft.clientKey + '?type=board_release')).status).toBe(403);

  // 一步直接发布后立即可在董事会看板看到，且不含敏感明细字段
  const board = (await feed()).body;
  expect(board.days[0]).toMatchObject({ revenue: 4000, version: initial, categories: null });
  expect(JSON.stringify(board)).not.toMatch(/X0001|外部日结|author|actor|ticket|tiers|note|digest|team/);

  // 相同汇总禁止重复发布
  expect((await post(ctx.owner, await preview(40))).status).toBe(409);

  // 仅持有 board.submit 的账号也可直接预检发布（更新为 45 元），但不能撤下或回退
  const bySubmitter = await preview(45, submitter);
  const secondVer = await post(submitter, bySubmitter);
  expect(secondVer.status, JSON.stringify(secondVer.body)).toBe(200);
  const v2 = secondVer.body.refId as number;
  expect((await feed()).body.days[0]).toMatchObject({ revenue: 4500, version: v2 });
  expect((await post(submitter, { action: 'withdraw', expectedId: v2, targetId: v2 })).status).toBe(403);
  expect((await post(submitter, { action: 'restore', expectedId: v2, targetId: initial })).status).toBe(403);

  // 持有 board.review 的账号也可直接预检发布（更新为 48 元）
  const byReviewer = await preview(48, review);
  const thirdVer = await post(review, byReviewer);
  expect(thirdVer.status, JSON.stringify(thirdVer.body)).toBe(200);
  const live = thirdVer.body.refId as number;
  expect((await feed()).body.days[0]).toMatchObject({ revenue: 4800, version: live });

  // 本人（owner）可直接回退到自己发布的初版，无需二次手填数字
  const restore = { action: 'restore', expectedId: live, targetId: initial };
  const backRes = await post(ctx.owner, restore);
  expect(backRes.status, JSON.stringify(backRes.body)).toBe(200);
  const back = backRes.body.refId as number;
  expect((await feed()).body.days[0]).toMatchObject({ revenue: 4000, version: back });
  expect((await post(ctx.owner, restore)).status).toBe(409);

  // 撤下后董事会不再展示该日，历史记录完整保留且 pending 恒为布尔 false
  expect((await post(ctx.owner, { action: 'withdraw', expectedId: back, targetId: back })).status).toBe(200);
  expect((await feed()).body.days).toEqual([]);
  const history = await api(ctx.app, review, 'GET', url + '/history?storeId=' + storeId + '&day=' + day);
  expect(history.body.events.map((e: { action: string }) => e.action)).toEqual(['withdraw', 'restore', 'publish', 'publish', 'publish']);
  expect(history.body.days[0]).toMatchObject({ current: null, pending: false });
  expect((await ctx.sql`SELECT id FROM audit_logs WHERE action='board_release'`).length).toBe(5);

  // 只追加触发器与 1081/1082 回滚保护仍生效
  await expect(ctx.sql`DELETE FROM board_releases WHERE id=${initial}`).rejects.toThrow();
  const undo1178 = await readFile(new URL('../docs/rollback/1178_board_direct_publish_validate.down.sql', import.meta.url), 'utf8');
  const undo1177 = await readFile(new URL('../docs/rollback/1177_board_direct_publish.down.sql', import.meta.url), 'utf8');
  await expect(
    ctx.sql.begin(async (tx) => {
      await tx.unsafe(undo1178);
      await tx.unsafe(undo1177);
      throw new Error('演练结束');
    }),
  ).rejects.toThrow('已有直接发布或本人发布/回退的看板记录');
  expect(await ctx.sql`SELECT id FROM board_releases WHERE id=${initial}`).toHaveLength(1);
});

it('兼容历史遗留待复核旧单：送审人本人可直接发布或退回，且待处理期间拦截重发', async () => {
  const legacyDay = shiftDate(day, -1);
  const [ownerRow] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE role='owner' ORDER BY id LIMIT 1`;
  const [subRow] = await ctx.sql<{ id: number }[]>`SELECT id FROM staff WHERE username='submitter'`;
  const summary = {
    businessDate: legacyDay,
    storeId,
    storeMatched: true,
    lines: 1,
    orders: 1,
    visits: 1,
    revenue: 6600,
    perVisit: 6600,
    sales: 6600,
    discount: 0,
    differenceLines: 0,
    repeatedLines: 0,
    negativeLines: 0,
    categories: null,
    team: { orders: 0, visits: 0, revenue: 0 },
    tiers: [
      { visits: 1, revenue: 6600 },
      { visits: 0, revenue: 0 },
      { visits: 0, revenue: 0 },
    ],
  };

  // 模拟升级前由 submitter 送审的一条历史待复核记录
  const [legacy1] = await ctx.sql<{ id: number }[]>`
    INSERT INTO board_releases (store_id, business_date, action, target_id, actor_id, author_id, note, evidence, settlement_rev, summary, source_digest, client_key, request_hash)
    VALUES (${storeId}, ${legacyDay}, 'submit', NULL, ${subRow!.id}, ${subRow!.id}, '升级前历史送审', '外部日结旧单', NULL, ${ctx.sql.json(summary)}, 'legacy-digest-1', ${randomUUID()}::uuid, 'legacy-req-1')
    RETURNING id`;

  // 历史待复核出现在列表最前且 pending 为 true
  const hist1 = await api(ctx.app, ctx.owner, 'GET', url + '/history?storeId=' + storeId);
  expect(hist1.body.days[0]).toMatchObject({ businessDate: legacyDay, pending: true, head: legacy1!.id });

  // 有未处理的历史待复核时，不能绕过旧单直接发布当天
  const blocked = await preview(77, ctx.owner, legacyDay);
  expect((await post(ctx.owner, blocked)).status).toBe(409);

  // 送审人本人（仅持有 board.submit）即可直接退回自己的历史待复核
  const rej = await post(submitter, { businessDate: legacyDay, action: 'reject', expectedId: legacy1!.id, targetId: legacy1!.id, note: '旧单数据需修正' });
  expect(rej.status, JSON.stringify(rej.body)).toBe(200);

  // 再模拟升级前店主本人送审的一条待复核记录：本人可直接发布生效，无需另找复核人或手填三项数字
  const [legacy2] = await ctx.sql<{ id: number }[]>`
    INSERT INTO board_releases (store_id, business_date, action, target_id, actor_id, author_id, note, evidence, settlement_rev, summary, source_digest, client_key, request_hash)
    VALUES (${storeId}, ${legacyDay}, 'submit', NULL, ${ownerRow!.id}, ${ownerRow!.id}, '升级前店主送审', '外部日结旧单2', NULL, ${ctx.sql.json(summary)}, 'legacy-digest-2', ${randomUUID()}::uuid, 'legacy-req-2')
    RETURNING id`;
  // 非本人且仅有 board.submit 的员工不能越权操作店主的待复核
  expect((await post(submitter, { businessDate: legacyDay, action: 'publish', expectedId: legacy2!.id, targetId: legacy2!.id })).status).toBe(403);
  // 店主本人直接发布生效
  const pub = await post(ctx.owner, { businessDate: legacyDay, action: 'publish', expectedId: legacy2!.id, targetId: legacy2!.id, note: '本人直接发布旧单' });
  expect(pub.status, JSON.stringify(pub.body)).toBe(200);
  expect((await feed()).body.days.find((d: { businessDate: string }) => d.businessDate === legacyDay)).toMatchObject({ revenue: 6600, version: pub.body.refId });
});

it('作废后迟到的发布、篡改的金额、跨日票据及重日结均不得生效', async () => {
  const cmd = await preview(70);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/erp/ops/' + cmd.clientKey + '/abandon', { type: 'board_release' })).body.abandoned).toBe(true);
  expect((await post(ctx.owner, cmd)).status).toBe(409);
  expect((await post(ctx.owner, { ...cmd, clientKey: randomUUID(), summary: { revenue: 7 } })).status).toBe(400);
  expect((await post(ctx.owner, { ...cmd, clientKey: randomUUID(), businessDate: shiftDate(day, -3) })).status).toBe(409);
  const close = () => api(ctx.app, ctx.owner, 'POST', '/api/settlements/' + day + '/close', {});
  expect((await close()).status).toBe(200);
  const staleDraft = await preview(105);
  expect((await close()).status).toBe(200);
  expect((await post(ctx.owner, staleDraft)).status).toBe(409);
  expect((await feed()).body.days.find((d: { businessDate: string }) => d.businessDate === day)).toBeUndefined();
});
