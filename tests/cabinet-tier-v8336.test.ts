// 8.3.36 I10 柜况并进发卡台：上柜 / 下柜、空闲时长、闲置最久优先（docs/CASHIER_V8326.md 第 25 节；迁移 818 / 819）
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cabinetTierOf, idleMinutesOf, type BoardTag, type FrontdeskBoard } from '@shared/frontdesk';
import { idleFirst, idleText } from '../src/client/features/frontline/lockerDeskModel';
import type { Actor } from '../src/server/lib/context';
import { cancelVisit, checkin, swapTag } from '../src/server/modules/frontdesk/visits';
import { api, setup, type TestContext } from './helpers';

const MIN = 60_000;

describe('上柜 / 下柜与空闲时长（纯函数）', () => {
  it('设了的照设的；没设的按单双号规则（牌号末位），不提示或末位不是数字的为 null', () => {
    expect(cabinetTierOf({ code: 'A101', cabinetTier: 'lower' }, 'odd_upper')).toBe('lower');
    expect(cabinetTierOf({ code: 'A101', cabinetTier: null }, 'none')).toBeNull();
    expect(cabinetTierOf({ code: 'A101', cabinetTier: null }, 'odd_upper')).toBe('upper');
    expect(cabinetTierOf({ code: 'A102', cabinetTier: null }, 'odd_upper')).toBe('lower');
    expect(cabinetTierOf({ code: 'A101', cabinetTier: null }, 'even_upper')).toBe('lower');
    expect(cabinetTierOf({ code: 'A100', cabinetTier: null }, 'even_upper')).toBe('upper');
  });

  it('空了多久：在用的、从没发过的为 null；写法分钟、小时、天', () => {
    const now = Date.parse('2026-12-04T10:00:00Z');
    expect(idleMinutesOf({ visit: {}, lastReleasedAt: '2026-12-04T09:00:00Z' }, now)).toBeNull();
    expect(idleMinutesOf({ visit: null, lastReleasedAt: null }, now)).toBeNull();
    expect(idleMinutesOf({ visit: null, lastReleasedAt: '2026-12-04T09:25:30Z' }, now)).toBe(34);
    expect(idleText(34)).toBe('空 34 分钟');
    expect(idleText(150)).toBe('空 2.5 小时');
    expect(idleText(3 * 1440 + 5)).toBe('空 3 天');
  });

  it('闲置最久优先：空闲的按空了多久从长到短（从没发过的最前），别的状态在后面、照原来的先后', () => {
    const now = Date.parse('2026-12-04T10:00:00Z');
    const t = (code: string, over: Partial<BoardTag>): BoardTag =>
      ({
        id: 0,
        code,
        zone: 'male',
        kind: 'normal',
        vipLevel: null,
        locked: false,
        lockReason: null,
        active: true,
        isSynthetic: false,
        serviceStatus: 'normal',
        serviceNote: null,
        visit: null,
        cabinetTier: null,
        lastReleasedAt: null,
        ...over,
      }) as BoardTag;
    const list = [
      t('A1', { lastReleasedAt: '2026-12-04T09:50:00Z' }),
      t('A2', { visit: { id: 1 } as BoardTag['visit'] }),
      t('A3', { lastReleasedAt: '2026-12-04T07:00:00Z' }),
      t('A4', {}),
      t('A5', { locked: true }),
      t('A6', {}),
    ];
    expect(idleFirst(list, now).map((x) => x.code)).toEqual(['A4', 'A6', 'A3', 'A1', 'A2', 'A5']);
  });
});

let ctx: TestContext;
let clerk: Actor;
let deps: { sql: TestContext['sql']; config: TestContext['config'] };
const board = async () => {
  const r = await api<FrontdeskBoard>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/board');
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const tagOf = async (code: string) => (await board()).tags.find((t) => t.code === code)!;

beforeAll(async () => {
  ctx = await setup();
  deps = { sql: ctx.sql, config: ctx.config };
  clerk = { id: ctx.clerkId, username: 'clerk', displayName: '测试店员', role: 'clerk', duties: [], mustChangePassword: false };
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 6, width: 3, zone: 'male' })).status).toBe(200);
}, 60_000);
afterAll(async () => ctx.close());

