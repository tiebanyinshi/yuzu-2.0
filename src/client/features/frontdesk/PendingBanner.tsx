import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Hourglass } from 'lucide-react';
import { formatDateTime } from '../../lib/utils';
import { Money } from '../../components/Money';
import { useToast } from '../../components/Toast';
import {
  FRONTDESK_OP_LABELS,
  isRoomOp,
  isSpaceOp,
  isTableOp,
  isTechOp,
  isUsageOp,
  PendingPanel,
  reconcilePending,
  useFrontdeskOp,
  useFrontdeskPendingForBanner,
  type FrontdeskPendingOp,
} from './pending';
import { useBannerOwner } from '../../lib/pendingLookup';
import { onReconnect } from '../../lib/connection';
import { useCan, useSession } from '../../lib/session';
import { Dialog } from '../../components/Overlay';
import { Notice } from '../../components/ui';
import { pendingName } from './pendingName';
import { pendingPageFor } from './pendingPage';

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
  const session = useSession();
  const can = useCan();
  const [hereKey, setHere] = useState<FrontdeskPendingOp | null>(null);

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
            toast({ tone: 'error', title: `${pendingName(op, FRONTDESK_OP_LABELS[op.type])}自动重提被拒绝`, body: `${out.message}。这一笔留在「结果待确认」里，请点「去处理」。` });
            return;
          }
          void qc.invalidateQueries({ queryKey: ['frontdesk'] });
          if (isTableOp(op.type)) void qc.invalidateQueries({ queryKey: ['dining'] });
          if (isRoomOp(op.type) || isUsageOp(op.type)) void qc.invalidateQueries({ queryKey: ['rooms'] });
          if (isRoomOp(op.type) || isUsageOp(op.type) || isSpaceOp(op.type) || op.type === 'room_order' || op.type === 'room_wait') void qc.invalidateQueries({ queryKey: ['room-center'] });
          if (isTechOp(op.type)) void qc.invalidateQueries({ queryKey: ['clockroom'] });
          if (out.kind === 'found') {
            toast({ tone: 'success', title: `已查回：${pendingName(op, FRONTDESK_OP_LABELS[op.type])}已生效`, body: '只生效了一次，无需重新操作。' });
          } else if (out.kind === 'resent') {
            toast({ tone: 'success', title: `网络恢复，已按原编号补上：${pendingName(op, FRONTDESK_OP_LABELS[op.type])}`, body: '同一个编号只生效一次，不会重复。' });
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

  // 没有一页接得住、或这个岗位进不去的：就地打开处理（pendingPageFor）
  const here = hereKey && <PendingHere key={hereKey.key} record={hereKey} onClose={() => setHere(null)} />;
  if (ops.length === 0) return here || null;

  const open = (op: FrontdeskPendingOp) => {
    const to = pendingPageFor(op, can, session.staff);
    if (to) navigate(to);
    else setHere(op);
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
            {op.tagCodes.length > 0 && <span className="num font-bold">{op.tagCodes.join('、')}</span>}
            <span className="text-ink-2">{(!op.tagCodes.length && op.summary) || FRONTDESK_OP_LABELS[op.type]}</span>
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
      {here}
    </div>
  );
}

/** 就地处理这一笔：查回、按原内容重新提交、确认作废，与各页的处理区同一套；不用换页面 */
function PendingHere({ record, onClose }: { record: FrontdeskPendingOp; onClose: () => void }) {
  const session = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const op = useFrontdeskOp<true>({ type: record.type, visitId: record.visitId, opKey: record.key, staffName: session.staff.displayName, pick: () => true });
  const what = pendingName(record, FRONTDESK_OP_LABELS[record.type]);
  const left = useRef(false);
  // 这一笔从本机记录里没了（查到生效、作废了，或别的页面处理好了）：关掉
  useEffect(() => {
    if (op.pending || op.busy || left.current) return;
    left.current = true;
    void qc.invalidateQueries();
    onClose();
  }, [op.pending, op.busy, qc, onClose]);
  return (
    <Dialog open onClose={op.busy ? () => {} : onClose} title="处理这一笔" description={`${what}，结果还没收到。先点「查回结果」；没生效再选重新提交或作废。`}>
      <div data-testid="pending-here">
        <PendingPanel op={op} onResolved={() => toast({ tone: 'success', title: `${what}已生效`, body: '只生效了一次，无需重新操作。' })} />
        {op.state.phase === 'error' && <Notice tone="error" title={op.state.message} />}
      </div>
    </Dialog>
  );
}
