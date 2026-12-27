// 需求五（充值后自动分配会员管家）& 需求六（推荐客户经理关联、到店领礼提醒、礼遇核销码及核销失效）状态管理
// 体验版在本地持久运行完整闭环；后端对应接口上线后可直接与服务端状态同步。

import {
  FIRST_JOIN_GIFT_TEMPLATE,
  giftTemplateForGrade,
  pickButlerForGrade,
} from '../config/butler-catalog';
import type { ButlerProfile } from '../config/butler-catalog';
import { getTierConfig } from '../config/membership-catalog';
import { formatConfirmTime } from './agreement';

export type GiftStatus = 'pending' | 'claimed';

export interface MemberGiftItem {
  id: string;
  /** 16 位纯数字核销码（同时支持一维条形码与二维码标准扫描） */
  code: string;
  /** 分组展示格式，如「2026 8801 3928 1024」 */
  displayCode: string;
  name: string;
  /** 来源标签，如「首次入会礼 · 仅发一次」「升至 L3 望岳新礼」 */
  source: string;
  store: string;
  method: string;
  status: GiftStatus;
  grantedAt: string;
  claimedAt: string;
  orderNo: string;
  /** 用于刷新可用券码时的动态尾码版本号 */
  refreshSeq: number;
}

export interface RechargeReferrerLink {
  orderNo: string;
  referrerName: string;
  amountCents: number;
  bonusCents: number;
  prevGrade: number;
  afterGrade: number;
  butlerName: string;
  createdAt: string;
}

export interface MemberPerksState {
  /** 已记录的最高入档等级（用于判断首次入档与升档） */
  highestGrade: number;
  /** 首次入会礼每人仅发放一次标记 */
  welcomeGiftGranted: boolean;
  /** 自动分配的专属会员管家 */
  butler: ButlerProfile | null;
  /** 全部到店礼遇（含待领取与已领取） */
  gifts: MemberGiftItem[];
  /** 充值订单与推荐客户经理关联记录 */
  referrerLinks: RechargeReferrerLink[];
}

export interface RechargeCompletionInput {
  orderNo: string;
  prevGrade: number;
  afterGrade: number;
  amountCents: number;
  bonusCents: number;
  referrerName: string;
  now?: Date;
}

export interface RechargeCompletionResult {
  butler: ButlerProfile | null;
  butlerAssignedNow: boolean;
  newGifts: MemberGiftItem[];
  referrerName: string;
  state: MemberPerksState;
}

const STORAGE_KEY = 'tq_member_perks_state_v1';

const EMPTY_STATE: MemberPerksState = {
  highestGrade: 0,
  welcomeGiftGranted: false,
  butler: null,
  gifts: [],
  referrerLinks: [],
};

function readRaw(): MemberPerksState {
  try {
    const raw = wx.getStorageSync(STORAGE_KEY);
    if (raw && typeof raw === 'object') {
      const obj = raw as Partial<MemberPerksState>;
      return {
        highestGrade: typeof obj.highestGrade === 'number' ? obj.highestGrade : 0,
        welcomeGiftGranted: obj.welcomeGiftGranted === true,
        butler: obj.butler || null,
        gifts: Array.isArray(obj.gifts) ? obj.gifts : [],
        referrerLinks: Array.isArray(obj.referrerLinks) ? obj.referrerLinks : [],
      };
    }
  } catch {
    // 非微信环境（如 vitest 单元测试）回退内存态
  }
  return {
    highestGrade: EMPTY_STATE.highestGrade,
    welcomeGiftGranted: EMPTY_STATE.welcomeGiftGranted,
    butler: EMPTY_STATE.butler,
    gifts: [],
    referrerLinks: [],
  };
}

function writeRaw(next: MemberPerksState): void {
  try {
    wx.setStorageSync(STORAGE_KEY, next);
  } catch {
    // 忽略测试环境无 storage
  }
}

