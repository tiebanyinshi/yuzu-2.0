// 卖实体卡收押金、还没开班（试营业前排查，2026-12-31，front3-3）：先开班、开完光标落到还没填的那一格；主按钮灰着时写清原因。
// 刷会员卡时光标正在备用金框里：读卡器打的一串不当备用金，它带的回车也不开班（ShiftGate 的 StartShiftForm 用这个识别器认）
import { expect, test } from 'vitest';
import { createSwipeRecognizer } from '../src/client/features/frontline/deskCard';
import { cardShiftBlock, nextCardSaleField } from '../src/client/features/membership/cardSale';

test('开完班接着填哪一格：姓名、手机号、卡号里第一个空着的，都填了到收款方式；匿名卡不催手机号', () => {
  const v = { name: '李四', phone: '13811110009', phoneNeeded: true, cardNo: '99000009' };
  expect(nextCardSaleField({ ...v, name: ' ' })).toBe('name');
  expect(nextCardSaleField({ ...v, phone: '' })).toBe('phone');
  expect(nextCardSaleField({ ...v, phone: '', phoneNeeded: false })).toBe('pay');
  expect(nextCardSaleField({ ...v, cardNo: '' })).toBe('card');
  expect(nextCardSaleField({ name: '', phone: '', phoneNeeded: true, cardNo: '99000009' })).toBe('name');
  expect(nextCardSaleField(v)).toBe('pay');
});

test('主按钮灰着时写在按钮上的原因：没开班的写先开班；开不了班、班次没查到的照实写；还在查的、开了班的不拦', () => {
  expect(cardShiftBlock({ loading: false, ready: false, checkMessage: null }, '收押金')).toBe('先开班，再收押金');
  expect(cardShiftBlock({ loading: false, ready: false, checkMessage: null }, '退押金')).toBe('先开班，再退押金');
  expect(cardShiftBlock({ loading: false, ready: false, checkMessage: '这个账号不开班，不能收款' }, '收押金')).toBe('这个账号不开班，不能收款');
  expect(cardShiftBlock({ loading: true, ready: false, checkMessage: '正在查班次' }, '收押金')).toBeNull();
  expect(cardShiftBlock({ loading: false, ready: true, checkMessage: null }, '收押金')).toBeNull();
});

test('备用金框里：人手敲 300、1000 再回车是备用金；读卡器一口气打完的一串再回车认作刷卡', () => {
  const run = (text: string, gap: number) => {
    const r = createSwipeRecognizer();
    let at = 1000;
    for (const key of text) r.feed({ key, at: (at += gap) });
    return r.feed({ key: 'Enter', at: at + gap }).code;
  };
  expect(run('300', 150)).toBeNull();
  expect(run('1000', 150)).toBeNull();
  expect(run('99000009', 6)).toBe('99000009');
  expect(run('10001', 10)).toBe('10001');
  // 慢的读卡器（每位 80 毫秒左右）打的 8 位以上卡号也认
  expect(run('99000009', 80)).toBe('99000009');
});
