// 1205-11 团队非主手牌直接结账即挂主离场（迁移 856 / 859）：
//   · 不是主手牌的成员离场（收银台按结账就走这一步）：套餐里的挂主手牌、只收超出部分（照 8.3.39 的预付），离场以后手牌马上收回；
//   · 收回的做法：那一次来访换到占位牌「原牌号离」（停用、删掉、没芯片号），实体手牌空出来可以再发；
//     「同一张牌同一时刻只有一位在店客人」的唯一索引照旧成立，按牌号、芯片号、手牌编号找客人的地方都找到新客人；
//   · 离场的来访锁着、最后跟主手牌一起结（金额对、预付在结账时退、没有收两次）；主手牌、不在团里的照旧不动。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CheckoutPreview } from '@shared/checkout';
import type { DiningGuest } from '@shared/dining';
import { matchByDigits } from '@shared/emenu';
import { matchTags, uniqueTagMatch, type BoardTag, type VisitDetail } from '@shared/frontdesk';
import type { TagByCard } from '@shared/frontdesk-risk';
import type { GroupBookingDetail, GroupPackage, TeamSplit } from '@shared/group-reception';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today: string;
let fruit = 0;
let scrub = 0;
let packageId = 0;

const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const team = async (body: object, codes: string[]) => {
  const b = await api<GroupBookingDetail>(ctx.app, ctx.owner, 'POST', '/api/group-bookings', { clientKey: randomUUID(), businessDate: today, leaderName: '负责人', ...body });
  expect(b.status, JSON.stringify(b.body)).toBe(200);
  const r = await api<{ visits: { id: number; tagCode: string }[] }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', {
    clientKey: randomUUID(),
    guests: codes.map((tagCode) => ({ tagCode, zone: 'male' })),
    groupBookingId: b.body.id,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return Object.fromEntries(r.body.visits.map((v) => [v.tagCode, v.id])) as Record<string, number>;
};
const single = async (tagCode: string) => {
  const r = await api<{ visits: { id: number }[] }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode, zone: 'male' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.visits[0]!.id;
};
const post = (visitId: number, itemId: number, expectedTotal: number) =>
  api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/charges`, { clientKey: randomUUID(), lines: [{ itemId, quantity: 1 }], expectedTotal });
const split = async (visitId: number) => {
  const r = await api<{ split: TeamSplit | null }>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${visitId}/team-split`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.split;
};
const leave = (visitId: number, key = randomUUID()) => api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/team-leave`, { clientKey: key });
const prepay = (visitId: number, amount: number, kind = 'current_bill_prepay') =>
  api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/deposits`, { clientKey: randomUUID(), method: 'cash', reason: '预付当前消费', ref: '', amount, kind });
const preview = async (ids: number[]) => {
  const r = await api<CheckoutPreview>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${ids.join(',')}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const settle = async (ids: number[]) => {
  const p = await preview(ids);
  const r = await api<{ id: number; totalAmount: number }>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
    clientKey: randomUUID(),
    visitIds: ids,
    expectedTotal: p.totalAmount,
    payments: [{ method: 'cash', amount: p.totalAmount - (p.lineDiscountAmount ?? 0) }],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return { preview: p, checkout: r.body };
};
const tagRow = async (tagCode: string) =>
  (
    await ctx.sql<{ id: number; active: boolean; deletedAt: Date | null; placeholderOf: number | null; cardUid: string | null }[]>`
      SELECT id, active, deleted_at, placeholder_of, card_uid FROM hand_tags WHERE code = ${tagCode}`
  )[0];
const visitTag = async (visitId: number) =>
  (await ctx.sql<{ code: string; tagId: number; status: string }[]>`SELECT t.code, v.tag_id, v.status FROM visits v JOIN hand_tags t ON t.id = v.tag_id WHERE v.id = ${visitId}`)[0]!;
const board = async () => (await api<{ tags: BoardTag[] }>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/board')).body.tags;
const checksOk = async () => {
  const fd = (await api(ctx.app, ctx.owner, 'GET', '/api/frontdesk/checks')).body as { ok: boolean; label: string; detail: string }[];
  for (const c of fd) expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
};

beforeAll(async () => {
  ctx = await setup();
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'T', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  const a = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '果盘', category: '饮品', price: 8800 });
  fruit = a.body.items.find((i: { name: string }) => i.name === '果盘').id;
  const b = await api(ctx.app, ctx.owner, 'POST', '/api/items', { name: '搓澡', category: '洗浴', price: 5000 });
  scrub = b.body.items.find((i: { name: string }) => i.name === '搓澡').id;
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
  const pk = await api<GroupPackage[]>(ctx.app, ctx.owner, 'POST', '/api/group-packages', {
    code: 'TR-1',
    name: '洗浴挂主',
    defaultPayMode: 'partial_self',
    rules: { coverTicket: true, includedCategories: ['洗浴'] },
  });
  expect(pk.status, JSON.stringify(pk.body)).toBe(200);
  packageId = pk.body.find((p) => p.code === 'TR-1')!.id;
}, 60_000);
afterAll(async () => ctx?.close());

