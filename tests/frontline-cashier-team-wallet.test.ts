// 8.3.26 收银台：团队手牌（I06 / I22）与会员卡收款（I14 / I15）的纯函数。秒级，不连数据库。
// - resolveTeam：Tab 切到扫码加进来的别组手牌时，这次结账的组不变（原来 teamKey 跟着焦点变，加进来的手牌、勾选、减免、券都被清掉）；
// - choiceOf / chooseAll / remainingAfter：每张三种（CX10，滴过的默认离场）、全组离场 / 全部不管、结清以后同组还没结的；
// - walletPick：手输部分金额、余额不足先扣到上限并报还差、扣满了不再插行、¥0 / 额度用完 / 停用直接说原因（6 处缺陷见 docs/CASHIER_V8326.md 第 4 节）；
// - memberPayState：会员条首屏「可一次扣清」/「储值不足，还差 ¥x」。

import { describe, expect, it } from 'vitest';
import { choiceOf, chooseAll, remainingAfter, resolveTeam } from '../src/client/features/frontline/cashierDeskTeam';
import { memberPayState, walletBlockReason, walletLeftOf, walletPick } from '../src/client/features/frontline/cashierDeskPay';
import type { Mate } from '../src/client/features/frontline/cashierDeskModel';
import type { PayMember, PayRow } from '../src/client/features/frontdesk/payments';

const mate = (visitId: number, tagCode: string, extra: Partial<Mate> = {}): Mate => ({ visitId, tagCode, label: '散客', amountCents: 1000, lineCount: 1, ...extra });
const A = [mate(1, 'A1'), mate(2, 'A2'), mate(3, 'A3')];
const B9 = mate(9, 'B9', { merged: true });

describe('resolveTeam：焦点切到加进来的手牌，组不变', () => {
  const anchor = { key: 'g1', base: A };
  const extra = { key: 'g1', tags: [B9] };
  it('焦点在本组：以本组为准，加进来的排在后面', () => {
    const r = resolveTeam({ key: 'g1', id: 2, own: A }, anchor, extra);
    expect(r.teamKey).toBe('g1');
    expect(r.mates.map((m) => m.visitId)).toEqual([1, 2, 3, 9]);
  });
  it('Tab 到加进来的 B9（它自己的组是 v9）：组还是 g1，名单不变', () => {
    const r = resolveTeam({ key: 'v9', id: 9, own: [B9] }, anchor, extra);
    expect(r.onExtra).toBe(true);
    expect(r.teamKey).toBe('g1');
    expect(r.mates.map((m) => m.visitId)).toEqual([1, 2, 3, 9]);
  });
  it('点了这次结账以外的手牌：换成那一组', () => {
    const r = resolveTeam({ key: 'v20', id: 20, own: [mate(20, 'C20')] }, anchor, extra);
    expect(r.onExtra).toBe(false);
    expect(r.teamKey).toBe('v20');
    expect(r.mates.map((m) => m.visitId)).toEqual([20]);
  });
});

describe('choiceOf / chooseAll / remainingAfter', () => {
  it('CX10（店主 2026-12-07）：没手选的，滴过的结账离场、其余这次不管；手选的照手选的', () => {
    expect([1, 2, 3].map((id) => choiceOf(id, {}, [1], {}))).toEqual(['leave', 'skip', 'skip']);
    expect([1, 2, 3].map((id) => choiceOf(id, { 2: 'stay', 1: 'skip' }, [1], {}))).toEqual(['skip', 'stay', 'skip']);
  });
  it('代付的跟着付钱的那张走：付钱的离场它就结；付钱的留下或不管，它这次不结', () => {
    expect(choiceOf(3, {}, [1], { 3: 1 })).toBe('leave');
    expect(choiceOf(3, { 1: 'stay' }, [1], { 3: 1 })).toBe('skip');
    expect(choiceOf(3, { 3: 'stay' }, [1], { 3: 1 })).toBe('leave');
  });
  it('全组离场 / 全部不管（CX11）：只记付钱的那几张（代付的跟着走）', () => {
    expect(chooseAll(A, {}, 'leave')).toEqual({ 1: 'leave', 2: 'leave', 3: 'leave' });
    expect(chooseAll(A, { 3: 1 }, 'skip')).toEqual({ 1: 'skip', 2: 'skip' });
  });
  it('结清 A1、A2 后同组还没结的是 A3；加进来的别组手牌不算', () => {
    expect(remainingAfter([...A, B9], [1, 2, null]).map((m) => m.tagCode)).toEqual(['A3']);
    expect(remainingAfter(A, [1, 2, 3])).toEqual([]);
  });
});

