// 发卡台登记 1 米以下儿童（店主 2026-12-17，docs/KIDS_REGISTRATION.md，迁移 1015 / 1016）：
//   · 免票、不发手牌，只登记人数、分男童女童：接待发牌时记在大人的牌上（visit_kids，只追加），同一个编号重提不多记；
//   · 手牌板、客人卡带出现在几位，页头统计单写在店儿童；操作记录有登记、加、减；
//   · 在店里改：页面带上看到的人数，别人刚改过拒绝；只加记 add，有减要选原因（敲错了 / 孩子先走了）；同一编号重提不多记；
//     结账离店、撤销的牌不能再改；「结果待确认」能查回、能作废；
//   · 不碰账：有没有儿童，结账的应收一样；
//   · 经营总览：到店人数不算儿童，儿童单列（敲错改掉的不算，先走的照样算到过店）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { FrontdeskBoard, VisitDetail } from '../src/shared/frontdesk';
import { createStaff } from '../src/server/modules/staff';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let today = '';
let tagNo = 0;
const code = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code;
const nextTag = (zone: 'male' | 'female') => {
  tagNo += 1;
  return { tagCode: `${zone === 'male' ? 'K' : 'G'}${String(tagNo).padStart(3, '0')}`, zone };
};
const checkin = (guests: Record<string, unknown>[], key = randomUUID()) => api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkins', { clientKey: key, guests });
const setKids = (visitId: number, body: Record<string, unknown>, key = randomUUID()) =>
  api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/kids`, { clientKey: key, ...body });
const rows = (visitId: number) => ctx.sql<{ boys: number; girls: number; kind: string }[]>`SELECT boys, girls, kind FROM visit_kids WHERE visit_id = ${visitId} ORDER BY id`;
const visit = async (id: number) => (await api<VisitDetail>(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/visits/${id}`)).body;
const board = async () => (await api<FrontdeskBoard>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/board')).body;

beforeAll(async () => {
  ctx = await setup();
  // 最后一条按「今天」核对经营总览：营业日切换点挪开，整个文件跑完也碰不到切换
  await pinBusinessDayAwayFromNow(ctx);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 40, width: 3, zone: 'male' })).status).toBe(200);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'G', from: 1, to: 40, width: 3, zone: 'female' })).status).toBe(200);
  today = (await api(ctx.app, ctx.owner, 'GET', '/api/auth/me')).body.today;
});
afterAll(async () => {
  await ctx?.close();
});

test('接待发牌时登记 1 米以下儿童', async ({ step }) => {
  let dad = 0;
  let mom = 0;
  await step('爸爸带男童、妈妈带女童：各记在自己的牌上，不多发牌', async () => {
    const key = randomUUID();
    const a = nextTag('male');
    const b = nextTag('female');
    const r = await checkin(
      [
        { ...a, boys: 1 },
        { ...b, girls: 2 },
      ],
      key,
    );
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.visits).toHaveLength(2);
    dad = r.body.visits.find((v: { tagCode: string }) => v.tagCode === a.tagCode).id;
    mom = r.body.visits.find((v: { tagCode: string }) => v.tagCode === b.tagCode).id;
    expect(await rows(dad)).toEqual([{ boys: 1, girls: 0, kind: 'checkin' }]);
    expect(await rows(mom)).toEqual([{ boys: 0, girls: 2, kind: 'checkin' }]);
    // 编号就是这次发牌的编号
    expect((await ctx.sql`SELECT 1 FROM visit_kids WHERE op_key = ${key}`).length).toBe(2);
    // 审计记了记在哪几张牌上
    const [audit] = await ctx.sql<{ detail: { kids: unknown } }[]>`SELECT detail FROM audit_logs WHERE action = 'frontdesk_checkin' AND target_id = ${String(dad)}`;
    expect(audit!.detail.kids).toEqual([
      { tag: a.tagCode, boys: 1, girls: 0 },
      { tag: b.tagCode, boys: 0, girls: 2 },
    ]);
    // 同一个编号原样重提：返回原结果，不多记
    const again = await checkin(
      [
        { ...a, boys: 1 },
        { ...b, girls: 2 },
      ],
      key,
    );
    expect(again.body.replayed).toBe(true);
    expect((await rows(dad)).length).toBe(1);
    // 同一个编号、儿童人数不一样：对不上，拒绝
    expect(
      (
        await checkin(
          [
            { ...a, boys: 2 },
            { ...b, girls: 2 },
          ],
          key,
        )
      ).status,
    ).toBe(409);
  });
  await step('手牌板、客人卡带出人数，页头统计单写在店儿童；操作记录有登记', async () => {
    const bd = await board();
    const dadTag = bd.tags.find((t) => t.visit?.id === dad)!;
    expect(dadTag.visit!.kids).toEqual({ boys: 1, girls: 0 });
    expect(bd.tags.find((t) => t.visit?.id === mom)!.visit!.kids).toEqual({ boys: 0, girls: 2 });
    expect(bd.stats.kids).toEqual({ boys: 1, girls: 2 });
    // 儿童不占牌：在店照旧只数牌
    expect(bd.stats.inStore).toBe(2);
    const d = await visit(dad);
    expect(d.kids).toEqual({ boys: 1, girls: 0 });
    expect(d.history.some((h) => h.kind === 'kids' && h.text === '登记 1 米以下儿童：男童 1')).toBe(true);
    // 没有儿童的牌是 0、0
    const plain = await checkin([nextTag('male')]);
    expect((await visit(plain.body.visits[0].id)).kids).toEqual({ boys: 0, girls: 0 });
  });
  await step('一张牌上最多记 9 位；不能是负数、小数', async () => {
    for (const bad of [{ boys: 10 }, { girls: -1 }, { boys: 1.5 }]) {
      const r = await checkin([{ ...nextTag('male'), ...bad }]);
      expect(r.status, JSON.stringify(bad)).toBe(400);
    }
  });
});

