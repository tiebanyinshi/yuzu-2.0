import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Hourglass } from 'lucide-react';
import { formatDateTime } from '../../lib/utils';
import { Money } from '../../components/Money';
import { useToast } from '../../components/Toast';
import {
  CASHIER_OPS,
  FRONTDESK_OP_LABELS,
  isBookingOp,
  isTechBookingOp,
  isCashierApproval,
  isRoomOp,
  isSpaceOp,
  isTableOp,
  isTechOp,
  isUsageOp,
  reconcilePending,
  useFrontdeskPendingForBanner,
  type FrontdeskPendingOp,
} from './pending';
import { useBannerOwner } from '../../lib/pendingLookup';
import { onReconnect } from '../../lib/connection';
import { diningTabPath } from '../dining/diningTabs';
import { MERGE_PAGES } from '../frontline/frontlinePaths';

/**
 * 页面顶部的前台「结果待确认」提醒（刷新、重新登录后仍在）。
 * 进入页面时按原操作编号只读查回：已生效或已作废的直接移除；查不到的保留，由员工进入对应对话框处理。
 */
export function FrontdeskPendingBanner() {
  const ops = useFrontdeskPendingForBanner();
  const navigate = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const checked = useRef(new Set<string>());
  const owns = useBannerOwner(ops);

  useEffect(() => {
    // resend：网络刚恢复时才给——发牌没生效的按原编号重提一次；平时（进页面、每分钟）只查回
    const run = (resend = false) => {
      for (const op of ops) {
        if (checked.current.has(op.key)) continue;
        checked.current.add(op.key);
        // 按原编号核对（8.1.15）：已生效、已作废的移除；发牌没生效的按原编号重提一次；重提被拒绝的留着等人处理
        const active = () => owns(op);
        void reconcilePending(op, resend, op.type === 'checkout' ? active : undefined).then((out) => {
          if (out.kind === 'pending') {
            checked.current.delete(op.key);
            return;
          }
          if (out.kind === 'rejected') {
            toast({ tone: 'error', title: `${op.tagCodes.join('、')} 的${FRONTDESK_OP_LABELS[op.type]}自动重提被拒绝`, body: `${out.message}。这一笔留在「结果待确认」里，请点「去处理」。` });
            return;
          }
          void qc.invalidateQueries({ queryKey: ['frontdesk'] });
          if (isTableOp(op.type)) void qc.invalidateQueries({ queryKey: ['dining'] });
          if (isRoomOp(op.type) || isUsageOp(op.type)) void qc.invalidateQueries({ queryKey: ['rooms'] });
          if (isRoomOp(op.type) || isUsageOp(op.type) || isSpaceOp(op.type) || op.type === 'room_order' || op.type === 'room_wait') void qc.invalidateQueries({ queryKey: ['room-center'] });
          if (isTechOp(op.type)) void qc.invalidateQueries({ queryKey: ['clockroom'] });
          if (out.kind === 'found') {
            toast({ tone: 'success', title: `已查回：${op.tagCodes.join('、')} 的${FRONTDESK_OP_LABELS[op.type]}已生效`, body: '只生效了一次，无需重新操作。' });
          } else if (out.kind === 'resent') {
            toast({ tone: 'success', title: `网络恢复，已按原编号补上：${op.tagCodes.join('、')} 的${FRONTDESK_OP_LABELS[op.type]}`, body: '同一个编号只生效一次，不会重复。' });
          }
        });
      }
    };
    run();
    const timer = setInterval(() => {
      checked.current.clear();
      run();
    }, 60_000);
    // 网络恢复（8.1.3）：马上按原编号再查一遍，不等下一分钟
    const off = onReconnect(() => {
      checked.current.clear();
      run(true);
    });
    return () => {
      clearInterval(timer);
      off();
    };
  }, [ops, qc, toast, owns]);

  if (ops.length === 0) return null;

  const open = (op: FrontdeskPendingOp) => {
    const params = new URLSearchParams({ resume: op.type });
    // 去哪处理从登记表取（docs/FRONTLINE_MERGE.md）：都去原地址——换了的是新版（新版认得了才换，D5），没换的是旧版
    // 桌台的操作到餐饮页处理：桌台点单回到点单页的那一桌；开台、结账、改状态、并台、返台回到「桌台」页（带桌台、开台）
    if (isTableOp(op.type)) {
      const s = op.sessionIds?.[0];
      if (op.type === 'table_post' && s) {
        navigate(`${diningTabPath('order')}?table=${s}`);
        return;
      }
      if (op.tableId) params.set('t', String(op.tableId));
      if (s) params.set('s', String(s));
      navigate(`${diningTabPath('tables')}?${params}`);
      return;
    }
    // 房态点单（回测整改 P08）到房态中心处理：打开那间房的点单面板。
    // 8.3.23：放在客房的前面——room_order 也是 room_ 开头，原来先进了客房那一支、没带上房间（rk），到了房态认不出是哪一间
    if (op.type === 'room_order') {
      const m = /\/rooms\/([sr]\d+)\/orders$/.exec(op.url);
      if (m) params.set('rk', m[1]!);
      navigate(`${MERGE_PAGES.rooms.orig}?${params}`);
      return;
    }
    // 排队等房（1206-05）到房态中心处理：页面上方「排队等房」那一条下面列着待确认的排队，在那里查回、重提或作废
    if (op.type === 'room_wait') {
      navigate(MERGE_PAGES.rooms.orig);
      return;
    }
    // 客房的操作到房态中心处理（8.1.16 客房页并进了房态中心）：入住回到那间房的入住对话框，其余回到那张入住单
    if (isRoomOp(op.type)) {
      if (op.roomId) params.set('r', String(op.roomId));
      if (op.stayIds?.[0]) params.set('s', String(op.stayIds[0]));
      navigate(`${MERGE_PAGES.rooms.orig}?${params}`);
      return;
    }
    // 派对房等的使用单（v0.7.19）、房态中心的房间动作（8.1.16）到房态中心处理：开单、房间动作回到那间房，结束、撤单回到那张使用单
    if (isUsageOp(op.type) || isSpaceOp(op.type)) {
      if (op.spaceId) params.set('sp', String(op.spaceId));
      if (op.usageIds?.[0]) params.set('u', String(op.usageIds[0]));
      navigate(`${MERGE_PAGES.rooms.orig}?${params}`);
      return;
    }
    // 预约（v0.7.28）到「预约」页处理：改动回到那张预约单。
    // 技师预约 12.14 起只在技师预约页（店主 TB5）：记了 bookingPage 的回那里；以前没记这一项的旧记录按地址、按新建的种类认
    if (isBookingOp(op.type)) {
      if (op.bookingIds?.[0]) params.set('b', String(op.bookingIds[0]));
      navigate(`${isTechBookingOp(op) ? '/crm/tech-bookings' : '/crm/bookings'}?${params}`);
      return;
    }
    // 技师停牌、复牌、休假（8.0.8）到钟房处理：打开那位技师的对话框
    if (isTechOp(op.type)) {
      if (op.technicianIds?.[0]) params.set('t', String(op.technicianIds[0]));
      navigate(`${MERGE_PAGES.clockroom.orig}?${params}`);
      return;
    }
    // 登记进餐（餐厅入口、平板点的）到餐厅入口处理：那一页按原编号认得这一笔（8.3.23 以前去发卡台，发卡台接不住）
    if (op.type === 'meal_entry') {
      navigate(diningTabPath('entry'));
      return;
    }
    // 收银申请的批准（8.2.30）回到「收银申请」页，在那里查回、重提或作废
    if (isCashierApproval(op)) {
      navigate('/crm/cashier-requests');
      return;
    }
    // 退款单（v0.7.20）回到前台「结账记录」里的原结账单
    if ((op.type === 'checkout_refund' || op.type === 'cashier_request') && op.checkoutIds?.[0]) params.set('c', String(op.checkoutIds[0]));
    if (op.visitId) params.set('v', String(op.visitId));
    // 8.1.15：结账、退款单在收银台处理，发牌、换牌、转明细在发卡台；8.1.44 起挂账（加项目）也在收银台
    navigate(`${MERGE_PAGES[CASHIER_OPS.includes(op.type) ? 'cashier' : 'frontdesk'].orig}?${params}`);
  };
  const anyTable = ops.some((op) => isTableOp(op.type));
  const anyRoom = ops.some((op) => isRoomOp(op.type) || isUsageOp(op.type) || isSpaceOp(op.type) || op.type === 'room_order');
  const anyTech = ops.some((op) => isTechOp(op.type));
  const objects = ['手牌', ...(anyTable ? ['桌台'] : []), ...(anyRoom ? ['房间'] : []), ...(anyTech ? ['技师'] : [])];

  return (
    <div role="status" data-testid="frontdesk-pending-banner" className="shrink-0 border-b border-yuzu-deep/25 bg-yuzu-tint px-5 py-2.5 md:px-7">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="flex items-center gap-2 text-[13.5px] font-bold text-yuzu-deep">
          <Hourglass className="size-4" />
          {ops.length} 笔前台操作结果待确认，处理前请勿对同一{objects.length > 2 ? `${objects.slice(0, -1).join('、')}或${objects.at(-1)}` : objects.join('或')}重复登记
        </span>
        {ops.slice(0, 3).map((op) => (
          <span key={op.key} className="flex items-center gap-2 rounded-full bg-card py-1 pr-1 pl-3 text-[13px] ring-1 ring-yuzu-deep/20">
            <span className="num font-bold">{op.tagCodes.join('、')}</span>
            <span className="text-ink-2">{FRONTDESK_OP_LABELS[op.type]}</span>
            {op.amount !== null && <Money cents={op.amount} className="font-bold" />}
            <span className="hidden text-[12px] text-ink-3 sm:inline">
              {formatDateTime(op.createdAt)} · {op.staffName}
            </span>
            {op.autoRejected && <span className="text-[12px] font-semibold text-clay">自动重提被拒绝</span>}
            <button type="button" onClick={() => open(op)} className="tap relative flex h-7 items-center gap-1 rounded-full bg-pine px-3 text-[12.5px] font-bold text-paper hover:bg-pine-hover">
              去处理 <ArrowRight className="size-3.5" />
            </button>
          </span>
        ))}
        {ops.length > 3 && <span className="text-[12.5px] text-ink-3">另有 {ops.length - 3} 笔</span>}
      </div>
    </div>
  );
}
