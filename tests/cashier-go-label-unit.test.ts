// 收银改版第一批（店主 2026-12-13 采纳的方案，docs/CASHIER_REVAMP.md 第 14 节）：大按钮写这一下做什么；店主 12-13「按钮上的文字太多了」，
// 只写动作（2–6 个字），收多少写在上面的大字、不在按钮上重复（CX83）；办不了是灰的；
// 「全部功能」八组把每个命令都收进去、每个都有一句说明、按说明里的字也搜得到。秒级，不连数据库。
import { expect } from 'vitest';
import { test } from './steps';
import type { CheckoutPreview } from '../src/shared/checkout';
import type { TeamLeavePlan, TeamSplit } from '../src/shared/group-reception';
import { CMDS, type Mate } from '../src/client/features/frontline/cashierDeskModel';
import { codesText, goLabelOf, nowAmountOf } from '../src/client/features/frontline/cashierDeskGoLabel';
import { allCmdHit, CMD_GROUPS, CMD_HINTS } from '../src/client/features/frontline/CashierDeskAllCmds';

const mate = (visitId: number, tagCode: string, extra: Partial<Mate> = {}): Mate => ({ visitId, tagCode, label: '散客', amountCents: 0, lineCount: 0, ...extra });
const team = [mate(1, 'B01', { master: true }), mate(2, 'B02'), mate(3, 'B03'), mate(4, 'B04', { teamLeft: true })];
const base = { open: true, block: null, leave: null, mates: [mate(9, 'A09')], payIds: [9], stayCodes: [] };
const plan = (needPrepay: number, codes: string[]): TeamLeavePlan =>
  ({
    splits: codes.map((tagCode, i) => ({ visitId: i + 2, tagCode, masterTagCode: 'B01', prepaid: 0 }) as unknown as TeamSplit),
    pays: codes.map(() => needPrepay / codes.length),
    needPrepay,
    masterAmount: 100000,
    selfAmount: needPrepay,
    blockers: [],
  }) as TeamLeavePlan;

test('goLabelOf：大按钮只写这一下做什么', async ({ step }) => {
  await step('照常结账：「结账」；团里的都在这次里：「全团结账」', () => {
    expect(goLabelOf(base)).toEqual({ text: '结账', off: false, amount: true });
    expect(goLabelOf({ ...base, mates: [mate(5, 'C05'), mate(6, 'C06')], payIds: [5, 6] }).text).toBe('结账');
    expect(goLabelOf({ ...base, mates: team, payIds: [1, 2, 3, 4] }).text).toBe('全团结账');
  });
  await step('买单不离场：只有它的写「买单不离场」；和走的一起是「结账」', () => {
    expect(goLabelOf({ ...base, payIds: [], stayCodes: ['A09'] }).text).toBe('买单不离场');
    expect(goLabelOf({ ...base, mates: [mate(9, 'A09'), mate(8, 'A08')], stayCodes: ['A08'] }).text).toBe('结账');
  });
  await step('CX89 只勾了团员：一张、几张、不用收钱、还在算，按钮都是「结账」（和普通买单一样，收多少写在大字）', () => {
    expect(goLabelOf({ ...base, mates: team, payIds: [2], leave: plan(6800, ['B02']) })).toEqual({ text: '结账', off: false, amount: true });
    expect(goLabelOf({ ...base, mates: team, payIds: [2, 3], leave: plan(13600, ['B02', 'B03']) }).text).toBe('结账');
    expect(goLabelOf({ ...base, mates: team, payIds: [2], leave: plan(0, ['B02']) }).text).toBe('结账');
    expect(goLabelOf({ ...base, leave: 'loading' })).toEqual({ text: '结账', off: false, amount: true });
  });
  await step('一张都没勾：灰掉、不显示金额，告诉收银员先勾', () =>
    expect(goLabelOf({ ...base, payIds: [], block: '左边一张手牌都没勾，这次不买单' })).toEqual({ text: '先勾要走的人', off: true, amount: false }),
  );
  await step('办不了：灰掉，「还不能结」（原因写在大字上面）；没打开手牌也是灰的', () => {
    expect(goLabelOf({ ...base, block: '还住着客房' })).toEqual({ text: '还不能结', off: true, amount: true });
    expect(goLabelOf({ ...base, mates: team, payIds: [1, 2], block: '团里还在店的 B03 没勾' })).toEqual({ text: '还不能结', off: true, amount: true });
    expect(goLabelOf({ ...base, open: false }).off).toBe(true);
  });
  await step('按钮上的字都不超过 6 个字，也不写金额、牌号', () => {
    const all = [
      goLabelOf(base),
      goLabelOf({ ...base, mates: team, payIds: [1, 2, 3, 4] }),
      goLabelOf({ ...base, payIds: [], stayCodes: ['A09'] }),
      goLabelOf({ ...base, mates: team, payIds: [2, 3], leave: plan(13600, ['B02', 'B03']) }),
      goLabelOf({ ...base, payIds: [] }),
      goLabelOf({ ...base, block: '还住着客房' }),
    ];
    for (const g of all) {
      expect(g.text.length, g.text).toBeLessThanOrEqual(6);
      expect(g.text, g.text).not.toMatch(/[¥0-9]|A09|B0/);
    }
  });
  await step('codesText：两张以内写牌号，再多写张数', () => {
    expect(codesText(['A'])).toBe('A');
    expect(codesText(['A', 'B'])).toBe('A、B');
    expect(codesText(['A', 'B', 'C'])).toBe('3 张');
  });
});