export function formatGiftCode(digits: string): string {
  return digits.replace(/(.{4})(?=.)/g, '$1 ');
}

function generateGiftDigits(now: Date, salt: number): string {
  const y = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const tail = String((now.getTime() + salt * 7919) % 100000000).padStart(8, '0');
  return y + mm + dd + tail;
}

/** 根据当前已绑定会员的档位读取并同步管家/礼遇状态（若已入档但尚未分配管家，自动按等级补分配） */
export function loadMemberPerks(currentGrade?: number): MemberPerksState {
  const s = readRaw();
  let changed = false;

  if (typeof currentGrade === 'number' && currentGrade > 0) {
    if (s.highestGrade < currentGrade) {
      s.highestGrade = currentGrade;
      changed = true;
    }
    if (!s.butler || s.butler.grade < currentGrade) {
      const assigned = pickButlerForGrade(currentGrade, currentGrade * 13 + 7);
      if (assigned) {
        s.butler = assigned;
        changed = true;
      }
    }
  }

  if (changed) writeRaw(s);
  return s;
}

export function pendingGiftCount(s: MemberPerksState = readRaw()): number {
  return s.gifts.filter((g) => g.status === 'pending').length;
}

/**
 * 充值成功后核心业务结算（纯规则 + 持久化）：
 * 1. 根据充值后的会员等级，从对应管家名单中自动分配一位管家；
 * 2. 将选填的推荐客户经理姓名与本笔充值订单关联保存；
 * 3. 判断是否首次入档或升至新档位：
 *    - 首次入会礼每人仅发放一次；
 *    - 后续升档时仅发放并提醒本次新获得的档位礼遇；
 *    - 同档续充不重复发放礼遇；
 *    - 所有礼遇均生成专属数字核销码，核销后失效。
 */
export function applyRechargeCompletion(
  current: MemberPerksState,
  input: RechargeCompletionInput,
): RechargeCompletionResult {
  const now = input.now || new Date();
  const ts = formatConfirmTime(now);
  const effectivePrev = Math.max(current.highestGrade, Math.max(0, Math.trunc(input.prevGrade)));
  const effectiveAfter = Math.max(effectivePrev, Math.max(0, Math.trunc(input.afterGrade)));

  // 1. 按充值后的会员等级自动分配管家
  let butler = current.butler;
  let butlerAssignedNow = false;
  if (effectiveAfter > 0 && (!butler || effectiveAfter > butler.grade)) {
    const seed = input.orderNo.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0) + effectiveAfter;
    const nextButler = pickButlerForGrade(effectiveAfter, seed);
    if (nextButler) {
      butler = nextButler;
      butlerAssignedNow = true;
    }
  }

  // 2. 判定首次入会礼与升档新礼
  const newGifts: MemberGiftItem[] = [];
  let welcomeGiftGranted = current.welcomeGiftGranted;

  const isFirstEntry = effectivePrev === 0 && effectiveAfter > 0;
  const isUpgraded = effectivePrev > 0 && effectiveAfter > effectivePrev;

  if (isFirstEntry && !welcomeGiftGranted) {
    welcomeGiftGranted = true;
    const digits = generateGiftDigits(now, 1);
    newGifts.push({
      id: 'gift-welcome-' + input.orderNo,
      code: digits,
      displayCode: formatGiftCode(digits),
      name: FIRST_JOIN_GIFT_TEMPLATE.name,
      source: '首次入会礼 · 仅发一次',
      store: FIRST_JOIN_GIFT_TEMPLATE.store,
      method: FIRST_JOIN_GIFT_TEMPLATE.method,
      status: 'pending',
      grantedAt: ts,
      claimedAt: '',
      orderNo: input.orderNo,
      refreshSeq: 0,
    });
  }

  if (isFirstEntry || isUpgraded) {
    const tpl = giftTemplateForGrade(effectiveAfter);
    if (tpl) {
      const tier = getTierConfig(effectiveAfter);
      const digits = generateGiftDigits(now, effectiveAfter + 11);
      newGifts.push({
        id: `gift-tier-${effectiveAfter}-${input.orderNo}`,
        code: digits,
        displayCode: formatGiftCode(digits),
        name: tpl.name,
        source: isFirstEntry ? `${tier.code} ${tier.name}入档礼` : `升至 ${tier.code} ${tier.name}新礼`,
        store: tpl.store,
        method: tpl.method,
        status: 'pending',
        grantedAt: ts,
        claimedAt: '',
        orderNo: input.orderNo,
        refreshSeq: 0,
      });
    }
  }

  // 3. 记录推荐客户经理与订单关联
  const trimmedRef = input.referrerName.trim();
  const link: RechargeReferrerLink = {
    orderNo: input.orderNo,
    referrerName: trimmedRef,
    amountCents: input.amountCents,
    bonusCents: input.bonusCents,
    prevGrade: effectivePrev,
    afterGrade: effectiveAfter,
    butlerName: butler ? butler.name : '',
    createdAt: ts,
  };

  const nextState: MemberPerksState = {
    highestGrade: effectiveAfter,
    welcomeGiftGranted,
    butler,
    gifts: [...newGifts, ...current.gifts],
    referrerLinks: [link, ...current.referrerLinks.filter((r) => r.orderNo !== input.orderNo)].slice(0, 50),
  };

  return {
    butler,
    butlerAssignedNow,
    newGifts,
    referrerName: trimmedRef,
    state: nextState,
  };
}

