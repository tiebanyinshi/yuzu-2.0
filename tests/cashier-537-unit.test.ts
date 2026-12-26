// #537 验收（2026-12-14，锁牌外出改版）报的两个 P1 的页面逻辑，秒级，不连数据库：
// ① 切到下一张手牌、新核对还没回来时按 F12：结账核对换了来访（换牌、勾选变了）不拿上一单的顶着（checkoutPreviewOptions 的
//    placeholderData）；收款开始时带出抵扣只认取回来的、来访正好是这几张的那一份（seedPreviewOf）。修之前带出了上一单的押金抵扣，
//    应收 ¥1,646 显示待收 ¥1,098。
// ② 微信收的外出预付结账时自动抵：抵扣行（带押金单号）不要参考号、扫码通道正常也不拦（manualEpayProblem，与服务端 isDepositOffset
//    一样）；汇总写「押金抵扣」看押金单号、不看备注（rowLabel）。修之前要把备注改成原交易号才结得了，改完汇总又写成「微信」。
// ③ TY14（#977，2026-12-24）：同一位客人自己的旧核对——放下几分钟后再打开，缓存里那份是换过来以前取的、新的还在路上，先当没取到
//    （previewFromBefore）。修之前先写旧应收，F12 照那一份进收款，别处刚收的押金不带抵扣，新的到了也不补。
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { expect } from 'vitest';
import { test } from './steps';
import type { CheckoutPreview } from '../src/shared/checkout';
import { MANUAL_EPAY_REF_REQUIRED } from '../src/shared/checkout';
import type { TagDeposit } from '../src/shared/tag-deposit';
import { checkoutPreviewOptions, freshPreviewOf, previewCovers, previewFromBefore, samePreviewPlaceholder } from '../src/client/features/frontdesk/queries';
import { manualEpayProblem, type PayRow } from '../src/client/features/frontdesk/payments';
import { seedPreviewOf } from '../src/client/features/frontline/cashierDeskActions';
import { seedPresetsFor } from '../src/client/features/frontline/cashierDeskPay';
import { payRowName, rowLabel } from '../src/client/features/frontline/cashierDeskModel';

const previewOf = (ids: number[], deposits: Partial<TagDeposit>[] = []) =>
  ({ visits: ids.map((visitId) => ({ visitId })), totalAmount: 54_800, lineDiscountAmount: 0, deposits }) as unknown as CheckoutPreview;

/** 一直不回来的核对（拖住新的那一份） */
const optsOf = (ids: number[], giftOff = false) => ({
  ...checkoutPreviewOptions(ids, true, undefined, giftOff),
  queryFn: () => new Promise<CheckoutPreview>(() => {}),
  refetchInterval: false as const,
});

