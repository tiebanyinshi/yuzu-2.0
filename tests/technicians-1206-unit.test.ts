// 1206-04（店主 2026-12-06《1206 需求》第 4 条）不要数据库的那一半：
//   · 等级与档位严格对应（标准技师不做只有专业 / 优选两档价的项目，取代 1205-10 的「按专业档做」）；只有一个价的项目哪个等级都能做；
//   · 能做的项目按单个项目对：整类勾了的做这一类全部，单独勾的只做那几个，两样都空 = 全部；
//   · 编辑技师的勾选（一组项目编号）与要保存的两样（整类 + 单项）之间的来回。

import { describe, expect, it } from 'vitest';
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
const who = (grade: PriceTier, skills: string[] = [], skillItems: TechSkillItem[] = []) => ({ grade, skills, skillItems, active: true });

describe('等级与档位严格对应（RE04）', () => {
  it('gradeTier：项目有他这一档才取，没有为 null——标准技师不再按专业档做双价项目', () => {
    expect(gradeTier('professional', ['professional', 'premium'])).toBe('professional');
    expect(gradeTier('premium', ['professional', 'premium'])).toBe('premium');
    expect(gradeTier('standard', ['professional', 'premium'])).toBeNull();
    expect(gradeTier('premium', ['standard', 'professional'])).toBeNull();
    expect(gradeTier('standard', ['standard', 'professional', 'premium'])).toBe('standard');
  });

  it('canServe：专业只做专业档、优选只做优选档；标准技师做不了双价项目；只有一个价的项目哪个等级都能做', () => {
    expect(canServe(who('professional'), SWEDISH, true)).toBeNull();
    expect(canServe(who('premium'), SWEDISH, true)).toBeNull();
    expect(canServe(who('standard'), SWEDISH, true)).toBe('这个项目没有标准档价格');
    for (const g of ['standard', 'professional', 'premium'] as const) expect(canServe(who(g), FOOT, true), g).toBeNull();
    for (const g of ['standard', 'professional', 'premium'] as const) expect(canServe(who(g), THREE, true), g).toBeNull();
    // 价格不跟等级走：不看档位
    expect(canServe(who('standard'), SWEDISH, false)).toBeNull();
  });

  it('tierFor：按技师等级取档；客人点的档与技师等级不一样时对不上（服务端据此拒绝）', () => {
    expect(tierFor(who('professional'), SWEDISH, 'premium', true)).toBe('professional');
    expect(tierFor(who('premium'), SWEDISH, 'professional', true)).toBe('premium');
    expect(tierFor(who('premium'), FOOT, 'standard', true)).toBe('standard');
    expect(tierFor(who('standard'), SWEDISH, 'premium', false)).toBe('premium');
  });

  it('gradeCantDo：编辑技师时灰掉的项目', () => {
    expect(gradeCantDo('standard', ['professional', 'premium'], true)).toBe(true);
    expect(gradeCantDo('professional', ['professional', 'premium'], true)).toBe(false);
    expect(gradeCantDo('premium', ['standard'], true)).toBe(false);
    expect(gradeCantDo('standard', ['professional', 'premium'], false)).toBe(false);
  });
});

describe('能做的项目按单个项目对', () => {
  it('单独勾了「瑞典」的只做瑞典，同一类的别的项目、别的分类都不做', () => {
    const t = who('professional', [], [skill(SWEDISH, '瑞典舒压全身按摩')]);
    expect(canServe(t, SWEDISH, true)).toBeNull();
    expect(canServe(t, OIL, true)).toBe('「SPA」里不做这一项');
    expect(canServe(t, FOOT, true)).toBe('不做「足疗」');
    expect(skillsLimited(t)).toBe(true);
    expect(skillsText(t)).toBe('瑞典舒压全身按摩');
  });

  it('整类勾了的做这一类全部；整类 + 别的类里的单项可以一起；两样都空 = 全部', () => {
    const t = who('professional', ['SPA'], [skill(FOOT, '足疗 60 分钟')]);
    expect(servesItem(t, SWEDISH)).toBe(true);
    expect(servesItem(t, OIL)).toBe(true);
    expect(servesItem(t, FOOT)).toBe(true);
    expect(servesItem(t, THREE)).toBe(false);
    expect(skillsText(t)).toBe('SPA、足疗 60 分钟');
    const all = who('professional');
    expect(skillsLimited(all)).toBe(false);
    for (const i of [SWEDISH, OIL, FOOT, THREE]) expect(servesItem(all, i)).toBe(true);
  });

  it('钟房按分类筛：单独勾了这一类里的项目也算做这一类；只带 skills 的旧形状照旧', () => {
    const t = who('professional', [], [skill(SWEDISH, '瑞典舒压全身按摩')]);
    expect(servesCategory(t, 'SPA')).toBe(true);
    expect(servesCategory(t, '足疗')).toBe(false);
    expect(servesCategory({ skills: ['足疗'] }, '足疗')).toBe(true);
    expect(servesCategory({ skills: [] }, 'SPA')).toBe(true);
  });
});

