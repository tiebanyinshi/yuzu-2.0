// 到店礼遇与核销券码数据层：
// 严格以门店系统持久化下发的 /v1/coupons 为唯一事实来源（与前台 coupon-checkout.ts 核销表一致），
// 严禁在客户端本地编造未入库的核销码，也不再将未核验礼遇写入本地存储。
import type { MpCoupon } from '../../../src/shared/mp';
import { member } from './api';

export type GiftStatus = 'pending' | 'claimed';

export interface MemberGiftItem {
  /** 使用门店系统真实持久化券码作为唯一标识 */
  id: string;
  /** 门店真实核销券码（12 位，前台扫码或手输可直接核销） */
  code: string;
  /** 分组展示格式，每 4 位一格 */
  displayCode: string;
  name: string;
  /** 门店下发的券说明 */
  source: string;
  /** 有效期文案 */
  validText: string;
  store: string;
  method: string;
  /** pending = 可核销/未生效，claimed = 已使用/已过期/已作废 */
  status: GiftStatus;
  /** 后端原始状态：available / pending / used / expired / voided */
  rawState: string;
  /** 状态中文说明 */
  statusLabel: string;
  /** 仅 available 状态可出示核销 */
  usable: boolean;
}

const LEGACY_STORAGE_KEY = 'tq_member_perks_state_v1';

const STATE_LABELS: Record<string, string> = {
  available: '待到店核销',
  pending: '暂未生效',
  used: '已核销 · 码已失效',
  expired: '已过期 · 码已失效',
  voided: '已作废 · 码已失效',
};

export function formatGiftCode(code: string): string {
  return code.replace(/(.{4})(?=.)/g, '$1 ');
}

/** 清理早期版本遗留在本地的模拟礼遇存储，防止假核销码残留 */
export function clearLegacyLocalPerks(): void {
  try {
    wx.removeStorageSync(LEGACY_STORAGE_KEY);
  } catch {
    // 忽略测试环境无 storage
  }
}

/** 将门店下发的真实券列表转换为礼遇核销展示项（不生成本地假码） */
export function couponsToGiftItems(coupons: MpCoupon[], storeName = '池里宝安店'): MemberGiftItem[] {
  return coupons.map((c) => {
    const usable = c.state === 'available';
    const isPending = c.state === 'available' || c.state === 'pending';
    const status: GiftStatus = isPending ? 'pending' : 'claimed';
    const validText = c.validFrom && c.validTo ? `${c.validFrom} 至 ${c.validTo}` : c.validTo ? `有效期至 ${c.validTo}` : '';
    return {
      id: c.code,
      code: c.code,
      displayCode: formatGiftCode(c.code),
      name: c.name,
      source: c.summary || '门店会员礼遇券',
      validText,
      store: storeName,
      method: usable ? '到店向前厅出示此券码核销，核销即失效' : c.state === 'pending' ? `${c.validFrom} 起生效可用` : '该券码已不可用',
      status,
      rawState: c.state,
      statusLabel: STATE_LABELS[c.state] || c.state,
      usable,
    };
  });
}

export function pendingGiftCount(gifts: MemberGiftItem[]): number {
  return gifts.filter((g) => g.usable).length;
}

/** 从门店系统实时获取真实可核销礼遇/券码列表 */
export async function fetchServerGifts(storeName = '池里宝安店'): Promise<MemberGiftItem[]> {
  clearLegacyLocalPerks();
  const coupons = await member<MpCoupon[]>('GET', '/v1/coupons');
  return couponsToGiftItems(coupons, storeName);
}
