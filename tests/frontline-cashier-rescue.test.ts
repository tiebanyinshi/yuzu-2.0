// 收银台抢救（店主 2026-12-05，docs/CASHIER_RESCUE.md 第 3.2 节）里的纯逻辑：
// 风险手牌的「挂账多」跟后台「客人规则」的高风险挂账金额走（原来写死 ¥2,000），0 = 不按金额。秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import { test } from './steps';
import type { BoardTag } from '../src/shared/frontdesk';
import { DEFAULT_GUEST_RULES } from '../src/shared/frontdesk-v8223';
import { payMethodsOf } from '../src/client/features/frontline/cashierDeskModel';
import { tagReasons } from '../src/shared/guest-pending';
import { dropPayees } from '../src/client/features/frontline/cashierDeskTeam';
import { addPlan } from '../src/client/features/frontline/cashierDeskTeamLeave';
import { creditedOf, overPaidNotice, payByNote, rechargeNeedOf, seedPresets } from '../src/client/features/frontline/cashierDeskPay';
import type { TagDeposit } from '../src/shared/tag-deposit';
import { prepaidNote, settleDeltaNote, stayShortOf } from '../src/client/features/frontline/cashierDeskPrepay';
import { refreshRowMembers, type PayMember, type PayRow } from '../src/client/features/frontdesk/payments';

const now = Date.parse('2026-12-05T12:00:00+08:00');
const tag = (amountCents: number) =>
  ({
    code: 'A8060',
    visit: { checkedInAt: '2026-12-05T10:00:00+08:00', amountCents, awayLocked: false, awayLockUntil: null, awaySince: null, openTodos: 0 },
  }) as unknown as BoardTag;
const marks = (amount: number, limit: number) => tagReasons(tag(amount), now, { risk: { ...DEFAULT_GUEST_RULES.risk, amountCents: limit } }).map((r) => r.short);

test('收银台左栏「挂账多」的门槛读后台客人规则（店主 2026-12-27 起和发卡台「客人待处理」同一套算法）', async ({ step: checkStep }) => {
  await checkStep('没传门槛时按默认规则（¥2,000）', () => {
    expect(DEFAULT_GUEST_RULES.risk.amountCents).toBe(200_000);
    expect(marks(199_999, 200_000)).toEqual([]);
    expect(marks(200_000, 200_000)).toEqual(['挂账多']);
  });
  await checkStep('后台改成 ¥500：挂 ¥500 就算挂账多，¥499.99 不算', () => {
    expect(marks(50_000, 50_000)).toEqual(['挂账多']);
    expect(marks(49_999, 50_000)).toEqual([]);
  });
  await checkStep('后台设 0（不按金额）：挂多少都不算', () => expect(marks(10_000_000, 0)).toEqual([]));
});

test('seedPresets：押金自动抵扣不超过扣掉会员折扣、次卡以后的应收（排查 2026-12-05 P1）', async ({ step: checkStep }) => {
  const dep = (amount: number, method: 'cash' | 'wallet' = 'cash') => ({ id: 1, depositNo: 'D1', method, amount }) as unknown as TagDeposit;

  await checkStep('会员折扣 ¥10、押着 ¥100 现金预付、折前应收 ¥100：押金只带 ¥90（原来带满 ¥100，加上折扣多收 ¥10、回车结不了）', () => {
    const rows = seedPresets({ deposits: [dep(10_000)] }, 10_000, null, null, [], creditedOf({ amount: 1_000 }, null));
    expect(rows.map(([m, a]) => [m, a])).toEqual([['cash', 9_000]]);
  });
  await checkStep('次卡抵 ¥30 时同样扣掉；没选次卡的用法（payments 为空）不扣', () => {
    expect(creditedOf(null, { amount: 3_000, payments: [{}] })).toBe(3_000);
    expect(creditedOf(null, { amount: 3_000, payments: [] })).toBe(0);
    expect(seedPresets({ deposits: [dep(10_000)] }, 10_000, null, null, [], 3_000).map(([, a]) => a)).toEqual([7_000]);
  });
  await checkStep('没有自动带上的优惠时照旧：押金按应收带，储值押金不自动抵', () => {
    expect(seedPresets({ deposits: [dep(4_000), dep(20_000)] }, 10_000, null, null, []).map(([, a]) => a)).toEqual([4_000, 6_000]);
    expect(seedPresets({ deposits: [dep(10_000, 'wallet')] }, 10_000, null, null, [])).toEqual([]);
  });
  await checkStep('押金抵扣的那一笔记着押金单号：收款方式下拉不给它（Codex #309 P1：改成微信就成了凭空的退现金、收微信）', () => {
    const [[method, , patch]] = seedPresets({ deposits: [dep(5_000)] }, 10_000, null, null, []) as [[string, number, { deposit?: string; ref?: string }]];
    expect(method).toBe('cash');
    expect(patch).toMatchObject({ deposit: 'D1', ref: '押金 D1 抵扣', depositKind: 'deposit' });
    const [[, , pre]] = seedPresets({ deposits: [{ ...dep(5_000), kind: 'current_bill_prepay' }] }, 10_000, null, null, []) as [
      [string, number, { deposit?: string; ref?: string; depositKind?: string }],
    ];
    expect(pre).toMatchObject({ deposit: 'D1', ref: '预付 D1 抵扣', depositKind: 'current_bill_prepay' });
  });
});

