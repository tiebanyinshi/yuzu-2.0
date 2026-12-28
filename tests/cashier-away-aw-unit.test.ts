// 外出改版第一版（店主 2026-12-13 AW2–AW7，docs/CASHIER_REVAMP.md 第 16 节）的页面小工具：F2 锁哪几张、F2 那一问、
// 收款区的「应收」、应收变了按新的数接着收、几种方式合着收的说法、收款区灰着的几种；能刷谁的会员卡、最多付多少（AW19）。秒级，不连数据库。
import { describe, expect, it } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { fk } from '../src/client/features/frontdesk/queries';
import { test } from './steps';
import { awayDepositMethodsText } from '../src/shared/away-lock';
import { TAG_DEPOSIT_METHOD_LABELS } from '../src/shared/tag-deposit';
import type { Ask, Mate } from '../src/client/features/frontline/cashierDeskModel';
import { CMDS as DESK_COMMANDS, payMethodsOf } from '../src/client/features/frontline/cashierDeskModel';
import {
  AWAY_PAY_OFF,
  applyAwayUnlock,
  askAwayPlan,
  awayDoneText,
  awayMembersOf,
  awayPayRows,
  awayPendingOf,
  awayPlanWithDues,
  awayTargetsOf,
  type AwayPlan,
} from '../src/client/features/frontline/cashierDeskAway';
import type { FrontdeskPendingOp } from '../src/client/features/frontdesk/pending';
import type { VisitBatchItem, VisitDetail } from '../src/shared/frontdesk';

describe('解锁成功后立即再按 F2', () => {
  const key = fk.visit(1);
  const locked = { id: 1, status: 'open', awayLock: { id: 11 }, awaySince: '2026-12-27T10:00:00Z', bill: { amountCents: 12800 } } as VisitDetail;
  const result = { ...locked, awayLock: null, awaySince: null, bill: { ...locked.bill, amountCents: 0 } };

  it('清掉对应的锁，不用回包覆盖已经更新的账单', () => {
    const qc = new QueryClient();
    qc.setQueryData(key, locked);
    applyAwayUnlock(qc, 1, 11, result);
    expect(qc.getQueryData(key)).toEqual({ ...locked, awayLock: null, awaySince: null });
  });

  it('解锁回包迟到，不动新锁、其他来访、已结账单或未确认解锁的牌', () => {
    const qc = new QueryClient();
    qc.setQueryData(key, locked);
    applyAwayUnlock(qc, 1, 10, result);
    applyAwayUnlock(qc, 1, 11, { ...result, id: 2 });
    applyAwayUnlock(qc, 1, 11, locked);
    applyAwayUnlock(qc, 1, 11, { ...result, awaySince: locked.awaySince });
    expect(qc.getQueryData(key)).toBe(locked);
    qc.setQueryData(key, { ...locked, status: 'settled' });
    applyAwayUnlock(qc, 1, 11, result);
    expect(qc.getQueryData(key)).toMatchObject({ status: 'settled', awayLock: { id: 11 } });
  });

  it('同组换牌，只有当前还在用同一把锁占位时才补入详情', () => {
    const qc = new QueryClient();
    qc.setQueryData(fk.visitsBatch([1, 2]), [locked]);
    applyAwayUnlock(qc, 1, 11, result);
    expect(qc.getQueryData(key)).toBeUndefined();
    const observer = new QueryObserver(qc, { queryKey: key, queryFn: () => Promise.resolve(result) });
    const stop = observer.subscribe(() => {});
    try {
      applyAwayUnlock(qc, 1, 10, result);
      expect(qc.getQueryData(key)).toBeUndefined();
      applyAwayUnlock(qc, 1, 11, result);
      expect(qc.getQueryData(key)).toEqual(result);
    } finally {
      stop();
      qc.clear();
    }
  });
});

const mate = (visitId: number, tagCode: string, extra: Partial<Mate> = {}): Mate => ({ visitId, tagCode, label: '散客', amountCents: 0, lineCount: 0, ...extra });
const v = { id: 1, tag: { code: 'A01' } };

/** 照着一串回答答 F2 那一问（每一问记下来，回答用完回 null = Esc） */
function answers(...rs: (string | null)[]) {
  const asked: Omit<Ask, 'resolve'>[] = [];
  const askFor = async (a: Omit<Ask, 'resolve'>) => {
    asked.push(a);
    return rs.length ? rs.shift()! : null;
  };
  return { askFor, asked };
}

