// 手牌押金 / 预付上限纯规则单测（店主 2026-12-28 YJ1：取消 10 万硬上限，改为留空不限、默认不限）。不要数据库。

import { describe, expect, it } from 'vitest';
import { DEFAULT_FRONTDESK_RULES } from '../src/shared/frontdesk';
import { centsToInput, parseYuan } from '../src/shared/money';
import { LEGACY_TAG_DEPOSIT_MAX_CENTS, resolveTagDepositMaxCents, splitPrepay, TAG_DEPOSIT_SAFE_MAX_CENTS, validateTagDepositRules } from '../src/shared/tag-deposit';

describe('手牌押金 / 预付上限规则（YJ1）', () => {
  it('默认规则不设单笔硬上限（null），技术防溢出上限与 parseYuan 9 位元 + 2 位分范围一致', () => {
    expect(DEFAULT_FRONTDESK_RULES.tagDepositMaxCents).toBeNull();
    expect(LEGACY_TAG_DEPOSIT_MAX_CENTS).toBe(10_000_000);
    // 技术防溢出上限可经 parseYuan / centsToInput 无损往返，且远低于 JS 安全整数上限
    expect(parseYuan(centsToInput(TAG_DEPOSIT_SAFE_MAX_CENTS))).toBe(TAG_DEPOSIT_SAFE_MAX_CENTS);
    expect(TAG_DEPOSIT_SAFE_MAX_CENTS).toBeLessThan(Number.MAX_SAFE_INTEGER / 10_000);
    // ¥5,000,000、¥50,000,000 均可通过 parseYuan 且远低于技术上限
    expect(parseYuan('5000000')).toBe(500_000_000);
    expect(parseYuan('50000000')).toBe(5_000_000_000);
    expect(5_000_000_000).toBeLessThanOrEqual(TAG_DEPOSIT_SAFE_MAX_CENTS);
  });

  it('resolveTagDepositMaxCents：存量旧默认 10_000_000 平滑升级为不限，自定义旧值保留，新版显式填 10_000_000 严格生效', () => {
    expect(resolveTagDepositMaxCents(undefined)).toBeNull();
    expect(resolveTagDepositMaxCents(null)).toBeNull();
    expect(resolveTagDepositMaxCents({})).toBeNull();
    expect(resolveTagDepositMaxCents({ tagDepositMaxCents: null })).toBeNull();
    // 升级前旧界面自动写进的 10_000_000（无 tagDepositMaxV2）→ 平滑视作不限
    expect(resolveTagDepositMaxCents({ tagDepositMaxCents: 10_000_000 })).toBeNull();
    expect(resolveTagDepositMaxCents({ tagDepositMaxCents: 10_000_000, tagDepositMaxV2: false })).toBeNull();
    // 升级前门店曾刻意调低过的值（如 ¥500）→ 尊重保留
    expect(resolveTagDepositMaxCents({ tagDepositMaxCents: 50_000 })).toBe(50_000);
    // 新版保存带 tagDepositMaxV2: true → 即使故意填 100,000 元也按 10_000_000 分严格生效
    expect(resolveTagDepositMaxCents({ tagDepositMaxCents: 10_000_000, tagDepositMaxV2: true })).toBe(10_000_000);
    expect(resolveTagDepositMaxCents({ tagDepositMaxCents: 50_000_000, tagDepositMaxV2: true })).toBe(50_000_000);
    expect(resolveTagDepositMaxCents({ tagDepositMaxCents: null, tagDepositMaxV2: true })).toBeNull();
  });

  it('validateTagDepositRules：留空不限合法；自定义上限须 ≥ ¥1、≤ 技术上限且不小于先填好的默认押金；默认押金解除 10 万硬上限', () => {
    expect(validateTagDepositRules(10_000, null)).toBeNull();
    expect(validateTagDepositRules(0, null)).toBeNull();
    // 默认押金超过旧 10 万硬上限，在留空不限或大于等于它的自定义上限下均合法
    expect(validateTagDepositRules(20_000_000, null)).toBeNull();
    expect(validateTagDepositRules(20_000_000, 50_000_000)).toBeNull();
    expect(validateTagDepositRules(10_000, 10_000)).toBeNull();
    expect(validateTagDepositRules(0, 100)).toBeNull();
    expect(validateTagDepositRules(0, TAG_DEPOSIT_SAFE_MAX_CENTS)).toBeNull();

    // 不合规情形
    expect(validateTagDepositRules(null, null)).toBeTruthy();
    expect(validateTagDepositRules(-1, null)).toBeTruthy();
    expect(validateTagDepositRules(TAG_DEPOSIT_SAFE_MAX_CENTS + 1, null)).toBeTruthy();
    expect(validateTagDepositRules(0, 0)).toBeTruthy();
    expect(validateTagDepositRules(0, 99)).toBeTruthy();
    expect(validateTagDepositRules(0, TAG_DEPOSIT_SAFE_MAX_CENTS + 1)).toBeTruthy();
    expect(validateTagDepositRules(10_000, 5_000)).toBeTruthy();
    expect(validateTagDepositRules(20_000_000, 10_000_000)).toBeTruthy();
  });

  it('splitPrepay：大额团队预付（¥50,000,000）按大额权重拆分不发生安全整数溢出，合计一分不差', () => {
    const amount = 5_000_000_000; // ¥50,000,000
    const parts = splitPrepay(amount, [
      { id: 1, weight: 300_000_001 },
      { id: 2, weight: 700_000_002 },
      { id: 3, weight: 500_000_003 },
    ]);
    expect(parts).toHaveLength(3);
    expect(parts.reduce((s, p) => s + p.amount, 0)).toBe(amount);
    for (const p of parts) expect(Number.isSafeInteger(p.amount)).toBe(true);
  });
});
