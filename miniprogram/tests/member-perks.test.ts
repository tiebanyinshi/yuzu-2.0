import { describe, expect, it } from 'vitest';
import { OFFICIAL_BUTLER, resolveOfficialButler } from '../src/config/butler-catalog';
import { encodeCode128C } from '../src/utils/barcode';
import { applyRechargeCompletion, redeemGiftInState } from '../src/utils/member-perks';
import type { MemberPerksState } from '../src/utils/member-perks';

const INIT: MemberPerksState = {
  highestGrade: 0,
  butlerUnlocked: false,
  welcomeGiftGranted: false,
  gifts: [],
  referrerLinks: [],
};

describe('需求五 & 六：充值后联系官方会员管家、推荐客户经理、到店领礼与核销失效', () => {
  it('首次入档解锁联系官方会员管家、关联推荐人，并发放首次入会礼与当档礼', () => {
    const res = applyRechargeCompletion(INIT, {
      orderNo: 'RC20261221001',
      prevGrade: 0,
      afterGrade: 2,
      amountCents: 1500000,
      bonusCents: 120000,
      referrerName: ' 王客户经理 ',
      now: new Date('2026-12-21T10:00:00Z'),
    });

    expect(res.butlerUnlocked).toBe(true);
    expect(res.officialButler.name).toBe(OFFICIAL_BUTLER.name);
    expect(res.officialButler.hint).toBe('长按识别二维码，添加会员管家。如需预约服务或咨询会员权益，欢迎联系我们。');
    expect(res.referrerName).toBe('王客户经理');
    expect(res.state.referrerLinks[0]?.referrerName).toBe('王客户经理');
    expect(res.newGifts).toHaveLength(2);
    expect(res.newGifts.some((g) => g.source.includes('首次入会礼'))).toBe(true);
    expect(res.newGifts.some((g) => g.name.includes('观澜'))).toBe(true);
    expect(res.newGifts.every((g) => /^\d{16}$/.test(g.code) && g.status === 'pending')).toBe(true);
  });

  it('所有会员等级统一使用官方会员管家号，支持读取后台统一上传更换的二维码 URL', () => {
    const withRemote = resolveOfficialButler('https://cdn.example.com/official-butler-qr.png');
    expect(withRemote.wecomQrUrl).toBe('https://cdn.example.com/official-butler-qr.png');
    expect(withRemote.name).toBe('会员管家团队');

    const fallback = resolveOfficialButler('');
    expect(fallback.wecomQrUrl).toBe('');
    expect(fallback.fallbackCode).toMatch(/^\d+$/);
  });

  it('后续续充升档不重复发首次入会礼，只提醒本次新获礼遇，且仍统一使用官方会员管家', () => {
    const first = applyRechargeCompletion(INIT, {
      orderNo: 'RC20261221001',
      prevGrade: 0,
      afterGrade: 1,
      amountCents: 500000,
      bonusCents: 25000,
      referrerName: '',
      now: new Date('2026-12-21T10:00:00Z'),
    });

    const upgrade = applyRechargeCompletion(first.state, {
      orderNo: 'RC20261221002',
      prevGrade: 1,
      afterGrade: 3,
      amountCents: 3000000,
      bonusCents: 300000,
      referrerName: '李顾问',
      now: new Date('2026-12-21T11:00:00Z'),
    });

    expect(upgrade.butlerUnlocked).toBe(true);
    expect(upgrade.officialButler.name).toBe(first.officialButler.name);
    expect(upgrade.newGifts).toHaveLength(1);
    expect(upgrade.newGifts[0]?.name).toContain('望岳');
    expect(upgrade.newGifts.some((g) => g.source.includes('首次入会礼'))).toBe(false);
    expect(upgrade.state.gifts).toHaveLength(3);
  });

  it('同档续充跳过推荐人正常留档，且不重复发礼', () => {
    const first = applyRechargeCompletion(INIT, {
      orderNo: 'RC20261221001',
      prevGrade: 0,
      afterGrade: 2,
      amountCents: 1500000,
      bonusCents: 120000,
      referrerName: '',
    });

    const same = applyRechargeCompletion(first.state, {
      orderNo: 'RC20261221003',
      prevGrade: 2,
      afterGrade: 2,
      amountCents: 500000,
      bonusCents: 25000,
      referrerName: '',
    });

    expect(same.newGifts).toHaveLength(0);
    expect(same.butlerUnlocked).toBe(true);
    expect(same.state.referrerLinks[0]?.referrerName).toBe('');
  });

  it('礼遇核销后状态更新为已领取，再次核销被拒绝（核销即失效）', () => {
    const first = applyRechargeCompletion(INIT, {
      orderNo: 'RC20261221009',
      prevGrade: 0,
      afterGrade: 2,
      amountCents: 1500000,
      bonusCents: 120000,
      referrerName: '',
    });
    const giftId = first.newGifts[0]!.id;
    const r1 = redeemGiftInState(first.state, giftId, new Date('2026-12-21T12:00:00Z'));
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
