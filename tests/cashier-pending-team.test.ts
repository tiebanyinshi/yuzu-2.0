// 重点观察：团队副手牌结账结果待确认时按回车弹出「挂主离场」；到期 2027-03-09；来源 Issue #332 cashier-pending-team-member-recovery
// 收银台按回车 / 「结账」走哪条路（src/client/features/frontline/cashierDeskTeam.ts 的 payRoute）：这一单结账结果待确认时一律进收款去查回，
// 不问团队成员的「挂主离场」——不然待确认的结账还没查回又办一笔离场。秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import { payRoute } from '../src/client/features/frontline/cashierDeskTeam';

const base = { locked: false, open: true, backfill: false, merged: false };

describe('payRoute：回车进收款还是先问团队离场', () => {
  it('平常：团队成员先问「挂主离场」', () => {
    expect(payRoute(base)).toBe('team');
  });
  it('结账结果待确认：直接进收款（那里查回），不弹离场', () => {
    expect(payRoute({ ...base, locked: true })).toBe('pay');
  });
  it('只有「留下 · 先付」的收预付（CX11）；结果待确认时照样先进收款查回，不再收一笔预付', () => {
    expect(payRoute({ ...base, stayOnly: true })).toBe('stay');
    expect(payRoute({ ...base, stayOnly: true, backfill: true })).toBe('stay');
    expect(payRoute({ ...base, stayOnly: true, locked: true })).toBe('pay');
    expect(payRoute({ ...base, stayOnly: true, open: false })).toBe('pay');
  });
  it('已经结过、补录纸质单、加了别组手牌的照常进收款', () => {
    expect(payRoute({ ...base, open: false })).toBe('pay');
    expect(payRoute({ ...base, backfill: true })).toBe('pay');
    expect(payRoute({ ...base, merged: true })).toBe('pay');
  });
});
