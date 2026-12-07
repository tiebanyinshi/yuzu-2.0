// 2026-12-04 收银需求 07：勾了一起结的几张手牌预付按合计算；记在一张上的预付要抵到别的手牌（Codex 审查：不能每张先各自不到 0 再加）
import { describe, expect, it } from 'vitest';
import type { PrepayQuote } from '../src/shared/tag-deposit';
import { groupPrepayDue } from '../src/client/features/frontline/cashierDeskPrepay';

const quote = (tagCode: string, ticket: number, held = 0): PrepayQuote => ({
  visitId: 1,
  tagCode,
  billTotalCents: 0,
  lineDiscountCents: 0,
  ticketCents: ticket,
  roomFeeCents: 0,
  groupBuyCents: 0,
  adjustmentCents: 0,
  memberDiscountCents: 0,
  serviceFeeCents: 0,
  serviceFeeBaseCents: 0,
  serviceFeeBp: 0,
  roundOffCents: 0,
  payableCents: ticket,
  heldPrepayCents: held,
  currentDueCents: Math.max(0, ticket - held),
  nextJumpAt: null,
});

describe('几张一起预付', () => {
  it('两张各欠 ¥100：合计 ¥200', () => {
    expect(groupPrepayDue([quote('A', 10000), quote('B', 10000)])).toEqual({ held: 0, due: 20000 });
  });
  it('A 上已经预付了 ¥200（替两张一起付的）：再按 F8 是 ¥0，不是 B 的 ¥100', () => {
    expect(groupPrepayDue([quote('A', 10000, 20000), quote('B', 10000)])).toEqual({ held: 20000, due: 0 });
  });
  it('预付了一部分：只收还差的', () => {
    expect(groupPrepayDue([quote('A', 10000, 5000), quote('B', 10000)]).due).toBe(15000);
  });
});
