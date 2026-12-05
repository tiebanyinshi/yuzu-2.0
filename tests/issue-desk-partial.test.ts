// 1205-02 复核（PR 245 审查）：发卡台一单超过 12 位、后面一次没发成，留在接待单里的人数。
// 原来把没发的牌连儿童一起算进男 / 女格，儿童格又照旧算一遍，重新分牌时就多分出几张。
// 这里核对：留下的大人回到男 / 女格、儿童回到儿童格，按留下的人数重新分牌正好是没发的那几张、不多分，儿童还是最后几张。秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import type { AreaStatus } from '../src/shared/desk-areas';
import type { BoardTag } from '../src/shared/frontdesk';
import { leftAfterPartial, planTags, type Sex } from '../src/client/features/frontline/issueDeskModel';

const tag = (code: string, zone: Sex) => ({ code, zone, kind: 'normal', active: true, locked: false, serviceStatus: 'normal', visit: null }) as unknown as BoardTag;
const TAGS = [...Array.from({ length: 20 }, (_, i) => tag(`A${101 + i}`, 'male')), ...Array.from({ length: 6 }, (_, i) => tag(`B${201 + i}`, 'female'))];
const area = (zone: Sex, name: string) => ({ zone, area: name, total: 20, inStore: 0, free: 20, recent: 0, lastIssuedAt: null, state: 'normal', recommended: true }) as AreaStatus;
const AREAS = [area('male', 'A'), area('female', 'B')];
const NO_PREF = { male: null, female: null };
const NO_MANUAL = { male: [], female: [] };

/** 照发卡台：男 / 女格人数加上切到这一边的儿童；儿童用那一边排最后的几张 */
function order(adults: Record<Sex, number>, kids: number, kidSex: Sex, manual: Record<Sex, string[]> = NO_MANUAL) {
  const plan = planTags(TAGS, AREAS, (s) => adults[s] + (s === kidSex ? kids : 0), NO_PREF, manual);
  return { plan, kids: new Set(kids > 0 ? plan[kidSex].codes.slice(-kids) : []) };
}
const num = (s: string) => (s ? Number(s) : 0);

describe('leftAfterPartial：只发出去一部分以后留在接待单里的', () => {
  it('男宾 9 + 男童 4 + 女宾 1，第一次发了 12 张（含 2 位男童）：留下 1 位男童，男 / 女格不多算', () => {
    const first = order({ male: 9, female: 1 }, 4, 'male');
    expect(first.plan.male.codes).toHaveLength(13);
    const kidCodes = [...first.kids];
    // 第一次发出去的 12 张：男宾 8、男童 2、女宾 1 … 凑 12：男宾 9 张里发了 8 张，男童发了前 3 张，女宾 1 张
    const got = new Set([...first.plan.male.codes.slice(0, 8), ...kidCodes.slice(0, 3), ...first.plan.female.codes]);
    expect(got.size).toBe(12);

    const left = leftAfterPartial(first.plan, got, first.kids, 'male');
    expect(left.manual.male).toEqual([first.plan.male.codes[8], kidCodes[3]]);
    expect(left.manual.female).toEqual([]);
    expect(left.buf).toEqual({ male: '1', female: '' });
    expect(left.kidBuf).toBe('1');

    // 按留下的人数重新分牌：正好是没发的那两张，不多分；儿童还是那张男童牌
    const again = order({ male: num(left.buf.male), female: num(left.buf.female) }, num(left.kidBuf), 'male', left.manual);
    expect(again.plan.male.codes).toEqual(left.manual.male);
    expect(again.plan.female.codes).toEqual([]);
    expect([...again.kids]).toEqual([kidCodes[3]]);
  });

  it('儿童都发出去了：儿童格清空，只留大人', () => {
    const first = order({ male: 11, female: 2 }, 2, 'female');
    const got = new Set([...first.plan.male.codes.slice(0, 8), ...first.plan.female.codes]);
    const left = leftAfterPartial(first.plan, got, first.kids, 'female');
    expect(left.kidBuf).toBe('');
    expect(left.buf).toEqual({ male: '3', female: '' });
    const again = order({ male: 3, female: 0 }, 0, 'female', left.manual);
    expect(again.plan.male.codes).toEqual(first.plan.male.codes.slice(8));
  });

  it('没有儿童：和原来一样，没发的都回男 / 女格', () => {
    const first = order({ male: 10, female: 4 }, 0, 'male');
    const got = new Set(first.plan.male.codes.slice(0, 10).concat(first.plan.female.codes.slice(0, 2)));
    const left = leftAfterPartial(first.plan, got, first.kids, 'male');
    expect(left).toEqual({ manual: { male: [], female: first.plan.female.codes.slice(2) }, buf: { male: '', female: '2' }, kidBuf: '' });
  });
});