describe('awayTargetsOf：F2 锁哪几张（AW6，照 CX78 按勾选）', () => {
  const mates = [mate(1, 'A01'), mate(2, 'A02'), mate(3, 'A03', { teamLeft: true })];
  test('按勾选范围确定锁牌对象', async ({ step }) => {
    await step('一张都没勾：就是开着的这张', () => {
      expect(awayTargetsOf(v, mates, [])).toEqual([{ visitId: 1, tagCode: 'A01' }]);
      expect(awayTargetsOf(v, [], [])).toEqual([{ visitId: 1, tagCode: 'A01' }]);
    });
    await step('勾了几张：锁勾上的几张（不管焦点在哪），已经办了团员先离场的不带', () => {
      expect(awayTargetsOf(v, mates, [2])).toEqual([{ visitId: 2, tagCode: 'A02' }]);
      expect(awayTargetsOf(v, mates, [1, 2, 3])).toEqual([
        { visitId: 1, tagCode: 'A01' },
        { visitId: 2, tagCode: 'A02' },
      ]);
      // 只勾了离场的：等于一张都没勾
      expect(awayTargetsOf(v, mates, [3])).toEqual([{ visitId: 1, tagCode: 'A01' }]);
    });
  });
});

test('askAwayPlan：F2 那一问（AW2、AW5）', async ({ step }) => {
  const items = [
    { visitId: 1, tagCode: 'A01', amount: 12_800 },
    { visitId: 2, tagCode: 'A02', amount: 0 },
  ];
  await step('直接回车（第一项）= 收预付：不限时、手牌放前台、合计是各张应收加起来', async () => {
    const { askFor, asked } = answers('pay');
    const r = await askAwayPlan(askFor, { items });
    expect(r).toEqual({ how: 'pay', plan: { items, total: 12_800, minutes: null, keepAt: '前台' } });
    expect(asked[0]!.options![0]).toMatchObject({ value: 'pay', label: '收预付 ¥128.00' });
    expect(asked[0]!.prompt).toContain('2 张手牌（A01、A02）：不限时 · 手牌放前台');
    // 店主 2026-12-14（AW18）起没有「限时 1–4 小时」「改成不限时」
    expect(asked[0]!.options!.map((o) => o.value)).toEqual(['pay', 'none', 'keep']);
    expect(asked[0]!.options!.map((o) => o.label).join('、')).not.toContain('限时');
  });
  await step('改放哪以后再问一次，带着改好的；锁的照旧是不限时', async () => {
    const { askFor, asked } = answers('keep', '抽屉 3', 'none');
    const r = await askAwayPlan(askFor, { items });
    expect(r).toMatchObject({ how: 'none', plan: { minutes: null, keepAt: '抽屉 3' } });
    expect(asked.at(-1)!.prompt).toContain('不限时 · 手牌放抽屉 3');
    expect(
      asked
        .at(-1)!
        .options!.map((o) => o.label)
        .join('、'),
    ).not.toContain('限时');
  });
  await step('此刻没有要收的：第一项就是只锁牌，没有「收预付」', async () => {
    const { askFor, asked } = answers('none');
    const r = await askAwayPlan(askFor, { items: [{ visitId: 1, tagCode: 'A01', amount: 0 }] });
    expect(r?.how).toBe('none');
    expect(asked[0]!.options!.map((o) => o.value)).not.toContain('pay');
  });
  await step('会员卡在收款区里收（AW19），这一问里不再单列「会员储值收预付」；Esc 回 null', async () => {
    const one = [{ visitId: 1, tagCode: 'A01', amount: 5_000 }];
    const { askFor, asked } = answers(null);
    expect(await askAwayPlan(askFor, { items: one })).toBeNull();
    expect(asked[0]!.options!.map((o) => o.value)).toEqual(['pay', 'none', 'keep']);
    expect(asked[0]!.options![0]!.sub).toContain('会员卡');
  });
});

