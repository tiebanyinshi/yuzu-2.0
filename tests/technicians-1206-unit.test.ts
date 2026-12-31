// 1206-04 + MC1（店主 2026-12-31 技师纯单品能力与显式 allItems 开关）不要数据库的那一半：
//   · 等级与档位严格对应（标准技师不做只有专业 / 优选两档价的项目）；只有一个价的项目哪个等级都能做；
//   · MC1：allItems = true 为全能技师；allItems = false 严格按 skillItems 单品匹配（空数组 = 0 项可做，取消「空 = 全能」与「整类全勾自动含新品」）；
//   · 编辑技师的勾选（一组项目编号）纯落单品 skillItemIds（skills 恒为空数组）。

import { describe, expect, it } from 'vitest';
import { test } from './steps';
import type { PriceTier } from '../src/shared/catalog';
import type { BoardTechnician } from '../src/shared/clockroom';
import type { ServiceItem } from '../src/shared/types';
import { canDo } from '../src/client/features/frontline/roomDeskModel';
import { servesCategory } from '../src/shared/technician-admin';
import { canServe, gradeCantDo, gradeTier, pickedSkillIds, servesItem, skillsFromPicked, skillsLimited, skillsText, tierFor, type TechSkillGroup, type TechSkillItem } from '../src/shared/technicians';

const tiers = (...t: PriceTier[]) => t.map((tier) => ({ tier }));
const SWEDISH = { id: 11, category: 'SPA', prices: tiers('professional', 'premium') };
const OIL = { id: 12, category: 'SPA', prices: tiers('professional', 'premium') };
const FOOT = { id: 21, category: '足疗', prices: tiers('standard') };
const THREE = { id: 31, category: '康疗', prices: tiers('standard', 'professional', 'premium') };
const skill = (i: { id: number; category: string }, name: string): TechSkillItem => ({ id: i.id, name, category: i.category });
const who = (grade: PriceTier, opts: { allItems?: boolean; skillItems?: TechSkillItem[] } = {}) => ({
  grade,
  allItems: opts.allItems ?? false,
  skills: [] as string[],
  skillItems: opts.skillItems ?? [],
  active: true,
});

test('等级与档位严格对应（RE04）', async ({ step }) => {
  await step('gradeTier：项目有他这一档才取，没有为 null——标准技师不再按专业档做双价项目', () => {
    expect(gradeTier('professional', ['professional', 'premium'])).toBe('professional');
    expect(gradeTier('premium', ['professional', 'premium'])).toBe('premium');
    expect(gradeTier('standard', ['professional', 'premium'])).toBeNull();
    expect(gradeTier('premium', ['standard', 'professional'])).toBeNull();
    expect(gradeTier('standard', ['standard', 'professional', 'premium'])).toBe('standard');
  });
  await step('canServe：全能技师下专业只做专业档、优选只做优选档；标准技师做不了双价项目；只有一个价的项目哪个等级都能做', () => {
    expect(canServe(who('professional', { allItems: true }), SWEDISH, true)).toBeNull();
    expect(canServe(who('premium', { allItems: true }), SWEDISH, true)).toBeNull();
    expect(canServe(who('standard', { allItems: true }), SWEDISH, true)).toBe('这个项目没有标准档价格');
    for (const g of ['standard', 'professional', 'premium'] as const) expect(canServe(who(g, { allItems: true }), FOOT, true), g).toBeNull();
    for (const g of ['standard', 'professional', 'premium'] as const) expect(canServe(who(g, { allItems: true }), THREE, true), g).toBeNull();
    // 价格不跟等级走：不看档位
    expect(canServe(who('standard', { allItems: true }), SWEDISH, false)).toBeNull();
  });
  await step('tierFor：按技师等级取档；客人点的档与技师等级不一样时对不上（服务端据此拒绝）', () => {
    expect(tierFor(who('professional'), SWEDISH, 'premium', true)).toBe('professional');
    expect(tierFor(who('premium'), SWEDISH, 'professional', true)).toBe('premium');
    expect(tierFor(who('premium'), FOOT, 'standard', true)).toBe('standard');
    expect(tierFor(who('standard'), SWEDISH, 'premium', false)).toBe('premium');
  });
  await step('gradeCantDo：编辑技师时灰掉的项目', () => {
    expect(gradeCantDo('standard', ['professional', 'premium'], true)).toBe(true);
    expect(gradeCantDo('professional', ['professional', 'premium'], true)).toBe(false);
    expect(gradeCantDo('premium', ['standard'], true)).toBe(false);
    expect(gradeCantDo('standard', ['professional', 'premium'], false)).toBe(false);
  });
});

