// 发卡台客人卡「临时外出」跳到收银台（`/crm/cashier?v=来访&do=away`，CX30）：什么时候问「外出」那一句（试营业前排查，2026-12-31）。秒级，不连数据库。
// 拦什么：手牌一打开就问——冷打开时班次还没查完，被「正在查班次」挡掉；已经开过收银台时打开的这张还没勾上，勾上的那一拍把刚发出去的询价
// 当成「换了勾选」作废。两种都没问出来、请求也用掉了，前台得自己再按 F2。没开班的要说「还没开班」，不是「正在查班次」。
import { expect } from 'vitest';
import { test } from './steps';
import { awayWantStep } from '../src/client/features/frontline/cashierDeskAway';
import { depositBlock } from '../src/client/features/frontline/cashierDeskModel';

type Want = Parameters<typeof awayWantStep>[0];
const LOCK = { id: 1, lockedAt: '', lockUntil: null, reason: '', lockedByName: '', deposit: null, keepAt: '' };
const at = (x: Partial<Want> = {}): Want => ({ want: 7, selectedId: 7, v: { id: 7, awayLock: null }, open: true, ticked: true, shiftLoading: false, asking: false, ...x });

test('awayWantStep：发卡台带来的外出，等账、勾选、班次都落定了才问', async ({ step }) => {
  await step('没有带来的：不管', () => expect(awayWantStep(at({ want: null }))).toBe('none'));
  await step('都落定了：问', () => expect(awayWantStep(at())).toBe('ask'));
  await step('冷打开：账还没取回来、班次还在查，接着等，不当成没开班也不用掉', () => {
    expect(awayWantStep(at({ v: null, open: false, ticked: false, shiftLoading: true }))).toBe('wait');
    expect(awayWantStep(at({ shiftLoading: true }))).toBe('wait');
  });
  await step('已经开过收银台：账、班次都在手上，打开的这张还没勾上，等它勾上再取应收', () => expect(awayWantStep(at({ ticked: false }))).toBe('wait'));
  await step('正问着别的一句：答完再问', () => expect(awayWantStep(at({ asking: true }))).toBe('wait'));
  await step('锁着的（客人回来了）只解锁、不收钱：不等班次', () => expect(awayWantStep(at({ v: { id: 7, awayLock: LOCK }, shiftLoading: true }))).toBe('ask'));
  await step('已经结过账：说一声', () => expect(awayWantStep(at({ open: false, ticked: false }))).toBe('closed'));
  await step('等的时候打开了别的手牌：不问到别人头上', () => {
    expect(awayWantStep(at({ selectedId: 8, v: { id: 8, awayLock: null } }))).toBe('drop');
    expect(awayWantStep(at({ selectedId: null, v: null, open: false }))).toBe('drop');
  });
});

test('外出办不了时说的是外出，不是押金', () => {
  expect(depositBlock(true, { required: true, loading: false, ready: false }, '办外出')).toEqual({ title: '还没开班', body: '办外出要先开班：按 F12 进收款时在中间开班，或敲 /交班 去交班页开班' });
  expect(depositBlock(true, { required: true, loading: true, ready: false }, '办外出')?.title).toBe('正在查班次，稍等再办外出');
  expect(depositBlock(false, { required: false, loading: false, ready: true }, '办外出')?.title).toBe('这个账号不能办外出');
  expect(depositBlock(true, { required: true, loading: false, ready: true }, '办外出')).toBeNull();
});