test('在店里改儿童人数', async ({ step }) => {
  const r = await checkin([{ ...nextTag('male'), boys: 1 }]);
  const id = r.body.visits[0].id as number;
  await step('后到的孩子补登：只加，记 add，不用原因', async () => {
    const x = await setKids(id, { boys: 1, girls: 1, expectBoys: 1, expectGirls: 0 });
    expect(x.status, JSON.stringify(x.body)).toBe(200);
    expect(x.body.kids).toEqual({ boys: 1, girls: 1 });
    expect((await rows(id)).at(-1)).toEqual({ boys: 0, girls: 1, kind: 'add' });
  });
  await step('没有「发牌、挂账」权限的岗位改不了：403，一行不多', async () => {
    await createStaff(ctx.sql, { username: 'kdesigner', displayName: '设计乙', role: 'designer', password: PASSWORD, mustChangePassword: false });
    const designer = await login(ctx.app, 'kdesigner');
    const x = await api(ctx.app, designer, 'POST', `/api/frontdesk/visits/${id}/kids`, { clientKey: randomUUID(), boys: 3, girls: 1, expectBoys: 1, expectGirls: 1 });
    expect(x.status).toBe(403);
    expect((await rows(id)).length).toBe(2);
  });
  await step('别人刚改过（页面看到的人数不是现在的）：拒绝，告诉现在几位', async () => {
    const x = await setKids(id, { boys: 2, girls: 1, expectBoys: 1, expectGirls: 0 });
    expect(x.status).toBe(409);
    expect(code(x)).toBe('KIDS_CHANGED');
    expect((await rows(id)).length).toBe(2);
  });
  await step('减少要选原因；没变不提交', async () => {
    expect((await setKids(id, { boys: 0, girls: 1, expectBoys: 1, expectGirls: 1 })).status).toBe(400);
    expect((await setKids(id, { boys: 1, girls: 1, expectBoys: 1, expectGirls: 1 })).status).toBe(400);
    expect((await setKids(id, { boys: 10, girls: 1, expectBoys: 1, expectGirls: 1, reason: null })).status).toBe(400);
  });
  await step('孩子先走了：减一位，记原因；同一编号重提不多记；审计记了从几位到几位', async () => {
    const key = randomUUID();
    const body = { boys: 0, girls: 1, expectBoys: 1, expectGirls: 1, reason: 'left' };
    const x = await setKids(id, body, key);
    expect(x.status, JSON.stringify(x.body)).toBe(200);
    expect(x.body.kids).toEqual({ boys: 0, girls: 1 });
    expect((await rows(id)).at(-1)).toEqual({ boys: -1, girls: 0, kind: 'left' });
    const again = await setKids(id, body, key);
    expect(again.status).toBe(200);
    expect((await rows(id)).length).toBe(3);
    // 同一编号、内容不一样：拒绝
    expect((await setKids(id, { ...body, girls: 0 }, key)).status).toBe(409);
    const [audit] = await ctx.sql<{ staffId: number; detail: Record<string, unknown> }[]>`
      SELECT staff_id, detail FROM audit_logs WHERE action = 'visit_kids' AND target_id = ${String(id)} ORDER BY id DESC LIMIT 1`;
    expect(audit).toMatchObject({ staffId: ctx.clerkId, detail: { from: { boys: 1, girls: 1 }, to: { boys: 0, girls: 1 }, reason: '孩子先走了' } });
    // 操作记录：登记、加、减（带原因）
    const texts = (await visit(id)).history.filter((h) => h.kind === 'kids').map((h) => h.text);
    expect(texts).toEqual(['登记 1 米以下儿童：男童 1', '加 1 米以下儿童：女童 +1', '改 1 米以下儿童：男童 -1（孩子先走了）']);
  });
  await step('敲错了：男童改成女童（一减一加），记 mistake', async () => {
    const r2 = await checkin([{ ...nextTag('female'), boys: 1 }]);
    const v2 = r2.body.visits[0].id as number;
    const x = await setKids(v2, { boys: 0, girls: 1, expectBoys: 1, expectGirls: 0, reason: 'mistake' });
    expect(x.status, JSON.stringify(x.body)).toBe(200);
    expect((await rows(v2)).at(-1)).toEqual({ boys: -1, girls: 1, kind: 'mistake' });
  });
  await step('「结果待确认」：成功的编号能查回这位客人；作废过的编号再到整笔不生效', async () => {
    const ok = randomUUID();
    expect((await setKids(id, { boys: 1, girls: 1, expectBoys: 0, expectGirls: 1 }, ok)).status).toBe(200);
    const found = await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/ops/${ok}?type=visit_kids`);
    expect(found.body).toMatchObject({ found: true, type: 'visit_kids', visit: { id, kids: { boys: 1, girls: 1 } } });
    const fenced = randomUUID();
    const ab = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/ops/${fenced}/abandon`, { type: 'visit_kids' });
    expect(ab.status, JSON.stringify(ab.body)).toBe(200);
    const late = await setKids(id, { boys: 2, girls: 1, expectBoys: 1, expectGirls: 1 }, fenced);
    expect(code(late)).toBe('OP_ABANDONED');
    expect((await visit(id)).kids).toEqual({ boys: 1, girls: 1 });
  });
  await step('只追加：改、删都被数据库拒绝', async () => {
    await expect(ctx.sql`UPDATE visit_kids SET boys = 5 WHERE visit_id = ${id}`).rejects.toThrow();
    await expect(ctx.sql`DELETE FROM visit_kids WHERE visit_id = ${id}`).rejects.toThrow();
    // 一行至少有一项不是 0；接待、加只能是正数
    await expect(
      ctx.sql`INSERT INTO visit_kids (visit_id, boys, girls, kind, op_key, business_date, created_by) VALUES (${id}, 0, 0, 'add', ${randomUUID()}, ${today}, ${ctx.clerkId})`,
    ).rejects.toThrow();
    await expect(
      ctx.sql`INSERT INTO visit_kids (visit_id, boys, girls, kind, op_key, business_date, created_by) VALUES (${id}, -1, 0, 'add', ${randomUUID()}, ${today}, ${ctx.clerkId})`,
    ).rejects.toThrow();
  });
});

