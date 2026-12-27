import { describe, expect, it } from 'vitest';
import { BUTLER_ROSTER_BY_GRADE } from '../src/config/butler-catalog';
import { encodeCode128C } from '../src/utils/barcode';
import { applyRechargeCompletion, redeemGiftInState } from '../src/utils/member-perks';
import type { MemberPerksState } from '../src/utils/member-perks';

const INIT: MemberPerksState = {
  highestGrade: 0,
  welcomeGiftGranted: false,
  butler: null,
  gifts: [],
  referrerLinks: [],
};

describe('需求五 & 六：自动分配管家、推荐客户经理、到店领礼与核销失效', () => {
  it('首次入档自动分配对应等级管家、关联推荐人，并发放首次入会礼与当档礼', () => {
    const res = applyRechargeCompletion(INIT, {
      orderNo: 'RC20261220001',
      prevGrade: 0,
      afterGrade: 2,
      amountCents: 1500000,
      bonusCents: 120000,
      referrerName: ' 王客户经理 ',
      now: new Date('2026-12-20T10:00:00Z'),
    });

    expect(res.butler).not.toBeNull();
    expect(res.butler?.grade).toBe(2);
    expect(BUTLER_ROSTER_BY_GRADE[2]?.some((b) => b.id === res.butler?.id)).toBe(true);
    expect(res.referrerName).toBe('王客户经理');
    expect(res.state.referrerLinks[0]?.referrerName).toBe('王客户经理');
    expect(res.newGifts).toHaveLength(2);
    expect(res.newGifts.some((g) => g.source.includes('首次入会礼'))).toBe(true);
    expect(res.newGifts.some((g) => g.name.includes('观澜'))).toBe(true);
    expect(res.newGifts.every((g) => /^\d{16}$/.test(g.code) && g.status === 'pending')).toBe(true);
  });

  it('后续续充升档不重复发首次入会礼，只提醒本次新获礼遇并升级匹配管家', () => {
    const first = applyRechargeCompletion(INIT, {
      orderNo: 'RC20261220001',
      prevGrade: 0,
      afterGrade: 1,
      amountCents: 500000,
      bonusCents: 25000,
      referrerName: '',
      now: new Date('2026-12-20T10:00:00Z'),
    });

    const upgrade = applyRechargeCompletion(first.state, {
      orderNo: 'RC20261220002',
      prevGrade: 1,
      afterGrade: 3,
      amountCents: 3000000,
      bonusCents: 300000,
      referrerName: '李顾问',
      now: new Date('2026-12-20T11:00:00Z'),
    });

    expect(upgrade.butler?.grade).toBe(3);
    expect(upgrade.newGifts).toHaveLength(1);
    expect(upgrade.newGifts[0]?.name).toContain('望岳');
    expect(upgrade.newGifts.some((g) => g.source.includes('首次入会礼'))).toBe(false);
    expect(upgrade.state.gifts).toHaveLength(3);
  });

  it('同档续充跳过推荐人正常留档，且不重复发礼', () => {
    const first = applyRechargeCompletion(INIT, {
      orderNo: 'RC20261220001',
      prevGrade: 0,
      afterGrade: 2,
      amountCents: 1500000,
      bonusCents: 120000,
      referrerName: '',
    });

    const same = applyRechargeCompletion(first.state, {
      orderNo: 'RC20261220003',
      prevGrade: 2,
      afterGrade: 2,
      amountCents: 500000,
      bonusCents: 25000,
      referrerName: '',
    });

    expect(same.newGifts).toHaveLength(0);
    expect(same.butler?.id).toBe(first.butler?.id);
    expect(same.state.referrerLinks[0]?.referrerName).toBe('');
  });

  it('礼遇核销后状态更新为已领取，再次核销被拒绝（核销即失效）', () => {
    const first = applyRechargeCompletion(INIT, {
      orderNo: 'RC20261220009',
      prevGrade: 0,
      afterGrade: 2,
      amountCents: 1500000,
      bonusCents: 120000,
      referrerName: '',
    });
    const giftId = first.newGifts[0]!.id;
    const r1 = redeemGiftInState(first.state, giftId, new Date('2026-12-20T12:00:00Z'));
    expect(r1.ok).toBe(true);
    expect(r1.gift?.status).toBe('claimed');
    expect(r1.gift?.claimedAt).toBeTruthy();

    const r2 = redeemGiftInState(r1.state, giftId);
    expect(r2.ok).toBe(false);
  });

  it('Code 128C 条形码对 16 位核销码正常生成黑白宽度模块', () => {
    const widths = encodeCode128C('2026880139281024');
    expect(widths.length).toBeGreaterThan(40);
    expect(widths.every((w) => w >= 1 && w <= 4)).toBe(true);
    expect(encodeCode128C('12345').length).toBeGreaterThan(20);
  });
});
