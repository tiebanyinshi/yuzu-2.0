// 8.3.53 敏感操作日报谁能看（店主 2026-12-04「目前只有总经办及以上还有技术支持部能看」）：逐个岗位核对口径；说明里的手机号打码。

import { describe, expect, it } from 'vitest';
import { canSeeDailySensitive, maskPhonesInText } from '../src/shared/daily-sensitive';
import { ORG_DEPARTMENTS } from '../src/shared/positions';

describe('canSeeDailySensitive', () => {
  it('总裁、总经办、技术支持部、店主账号能看', () => {
    for (const p of ['president', 'gmo', 'tech.lead', 'tech.staff']) expect(canSeeDailySensitive('clerk', p), p).toBe(true);
    expect(canSeeDailySensitive('owner', null)).toBe(true);
    expect(canSeeDailySensitive('owner', 'frontdesk.staff')).toBe(true);
  });

  it('店总、其他各部门负责人与成员、没有岗位的都不能看', () => {
    const others = ORG_DEPARTMENTS.map((d) => d.key).filter((k) => !['company', 'gmo', 'tech'].includes(k));
    expect(others.length).toBeGreaterThan(3);
    for (const d of others) for (const lvl of ['lead', 'staff']) expect(canSeeDailySensitive('clerk', `${d}.${lvl}`), `${d}.${lvl}`).toBe(false);
    // manager 是店总
    for (const role of ['clerk', 'manager', 'admin']) expect(canSeeDailySensitive(role, null), role).toBe(false);
    expect(canSeeDailySensitive('clerk', 'xabcdefghi.lead')).toBe(false);
  });
});

describe('maskPhonesInText', () => {
  it('11 位手机号打码，别的数字不动', () => {
    expect(maskPhonesInText('老客 13812345678 要求')).toBe('老客 138****5678 要求');
    expect(maskPhonesInText('单号 CK2026120400012 · 手牌 D001 · 金额 100')).toBe('单号 CK2026120400012 · 手牌 D001 · 金额 100');
    expect(maskPhonesInText('电话13912345678和15000001111')).toBe('电话139****5678和150****1111');
  });
});