/** 写入持久化的快捷入口（小程序充值成功回调调用） */
export function recordRechargeCompletion(input: RechargeCompletionInput): RechargeCompletionResult {
  const current = readRaw();
  const result = applyRechargeCompletion(current, input);
  writeRaw(result.state);
  return result;
}

/** 刷新可用核销码（仅对未核销的待领取礼遇生效） */
export function refreshGiftCode(giftId: string, now: Date = new Date()): MemberGiftItem | null {
  const s = readRaw();
  const target = s.gifts.find((g) => g.id === giftId);
  if (!target || target.status !== 'pending') return null;
  target.refreshSeq += 1;
  const digits = generateGiftDigits(now, target.refreshSeq + 31);
  target.code = digits;
  target.displayCode = formatGiftCode(digits);
  writeRaw(s);
  return target;
}

/** 核销礼遇：将状态从「待领取」更新为「已领取」，核销后二维码立即失效且不可再次核销 */
export function redeemGiftInState(
  current: MemberPerksState,
  giftId: string,
  now: Date = new Date(),
): { ok: boolean; gift: MemberGiftItem | null; state: MemberPerksState } {
  const idx = current.gifts.findIndex((g) => g.id === giftId);
  if (idx < 0) return { ok: false, gift: null, state: current };
  const target = current.gifts[idx]!;
  if (target.status === 'claimed') {
    return { ok: false, gift: target, state: current };
  }
  const updated: MemberGiftItem = {
    ...target,
    status: 'claimed',
    claimedAt: formatConfirmTime(now),
  };
  const nextGifts = current.gifts.slice();
  nextGifts[idx] = updated;
  return {
    ok: true,
    gift: updated,
    state: {
      ...current,
      gifts: nextGifts,
    },
  };
}

export function redeemGift(giftId: string): { ok: boolean; gift: MemberGiftItem | null } {
  const current = readRaw();
  const res = redeemGiftInState(current, giftId);
  if (res.ok) writeRaw(res.state);
  return { ok: res.ok, gift: res.gift };
}

/** 体验版便捷演示：为尚未体验充值的会员预置示例待领礼遇（若列表为空且用户直接进入核销码演示时可选用） */
export function findGiftById(giftId: string): MemberGiftItem | null {
  const s = readRaw();
  return s.gifts.find((g) => g.id === giftId) || null;
}