const member = (id: number, principal: number, bonus = 0, extra: Partial<PayMember> = {}): PayMember => ({
  id,
  name: `会员${id}`,
  memberNo: `M${id}`,
  principalBalance: principal,
  bonusBalance: bonus,
  status: 'active',
  spendQuota: null,
  ...extra,
});
const quota = (remaining: number) => ({ remaining, priorBalance: 0, recharged: 10000, pct: 70, used: 0 }) as unknown as NonNullable<PayMember['spendQuota']>;
const walletRow = (m: PayMember, amount: string): PayRow => ({ id: 1, method: 'wallet', amount, member: m }) as unknown as PayRow;

describe('walletPick：选会员卡收这一笔', () => {
  it('余额够：扣还差的全部，不差', () => {
    const r = walletPick({ members: [member(1, 50000)], rows: [], rowCents: [], remaining: 20000, typed: null });
    expect(r).toMatchObject({ kind: 'add', amount: 20000, short: 0 });
  });
  it('Bug 4：手输 50 元只扣 50 元', () => {
    const r = walletPick({ members: [member(1, 50000)], rows: [], rowCents: [], remaining: 20000, typed: 5000 });
    expect(r).toMatchObject({ kind: 'add', amount: 5000, short: 15000 });
  });
  it('Bug 1：余额 120 元、要收 200 元：先扣 120，报还差 80', () => {
    const r = walletPick({ members: [member(1, 10000, 2000)], rows: [], rowCents: [], remaining: 20000, typed: null });
    expect(r).toMatchObject({ kind: 'add', amount: 12000, short: 8000 });
  });
  it('当天额度封顶：余额 500、额度剩 70，只扣 70', () => {
    const r = walletPick({ members: [member(1, 50000, 0, { spendQuota: quota(7000) })], rows: [], rowCents: [], remaining: 20000, typed: null });
    expect(r).toMatchObject({ kind: 'add', amount: 7000, short: 13000 });
  });
  it('Bug 2：同一会员已扣满再选会员卡：不插行，报已达上限', () => {
    const m = member(1, 10000);
    const r = walletPick({ members: [m], rows: [walletRow(m, '100')], rowCents: [10000], remaining: 5000, typed: null });
    expect(r).toMatchObject({ kind: 'error', title: '会员卡扣不了：该会员已达本次可扣上限' });
  });
  it('扣满第一位换第二位会员', () => {
    const a = member(1, 10000);
    const r = walletPick({ members: [a, member(2, 30000)], rows: [walletRow(a, '100')], rowCents: [10000], remaining: 5000, typed: null });
    expect(r).toMatchObject({ kind: 'add', amount: 5000, short: 0 });
    if (r.kind === 'add') expect(r.member.id).toBe(2);
  });
  it('Bug 3：余额 ¥0 / 额度用完 / 停用：直接说原因，不插 ¥0 行', () => {
    expect(walletPick({ members: [member(1, 0)], rows: [], rowCents: [], remaining: 5000, typed: null })).toMatchObject({ kind: 'error', title: '会员卡扣不了：储值余额为 ¥0' });
    expect(walletPick({ members: [member(1, 9000, 0, { spendQuota: quota(0) })], rows: [], rowCents: [], remaining: 5000, typed: null })).toMatchObject({
      kind: 'error',
      title: '会员卡扣不了：今日充值可用额度已用完',
    });
    expect(walletBlockReason(member(1, 9000, 0, { status: 'frozen' }))).toBe('会员已停用');
  });
  it('已经收齐：不再扣', () => {
    expect(walletPick({ members: [member(1, 9000)], rows: [], rowCents: [], remaining: 0, typed: null }).kind).toBe('error');
  });
  it('底栏可扣金额：几位会员合计，扣掉已登记的；停用的不算', () => {
    const a = member(1, 10000);
    expect(walletLeftOf([a, member(2, 3000), member(3, 9000, 0, { status: 'frozen' })], [walletRow(a, '40')], [4000])).toBe(9000);
    expect(walletLeftOf([], [], [])).toBeNull();
  });
});

describe('memberPayState：会员条够不够这一单', () => {
  const avail = (total: number, cap: number) => ({ principal: total, bonus: 0, total, spendQuota: null, cap });
  it('够 / 不够 / ¥0 / 停用', () => {
    expect(memberPayState(avail(50000, 50000), false, 20000)).toEqual({ state: 'enough', short: 0 });
    expect(memberPayState(avail(12000, 12000), false, 20000)).toEqual({ state: 'short', short: 8000 });
    expect(memberPayState(avail(0, 0), false, 20000).state).toBe('empty');
    expect(memberPayState(avail(50000, 50000), true, 20000).state).toBe('frozen');
  });
});
