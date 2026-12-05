// 1205-10（店主 2026-12-05）技师挂牌与能做的项目：不要数据库的那一半——等级取哪一档价、能不能做、未挂牌的提示与筛选。

import { describe, expect, it } from 'vitest';
import type { PriceTier } from '../src/shared/catalog';
import { EMPTY_TECH_QUERY, filterBoardTechnicians } from '../src/shared/clockroom';
import { canServe, gradeTier, tierFor, unlistedText } from '../src/shared/technicians';

const DUAL = { category: 'SPA', prices: [{ tier: 'professional' as PriceTier }, { tier: 'premium' as PriceTier }] };
const OLD_TWO = { category: '足疗', prices: [{ tier: 'standard' as PriceTier }, { tier: 'professional' as PriceTier }] };
const who = (grade: PriceTier, skills: string[] = []) => ({ grade, skills, active: true });

describe('技师等级在项目上取哪一档（gradeTier）', () => {
  it('有这一档取这一档；标准技师碰上只有专业、优选两档的项目按专业档；别的没有为 null', () => {
    expect(gradeTier('premium', ['professional', 'premium'])).toBe('premium');
    expect(gradeTier('standard', ['professional', 'premium'])).toBe('professional');
    expect(gradeTier('standard', ['standard', 'professional'])).toBe('standard');
    expect(gradeTier('premium', ['standard', 'professional'])).toBeNull();
    expect(gradeTier('standard', ['premium'])).toBeNull();
  });

  it('canServe / tierFor：标准技师能做双价 SPA、按专业价；优选技师照旧做不了没有优选档的项目', () => {
    expect(canServe(who('standard'), DUAL, true)).toBeNull();
    expect(tierFor(who('standard'), DUAL, 'premium', true)).toBe('professional');
    expect(tierFor(who('premium'), DUAL, 'professional', true)).toBe('premium');
    expect(canServe(who('premium'), OLD_TWO, true)).toBe('这个项目没有优选档价格');
    // 价格不跟等级：照所选的档
    expect(tierFor(who('standard'), DUAL, 'premium', false)).toBe('premium');
    // 能做的项目：绑了别的分类的做不了，没绑的全部能做
    expect(canServe(who('professional', ['足疗']), DUAL, true)).toBe('不做「SPA」');
    expect(canServe(who('professional', ['SPA']), DUAL, true)).toBeNull();
  });

  it('未挂牌的提示与钟房筛选：未挂牌的不列', () => {
    expect(unlistedText({ techNo: '08', name: '李娜' })).toBe('08 号 李娜 未挂牌，不能上牌 / 排班 / 派钟；先在技师管理里设为挂牌');
    const base = { active: true, name: '甲', nickname: '', kind: 'SPA', skills: [], suspendedAt: null, busy: null, state: 'on' as const, position: 1 };
    const list = [
      { ...base, techNo: '1', listed: true },
      { ...base, techNo: '2', listed: false },
      { ...base, techNo: '3' },
    ];
    expect(filterBoardTechnicians(list, EMPTY_TECH_QUERY).map((t) => t.techNo)).toEqual(['1', '3']);
  });
});