test('能做的项目按单个项目对（MC1 纯单品 + 显式 allItems）', async ({ step }) => {
  await step('单独勾了「瑞典」的只做瑞典，同一类的别的项目、别的分类都不做', () => {
    const t = who('professional', { skillItems: [skill(SWEDISH, '瑞典舒压全身按摩')] });
    expect(canServe(t, SWEDISH, true)).toBeNull();
    expect(canServe(t, OIL, true)).toBe('「SPA」里不做这一项');
    expect(canServe(t, FOOT, true)).toBe('不做「足疗」');
    expect(skillsLimited(t)).toBe(true);
    expect(skillsText(t)).toBe('瑞典舒压全身按摩');
  });
  await step('allItems = false 且 skillItems 为空 = 0 项可做；allItems = true 才为全能', () => {
    const empty = who('professional', { allItems: false, skillItems: [] });
    expect(skillsLimited(empty)).toBe(true);
    expect(skillsText(empty)).toBe('未配置（0 项）');
    expect(canServe(empty, SWEDISH, true)).toBe('暂未配置可做项目');
    for (const i of [SWEDISH, OIL, FOOT, THREE]) expect(servesItem(empty, i)).toBe(false);

    const all = who('professional', { allItems: true });
    expect(skillsLimited(all)).toBe(false);
    expect(skillsText(all)).toBe('全部');
    for (const i of [SWEDISH, OIL, FOOT, THREE]) expect(servesItem(all, i)).toBe(true);
  });
  await step('钟房按分类筛：按单品分类匹配；全能技师匹配任意分类；空单品非全能不匹配', () => {
    const t = who('professional', { skillItems: [skill(SWEDISH, '瑞典舒压全身按摩')] });
    expect(servesCategory(t, 'SPA')).toBe(true);
    expect(servesCategory(t, '足疗')).toBe(false);
    expect(servesCategory(who('professional', { allItems: true }), '足疗')).toBe(true);
    expect(servesCategory(who('professional', { allItems: false, skillItems: [] }), 'SPA')).toBe(false);
  });
});

test('编辑技师的勾选 ↔ 要保存的纯单品 skillItemIds（MC1）', async ({ step }) => {
  const groups: TechSkillGroup[] = [
    {
      category: 'SPA',
      items: [
        { id: 11, name: '瑞典舒压全身按摩', tiers: ['professional', 'premium'] },
        { id: 12, name: '合成精油SPA', tiers: ['professional', 'premium'] },
      ],
    },
    { category: '足疗', items: [{ id: 21, name: '足疗 60 分钟', tiers: ['standard'] }] },
  ];

  await step('打开：仅回显选项中存在的单品 ID（停用项目由服务端保存时自动保留，不出现在选项勾选中）', () => {
    expect(pickedSkillIds(null, groups)).toEqual([]);
    expect(pickedSkillIds({ allItems: false, skillItems: [{ id: 11 }, { id: 12 }] }, groups)).toEqual([11, 12]);
    expect(pickedSkillIds({ allItems: false, skillItems: [{ id: 21 }] }, groups)).toEqual([21]);
    expect(pickedSkillIds({ allItems: false, skillItems: [{ id: 99 }] }, groups)).toEqual([]);
  });
  await step('保存：即使整类全勾也纯存 skillItemIds，skills 恒为空数组，后续新上架单品不自动误开通', () => {
    expect(skillsFromPicked(new Set(), groups)).toEqual({ skills: [], skillItemIds: [] });
    expect(skillsFromPicked(new Set([11]), groups)).toEqual({ skills: [], skillItemIds: [11] });
    expect(skillsFromPicked(new Set([11, 12]), groups)).toEqual({ skills: [], skillItemIds: [11, 12] });
    expect(skillsFromPicked(new Set([12, 21]), groups)).toEqual({ skills: [], skillItemIds: [12, 21] });
  });
  await step('打开再原样保存不变', () => {
    for (const ids of [[], [11], [11, 12], [12, 21]]) {
      const saved = skillsFromPicked(new Set(pickedSkillIds({ allItems: false, skillItems: ids.map((id) => ({ id })) }, groups)), groups);
      expect(saved).toEqual({ skills: [], skillItemIds: ids });
    }
  });
});

describe('选技师的列表只列做得了的（「等级不对的不列」）', () => {
  const board = (techNo: string, grade: PriceTier, opts: { allItems?: boolean; skillItems?: TechSkillItem[] } = {}) =>
    ({ ...who(grade, opts), id: Number(techNo), techNo }) as unknown as BoardTechnician;
  const spa = { ...SWEDISH, name: '瑞典舒压', catalogCategory: { code: 'SPA' } } as unknown as ServiceItem;
  const rules = { enabled: true, requireTechnician: true, tierByGrade: true } as Parameters<typeof canDo>[1];
  const list = [
    board('1', 'standard', { allItems: true }),
    board('2', 'professional', { allItems: true }),
    board('3', 'premium', { allItems: true }),
    board('4', 'professional', { skillItems: [skill(OIL, '精油')] }),
    board('5', 'professional', { allItems: false, skillItems: [] }),
  ];
  it('双价项目：标准技师不列；只勾了别的项目或 0 项未配置的不列；选了档只列那一档等级的', () => {
    expect(list.filter(canDo(spa, rules, null)).map((t) => t.techNo)).toEqual(['2', '3']);
    expect(list.filter(canDo(spa, rules, 'professional')).map((t) => t.techNo)).toEqual(['2']);
    expect(list.filter(canDo(spa, rules, 'premium')).map((t) => t.techNo)).toEqual(['3']);
    // 还没定项目、还没取到规则：都列（选了项目以后再筛）
    expect(list.filter(canDo(null, rules, null))).toHaveLength(5);
  });
});
