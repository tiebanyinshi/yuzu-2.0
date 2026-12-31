import type { Permission } from '@shared/permissions';
import type { SectionStaff } from '@shared/store-sections';
import { storePageDenied } from '../../components/storeNav';
import { diningTabPath } from '../dining/diningTabs';
import { MERGE_PAGES } from '../frontline/frontlinePaths';
import { CASHIER_OPS, isBookingOp, isCashierApproval, isRoomOp, isSpaceOp, isTableOp, isTechBookingOp, isTechOp, isUsageOp, type FrontdeskPendingOp } from './pending';

/**
 * 顶部「结果待确认」的「去处理」去哪一页（原来写在 PendingBanner 里）。哪一页都接不住的为 null：留在当前页就地处理。
 * 去哪处理从登记表取（docs/FRONTLINE_MERGE.md）：都去原地址——换了的是新版（新版认得了才换，D5），没换的是旧版
 */
export function pendingPage(op: FrontdeskPendingOp): string | null {
  const params = new URLSearchParams({ resume: op.type });
  // 桌台的操作到餐饮页处理：桌台点单回到点单页的那一桌；开台、结账、改状态、并台、返台回到「桌台」页（带桌台、开台）
  if (isTableOp(op.type)) {
    const s = op.sessionIds?.[0];
    if (op.type === 'table_post' && s) return `${diningTabPath('order')}?table=${s}`;
    if (op.tableId) params.set('t', String(op.tableId));
    if (s) params.set('s', String(s));
    return `${diningTabPath('tables')}?${params}`;
  }
  // 房态点单（回测整改 P08）到房态中心处理：打开那间房的点单面板。
  // 8.3.23：放在客房的前面——room_order 也是 room_ 开头，原来先进了客房那一支、没带上房间（rk），到了房态认不出是哪一间
  if (op.type === 'room_order') {
    const m = /\/rooms\/([sr]\d+)\/orders$/.exec(op.url);
    if (m) params.set('rk', m[1]!);
    return `${MERGE_PAGES.rooms.orig}?${params}`;
  }
  // 排队等房（1206-05）到房态中心处理：页面上方「排队等房」那一条下面列着待确认的排队，在那里查回、重提或作废
  if (op.type === 'room_wait') return MERGE_PAGES.rooms.orig;
  // 客房的操作到房态中心处理（8.1.16 客房页并进了房态中心）：入住回到那间房的入住对话框，其余回到那张入住单
  if (isRoomOp(op.type)) {
    if (op.roomId) params.set('r', String(op.roomId));
    if (op.stayIds?.[0]) params.set('s', String(op.stayIds[0]));
    return `${MERGE_PAGES.rooms.orig}?${params}`;
  }
  // 派对房等的使用单（v0.7.19）、房态中心的房间动作（8.1.16）到房态中心处理：开单、房间动作回到那间房，结束、撤单回到那张使用单
  if (isUsageOp(op.type) || isSpaceOp(op.type)) {
    if (op.spaceId) params.set('sp', String(op.spaceId));
    if (op.usageIds?.[0]) params.set('u', String(op.usageIds[0]));
    return `${MERGE_PAGES.rooms.orig}?${params}`;
  }
  // 预约（v0.7.28）到「预约」页处理：改动回到那张预约单。
  // 技师预约 12.14 起只在技师预约页（店主 TB5）：记了 bookingPage 的回那里；以前没记这一项的旧记录按地址、按新建的种类认
  if (isBookingOp(op.type)) {
    if (op.bookingIds?.[0]) params.set('b', String(op.bookingIds[0]));
    return `${isTechBookingOp(op) ? '/crm/tech-bookings' : '/crm/bookings'}?${params}`;
  }
  // 技师停牌、复牌、休假（8.0.8）到钟房处理：打开那位技师的对话框
  if (isTechOp(op.type)) {
    if (op.technicianIds?.[0]) params.set('t', String(op.technicianIds[0]));
    return `${MERGE_PAGES.clockroom.orig}?${params}`;
  }
  // 登记进餐（餐厅入口、平板点的）到餐厅入口处理：那一页按原编号认得这一笔（8.3.23 以前去发卡台，发卡台接不住）
  if (op.type === 'meal_entry') return diningTabPath('entry');
  // 收银申请的批准（8.2.30）回到「收银申请」页，在那里查回、重提或作废
  if (isCashierApproval(op)) return '/crm/cashier-requests';
  // 「项目安排」一次出的单、按房间派的钟：挂账上没有手牌（一次好几张），收银台按手牌认、接不住
  if (op.type === 'bill_post' && !op.visitId) return null;
  // 退款单（v0.7.20）回到前台「结账记录」里的原结账单
  if ((op.type === 'checkout_refund' || op.type === 'cashier_request') && op.checkoutIds?.[0]) params.set('c', String(op.checkoutIds[0]));
  if (op.visitId) params.set('v', String(op.visitId));
  // 8.1.15：结账、退款单在收银台处理，发牌、换牌、转明细在发卡台；8.1.44 起挂账（加项目）也在收银台
  return `${MERGE_PAGES[CASHIER_OPS.includes(op.type) ? 'cashier' : 'frontdesk'].orig}?${params}`;
}

/**
 * 这个岗位点「去处理」跳到哪：那一页他进不去的也为 null，留在当前页就地处理。
 * 原来一律跳过去：娱乐部开台没收到结果，被送去康美养生（娱乐部不许进）、又被送回首页，最后落在「采购需求单」，这一笔没有地方处理
 */
export function pendingPageFor(op: FrontdeskPendingOp, can: (p: Permission) => boolean, staff?: SectionStaff | null): string | null {
  const to = pendingPage(op);
  return to && !storePageDenied(to.split('?')[0]!, can, staff) ? to : null;
}

/** 会写这种记录的权限（发牌挂账、结账、点单、派钟、房间、预约）：有一项就看得到页顶的提醒。康美部、客房清扫没有「发牌、挂账」，原来看不到自己没收到结果的那一笔 */
const WRITERS: readonly Permission[] = [
  'frontdesk.operate',
  'frontdesk.checkout',
  'dining.order',
  'technician.dispatch',
  'room.arrange',
  'room.dispatch',
  'room.session',
  'room.operate',
  'room.housekeep',
  'booking.manage',
];
export const canSeePending = (can: (p: Permission) => boolean): boolean => WRITERS.some(can);