test('儿童不碰账；结账离店以后不能再改；经营总览单列', async ({ step }) => {
  const withKids = await checkin([{ ...nextTag('male'), boys: 2, girls: 1 }]);
  const without = await checkin([nextTag('male')]);
  const a = withKids.body.visits[0].id as number;
  const b = without.body.visits[0].id as number;
  await step('有没有儿童，结账的应收一样', async () => {
    const pa = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${a}`)).body;
    const pb = (await api(ctx.app, ctx.clerk, 'GET', `/api/frontdesk/checkout-preview?ids=${b}`)).body;
    expect(pa.totalAmount).toBe(pb.totalAmount);
    const paid = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/checkouts', {
      clientKey: randomUUID(),
      visitIds: [a],
      expectedTotal: pa.totalAmount,
      payments: [{ method: 'cash', amount: pa.totalAmount }],
    });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
  });
  await step('结账离店了：儿童跟着走，不在店里；这张牌不能再改', async () => {
    const bd = await board();
    expect(bd.tags.some((t) => t.visit?.id === a)).toBe(false);
    const x = await setKids(a, { boys: 1, girls: 1, expectBoys: 2, expectGirls: 1, reason: 'mistake' });
    expect(code(x)).toBe('VISIT_CLOSED');
    // 结账以后客人卡照样看得到当时记了几位
    expect((await visit(a)).kids).toEqual({ boys: 2, girls: 1 });
  });
  await step('到店人数不算儿童；儿童单列，敲错改掉的不算，先走的照样算', async () => {
    const exec = (await api(ctx.app, ctx.owner, 'GET', `/api/reports/executive?from=${today}&to=${today}`)).body;
    const guests = exec.arrivals.reduce((t: number, x: { count: number }) => t + x.count, 0);
    const [visits] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM visits WHERE business_date = ${today} AND status <> 'cancelled'`;
    expect(guests).toBe(visits!.n);
    const kids = (exec.arrivalKids as { boys: number; girls: number }[]).reduce((t, x) => ({ boys: t.boys + x.boys, girls: t.girls + x.girls }), { boys: 0, girls: 0 });
    // 第一位爸爸男童 1；妈妈女童 2；在店改的那张：男童 1 + 女童 1 − 男童 1（先走，照样算）+ 男童 1 = 男童 2、女童 1；
    // 敲错的那张：男童 1 改成女童 1 = 女童 1；这一张：男童 2、女童 1
    expect(kids).toEqual({ boys: 1 + 2 + 2, girls: 2 + 1 + 1 + 1 });
  });
});