describe('手牌的上柜 / 下柜（后台设）与手牌板', () => {
  it('后台改手牌可设上柜 / 下柜、清掉；不带就不改；记进操作记录；手牌板带出来', async () => {
    const k1 = await tagOf('K001');
    expect(k1.cabinetTier).toBeNull();
    const put = (body: object) => api(ctx.app, ctx.owner, 'PUT', `/api/frontdesk/tags/${k1.id}`, { zone: 'male', active: true, ...body });
    expect((await put({ cabinetTier: 'middle' })).status).toBe(400);
    expect((await put({ cabinetTier: 'upper' })).status).toBe(200);
    expect((await tagOf('K001')).cabinetTier).toBe('upper');
    // 旧页面不带这一项：不改
    expect((await put({})).status).toBe(200);
    expect((await tagOf('K001')).cabinetTier).toBe('upper');
    const [log] = await ctx.sql<{ detail: { before: { cabinetTier: string | null }; after: { cabinetTier: string | null } } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'hand_tag_updated' AND target_id = ${String(k1.id)} ORDER BY id ASC LIMIT 1`;
    expect(log?.detail.before.cabinetTier ?? null).toBeNull();
    expect(log?.detail.after.cabinetTier).toBe('upper');
    expect((await put({ cabinetTier: null })).status).toBe(200);
    expect((await tagOf('K001')).cabinetTier).toBeNull();
    // 数据库也拦：只能是上柜、下柜或不设
    await expect(ctx.sql`UPDATE hand_tags SET cabinet_tier = 'middle' WHERE id = ${k1.id}`).rejects.toThrow();
  });

  it('前台规则：上下柜提示默认不提示，只收三种', async () => {
    expect((await board()).rules.cabinetParity).toBe('none');
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { cabinetParity: 'all_upper' })).status).toBe(400);
    const ok = await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { cabinetParity: 'odd_upper' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await board()).rules.cabinetParity).toBe('odd_upper');
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { cabinetParity: 'none' })).status).toBe(200);
  });

  it('空出来的时刻：从没发过为空；在用的为空；离场（撤销来访）、换走以后是最晚那一次', async () => {
    expect((await tagOf('K002')).lastReleasedAt).toBeNull();
    const t0 = Date.now() - 30 * MIN;
    const r = await checkin(deps, { clientKey: randomUUID(), guests: [{ tagCode: 'K002', zone: 'male' }] }, { actor: clerk, at: new Date(t0) });
    const visitId = r.visits[0]!.id;
    expect((await tagOf('K002')).lastReleasedAt).toBeNull();
    // 换到 K003：K002 空出来，时刻是换牌那一下
    await swapTag(deps, visitId, { clientKey: randomUUID(), toTagCode: 'K003', reason: '柜锁坏了' } as never, { actor: clerk, at: new Date(t0 + MIN) });
    const k2 = await tagOf('K002');
    expect(k2.visit).toBeNull();
    expect(k2.lastReleasedAt).not.toBeNull();
    expect((await tagOf('K003')).lastReleasedAt).toBeNull();
    // 撤销来访：K003 空出来，时刻是撤销那一下（来访的 closed_at）
    const cancelAt = new Date(t0 + 2 * MIN);
    await cancelVisit(deps, visitId, { reason: '客人走错了' }, { actor: clerk, at: cancelAt });
    const k3 = await tagOf('K003');
    expect(k3.visit).toBeNull();
    expect(Date.parse(k3.lastReleasedAt!)).toBe(cancelAt.getTime());
    // 闲置最久优先：从没发过的（K004）在前；K002 先空出来，空得比 K003 久
    const order = idleFirst(
      (await board()).tags.filter((t) => ['K002', 'K003', 'K004'].includes(t.code)),
      Date.now(),
    ).map((t) => t.code);
    expect(order).toEqual(['K004', 'K002', 'K003']);
  });
});
