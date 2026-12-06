// 1206-09（店主 2026-12-06）收银台右上角「充值」给新客办卡：查到唯一一位时，是不是「就是他」的判断（纯函数，不要数据库）。
// 整个对上的直接充；只是沾边的先让收银员看一眼、能转新客办卡，免得充到别人卡上。
import { describe, expect, it } from 'vitest';
import { sureMatch } from '../src/client/features/frontline/cashierDeskTopUp';

const m = { name: '王小明', phone: '13800001234', memberNo: 'M000123' };

describe('1206-09 充值入口：查到的唯一一位是不是就是他', () => {
  it('手机号、会员号、姓名整个对上的是', () => {
    expect(sureMatch(m, '13800001234')).toBe(true);
    expect(sureMatch(m, '138 0000 1234')).toBe(true);
    expect(sureMatch(m, 'm000123')).toBe(true);
    expect(sureMatch(m, '王小明')).toBe(true);
    expect(sureMatch(m, ' 王小明 ')).toBe(true);
  });

  it('只是沾边的不算：姓名里的字、手机号的几位、会员号的一段', () => {
    expect(sureMatch(m, '王')).toBe(false);
    expect(sureMatch(m, '小明')).toBe(false);
    expect(sureMatch(m, '1234')).toBe(false);
    expect(sureMatch(m, '1380000')).toBe(false);
    expect(sureMatch(m, 'M0001')).toBe(false);
  });

  it('敲的整串不在姓名、手机号、会员号里：只能是实体卡号整个对上的，算', () => {
    expect(sureMatch(m, '8800112233')).toBe(true);
    expect(sureMatch(m, 'C-20251')).toBe(true);
    // 匿名卡没有手机号：刷卡查到的照样算
    expect(sureMatch({ name: '匿名卡', phone: null, memberNo: 'M000200' }, '6600778899')).toBe(true);
  });
});
