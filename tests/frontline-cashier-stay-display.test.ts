// 收银台「买单不离场」的显示（店主 2026-12-12）：原来叫「留下 · 先付到现在」，按 F12 之前底部大字和小票只算离场的那几张，
// 看着像没收买单不离场那几张的钱。改名，收款前的应收、「本次结账 · …」那一行都把它们算进去；记账照旧记成那几张的预付（CX12）。
import { expect } from 'vitest';
import { test } from './steps';
import { checkoutInvoice, dueWithStays, invoiceLines, payScopeLabel, type StayLine } from '../src/client/features/frontline/cashierDeskStay';
import { MATE_CHOICE_LABELS } from '../src/client/features/frontline/cashierDeskTeam';

const stay = (visitId: number, tagCode: string, amount: number | null): StayLine => ({ visitId, tagCode, amount });

test('dueWithStays：收款前的应收 = 离场的应收 + 买单不离场的全额', async ({ step }) => {
  await step('截图那一单：离场 D8615 ¥7,088，D8612、D8616 买单不离场各 ¥7,088 → 一共 ¥21,264（原来大字只写 ¥7,088）', () =>
    expect(dueWithStays(708_800, 1, [stay(12, 'D8612', 708_800), stay(16, 'D8616', 708_800)])).toBe(2_126_400),
  );
  await step('没有买单不离场的：照旧是离场的应收（算不出来也照旧是 null）', () => {
    expect(dueWithStays(708_800, 1, [])).toBe(708_800);
    expect(dueWithStays(null, 1, [])).toBeNull();
  });
  await step('只有买单不离场、没有离场的：就是那几张的全额（离场的应收没有取，不用等）', () => expect(dueWithStays(null, 0, [stay(12, 'D8612', 708_800)])).toBe(708_800));
  await step('还有没算出来的（哪张的全额还在取、离场的应收还没出来）：null，不先写一个偏小的数', () => {
    expect(dueWithStays(708_800, 1, [stay(12, 'D8612', null)])).toBeNull();
    expect(dueWithStays(null, 1, [stay(12, 'D8612', 708_800)])).toBeNull();
  });
  await step('已经先付够了的（全额是 0）算 0', () => expect(dueWithStays(10_000, 1, [stay(12, 'D8612', 0)])).toBe(10_000));
});

test('payScopeLabel：结账区「本次结账 · …」写清这次收哪几张', async ({ step }) => {
  await step('有买单不离场的：离场的牌号与买单不离场的牌号分开写', () => {
    expect(payScopeLabel({ mates: 3, leaveCodes: ['D8615'], stayCodes: ['D8612', 'D8616'] })).toBe('本次结账 · 手牌 D8615 · 买单不离场 D8612、D8616');
    expect(payScopeLabel({ mates: 1, leaveCodes: [], stayCodes: ['D8612'] })).toBe('本次结账 · 买单不离场 D8612');
  });
  await step('没有买单不离场的：照原来的写法', () => {
    expect(payScopeLabel({ mates: 1, leaveCodes: ['D8615'], stayCodes: [] })).toBe('应收');
    expect(payScopeLabel({ mates: 3, leaveCodes: ['D8615'], stayCodes: [] })).toBe('本次结账 · 手牌 D8615');
    expect(payScopeLabel({ mates: 3, leaveCodes: ['A', 'B', 'C'], stayCodes: [] })).toBe('团队应收');
    expect(payScopeLabel({ mates: 3, leaveCodes: [], stayCodes: [] })).toBe('本次结账 · 一张都没选');
  });
});

test('名字：页面上统一写「买单不离场」', async ({ step }) => {
  await step('左栏、中栏区块头、计数用的那一种的名字', () => expect(MATE_CHOICE_LABELS.stay).toBe('买单不离场'));
  await step('结清以后的发票一行也照新名字写', () =>
    expect(invoiceLines({ paid: 708_800, stays: [{ tagCode: 'D8612', amount: 708_800 }], paidByOthers: [] })).toEqual(['可开发票 ¥14,176.00（含 D8612 买单不离场的 ¥7,088.00），离场时开']),
  );
});

test('结清以后写的可开发票与服务端能开的同一个口径：只算现金类收款，储值在充值时开、挂账按回款开', async ({ step }) => {
  const pay = (method: string, amount: number, ref?: string) => ({ method, amount, ref });
  const lines = (payments: unknown[]) => checkoutInvoice({ payments } as never, [], undefined);
  await step('储值 ¥500 + 微信 ¥338：只写 ¥338（原来写 ¥838，去申请时被拒）', () =>
    expect(lines([pay('wallet', 50_000), pay('wechat', 33_800)])).toEqual(['可开发票 ¥338.00，离场时开', '会员储值付的 ¥500.00 不在这里开：充值时开']),
  );
  await step('全是储值、挂账：不写「可开发票 ¥0.00」', () =>
    expect(lines([pay('wallet', 20_000), pay('on_account', 10_000), pay('discount', 500)])).toEqual(['会员储值付的 ¥200.00 不在这里开：充值时开', '挂账的 ¥100.00 不在这里开：对方回款时开']),
  );
  await step('现金、银行卡照旧全算', () => expect(lines([pay('cash', 10_000), pay('bank_card', 5_000), pay('store_coupon', 2_000)])).toEqual(['可开发票 ¥150.00，离场时开']));
});