test('结账核对换了来访不拿上一单的顶着（#537 P1 ①）', async ({ step }) => {
  await step('previewCovers：来访正好是这几张（不看先后）才算', () => {
    expect(previewCovers(previewOf([1, 2]), [2, 1])).toBe(true);
    expect(previewCovers(previewOf([1, 2]), [1])).toBe(false);
    expect(previewCovers(previewOf([1]), [2])).toBe(false);
    expect(previewCovers(previewOf([1]), [1, 1])).toBe(true);
  });
  await step('samePreviewPlaceholder：同一批来访（改了补录时间、礼遇开关）留着；换了牌、勾选变了不顶', () => {
    const prev = previewOf([1, 2]);
    expect(samePreviewPlaceholder([2, 1])(prev)).toBe(prev);
    expect(samePreviewPlaceholder([3])(prev)).toBeUndefined();
    expect(samePreviewPlaceholder([1])(prev)).toBeUndefined();
    expect(samePreviewPlaceholder([1])(undefined)).toBeUndefined();
  });
  await step('真的查询：A → B 时 B 还没回来，拿到的是空的（不是 A 的）；A 换礼遇开关时先顶着 A 的、标成占位', async () => {
    const qc = new QueryClient();
    const a = previewOf([1], [{ depositNo: 'D1', method: 'cash', amount: 54_800, status: 'held' }]);
    qc.setQueryData(optsOf([1]).queryKey, a);
    const obs = new QueryObserver<CheckoutPreview>(qc, optsOf([1]));
    const off = obs.subscribe(() => {});
    try {
      expect(obs.getCurrentResult().data).toBe(a);
      obs.setOptions(optsOf([2]));
      const b = obs.getCurrentResult();
      expect(b.data).toBeUndefined();
      expect(seedPreviewOf(b, [2])).toBeUndefined();

      obs.setOptions(optsOf([1]));
      expect(obs.getCurrentResult().data).toBe(a);
      obs.setOptions(optsOf([1], true));
      const gift = obs.getCurrentResult();
      expect(gift.data).toBe(a);
      expect(gift.isPlaceholderData).toBe(true);
      // 顶着的那一份不拿来带抵扣：等新的回来
      expect(seedPreviewOf(gift, [1])).toBeUndefined();
    } finally {
      off();
      qc.clear();
    }
  });
  await step('seedPreviewOf：取回来的、来访正好是这几张的才用', () => {
    const p = previewOf([1, 2]);
    expect(seedPreviewOf({ data: p, isPlaceholderData: false }, [2, 1])).toBe(p);
    expect(seedPreviewOf({ data: p, isPlaceholderData: true }, [1, 2])).toBeUndefined();
    expect(seedPreviewOf({ data: p, isPlaceholderData: false }, [3])).toBeUndefined();
    expect(seedPreviewOf({ data: undefined, isPlaceholderData: false }, [1])).toBeUndefined();
  });
});

test('换过来以前取的核对先当没取到（TY14）', async ({ step }) => {
  await step('previewFromBefore：换之前取的、新的还在路上才算旧；换以后取的、没在重取的、占位的、还没有的都不算', () => {
    const q = { data: previewOf([1]), dataUpdatedAt: 1_000, isFetching: true, isPlaceholderData: false };
    expect(previewFromBefore(q, 2_000)).toBe(true);
    expect(previewFromBefore({ ...q, dataUpdatedAt: 2_000 }, 2_000)).toBe(false);
    expect(previewFromBefore({ ...q, isFetching: false }, 2_000)).toBe(false);
    // 占位那份的取回时刻是 0：补录时间、礼遇开关先顶着的照旧留着
    expect(previewFromBefore({ ...q, dataUpdatedAt: 0, isPlaceholderData: true }, 2_000)).toBe(false);
    expect(previewFromBefore({ ...q, data: undefined }, 2_000)).toBe(false);
  });
  await step('真的查询：再打开一分钟前看过的那张，还在取时算旧的；取回来就不算；只换礼遇开关时占位那份不算旧', async () => {
    const qc = new QueryClient();
    let answer = (_: CheckoutPreview) => {};
    const fresh = previewOf([2], [{ depositNo: 'D2', method: 'cash', amount: 5_000, status: 'held' }]);
    const opts = (ids: number[], giftOff = false) => ({ ...optsOf(ids, giftOff), staleTime: 5_000, queryFn: () => new Promise<CheckoutPreview>((r) => (answer = r)) });
    qc.setQueryData(opts([1]).queryKey, previewOf([1]));
    qc.setQueryData(opts([2]).queryKey, previewOf([2]), { updatedAt: Date.now() - 60_000 });
    const obs = new QueryObserver<CheckoutPreview>(qc, opts([1]));
    const off = obs.subscribe(() => {});
    try {
      // 刚取过的（5 秒内）不重取，照常显示
      expect(previewFromBefore(obs.getCurrentResult(), Date.now())).toBe(false);
      const since = Date.now();
      obs.setOptions(opts([2]));
      const old = obs.getCurrentResult();
      expect(old.data).toBeDefined();
      // 原来只看是不是占位、来访对不对得上：这一份两样都过，照它带抵扣就漏了刚收的押金
      expect(seedPreviewOf(old, [2])).toBeDefined();
      expect(previewFromBefore(old, since)).toBe(true);
      // 页面这时拿到的是「没取到」；按「权益」要等新的回来，不能说没取到、也不能拿旧的列券
      const waiting = freshPreviewOf({ ...old, data: undefined } as Parameters<typeof freshPreviewOf>[0]);
      answer(fresh);
      expect(await waiting).toEqual(fresh);
      await expect.poll(() => obs.getCurrentResult().isFetching).toBe(false);
      expect(obs.getCurrentResult().data).toEqual(fresh);
      expect(previewFromBefore(obs.getCurrentResult(), since)).toBe(false);

      obs.setOptions(opts([2], true));
      expect(obs.getCurrentResult()).toMatchObject({ isPlaceholderData: true, isFetching: true });
      expect(previewFromBefore(obs.getCurrentResult(), Date.now())).toBe(false);
    } finally {
      off();
      qc.clear();
    }
  });
});

