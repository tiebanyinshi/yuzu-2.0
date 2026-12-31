// 8.3.36 I10 柜况并进发卡台 + 店主 2026-12-04 柜子三类型（上柜 / 下柜 / 通柜，VIP 默认通柜；docs/CASHIER_V8326.md 第 25 节；迁移 818 / 819 / 826 / 827）
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { cabinetTierOf, idleMinutesOf, type BoardTag, type FrontdeskBoard } from '@shared/frontdesk';
import { parseHandTagCsv } from '@shared/hand-tag-import';
import { idleFirst, idleText } from '../src/client/features/frontline/lockerDeskModel';
import type { Actor } from '../src/server/lib/context';
import { cancelVisit, checkin, swapTag } from '../src/server/modules/frontdesk/visits';
import { api, setup, type TestContext } from './helpers';

const MIN = 60_000;

test('柜子三类型（上柜 / 下柜 / 通柜）与空闲时长（纯函数）', async ({ step }) => {
  await step('单张设了的照设的；没设的按规则：VIP 柜为通柜、普通柜按末位单双号；不提示或末位非数字为 null', () => {
    expect(cabinetTierOf({ code: 'A101', cabinetTier: 'lower' }, 'odd_upper')).toBe('lower');
    expect(cabinetTierOf({ code: 'A101', cabinetTier: 'full' }, 'none')).toBe('full');
    expect(cabinetTierOf({ code: 'A101', cabinetTier: null }, 'none')).toBeNull();
    expect(cabinetTierOf({ code: 'A101', kind: 'normal', cabinetTier: null }, 'odd_upper')).toBe('upper');
    expect(cabinetTierOf({ code: 'A102', kind: 'normal', cabinetTier: null }, 'odd_upper')).toBe('lower');
    // 男女宾 A / B / C / D 四区普通柜按单号上柜、双号下柜（店主 2026-12-30 调整）
    for (const code of ['A8061', 'B8187', 'C8301', 'D8401', 'A6001', 'B6215', 'C6291', 'D6751']) {
      expect(cabinetTierOf({ code, kind: 'normal', cabinetTier: null }, 'odd_upper'), code).toBe('upper');
    }
    for (const code of ['A8060', 'B8186', 'C8300', 'D8400', 'A6010', 'B6216', 'C6290', 'D6750']) {
      expect(cabinetTierOf({ code, kind: 'normal', cabinetTier: null }, 'odd_upper'), code).toBe('lower');
    }
    expect(cabinetTierOf({ code: 'A8061', kind: 'normal', cabinetTier: null }, 'even_upper')).toBe('lower');
    expect(cabinetTierOf({ code: 'A8060', kind: 'normal', cabinetTier: null }, 'even_upper')).toBe('upper');
    // VIP 柜：开启单双号规则时无论单双号均为通柜；不提示时为 null；单张覆盖照设的
    expect(cabinetTierOf({ code: '9111', kind: 'vip', cabinetTier: null }, 'even_upper')).toBe('full');
    expect(cabinetTierOf({ code: '9070', kind: 'vip', cabinetTier: null }, 'even_upper')).toBe('full');
    expect(cabinetTierOf({ code: '9070', kind: 'vip', cabinetTier: null }, 'odd_upper')).toBe('full');
    expect(cabinetTierOf({ code: '9111', kind: 'vip', cabinetTier: null }, 'none')).toBeNull();
    expect(cabinetTierOf({ code: '9111', kind: 'vip', cabinetTier: 'upper' }, 'even_upper')).toBe('upper');
  });
  await step('CSV 清单解析支持可选 cabinet_tier 列（上柜 / 下柜 / 通柜）且向后兼容旧 5 列', () => {
    const ok = parseHandTagCsv('code,gender,kind,area,vip_level,cabinet_tier\nA8060,male,normal,A,,上柜\nA8061,male,normal,A,,lower\n9111,male,vip,,5,通柜\nA8062,male,normal,A,,\n');
    expect(ok.errors).toEqual([]);
    expect(ok.rows.map((r) => [r.code, r.cabinetTier])).toEqual([
      ['A8060', 'upper'],
      ['A8061', 'lower'],
      ['9111', 'full'],
      ['A8062', null],
    ]);
    const legacy = parseHandTagCsv('code,gender,kind,area,vip_level\nA8060,male,normal,A,\n');
    expect(legacy.errors).toEqual([]);
    expect(legacy.rows[0]!.cabinetTier).toBeUndefined();
    const bad = parseHandTagCsv('code,gender,kind,cabinet_tier\nA8060,male,normal,中柜\n');
    expect(bad.errors).toHaveLength(1);
    expect(bad.errors[0]!.message).toContain('柜子类型');
  });
  await step('空了多久：在用的、从没发过的为 null；写法分钟、小时、天', () => {
    const now = Date.parse('2026-12-04T10:00:00Z');
    expect(idleMinutesOf({ visit: {}, lastReleasedAt: '2026-12-04T09:00:00Z' }, now)).toBeNull();
    expect(idleMinutesOf({ visit: null, lastReleasedAt: null }, now)).toBeNull();
    expect(idleMinutesOf({ visit: null, lastReleasedAt: '2026-12-04T09:25:30Z' }, now)).toBe(34);
    expect(idleText(34)).toBe('空 34 分钟');
    expect(idleText(150)).toBe('空 2.5 小时');
    expect(idleText(3 * 1440 + 5)).toBe('空 3 天');
  });
  await step('闲置最久优先：空闲的按空了多久从长到短（从没发过的最前），别的状态在后面、照原来的先后', () => {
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

test('手牌的三类型（上柜 / 下柜 / 通柜）与手牌板', async ({ step }) => {
  await step('后台改手牌可设上柜 / 下柜 / 通柜、清掉；不带就不改；记进操作记录；手牌板带出来', async () => {
    const k1 = await tagOf('K001');
    expect(k1.cabinetTier).toBeNull();
    const put = (body: object) => api(ctx.app, ctx.owner, 'PUT', `/api/frontdesk/tags/${k1.id}`, { zone: 'male', active: true, ...body });
    expect((await put({ cabinetTier: 'middle' })).status).toBe(400);
    expect((await put({ cabinetTier: 'upper' })).status).toBe(200);
    expect((await tagOf('K001')).cabinetTier).toBe('upper');
    // 通柜（full）
    expect((await put({ cabinetTier: 'full' })).status).toBe(200);
    expect((await tagOf('K001')).cabinetTier).toBe('full');
    // 旧页面不带这一项：不改
    expect((await put({})).status).toBe(200);
    expect((await tagOf('K001')).cabinetTier).toBe('full');
    const [log] = await ctx.sql<{ detail: { before: { cabinetTier: string | null }; after: { cabinetTier: string | null } } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'hand_tag_updated' AND target_id = ${String(k1.id)} ORDER BY id ASC LIMIT 1`;
    expect(log?.detail.before.cabinetTier ?? null).toBeNull();
    expect(log?.detail.after.cabinetTier).toBe('upper');
    expect((await put({ cabinetTier: null })).status).toBe(200);
    expect((await tagOf('K001')).cabinetTier).toBeNull();
    // 数据库约束：允许 upper / lower / full，拦截其他值
    await expect(ctx.sql`UPDATE hand_tags SET cabinet_tier = 'middle' WHERE id = ${k1.id}`).rejects.toThrow();
  });
  await step('按清单导入与按规则批量添加均支持柜子类型（上柜 / 下柜 / 通柜）', async () => {
    const imp = await api<{ created: number; updated: number; blocked: { code: string; reason: string }[] }>(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/import', {
      dryRun: false,
      rows: [
        { code: 'T1001', zone: 'male', kind: 'normal', vipLevel: null, cabinetTier: 'lower' },
        { code: 'T1002', zone: 'male', kind: 'normal', vipLevel: null, cabinetTier: 'upper' },
        { code: '9901', zone: 'male', kind: 'vip', vipLevel: 2, cabinetTier: 'full' },
      ],
    });
    expect(imp.status, JSON.stringify(imp.body)).toBe(200);
    expect(imp.body.created).toBe(3);
    expect((await tagOf('T1001')).cabinetTier).toBe('lower');
    expect((await tagOf('T1002')).cabinetTier).toBe('upper');
    expect((await tagOf('9901')).cabinetTier).toBe('full');

    // 不带 cabinetTier 再次导入：保留已有柜子类型不变
    const impKeep = await api<{ unchanged: number }>(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/import', {
      dryRun: false,
      rows: [{ code: '9901', zone: 'male', kind: 'vip', vipLevel: 2 }],
    });
    expect(impKeep.status).toBe(200);
    expect(impKeep.body.unchanged).toBe(1);
    expect((await tagOf('9901')).cabinetTier).toBe('full');

    // 按规则批量添加指定通柜
    const gen = await api<{ created: number; codes: string[] }>(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/generate', {
      prefix: '',
      start: 9911,
      count: 2,
      width: 4,
      zone: 'female',
      kind: 'vip',
      vipLevel: 3,
      cabinetTier: 'full',
      skipEndDigits: [4],
      skipAnyDigits: [],
      clientKey: randomUUID(),
      storeId: 1,
    });
    expect(gen.status, JSON.stringify(gen.body)).toBe(200);
    expect(gen.body.created).toBe(2);
    expect((await tagOf('9911')).cabinetTier).toBe('full');
    expect((await tagOf('9912')).cabinetTier).toBe('full');
  });
  await step('前台规则：柜子类型提示默认单号上柜双号下柜，只收三种', async () => {
    expect((await board()).rules.cabinetParity).toBe('odd_upper');
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { cabinetParity: 'all_upper' })).status).toBe(400);
    const even = await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { cabinetParity: 'even_upper' });
    expect(even.status, JSON.stringify(even.body)).toBe(200);
    expect((await board()).rules.cabinetParity).toBe('even_upper');
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { cabinetParity: 'none' })).status).toBe(200);
    expect((await board()).rules.cabinetParity).toBe('none');
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', { cabinetParity: 'odd_upper' })).status).toBe(200);
    expect((await board()).rules.cabinetParity).toBe('odd_upper');
  });
  await step('空出来的时刻：从没发过为空；在用的为空；离场（撤销来访）、换走以后是最晚那一次', async () => {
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
