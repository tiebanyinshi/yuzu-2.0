// 取消手牌押金 / 预付 10 万硬上限，改为后台留空不限、默认不限（店主 2026-12-28 YJ1）。
// 覆盖：
//   1. 默认 tagDepositMaxCents === null 时，现金 / 微信 / 银行卡收押金、预付、拆分预付、外出锁牌、团员/主牌离场定金、团队预授权均可超 10 万（含 ¥500,000 / ¥5,000,000 / ¥50,000,000）；
//   2. 会员储值扣押金照旧受会员单笔消费上限（maxConsumeCents）管控；
//   3. 后台规则校验与自定义上限（如 ¥500 / ¥500,000）全入口严格拦截（DEPOSIT_TOO_LARGE）；
//   4. 存量旧库平滑升级（无新版标记的 10_000_000 → 不限、旧自定义 50_000 保留；新版手动填 100,000 元严格生效，不向页面泄露内部标记）。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import type { FrontdeskBoard, FrontdeskRules, VisitDetail } from '../src/shared/frontdesk';
import { TAG_DEPOSIT_SAFE_MAX_CENTS } from '../src/shared/tag-deposit';
import { api, createMember, errCode as code, rechargeBody, setup, type TestContext } from './helpers';
import { pinBusinessDayAwayFromNow } from './business-day-pin';
import { arriveTeam, checkinTag, frontdeskChecksOk, seqTag } from './desk-kit';

let ctx: TestContext;
let today: string;
let tagNo = 0;