test('全部功能：八组', async ({ step }) => {
  await step('每个命令正好在一组里，每个都有一句说明', () => {
    const ids = CMD_GROUPS.flatMap((g) => g.ids);
    expect(CMD_GROUPS).toHaveLength(8);
    expect([...ids].sort()).toEqual(CMDS.map((c) => c.id).sort());
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of CMDS) expect(CMD_HINTS[c.id], c.id).toBeTruthy();
  });
  await step('「团员结账」在第一组，旧名字（团员先走、本人买单）、说明里的字都搜得到', () => {
    expect(CMD_GROUPS[0]!.ids).toContain('leave');
    const leave = CMDS.find((c) => c.id === 'leave')!;
    expect(leave.name).toBe('团员结账');
    expect(allCmdHit(leave, '本人买单')).toBe(true);
    expect(allCmdHit(leave, '先走')).toBe(true);
    expect(allCmdHit(leave, '再发')).toBe(true);
  });
});

test('nowAmountOf：左栏、中栏每张写的数（#482）', async ({ step }) => {
  const visits = [{ visitId: 1, amount: 62_700, lineDiscount: 4_000 }] as unknown as CheckoutPreview['visits'];
  await step('核对里有这张：应收减掉单项打折与套餐抵掉的（同 cardDueOf）', () => {
    expect(nowAmountOf({ data: { visits }, isFetching: false }, 1, 12_800)).toBe(58_700);
    expect(nowAmountOf({ data: { visits }, isFetching: true }, 1, 12_800)).toBe(58_700);
  });
  await step('核对还在取（刚打开一组、勾选变了）：null，页面先放占位，不先写不含门票的账单数', () => {
    expect(nowAmountOf({ data: undefined, isFetching: true }, 1, 12_800)).toBeNull();
    expect(nowAmountOf({ data: { visits }, isFetching: true }, 2, 12_800)).toBeNull();
  });
  await step('没在取（出错、停了）也没有这张：退回账单数；连账单数都没有是 null', () => {
    expect(nowAmountOf({ data: undefined, isFetching: false }, 1, 12_800)).toBe(12_800);
    expect(nowAmountOf({ data: { visits }, isFetching: false }, 2, 12_800)).toBe(12_800);
    expect(nowAmountOf({ data: undefined, isFetching: false }, 1, undefined)).toBeNull();
  });
});
