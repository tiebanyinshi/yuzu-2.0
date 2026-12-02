// 后厨出品新版（KitchenDeskPage）认刷卡时按芯片号查手牌（需求方 2026-12-01：新版里所有敲手牌号的地方都认刷卡）。
//
// 柚子按芯片号查手牌只有两个接口：餐厅的 /api/dining/tags/by-card（要「点单：在餐厅下单」）和前台的
// /api/frontdesk/tags/by-card（要「查看在店手牌」）。厨房的岗位（出品部 kitchen.staff、kitchen.lead）只有「厨房出品」，
// 两样都没有：给「厨房出品」用的查法要主线补（docs/FRONTLINE_KITCHEN_API.md 第 12 项）。补上以前：
//   · 有那两样权限之一的（店长、值班经理、收银……）照点单页查（orderDeskCard 的 orderCardLookup）；
//   · 只有「厨房出品」的：扫了印着牌号的码照样当牌号；芯片号查不了，提示「暂未开放，先手输牌号」。
import { TAG_CODE_PATTERN } from '@shared/frontdesk';
import { normalizeCardUid, type TagByCard } from '@shared/frontdesk-risk';
import type { Permission } from '@shared/permissions';
import type { CardMessage } from './deskCard';
import { orderCardLookup } from './orderDeskCard';

/** 只有「厨房出品」的岗位滴卡：芯片号查不了时给店员看的那句话 */
export const KITCHEN_CARD_SOON = '这个岗位滴卡查牌号暂未开放，先手输牌号（扫印着牌号的码照样认）';

/** 这个账号滴卡能不能按芯片号查到牌号 */
export const canLookupCard = (can: (perm: Permission) => boolean) => can('dining.orderRestaurant') || can('frontdesk.read');

/** 按芯片号查手牌：有点单或前台权限的照点单页；只有「厨房出品」的，像牌号的当牌号，其余提示暂未开放 */
export function kitchenCardLookup(can: (perm: Permission) => boolean) {
  if (canLookupCard(can)) return orderCardLookup(can);
  return (uid: string): Promise<TagByCard> => {
    if (TAG_CODE_PATTERN.test(normalizeCardUid(uid))) return Promise.resolve({ found: false, cardUid: uid });
    return Promise.reject(new Error(KITCHEN_CARD_SOON));
  };
}

/**
 * 共用部件查不到时写「查不到这张卡（原因），请手输牌号」；暂未开放的那一句单独写（不让厨师去要权限），
 * 语气照「暂未开放」的提示（info），其余原样
 */
export function kitchenCardMessage(m: CardMessage): CardMessage {
  return m.text.includes(KITCHEN_CARD_SOON) ? { tone: 'warn', text: KITCHEN_CARD_SOON } : m;
}