const enter = (opts?: { memberId?: number }) => checkinTag(ctx, seqTag('U', ++tagNo), opts);
const getRules = async () => (await api<FrontdeskRules>(ctx.app, ctx.owner, 'GET', '/api/frontdesk/rules')).body;
const putRules = (body: Record<string, unknown>) => api<FrontdeskRules>(ctx.app, ctx.owner, 'PUT', '/api/frontdesk/rules', body);
const deposit = (visitId: number, body: Record<string, unknown>) =>
  api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visitId}/deposits`, {
    clientKey: randomUUID(),
    reason: '大额押金',
    ref: '',
    ...body,
  });

beforeAll(async () => {
  ctx = await setup();
  await pinBusinessDayAwayFromNow(ctx);
  expect((await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'U', from: 1, to: 50, width: 3, zone: 'male' })).status).toBe(200);
  expect((await api(ctx.app, ctx.clerk, 'POST', '/api/shifts', { openingCash: 0 })).status).toBe(200);
  today = (await api<{ date: string }>(ctx.app, ctx.clerk, 'GET', '/api/group-bookings')).body.date;
}, 60_000);

afterAll(async () => {
  await ctx?.close();
});

test('默认留空不限：大额押金、预付、拆分预付、外出锁牌、团队主牌定金与预授权均放行，储值仍受钱包单笔消费上限管控', async ({ step }) => {
  await step('默认规则 tagDepositMaxCents 为 null，单笔收 ¥500,000 / ¥5,000,000 / ¥50,000,000（现金/微信/银行卡）均可正常入账', async () => {
    const rules = await getRules();
    expect(rules.tagDepositMaxCents).toBeNull();
    expect('tagDepositMaxV2' in rules).toBe(false);

    const v1 = await enter();
    const rCash = await deposit(v1.id, { amount: 50_000_000, method: 'cash', kind: 'deposit' }); // ¥500,000
    expect(rCash.status, JSON.stringify(rCash.body)).toBe(200);
    expect(rCash.body.deposits!.at(-1)!.amount).toBe(50_000_000);

    const v2 = await enter();
    const rWechat = await deposit(v2.id, { amount: 500_000_000, method: 'wechat', kind: 'current_bill_prepay', reason: '预付当前消费' }); // ¥5,000,000
    expect(rWechat.status, JSON.stringify(rWechat.body)).toBe(200);
    expect(rWechat.body.deposits!.at(-1)!.amount).toBe(500_000_000);

    const v3 = await enter();
    const rBank = await deposit(v3.id, { amount: 5_000_000_000, method: 'bank_card', kind: 'current_bill_prepay', reason: '预付当前消费' }); // ¥50,000,000
    expect(rBank.status, JSON.stringify(rBank.body)).toBe(200);
    expect(rBank.body.deposits!.at(-1)!.amount).toBe(5_000_000_000);

    // 超技术防溢出上限拒绝 400
    const overSafe = await deposit(v3.id, { amount: TAG_DEPOSIT_SAFE_MAX_CENTS + 1, method: 'bank_card' });
    expect(overSafe.status).toBe(400);
  });

  await step('拆分预付、批量外出锁牌、团队主牌定金离场、团队预授权均可超原 10 万硬上限', async () => {
    const a = await enter();
    const b = await enter();
    const splitRes = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/deposits/split', {
      clientKey: randomUUID(),
      method: 'bank_card',
      reason: '预付当前消费',
      kind: 'current_bill_prepay',
      items: [
        { visitId: a.id, amount: 200_000_000 }, // ¥2,000,000
        { visitId: b.id, amount: 300_000_000 }, // ¥3,000,000
      ],
    });
    expect(splitRes.status, JSON.stringify(splitRes.body)).toBe(200);

    const awayRes = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/away-locks/batch', {
      clientKey: randomUUID(),
      minutes: null,
      method: 'bank_card',
      items: [
        { visitId: a.id, amount: 50_000_000 }, // ¥500,000
        { visitId: b.id, amount: 0 },
      ],
    });
    expect(awayRes.status, JSON.stringify(awayRes.body)).toBe(200);

    // 团队主手牌预授权与主牌先走收大额定金（¥5,000,000）
    const c1 = seqTag('U', ++tagNo);
    const c2 = seqTag('U', ++tagNo);
    const { visits } = await arriveTeam(ctx, { businessDate: today, teamName: '大额团', expectedCount: 2 }, [c1, c2]);
    const masterId = visits[c1]!;
    const preauth = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${masterId}/team-preauths`, {
      clientKey: randomUUID(),
      amount: 500_000_000, // ¥5,000,000
      posRef: 'AUTH99887766',
      expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
      guarantor: '王总',
    });
    expect(preauth.status, JSON.stringify(preauth.body)).toBe(200);

    const masterLeave = await api<VisitDetail>(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${masterId}/team-leave`, {
      clientKey: randomUUID(),
      payments: [{ method: 'bank_card', amount: 500_000_000, ref: 'POS500W' }],
    });
    expect(masterLeave.status, JSON.stringify(masterLeave.body)).toBe(200);
    expect(masterLeave.body.deposits!.some((d) => d.kind === 'group_master_prepay' && d.amount === 500_000_000)).toBe(true);
  });

  await step('会员储值扣押金照旧受会员单笔消费上限（maxConsumeCents）管控，不受取消押金上限影响', async () => {
    const m = await createMember(ctx, '大额储值会员');
    expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { maxConsumeCents: 20_000 })).status).toBe(200);
    try {
      expect((await api(ctx.app, ctx.owner, 'POST', '/api/recharges', rechargeBody(m.id, 50_000, 0))).status).toBe(200);
      const v = await enter({ memberId: m.id });
      const overWallet = await deposit(v.id, { amount: 30_000, method: 'wallet', expectedSplit: { principal: 30_000, bonus: 0 } });
      expect(code(overWallet)).toBe('OVER_LIMIT');
    } finally {
      expect((await api(ctx.app, ctx.owner, 'PUT', '/api/settings', { maxConsumeCents: 2_000_000 })).status).toBe(200);
    }
    await frontdeskChecksOk(ctx);
  });
});

test('后台规则校验与自定义单笔上限全入口拦截', async ({ step }) => {
  await step('后台校验：允许留空保存为 null；默认押金解除 10 万限制；填了上限须 ≥ ¥1、≤ 技术上限且不小于先填好的默认押金', async () => {
    // 默认押金可超过原 10 万硬上限
    const highDef = await putRules({ tagDepositDefaultCents: 20_000_000, tagDepositMaxCents: null });
    expect(highDef.status, JSON.stringify(highDef.body)).toBe(200);
    expect(highDef.body.tagDepositDefaultCents).toBe(20_000_000);
    expect(highDef.body.tagDepositMaxCents).toBeNull();

    // 上限小于先填好的默认押金 → 400
    expect((await putRules({ tagDepositMaxCents: 10_000_000 })).status).toBe(400);
    // 恢复默认押金 ¥100
    expect((await putRules({ tagDepositDefaultCents: 10_000, tagDepositMaxCents: null })).status).toBe(200);

    // 上限 < ¥1、> 技术上限 → 400
    expect((await putRules({ tagDepositDefaultCents: 0, tagDepositMaxCents: 0 })).status).toBe(400);
    expect((await putRules({ tagDepositDefaultCents: 0, tagDepositMaxCents: 99 })).status).toBe(400);
    expect((await putRules({ tagDepositMaxCents: TAG_DEPOSIT_SAFE_MAX_CENTS + 1 })).status).toBe(400);
    // 默认押金 > 0 时上限不能小于默认押金；默认押金为 0 时可设为 ¥50
    expect((await putRules({ tagDepositDefaultCents: 10_000, tagDepositMaxCents: 5_000 })).status).toBe(400);
    expect((await putRules({ tagDepositDefaultCents: 0, tagDepositMaxCents: 5_000 })).status).toBe(200);
    // 恢复默认
    expect((await putRules({ tagDepositDefaultCents: 10_000, tagDepositMaxCents: null })).status).toBe(200);
  });

  await step('手动设自定义上限 ¥500,000（50_000_000 分）：单牌、拆分预付、外出批量、团队主牌离场均严格拦截超额并放行上限内金额', async () => {
    expect((await putRules({ tagDepositMaxCents: 50_000_000 })).status).toBe(200);
    try {
      const v1 = await enter();
      const v2 = await enter();
      // 单牌押金 / 预付超限拦截，恰好等于上限放行
      const overSingle = await deposit(v1.id, { amount: 50_000_001, method: 'bank_card' });
      expect(code(overSingle)).toBe('DEPOSIT_TOO_LARGE');
      expect((overSingle.body as unknown as { error: { message: string } }).error.message).toContain('后台「收银台」设的上限');
      expect((await deposit(v1.id, { amount: 50_000_000, method: 'bank_card' })).status).toBe(200);

      // 拆分预付超限拦截
      const overSplit = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/deposits/split', {
        clientKey: randomUUID(),
        method: 'bank_card',
        reason: '预付当前消费',
        items: [
          { visitId: v1.id, amount: 10_000 },
          { visitId: v2.id, amount: 50_000_001 },
        ],
      });
      expect(code(overSplit)).toBe('DEPOSIT_TOO_LARGE');

      // 批量外出锁牌超限拦截
      const overAway = await api(ctx.app, ctx.clerk, 'POST', '/api/frontdesk/away-locks/batch', {
        clientKey: randomUUID(),
        minutes: null,
        method: 'bank_card',
        items: [
          { visitId: v1.id, amount: 10_000 },
          { visitId: v2.id, amount: 50_000_001 },
        ],
      });
      expect(code(overAway)).toBe('DEPOSIT_TOO_LARGE');

      // 团队主牌先走收超限定金拦截
      const t1 = seqTag('U', ++tagNo);
      const t2 = seqTag('U', ++tagNo);
      const { visits } = await arriveTeam(ctx, { businessDate: today, teamName: '限额团', expectedCount: 2 }, [t1, t2]);
      const overTeam = await api(ctx.app, ctx.clerk, 'POST', `/api/frontdesk/visits/${visits[t1]!}/team-leave`, {
        clientKey: randomUUID(),
        payments: [{ method: 'bank_card', amount: 50_000_001, ref: 'POSOVER' }],
      });
      expect(code(overTeam)).toBe('DEPOSIT_TOO_LARGE');
    } finally {
      expect((await putRules({ tagDepositMaxCents: null })).status).toBe(200);
    }
    await frontdeskChecksOk(ctx);
  });
});

test('存量门店平滑升级：旧强制默认 10 万自动视作不限、旧自定义值保留、新版手动填 10 万严格生效', async ({ step }) => {
  const [snapshot] = await ctx.sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = 'frontdesk_rules'`;
  const writeRawRules = async (val: Record<string, unknown>) => {
    await ctx.sql`
      INSERT INTO settings (key, value) VALUES ('frontdesk_rules', ${ctx.sql.json(val as never)})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  };
  try {
    await step('存量仅存旧强制默认 tagDepositMaxCents: 10_000_000（无 tagDepositMaxV2）：自动平滑升级为 null（不限）', async () => {
      await writeRawRules({ selfVoidMinutes: 15, tagDepositDefaultCents: 10_000, tagDepositMaxCents: 10_000_000 });
      const rules = await getRules();
      expect(rules.tagDepositMaxCents).toBeNull();
      expect('tagDepositMaxV2' in rules).toBe(false);
      const board = (await api<FrontdeskBoard>(ctx.app, ctx.clerk, 'GET', '/api/frontdesk/board')).body;
      expect(board.rules.tagDepositMaxCents).toBeNull();
      expect('tagDepositMaxV2' in board.rules).toBe(false);

      // 能收超过 10 万的大额押金
      const v = await enter();
      expect((await deposit(v.id, { amount: 50_000_000, method: 'bank_card' })).status).toBe(200);

      // 仅改其他无关规则后仍保持 null（不限）
      const patched = await putRules({ selfVoidMinutes: 20 });
      expect(patched.status).toBe(200);
      expect(patched.body.tagDepositMaxCents).toBeNull();
    });

    await step('存量门店曾刻意调低过（如 tagDepositMaxCents: 50_000，无 tagDepositMaxV2）：升级后尊重保留原设值并继续拦截', async () => {
      await writeRawRules({ selfVoidMinutes: 15, tagDepositDefaultCents: 10_000, tagDepositMaxCents: 50_000 });
      expect((await getRules()).tagDepositMaxCents).toBe(50_000);
      const v = await enter();
      expect(code(await deposit(v.id, { amount: 60_000, method: 'cash' }))).toBe('DEPOSIT_TOO_LARGE');
      expect((await deposit(v.id, { amount: 50_000, method: 'cash' })).status).toBe(200);
      // 改其他无关规则也继续保留 50_000
      const patched = await putRules({ selfVoidMinutes: 18 });
      expect(patched.status).toBe(200);
      expect(patched.body.tagDepositMaxCents).toBe(50_000);
    });

    await step('新版显式保存 tagDepositMaxCents: 10_000_000（故意设 10 万元）：严格按 10 万生效，清成 null 后恢复不限', async () => {
      const saved = await putRules({ tagDepositMaxCents: 10_000_000 });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      expect(saved.body.tagDepositMaxCents).toBe(10_000_000);
      expect('tagDepositMaxV2' in saved.body).toBe(false);
      // 库里带内部标记，读回来仍是 10_000_000
      const [stored] = await ctx.sql<{ value: Record<string, unknown> }[]>`SELECT value FROM settings WHERE key = 'frontdesk_rules'`;
      expect(stored!.value.tagDepositMaxV2).toBe(true);
      expect((await getRules()).tagDepositMaxCents).toBe(10_000_000);

      const v = await enter();
      expect(code(await deposit(v.id, { amount: 10_000_001, method: 'bank_card' }))).toBe('DEPOSIT_TOO_LARGE');
      expect((await deposit(v.id, { amount: 10_000_000, method: 'bank_card' })).status).toBe(200);

      // 后台留空保存为 null 后恢复不限
      const cleared = await putRules({ tagDepositMaxCents: null });
      expect(cleared.status).toBe(200);
      expect(cleared.body.tagDepositMaxCents).toBeNull();
      expect((await deposit(v.id, { amount: 10_000_001, method: 'bank_card' })).status).toBe(200);
    });
  } finally {
    if (snapshot) {
      await ctx.sql`UPDATE settings SET value = ${ctx.sql.json(snapshot.value as never)} WHERE key = 'frontdesk_rules'`;
    } else {
      await ctx.sql`DELETE FROM settings WHERE key = 'frontdesk_rules'`;
    }
  }
  await frontdeskChecksOk(ctx);
});

test('大额现金押金（¥50,000,000）开启交班盲点后正常提交实点与交班，跨班次退回亦正常交班（PR #1081 Codex P1）', async ({ step }) => {
  await step('开交班盲点 → 店主开班收 ¥50,000,000 现金押金 → 盲点实点 5,000,000,000 → 交班通过；下一班退回该押金（应有现金 -5,000,000,000）照常交班', async () => {
    expect((await putRules({ shiftBlind: true })).status).toBe(200);
    try {
      const s1 = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/shifts', { openingCash: 0 });
      expect(s1.status, JSON.stringify(s1.body)).toBe(200);
      const shift1Id = s1.body.id;

      const v = await enter();
      const dep = await api<VisitDetail>(ctx.app, ctx.owner, 'POST', `/api/frontdesk/visits/${v.id}/deposits`, {
        clientKey: randomUUID(),
        amount: 5_000_000_000, // ¥50,000,000 现金
        method: 'cash',
        reason: '大额现金押金交班回归',
        ref: '',
      });
      expect(dep.status, JSON.stringify(dep.body)).toBe(200);
      const depositId = dep.body.deposits!.at(-1)!.id;

      // 提交交班盲点实点（超过 int4 上限 2,147,483,647）
      const blind1 = await api(ctx.app, ctx.owner, 'POST', `/api/shifts/${shift1Id}/blind-count`, { countedCash: 5_000_000_000 });
      expect(blind1.status, JSON.stringify(blind1.body)).toBe(200);
      // 交班
      const close1 = await api(ctx.app, ctx.owner, 'POST', `/api/shifts/${shift1Id}/close`, { countedCash: 5_000_000_000, expectedCash: 5_000_000_000 });
      expect(close1.status, JSON.stringify(close1.body)).toBe(200);

      const [row1] = await ctx.sql<{ expectedCash: number; countedCash: number }[]>`SELECT expected_cash, counted_cash FROM shifts WHERE id = ${shift1Id}`;
      expect(row1).toEqual({ expectedCash: 5_000_000_000, countedCash: 5_000_000_000 });
      const [bc1] = await ctx.sql<{ countedCash: number }[]>`SELECT counted_cash FROM shift_blind_counts WHERE shift_id = ${shift1Id}`;
      expect(bc1!.countedCash).toBe(5_000_000_000);

      // 下一班次退回该 ¥50,000,000 现金押金（应有现金为 -5,000,000,000）→ 盲点实点 0 → 正常交班
      const s2 = await api<{ id: number }>(ctx.app, ctx.owner, 'POST', '/api/shifts', { openingCash: 0 });
      expect(s2.status, JSON.stringify(s2.body)).toBe(200);
      const shift2Id = s2.body.id;
      const refRes = await api(ctx.app, ctx.owner, 'POST', `/api/frontdesk/deposits/${depositId}/refund`, { clientKey: randomUUID() });
      expect(refRes.status, JSON.stringify(refRes.body)).toBe(200);

      const blind2 = await api(ctx.app, ctx.owner, 'POST', `/api/shifts/${shift2Id}/blind-count`, { countedCash: 0 });
      expect(blind2.status, JSON.stringify(blind2.body)).toBe(200);
      const close2 = await api(ctx.app, ctx.owner, 'POST', `/api/shifts/${shift2Id}/close`, { countedCash: 0, expectedCash: -5_000_000_000 });
      expect(close2.status, JSON.stringify(close2.body)).toBe(200);
    } finally {
      expect((await putRules({ shiftBlind: false })).status).toBe(200);
    }
    await frontdeskChecksOk(ctx);
  });
});