test('收款区：外出收预付的应收、灰着的几种', async ({ step }) => {
  const plan: AwayPlan = {
    items: [
      { visitId: 1, tagCode: 'A01', amount: 6_000 },
      { visitId: 2, tagCode: 'A02', amount: 4_000 },
    ],
    total: 10_000,
    minutes: null,
    keepAt: '前台',
  };
  await step('awayPayRows：应收只是这几张的合计，不带会员价、券、抹零、服务费', () => {
    expect(awayPayRows(plan)).toEqual({ total: 10_000, coupons: null, memberDiscount: null, countCard: null, roundOff: null, serviceFee: null, extra: 0 });
    expect(awayPayRows(null)).toEqual({});
  });
  await step('港元、挂账灰着，写外出的原因；扫码、现金、会员卡、POS 机能选', () => {
    const ms = payMethodsOf('on', true, { allowed: false, fault: null }, AWAY_PAY_OFF);
    for (const id of ['hkd', 'account'] as const) {
      const m = ms.list.find((x) => x.id === id)!;
      expect(ms.offOf(m), id).toBe(AWAY_PAY_OFF[id]);
      expect(ms.offOf(m), id).toContain('外出收预付收扫码、现金');
    }
    for (const id of ['scan', 'cash', 'wallet', 'pos1']) {
      const m = ms.list.find((x) => x.id === id);
      if (m) expect(ms.offOf(m), id).toBeNull();
    }
  });
  await step('awayPlanWithDues：服务端回的各张新应收换进来；对不上哪几张、数不对的回 null', () => {
    const next = awayPlanWithDues(plan, {
      dues: [
        { visitId: 2, tagCode: 'A02', amount: 4_000 },
        { visitId: 1, tagCode: 'A01', amount: 7_500 },
      ],
    });
    expect(next).toEqual({ ...plan, items: [{ visitId: 1, tagCode: 'A01', amount: 7_500 }, plan.items[1]], total: 11_500 });
    expect(awayPlanWithDues(plan, undefined)).toBeNull();
    expect(awayPlanWithDues(plan, { dues: [{ visitId: 1, amount: 7_500 }] })).toBeNull();
    expect(
      awayPlanWithDues(plan, {
        dues: [
          { visitId: 1, amount: 7_500 },
          { visitId: 3, amount: 0 },
        ],
      }),
    ).toBeNull();
    expect(
      awayPlanWithDues(plan, {
        dues: [
          { visitId: 1, amount: 75.5 },
          { visitId: 2, amount: 0 },
        ],
      }),
    ).toBeNull();
    expect(
      awayPlanWithDues(plan, {
        dues: [
          { visitId: 1, amount: -1 },
          { visitId: 2, amount: 0 },
        ],
      }),
    ).toBeNull();
  });
  await step('awayDepositMethodsText：几种合着收的写「微信 + 现金」，老记录没有 methods 的照第一笔', () => {
    expect(awayDepositMethodsText({ method: 'wechat', methods: ['wechat', 'cash'] }, TAG_DEPOSIT_METHOD_LABELS)).toBe(`${TAG_DEPOSIT_METHOD_LABELS.wechat} + ${TAG_DEPOSIT_METHOD_LABELS.cash}`);
    expect(awayDepositMethodsText({ method: 'cash', methods: [] }, TAG_DEPOSIT_METHOD_LABELS)).toBe(TAG_DEPOSIT_METHOD_LABELS.cash);
  });
});

describe('命令：F2 = 外出，「几人一起外出」并进 F2（用户 2026-12-13「重复的功能去掉」）', () => {
  it('外出是 F2，别的命令不占 F2；锁牌外出、几人一起外出都还能敲出来', () => {
    const away = DESK_COMMANDS.find((c) => c.id === 'away');
    expect(away).toMatchObject({ key: 'F2', name: '外出' });
    expect(DESK_COMMANDS.filter((c) => c.key === 'F2')).toHaveLength(1);
    expect(away!.alias).toEqual(expect.arrayContaining(['锁牌外出', '几人一起外出']));
    expect(DESK_COMMANDS.some((c) => c.id === 'awayGroup')).toBe(false);
  });
});

