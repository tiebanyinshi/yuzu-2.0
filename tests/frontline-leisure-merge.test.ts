// 新版休闲娱乐合并前补的（docs/FRONTLINE_MERGE.md，照旧版开单框、结束框）：开台备注、结束那一问写人数和收费项目、
// 没设计费的写去哪设、结束提醒场次费（src/client/features/frontline/leisureDeskModel.ts）。秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { MAX_USAGE_NOTE, type UsageDetail } from '../src/shared/usages';
import { endAsk, endedSay, looksLikeScan, noFeeText, noteAsk, stationTypeText, usageNoteProblem, type Pricing, type Space } from '../src/client/features/frontline/leisureDeskModel';

const PRICING: Pricing = { itemName: '网吧计时', hourPrice: 3900, minMinutes: 120, stepMinutes: 60, openFee: 0, extraPrice: 1990 };
const usage = (over: Partial<UsageDetail> = {}) => ({ guests: 1, note: '', tagCode: 'A8071', businessType: '网吧', priced: true, ...over });
const space = (over: Partial<Space> = {}): Space => ({
  id: 1,
  code: 'NB03',
  displayName: '网吧 3 号',
  businessType: '网吧',
  capacity: 1,
  floorCode: 'L3',
  priced: true,
  pricing: PRICING,
  usage: null,
  ...over,
});

test('休闲娱乐 · 没设计费写去哪设', async ({ step }) => {
  await step('没设计费：结束不收费，写后台「房间 → 规则 → 派对房等」；店主另写一键建', () => {
    expect(noFeeText({ businessType: '桌球', priced: false })).toBe('桌球还没有设定计费，结束不收费；要按时长收，请店主在后台「房间 → 规则 → 派对房等」设计费项目');
    expect(noFeeText({ businessType: '桌球', priced: false }, true)).toBe('桌球还没有设定计费，结束不收费；要按时长收，请店主在后台「房间 → 规则 → 派对房等」设计费项目');
  });
  await step('设了计费、项目停用了或没有价格：不写「不收费」，写结束会被拦下（同服务端 USAGE_PRICE_ITEM）', () => {
    const t = noFeeText({ businessType: '桌球', priced: true }, true);
    expect(t).toBe('桌球的计费项目停用了或没有价格，结束会被拦下：请店主到后台「房间 → 规则 → 派对房等」改计费');
    expect(t).not.toContain('不收费');
  });
});

test('休闲娱乐 · 开台备注', async ({ step }) => {
  await step('问一句：标题有台号和手牌，直接回车不写；没设计费的写去哪设', () => {
    const a = noteAsk(space(), 'A8071', false);
    expect(a).toMatchObject({ title: '开台 · NB03 · 手牌 A8071', fallback: '' });
    expect(a.prompt).toContain('备注（选填');
    expect(a.prompt).not.toContain('房间 → 规则 → 派对房等');
    expect(noteAsk(space({ priced: false, pricing: null }), 'A8071', false).prompt).toContain('网吧还没有设定计费');
  });
  await step('最多 100 字；像刷到的卡号不当备注；短的数字、带中文的照样能写', () => {
    expect(usageNoteProblem('')).toBeNull();
    expect(usageNoteProblem('生日会、带 2 只狗')).toBeNull();
    expect(usageNoteProblem('30')).toBeNull();
    expect(usageNoteProblem('字'.repeat(MAX_USAGE_NOTE))).toBeNull();
    expect(usageNoteProblem('字'.repeat(MAX_USAGE_NOTE + 1))).toBe(`备注最多 ${MAX_USAGE_NOTE} 字`);
    expect(usageNoteProblem('12345678')).toBe('这像是刷到的卡号，不是备注');
    expect(usageNoteProblem(' a8071 ')).toBe('这像是刷到的卡号，不是备注');
    expect(usageNoteProblem('04:A1:B2:C3')).toBe('这像是刷到的卡号，不是备注');
    // 旧版能写的照样能写（#146 审查：原来 4 个字以上、像卡号的一律拦）
    for (const ok of ['18:30', '8888', 'VIP2', 'KTV 3', '2-3 人']) expect(usageNoteProblem(ok), ok).toBeNull();
    expect(looksLikeScan('E2E 生日会')).toBe(false);
  });
});

test('休闲娱乐 · 结束那一问', async ({ step }) => {
  await step('有计费：几个人、收费项目、算式和金额，备注写在后面', () => {
    const a = endAsk(usage({ guests: 3, note: '生日会' }), PRICING, 95);
    expect(a.prompt).toBe('3 人 · 网吧计时：95 分钟：基础 2 小时 ¥39.00 = ¥39.00，挂到手牌，最后在收银台一起结；备注 生日会');
    expect(a.label).toBe('结束，挂到手牌 ¥39.00');
    expect(a.sub).toBe('按确认那一刻计时；账单上基础一行、加钟一行');
  });
  await step('没设计费：不收费，提醒场次费到收银台挂到这张手牌', () => {
    const a = endAsk(usage({ priced: false }), null, 30);
    expect(a.prompt).toContain('1 人 · ');
    expect(a.prompt).toContain('这一类没设计费，结束不收费。场次费等请确认已在收银台挂到手牌 A8071 的账单上');
    expect(a).toMatchObject({ label: '结束（不收费）', sub: '场次费另到收银台挂' });
  });
  await step('设了计费、项目停用了：写会被拦下，不写不收费', () => {
    const a = endAsk(usage(), null, 30);
    expect(a.prompt).toContain('结束会被拦下');
    expect(a.label).toBe('结束');
  });
  await step('结束以后：挂了钱的写金额；没挂钱的提醒场次费（warn）', () => {
    const base = { spaceCode: 'NB03', tagCode: 'A8071', usageNo: 'U1', openedAt: '2026-12-03T10:00:00Z', closedAt: '2026-12-03T10:30:00Z' } as UsageDetail;
    expect(endedSay({ ...base, fee: { amount: 3900, chargedMinutes: 95, openFee: 500 } }, 0)).toMatchObject({ title: 'NB03 结束了：用了 30 分钟，按 95 分钟收 ¥44.00，挂到手牌 A8071', tone: 'ok' });
    const s = endedSay({ ...base, fee: null }, 0);
    expect(s.tone).toBe('warn');
    expect(s.body).toContain('场次费等请到收银台挂到手牌 A8071');
  });
});

describe('休闲娱乐 · 台位卡片只写台的类型（店主 2026-12-12）', () => {
  it('「PS5游戏机 · PS5游戏机1号 · L1」只写「PS5游戏机」；没写类型的用名字，名字与台号一样的不写', () => {
    expect(stationTypeText(space({ code: 'EA01', businessType: 'PS5游戏机', displayName: 'PS5游戏机1号' }))).toBe('PS5游戏机');
    expect(stationTypeText(space({ code: 'EA01', businessType: '', displayName: '游戏机 1 号' }))).toBe('游戏机 1 号');
    expect(stationTypeText(space({ code: 'EA01', businessType: '', displayName: 'EA01' }))).toBe('');
  });
});