describe('编辑技师的勾选 ↔ 要保存的整类与单项', () => {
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

  it('打开：整类展开成这一类的每一项，加上单独勾的；选项里没有的（停用、不要技师了、入场餐饮娱乐）不带', () => {
    expect(pickedSkillIds(null, groups)).toEqual([]);
    expect(pickedSkillIds({ skills: ['SPA'], skillItems: [] }, groups)).toEqual([11, 12]);
    expect(pickedSkillIds({ skills: ['入场', '餐饮'], skillItems: [{ id: 21, name: '足疗 60 分钟', category: '足疗' }] }, groups)).toEqual([21]);
    expect(pickedSkillIds({ skills: [], skillItems: [{ id: 99, name: '已停用的', category: 'SPA' }] }, groups)).toEqual([]);
  });

  it('保存：一类全勾了记整类、其余逐个记；一个都没勾两样都空（全部都能做）', () => {
    expect(skillsFromPicked(new Set(), groups)).toEqual({ skills: [], skillItemIds: [] });
    expect(skillsFromPicked(new Set([11]), groups)).toEqual({ skills: [], skillItemIds: [11] });
    expect(skillsFromPicked(new Set([11, 12]), groups)).toEqual({ skills: ['SPA'], skillItemIds: [] });
    expect(skillsFromPicked(new Set([12, 21]), groups)).toEqual({ skills: ['足疗'], skillItemIds: [12] });
  });

  it('打开再原样保存不变', () => {
    for (const t of [
      { skills: [], skillItems: [] },
      { skills: ['SPA'], skillItems: [] },
      { skills: ['足疗'], skillItems: [{ id: 12, name: '合成精油SPA', category: 'SPA' }] },
    ]) {
      const saved = skillsFromPicked(new Set(pickedSkillIds(t, groups)), groups);
      expect(saved).toEqual({ skills: t.skills, skillItemIds: t.skillItems.map((x) => x.id) });
    }
  });
});

describe('选技师的列表只列做得了的（「等级不对的不列」）', () => {
  const board = (techNo: string, grade: PriceTier, skillItems: TechSkillItem[] = []) => ({ ...who(grade, [], skillItems), id: Number(techNo), techNo }) as unknown as BoardTechnician;
  const spa = { ...SWEDISH, name: '瑞典舒压', catalogCategory: { code: 'SPA' } } as unknown as ServiceItem;
  const rules = { enabled: true, requireTechnician: true, tierByGrade: true } as Parameters<typeof canDo>[1];
  const list = [board('1', 'standard'), board('2', 'professional'), board('3', 'premium'), board('4', 'professional', [skill(OIL, '精油')])];
  it('双价项目：标准技师不列；单独只勾了别的项目的不列；选了档只列那一档等级的', () => {
    expect(list.filter(canDo(spa, rules, null)).map((t) => t.techNo)).toEqual(['2', '3']);
    expect(list.filter(canDo(spa, rules, 'professional')).map((t) => t.techNo)).toEqual(['2']);
    expect(list.filter(canDo(spa, rules, 'premium')).map((t) => t.techNo)).toEqual(['3']);
    // 还没定项目、还没取到规则：都列（选了项目以后再筛）
    expect(list.filter(canDo(null, rules, null))).toHaveLength(4);
  });
});