test('awayMembersOf：能刷的是这几张手牌上会员的卡，最多付他自己那张的应收（AW19）', async ({ step }) => {
  const plan = {
    items: [
      { visitId: 1, tagCode: 'A01', amount: 6_000 },
      { visitId: 2, tagCode: 'A02', amount: 4_000 },
    ],
  };
  const member = {
    id: 7,
    memberNo: 'V7',
    name: '外出会员',
    phone: null,
    gender: null,
    status: 'active' as const,
    principalBalance: 1_200,
    bonusBalance: 4_000,
    lots: [{ id: 3, principal: 1_200, bonus: 4_000 }],
  };
  const quota = (remaining: number) => ({ businessDate: '2026-12-25', recharged: 10_000, base: 'paid' as const, priorBalance: 0, pct: 50, cap: 5_000, spent: 0, remaining });
  const visit = (id: number, extra: object = {}) => ({ id, member: null, memberAvailable: null, ...extra }) as unknown as VisitBatchItem;
  // 押着 88 元储值预付：结账核对的口径（memberAvailable）把它加了回去，外出时没退回来，不能照它算
  const a = visit(1, { member, memberAvailable: { principal: 10_000, bonus: 4_000, total: 14_000, cap: 14_000, spendQuota: quota(9_000), quotaHeld: quota(200) } });
  await step('余额、各批取卡里此刻真剩下的，额度取押着的不退的那个数；散客那张没有', () => {
    expect(awayMembersOf(plan, [visit(2), a])).toEqual([
      { id: 7, memberNo: 'V7', name: '外出会员', status: 'active', principalBalance: 1_200, bonusBalance: 4_000, lots: member.lots, spendQuota: quota(200), payCap: 6_000 },
    ]);
  });
  await step('应收变了，最多付多少跟着变；手牌详情没取齐是 null（不能当成没有会员）', () => {
    expect(awayMembersOf({ items: [{ ...plan.items[0]!, amount: 7_500 }, plan.items[1]!] }, [a, visit(2)])![0]!.payCap).toBe(7_500);
    expect(awayMembersOf(plan, [a])).toBeNull();
    expect(awayMembersOf(plan, undefined)).toBeNull();
    expect(awayMembersOf(null, [a])).toBeNull();
  });
});

test('awayDoneText：锁好以后写收了多少、预付最后怎么办（会员卡付的退回卡里再收，不说成「抵」）', () => {
  expect(awayDoneText({ paid: 0, card: 0, change: 0 })).toEqual({ paid: '没收预付', later: '' });
  expect(awayDoneText({ paid: 5_000, card: 0, change: 200 })).toEqual({ paid: '已收预付 · 找零 ¥2.00', later: '，预付结账时抵' });
  expect(awayDoneText({ paid: 5_000, card: 5_000, change: 0 })).toEqual({ paid: '已收预付 · 从会员卡扣', later: '；结账时先退回会员卡，再按那时的应收收' });
  expect(awayDoneText({ paid: 10_000, card: 6_000, change: 0 })).toEqual({ paid: '已收预付（其中会员卡 ¥60.00）', later: '；会员卡付的结账时先退回卡里再收，别的结账时抵' });
});

test('awayPendingOf：要锁的几张上还有没结果的外出，不再进收款区收钱', async ({ step }) => {
  const op = (o: Partial<FrontdeskPendingOp>): FrontdeskPendingOp => ({
    key: 'k',
    type: 'tag_away_lock',
    url: '/api/frontdesk/away-locks/batch',
    body: {},
    visitId: null,
    tagCodes: [],
    summary: '',
    amount: 100,
    staffName: '收银',
    createdAt: '2026-12-13T12:00:00.000Z',
    ...o,
  });
  const targets = [
    { visitId: 1, tagCode: 'A01' },
    { visitId: 2, tagCode: 'A02' },
  ];
  await step('几张一起锁、没结果的那笔记在 visitIds 里：焦点换了别的手牌也认得出来', () => {
    expect(awayPendingOf([op({ visitId: 9, visitIds: [9, 2] })], targets)).toBe('A02');
    expect(awayPendingOf([op({ visitId: 1 })], targets)).toBe('A01');
  });
  await step('别的手牌上的、别的类型（解锁、结账）的不拦', () => {
    expect(awayPendingOf([op({ visitId: 9, visitIds: [9] })], targets)).toBeNull();
    expect(awayPendingOf([op({ visitId: 1, type: 'tag_away_unlock' })], targets)).toBeNull();
    expect(awayPendingOf([], targets)).toBeNull();
  });
});
