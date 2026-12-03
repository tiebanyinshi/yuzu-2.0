// 8.3.26 I08：发卡台接待单的客人类型只有一份数据（src/client/features/frontline/issueDeskCats.ts）。
// 原来切到「儿童」以后右边牌上不显示「儿童」、左边「儿童」消失、单张改过的不跟整单、剩 2 位报「只剩 0 位」（五处根因见 docs/CASHIER_V8326.md 第 2 节）。
// 这里核对：显示与提交读同一份结果、各类之和等于总数、左边四类都在、填多了停在能填的数、单张改过的能被整单换掉。秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import { assignCats, catRoom, catTally, cycleTagCat, EMPTY_CATS, setAllCat, setCatCount, type CatState } from '../src/client/features/frontline/issueDeskCats';

const CATS = ['普通', '港客', '外宾', '儿童'];
const CODES = ['B8187', 'B8188', 'B8189', 'G1201'];
const sum = (t: Record<string, number>) => Object.values(t).reduce((a, b) => a + b, 0);

describe('assignCats：每张牌都有类型，没分到的都是第一类', () => {
  it('什么都没填：全是普通', () => {
    expect(assignCats(CODES, CATS, EMPTY_CATS)).toEqual(Object.fromEntries(CODES.map((c) => [c, '普通'])));
  });
  it('按类型分人数：从前往后分，单独改过的先定', () => {
    const st: CatState = { counts: { 儿童: 2 }, pinned: { B8187: '港客' } };
    const of = assignCats(CODES, CATS, st);
    expect(of).toEqual({ B8187: '港客', B8188: '儿童', B8189: '儿童', G1201: '普通' });
    expect(sum(catTally(CODES, CATS, st))).toBe(CODES.length);
  });
  it('人数比牌多（总数减少以后的旧数）：只分到有的牌，各类之和照样等于总数', () => {
    const st: CatState = { counts: { 儿童: 9 }, pinned: {} };
    expect(catTally(CODES.slice(0, 2), CATS, st)).toEqual({ 普通: 0, 港客: 0, 外宾: 0, 儿童: 2 });
  });
  it('后台删掉的类型不认：当普通', () => {
    expect(assignCats(['A1'], CATS, { counts: { 老人: 1 }, pinned: { A1: '老人' } })).toEqual({ A1: '普通' });
  });
});

describe('setCatCount：左边按类型填人数', () => {
  it('切到儿童、敲 2：两位儿童，其余普通（不再跑进男宾格，也不会报只剩 0 位）', () => {
    const r = setCatCount(CODES, CATS, EMPTY_CATS, '儿童', 2);
    expect(r.clamped).toBe(false);
    expect(catTally(CODES, CATS, r.state)).toEqual({ 普通: 2, 港客: 0, 外宾: 0, 儿童: 2 });
  });
  it('别的类型已填的照留：港客 2 再填儿童 3 → 停在 2 并提示', () => {
    const a = setCatCount(CODES, CATS, EMPTY_CATS, '港客', 2).state;
    expect(catRoom(CODES, CATS, a, '儿童')).toBe(2);
    const b = setCatCount(CODES, CATS, a, '儿童', 3);
    expect(b.clamped).toBe(true);
    expect(b.value).toBe(2);
    expect(catTally(CODES, CATS, b.state)).toEqual({ 普通: 0, 港客: 2, 外宾: 0, 儿童: 2 });
  });
  it('人数减少后旧数不占名额：4 位里 3 位儿童，减到 2 位以后儿童还能填 2 位', () => {
    const a = setCatCount(CODES, CATS, EMPTY_CATS, '儿童', 3).state;
    const two = CODES.slice(0, 2);
    expect(catRoom(two, CATS, a, '港客')).toBe(0);
    expect(catRoom(two, CATS, a, '儿童')).toBe(2);
    const b = setCatCount(two, CATS, a, '儿童', 2);
    expect(b.clamped).toBe(false);
    expect(catTally(two, CATS, b.state)).toEqual({ 普通: 0, 港客: 0, 外宾: 0, 儿童: 2 });
  });
  it('填得比单独改成这一类的还少：多出来的放开，显示与人数一致', () => {
    const st: CatState = { counts: {}, pinned: { B8187: '儿童', B8188: '儿童', B8189: '儿童' } };
    const r = setCatCount(CODES, CATS, st, '儿童', 1);
    expect(catTally(CODES, CATS, r.state).儿童).toBe(1);
    expect(r.state.pinned).toEqual({ B8187: '儿童' });
  });
  it('第一类（普通）不能直接填：它是剩下的人', () => {
    const r = setCatCount(CODES, CATS, EMPTY_CATS, '普通', 1);
    expect(r.state).toBe(EMPTY_CATS);
  });
  it('单独改成普通的牌不让按类型分走', () => {
    const st: CatState = { counts: {}, pinned: { B8187: '普通' } };
    expect(catRoom(CODES, CATS, st, '儿童')).toBe(3);
  });
});

describe('cycleTagCat / setAllCat：单张改与整单换', () => {
  it('点一张牌换到下一类，别的牌不跟着挪', () => {
    const a = setCatCount(CODES, CATS, EMPTY_CATS, '儿童', 2).state; // B8187、B8188 儿童
    const b = cycleTagCat(CODES, CATS, a, 'B8187'); // 儿童 → 普通（转一圈）
    expect(assignCats(CODES, CATS, b)).toEqual({ B8187: '普通', B8188: '儿童', B8189: '普通', G1201: '普通' });
    const c = cycleTagCat(CODES, CATS, b, 'G1201'); // 普通 → 港客
    expect(assignCats(CODES, CATS, c)).toEqual({ B8187: '普通', B8188: '儿童', B8189: '普通', G1201: '港客' });
  });
  it('整单换成儿童：单独改过的也放开，不再「永久免疫」', () => {
    const a = cycleTagCat(CODES, CATS, EMPTY_CATS, 'B8187');
    const all = setAllCat(CODES, CATS, '儿童');
    expect(Object.values(assignCats(CODES, CATS, all))).toEqual(['儿童', '儿童', '儿童', '儿童']);
    expect(a.pinned.B8187).toBe('港客');
    expect(setAllCat(CODES, CATS, '普通')).toBe(EMPTY_CATS);
  });
  it('只有一类时点牌不变', () => {
    expect(cycleTagCat(CODES, ['普通'], EMPTY_CATS, 'B8187')).toBe(EMPTY_CATS);
  });
});