test('微信收的预付结账时自动抵，不要参考号（#537 P1 ②）', async ({ step }) => {
  const row = (x: Partial<PayRow>) => ({ method: 'wechat', ref: '', payTx: null, ...x }) as Pick<PayRow, 'method' | 'ref' | 'payTx' | 'deposit'>;

  await step('收款区自动带出的微信押金抵扣：不要参考号；扫码通道正常也不拦（不是新收的钱）', () => {
    const p = { deposits: [{ depositNo: 'D2', method: 'wechat', amount: 20_000, status: 'held' } as TagDeposit] };
    const seeded = seedPresetsFor(p, 54_800, { reduce: null, perkCoupon: null, coupons: [], autoDiscount: null, countCard: null });
    expect(seeded.map(([m, a]) => [m, a])).toEqual([['wechat', 20_000]]);
    const [method, , patch] = seeded[0]!;
    const r = row({ method, ref: patch.ref ?? '', deposit: patch.deposit });
    expect(manualEpayProblem(r, false)).toBeNull();
    expect(manualEpayProblem(r, true)).toBeNull();
  });
  await step('新收的手工微信、银行卡照旧：要参考号；扫码通道正常时微信、支付宝要扫码', () => {
    expect(manualEpayProblem(row({ ref: '押金 D2 抵扣' }), false)).toBe(MANUAL_EPAY_REF_REQUIRED);
    expect(manualEpayProblem(row({ method: 'bank_card', ref: '' }), false)).toBe(MANUAL_EPAY_REF_REQUIRED);
    expect(manualEpayProblem(row({ ref: 'WX123456' }), false)).toBeNull();
    expect(manualEpayProblem(row({ ref: 'WX123456' }), true)).toContain('扫码收款通道正常');
    expect(manualEpayProblem(row({ method: 'cash' }), true)).toBeNull();
  });
  await step('rowLabel：带押金单号的写「押金抵扣（方式）」，备注改了也一样；没押金单号的照方式写', () => {
    expect(rowLabel({ method: 'wechat', hkd: false, deposit: 'D2' })).toBe('押金抵扣（微信）');
    expect(rowLabel({ method: 'wechat', hkd: false, deposit: 'D2', depositKind: 'deposit' })).toBe('押金抵扣（微信）');
    // 预付当前消费、团队主牌预付抵的写「预付抵扣」（#977，来自 #560）
    expect(rowLabel({ method: 'wechat', hkd: false, deposit: 'D2', depositKind: 'current_bill_prepay' })).toBe('预付抵扣（微信）');
    expect(rowLabel({ method: 'cash', hkd: false, deposit: 'D3', depositKind: 'group_master_prepay' })).toBe('预付抵扣（现金）');
    expect(payRowName({ method: 'wechat', hkd: false, deposit: 'D2', depositKind: 'current_bill_prepay' }).name).toBe('预付抵扣（微信）');
    expect(rowLabel({ method: 'wechat', hkd: false })).toBe('微信');
    expect(rowLabel({ method: 'cash', hkd: true })).toBe('港元');
  });
});