describe('成员结账即挂主离场、手牌收回再发', () => {
  it('套餐内挂主、只收超出部分；离场后手牌空出来发给新客人，按牌号、芯片号找到的是新客人；离场的来访最后跟主手牌一起结、没有收两次', async () => {
    const v = await team({ teamName: '收牌团', expectedCount: 3, packageId }, ['T001', 'T002', 'T003']);
    const left = v.T002!;
    expect((await post(left, fruit, 8800)).status).toBe(200);
    expect((await post(left, scrub, 5000)).status).toBe(200);
    // 套餐里的搓澡、门票挂主；果盘超出套餐，只收这一部分
    const s = (await split(left))!;
    expect(s).toMatchObject({ master: false, payMode: 'partial_self', selfAmount: 8800, needPrepay: 8800, blockers: [] });
    expect(s.lines.filter((l) => l.payer === 'self').map((l) => l.name)).toEqual(['果盘']);
    expect(code(await leave(left))).toBe('PREPAY_REQUIRED');
    expect((await prepay(left, 8800)).status).toBe(200);

    const physical = (await tagRow('T002'))!;
    const key = randomUUID();
    const r = await leave(left, key);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // 原样重提：同一个结果，占位牌、换牌记录、日志都只有一份
    expect((await leave(left, key)).status).toBe(200);
    expect((await ctx.sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'frontdesk_team_leave' AND target_id = ${left}`)[0]!.n).toBe(1);
    expect((await ctx.sql`SELECT count(*)::int AS n FROM hand_tags WHERE placeholder_of = ${physical.id}`)[0]!.n).toBe(1);

    // 离场的来访换到占位牌，照旧在店（锁着）等团队一起结
    const moved = await visitTag(left);
    expect(moved).toMatchObject({ code: 'T002离', status: 'open' });
    const ph = (await tagRow('T002离'))!;
    expect(ph).toMatchObject({ active: false, placeholderOf: physical.id, cardUid: null });
    expect(ph.deletedAt).not.toBeNull();
    const changes = await ctx.sql<{ fromTagId: number; toTagId: number; reason: string }[]>`SELECT from_tag_id, to_tag_id, reason FROM visit_tag_changes WHERE visit_id = ${left}`;
    expect(changes).toEqual([{ fromTagId: physical.id, toTagId: ph.id, reason: '团队成员先离场，手牌收回' }]);
    const detail = (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${left}`)).body;
    expect(detail.billLock).toMatchObject({ teamLeft: true });
    // 团里照旧算这一位（分账、团队待结都在）
    expect((await split(v.T001!))!.members.find((m) => m.visitId === left)).toMatchObject({ left: true, tagCode: 'T002离' });

    // 实体手牌空出来：牌面上是空的，手牌管理的列表里没有占位牌
    const tags = await board();
    expect(tags.find((t) => t.code === 'T002')).toMatchObject({ visit: null });
    expect(tags.find((t) => t.code === 'T002')!.lastReleasedAt).not.toBeNull();
    const list = (await api<{ code: string }[]>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/tags')).body;
    expect(list.some((t) => t.code === 'T002')).toBe(true);
    expect(list.some((t) => t.code.includes('离'))).toBe(false);

    // 绑上芯片，再发给新客人（不在团里）
    expect((await api(ctx.app, ctx.owner, 'PUT', `/api/frontdesk/tags/${physical.id}/card`, { cardUid: 'AB120002' })).status).toBe(200);
    const free = (await api<TagByCard>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/tags/by-card?uid=AB120002')).body;
    expect(free).toMatchObject({ found: true, state: 'free', visit: null });
    const fresh = await single('T002');
    expect(fresh).not.toBe(left);
    expect(await visitTag(fresh)).toMatchObject({ code: 'T002', tagId: physical.id, status: 'open' });

    // 按芯片号、牌号找：都是新客人，不会找到离场的那位
    const byCard = (await api<TagByCard>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/tags/by-card?uid=AB120002')).body;
    expect(byCard).toMatchObject({ found: true, state: 'in_use', visit: { id: fresh } });
    const dining = await api<DiningGuest>(ctx.app, ctx.owner, 'GET', '/api/dining/guest?tag=t002');
    expect(dining.status, JSON.stringify(dining.body)).toBe(200);
    expect(dining.body).toMatchObject({ visitId: fresh, tagCode: 'T002' });
    const diningCard = (await api<TagByCard>(ctx.app, ctx.owner, 'GET', '/api/dining/tags/by-card?uid=AB120002')).body;
    expect(diningCard).toMatchObject({ found: true, state: 'in_use', tag: { code: 'T002' } });
    const now = await board();
    expect(now.find((t) => t.code === 'T002')!.visit).toMatchObject({ id: fresh });
    expect(now.find((t) => t.code === 'T002离')!.visit).toMatchObject({ id: left });
    // 新客人挂账记到自己的账单上
    expect((await post(fresh, fruit, 8800)).status).toBe(200);

    // 离场的来访不能再换牌（只等团队一起结）
    const swap = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${left}/swap`, { clientKey: randomUUID(), toTagCode: 'T030', reason: '想换一张' });
    expect(code(swap)).toBe('TEAM_LEFT');
    await checksOk();

    // 团队一起结：离场那位的账（果盘 + 搓澡 + 门票）只进这一张结账单一次，按套餐分到的金额与预览一致；预付在结账时退掉
    const ids = [v.T001!, left, v.T003!];
    const leftBill = (await ctx.sql<{ amountCents: number }[]>`SELECT b.amount_cents FROM visits v JOIN bills b ON b.id = v.bill_id WHERE v.id = ${left}`)[0]!.amountCents;
    const freshBefore = (await ctx.sql<{ amountCents: number }[]>`SELECT b.amount_cents FROM visits v JOIN bills b ON b.id = v.bill_id WHERE v.id = ${fresh}`)[0]!.amountCents;
    const done = await settle(ids);
    expect(done.preview.visits.map((b) => b.visitId).sort((a, b) => a - b)).toEqual([...ids].sort((a, b) => a - b));
    expect(done.preview.visits.find((b) => b.visitId === left)).toMatchObject({ tagCode: 'T002离', linesAmount: leftBill });
    expect(leftBill).toBe(8800 + 5000);
    expect((await ctx.sql`SELECT count(*)::int AS n FROM checkout_bills WHERE visit_id = ${left}`)[0]!.n).toBe(1);
    const refunded = await ctx.sql<{ status: string; refundKind: string; amount: number }[]>`
      SELECT status, refund_kind, amount FROM tag_deposits WHERE visit_id = ${left} AND kind = 'current_bill_prepay'`;
    expect(refunded).toEqual([{ status: 'refunded', refundKind: 'checkout', amount: 8800 }]);
    expect((await ctx.sql<{ status: string }[]>`SELECT status FROM visits WHERE id IN ${ctx.sql(ids)}`).every((x) => x.status === 'settled')).toBe(true);
    // 新客人不受影响：照旧在店、账单只有自己的
    expect(await visitTag(fresh)).toMatchObject({ code: 'T002', status: 'open' });
    expect((await ctx.sql<{ amountCents: number }[]>`SELECT b.amount_cents FROM visits v JOIN bills b ON b.id = v.bill_id WHERE v.id = ${fresh}`)[0]!.amountCents).toBe(freshBefore);
    await checksOk();

    // 反结账：离场的来访回到占位牌上（新客人还拿着实体手牌，不冲突）
    const voided = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/checkouts/${done.checkout.id}/void`, { reason: '收款方式记错' });
    expect(voided.status, JSON.stringify(voided.body)).toBe(200);
    expect(await visitTag(left)).toMatchObject({ code: 'T002离', status: 'open' });
    expect(await visitTag(fresh)).toMatchObject({ code: 'T002', status: 'open' });
    await checksOk();
    await settle(ids);
    await settle([fresh]);
    await checksOk();
  });

  it('全部挂主、没有超出套餐的：不用收钱直接离场；同一张牌再一次收回编成「离2」', async () => {
    const v = await team({ teamName: '全挂主团', expectedCount: 2 }, ['T011', 'T012']);
    expect((await split(v.T012!))!).toMatchObject({ payMode: 'all_master', master: false, needPrepay: 0 });
    expect((await leave(v.T012!)).status).toBe(200);
    expect((await visitTag(v.T012!)).code).toBe('T012离');
    await settle([v.T011!, v.T012!]);

    const again = await team({ teamName: '全挂主团二', expectedCount: 2 }, ['T013', 'T012']);
    expect((await leave(again.T012!)).status).toBe(200);
    expect((await visitTag(again.T012!)).code).toBe('T012离2');
    expect((await ctx.sql`SELECT count(*)::int AS n FROM hand_tags WHERE placeholder_of = ${(await tagRow('T012'))!.id}`)[0]!.n).toBe(2);
    await settle([again.T013!, again.T012!]);
    await checksOk();
  });

  it('主手牌先离场：手牌不收回（团队主牌照旧拿着）；不在团里的结账照旧', async () => {
    const v = await team({ teamName: '主牌团', expectedCount: 2 }, ['T021', 'T022']);
    const s = (await split(v.T021!))!;
    expect(s.master).toBe(true);
    expect((await prepay(v.T021!, s.needPrepay, 'group_master_prepay')).status).toBe(200);
    const master = (await tagRow('T021'))!;
    expect((await leave(v.T021!)).status).toBe(200);
    expect(await visitTag(v.T021!)).toMatchObject({ code: 'T021', tagId: master.id });
    expect((await ctx.sql`SELECT count(*)::int AS n FROM hand_tags WHERE placeholder_of = ${master.id}`)[0]!.n).toBe(0);
    expect((await ctx.sql`SELECT count(*)::int AS n FROM visit_tag_changes WHERE visit_id = ${v.T021!}`)[0]!.n).toBe(0);
    await settle([v.T021!, v.T022!]);

    const solo = await single('T029');
    expect(await split(solo)).toBeNull();
    expect(code(await leave(solo))).toBe('NOT_TEAM');
    await settle([solo]);
    expect(await visitTag(solo)).toMatchObject({ code: 'T029', status: 'settled' });
    await checksOk();
  });
});

describe('占位牌不被数字检索、不被发出去', () => {
  it('敲数字只认实体手牌；完整牌号照旧认；库里的约束拦住占位牌被启用、乱写牌号', async () => {
    const tags = [{ code: 'T005' }, { code: 'T005离' }, { code: 'T0052' }, { code: 'T005离2' }];
    expect(matchTags(tags, '5').map((t) => t.code)).toEqual(['T005']);
    expect(matchTags(tags, '005').map((t) => t.code)).toEqual(['T005']);
    expect(uniqueTagMatch(tags, '5')?.code).toBe('T005');
    expect(uniqueTagMatch(tags, '0052')?.code).toBe('T0052');
    expect(matchTags(tags, 'T005离').map((t) => t.code)).toEqual(['T005离']);
    expect(matchByDigits(tags, '005').map((t) => t.code)).toEqual(['T005']);
    expect(matchByDigits(tags, '0052').map((t) => t.code)).toEqual(['T0052']);

    const v = await team({ teamName: '约束团', expectedCount: 2 }, ['T031', 'T032']);
    expect((await leave(v.T032!)).status).toBe(200);
    const ph = (await tagRow('T032离'))!;
    await expect(ctx.sql`UPDATE hand_tags SET active = true, deleted_at = NULL WHERE id = ${ph.id}`).rejects.toThrow(/hand_tags_placeholder_check/);
    await expect(ctx.sql`UPDATE hand_tags SET card_uid = 'CD320032' WHERE id = ${ph.id}`).rejects.toThrow(/hand_tags_placeholder_check/);
    await expect(ctx.sql`INSERT INTO hand_tags (code, zone, kind) VALUES ('T033离', 'male', 'normal')`).rejects.toThrow(/hand_tags_code_check/);
    // 占位牌发不出去
    const r = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: 'T032离', zone: 'male' }] });
    expect(r.status).toBeGreaterThanOrEqual(400);
    await settle([v.T031!, v.T032!]);
  });
});