describe('overPaidNotice：非现金多收时回车写明原因', () => {
  it('还差为负数才提示，金额写多收了多少', () => {
    expect(overPaidNotice(-1_000)).toMatchObject({ tone: 'error', title: '多收了 ¥10.00' });
    expect(overPaidNotice(0)).toBeNull();
    expect(overPaidNotice(500)).toBeNull();
    expect(overPaidNotice(null)).toBeNull();
  });
});

test('refreshRowMembers：收款途中充了值，储值那一笔换成最新余额（排查 2026-12-05 P1）', async ({ step: checkStep }) => {
  const m = (principal: number) => ({ id: 7, name: '林会员', memberNo: 'M7', status: 'active', principalBalance: principal, bonusBalance: 3_000, spendQuota: null }) as unknown as PayMember;
  const row = (member: PayMember | null, id = 1) => ({ id, method: 'wallet', amount: '80.00', member }) as unknown as PayRow;

  await checkStep('结账核对重取到充值后的余额：储值行的会员换成新的；没变的、没选会员的原样（同一个数组）', () => {
    const before = [row(m(5_000)), row(null, 2)];
    const after = refreshRowMembers(before, [m(105_000)]);
    expect(after[0]!.member!.principalBalance).toBe(105_000);
    expect(after[1]).toBe(before[1]);
    const same = [row(m(5_000))];
    expect(refreshRowMembers(same, [m(5_000)])).toBe(same);
  });
  await checkStep('核对数据还没取到、或这位会员不在本次结账里：原样，交给原来的核对去提示', () => {
    const list = [row(m(5_000))];
    expect(refreshRowMembers(list, null)).toBe(list);
    expect(refreshRowMembers(list, [{ ...m(9_000), id: 8 }])).toBe(list);
  });
});

describe('payMethodsOf：没有「挂账」权限时挂账灰着（排查 2026-12-05）', () => {
  it('有权限能选；没权限灰着、写明找谁，↑↓ 跳过它', () => {
    const yes = payMethodsOf('off');
    const account = yes.list.find((m) => m.id === 'account')!;
    expect(yes.offOf(account)).toBeNull();
    const no = payMethodsOf('off', false);
    expect(no.offOf(account)).toMatch(/「挂账」权限/);
    const at = no.list.indexOf(account);
    expect(no.step(at - 1, 1)).not.toBe(at);
  });
});

describe('payByNote：代付写进结账单备注（排查 2026-12-05）', () => {
  const code = (id: number) => ({ 1: 'A8060', 2: 'B8186', 3: 'A8061' })[id] ?? '';
  it('没有代付是空串；有就写「代付：A 由 B 买单」，几对用「；」隔开，不超过 200 字', () => {
    expect(payByNote({}, code)).toBe('');
    expect(payByNote({ 1: 2 }, code)).toBe('代付：A8060 由 B8186 买单');
    expect(payByNote({ 1: 2, 3: 2 }, code)).toBe('代付：A8060 由 B8186 买单；A8061 由 B8186 买单');
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [i + 10, 2]));
    expect(payByNote(many, () => 'X12345678').length).toBeLessThanOrEqual(200);
  });
  it('带上这次结账离场的几张时，只写付钱的那张在里面的那几对（代付离场 2026-12-16 起组里别的代付不写进来）', () => {
    expect(payByNote({ 1: 2, 3: 4 }, code, [1, 2])).toBe('代付：A8060 由 B8186 买单');
    expect(payByNote({ 1: 2 }, code, [3])).toBe('');
  });
});

describe('dropPayees：设代付时被代付的那张手选的去掉（排查 2026-12-05；CX10 起每张三种）', () => {
  it('A（id 1）先标「这次不管」、再设由 B（id 2）代付：A 手选的去掉、跟着 B 走；别的手选的不动', () => {
    const picks = { key: 'g', map: { 1: 'skip', 3: 'stay' } as const };
    expect(dropPayees(picks, { 1: 2 })).toEqual({ key: 'g', map: { 3: 'stay' } });
    expect(dropPayees(picks, {})).toBe(picks);
  });
});

