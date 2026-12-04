// 8.3.36 I10 柜况并进发卡台：空闲时长、闲置最久优先（docs/CASHIER_V8326.md 第 25 节；迁移 818 / 819）。
// 上柜 / 下柜店主 2026-12-04 CQ11「暂时不管，去除需求」，8.3.45 拿掉（库里的列留着不用，第 35 节）
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { idleMinutesOf, type BoardTag, type FrontdeskBoard } from '@shared/frontdesk';
import { idleFirst, idleText } from '../src/client/features/frontline/lockerDeskModel';
import type { Actor } from '../src/server/lib/context';
import { cancelVisit, checkin, swapTag } from '../src/server/modules/frontdesk/visits';
import { api, setup, type TestContext } from './helpers';

const MIN = 60_000;

describe('空闲时长（纯函数）', () => {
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

describe('上柜 / 下柜去掉了（店主 2026-12-04 CQ11）与手牌板', () => {
  it('手牌板、后台手牌不再带上柜 / 下柜；旧页面带上来的不认、不改库里的值；前台规则不再有上下柜提示', async () => {
    const k1 = await tagOf('K001');
    expect(k1).not.toHaveProperty('cabinetTier');
    const rules = (await board()).rules;
    expect(rules).not.toHaveProperty('cabinetParity');
    // 升级前设过的值留在库里不动（列留着不用）
    await ctx.sql`UPDATE hand_tags SET cabinet_tier = 'upper' WHERE id = ${k1.id}`;
    const put = await api(ctx.app, ctx.owner, 'PUT', `/api/frontdesk/tags/${k1.id}`, { zone: 'male', active: true, cabinetTier: 'lower' });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect((await ctx.sql<{ cabinetTier: string | null }[]>`SELECT cabinet_tier FROM hand_tags WHERE id = ${k1.id}`)[0]!.cabinetTier).toBe('upper');
    const [log] = await ctx.sql<{ detail: { before: object; after: object } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'hand_tag_updated' AND target_id = ${String(k1.id)} ORDER BY id DESC LIMIT 1`;
    expect(log?.detail.before).not.toHaveProperty('cabinetTier');
    expect(log?.detail.after).not.toHaveProperty('cabinetTier');
    const admin = await api<{ code: string }[]>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/tags');
    expect(admin.status).toBe(200);
    expect(admin.body.find((t) => t.code === 'K001')).not.toHaveProperty('cabinetTier');
    // 旧页面带上下柜提示保存规则：不认，存下来的规则里没有
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { cabinetParity: 'odd_upper' })).status).toBe(200);
    expect((await board()).rules).not.toHaveProperty('cabinetParity');
    await ctx.sql`UPDATE hand_tags SET cabinet_tier = NULL WHERE id = ${k1.id}`;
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
