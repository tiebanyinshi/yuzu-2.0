// 员工小程序 1.16.0：考勤 AT5、AT6（店主 2026-12-06，主线 #253）。小程序只能 import type 主线 src/shared，
// 照抄的补卡说明在这里核对与 derivedText 一字不差。

import { describe, expect, it } from 'vitest';
import { derivedText } from '../src/shared/oa-approval';
import { makeupDerived } from '../staff-miniprogram/src/utils/approval-form';

describe('员工小程序：补上班卡的说明（AT5）', () => {
  it('与网页 derivedText 一样；没有 lateInAt 的不写', () => {
    expect(makeupDerived({ lateInAt: '21:58' })).toBe(derivedText('makeup', { lateInAt: '21:58' }));
    expect(makeupDerived({ date: '2026-12-05' })).toBeNull();
    expect(derivedText('makeup', { date: '2026-12-05' })).toBeNull();
  });
});