test('rechargeNeedOf：「去充值」的至少充多少与会员条口径一样（排查 2026-12-05）', async ({ step: checkStep }) => {
  const dep = (method: 'cash' | 'wallet', amount: number, memberId: number | null = null) => ({ method, amount, memberId });

  await checkStep('收款前：应收 − 现金类押金自动抵的 − 这位会员押着的储值押金', () =>
    expect(rechargeNeedOf(7, 50_000, 10_000, null, [dep('cash', 10_000), dep('wallet', 5_000, 7), dep('wallet', 3_000, 8)])).toEqual({ cents: 35_000, label: '还要用储值付的' }),
  );

  await checkStep('收款中：按还差，加回这位会员已登记的储值那几笔（充完值它们照样扣）', () => {
    const pay = {
      remaining: 20_000,
      rows: [
        { method: 'wallet', member: { id: 7 } },
        { method: 'cash', member: null },
      ],
      rowCents: [8_000, 12_000],
    } as unknown as Parameters<typeof rechargeNeedOf>[3];
    expect(rechargeNeedOf(7, 40_000, 0, pay, [])?.cents).toBe(28_000);
  });
  await checkStep('不用再充（押金够了、没打开会员、应收没算出来）：不推荐', () => {
    expect(rechargeNeedOf(7, 10_000, 10_000, null, [])).toBeUndefined();
    expect(rechargeNeedOf(null, 10_000, 0, null, [])).toBeUndefined();
    expect(rechargeNeedOf(7, null, 0, null, [])).toBeUndefined();
  });
});

describe('addPlan：滴进来的牌所在的团已有人先离场，在店的几张一起加（排查 2026-12-05）', () => {
  const tag = (code: string, id: number, groupId: number | null) => ({ code, visit: { id, groupId, memberName: null, guestLabel: '', amountCents: 100, lineCount: 1 } }) as unknown as BoardTag;
  const a = tag('A1', 1, 9);
  const b = tag('A2', 2, 9);
  const c = tag('A3', 3, 9);
  const solo = tag('B1', 4, null);

  test('提前离场的团队与普通同行组', async ({ step: checkStep }) => {
    await checkStep('有人先离场的团：这个团在店的几张都加，已在这次结账里的不重复加', () => {
      const plan = addPlan(a, [a, b, c, solo], new Set([9]), [{ visitId: 3 }]);
      expect(plan.rows.map((r) => r.tagCode)).toEqual(['A1', 'A2']);
      expect(plan.notice.body).toMatch(/有人先离场/);
    });
    await checkStep('普通的同行组、散客：照旧只加这一张', () => {
      expect(addPlan(a, [a, b, c], new Set(), []).rows.map((r) => r.tagCode)).toEqual(['A1']);
      expect(addPlan(solo, [solo], new Set([9]), []).rows.map((r) => r.tagCode)).toEqual(['B1']);
    });
  });
});

describe('stayShortOf：买单不离场要收全额（店主 2026-12-05 定简化版）', () => {
  it('少于此刻应收：说还差多少；够了或多收：不拦', () => {
    expect(stayShortOf(5000, 8800)).toBe('买单不离场要收全额 ¥88.00，还差 ¥38.00');
    expect(stayShortOf(8800, 8800)).toBeNull();
    expect(stayShortOf(10000, 8800)).toBeNull();
  });
});

test('prepaidNote / settleDeltaNote：已预付与本次补退（收银需求 CX08）', async ({ step: checkStep }) => {
  const d = (o: Partial<TagDeposit>) => ({ id: 1, visitId: 7, amount: 1000, kind: 'deposit', status: 'held', createdAt: '2026-12-07T02:30:00.000Z', ...o }) as TagDeposit;
  await checkStep('只算押着的；全是押金写「押金」，有预付写「已预付」；时间取最后一笔', () => {
    expect(prepaidNote(undefined)).toBeNull();
    expect(prepaidNote([d({ status: 'refunded' })])).toBeNull();
    expect(prepaidNote([d({}), d({ amount: 500 })])).toMatch(/^押金 ¥15\.00 · \d{2}:\d{2}$/);
    expect(prepaidNote([d({}), d({ kind: 'current_bill_prepay', createdAt: '2026-12-07T03:00:00.000Z' })])).toMatch(/^已预付 ¥20\.00 · /);
    expect(prepaidNote([d({}), d({ visitId: 8, amount: 300 })], 8)).toMatch(/^押金 ¥3\.00 · /);
  });
  await checkStep('应收减去抵的：补、退、正好抵完', () => {
    // CX96：写清怎么算的（应收 − 押着的 = 本次补 / 退）
    expect(settleDeltaNote(8800, 5000)).toBe('应收 ¥88.00 − 已预付 ¥50.00 = 本次补 ¥38.00');
    expect(settleDeltaNote(3000, 5000, '押金')).toBe('应收 ¥30.00 − 押金 ¥50.00 = 本次退 ¥20.00');
    expect(settleDeltaNote(5000, 5000, '预付')).toBe('应收 ¥50.00 − 预付 ¥50.00，正好抵完，不用补');
  });
});
