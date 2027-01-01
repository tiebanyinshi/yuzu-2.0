/**
 * 收银台（CashierDeskPage）用到的柚子原来的几个框：结账记录、找客人、发放签赠、换手牌、改票种（改便宜的要授权）、转项（一次转几项）、
 * 价目试算与前台账务自检（只读，同旧版收银台工具栏）。
 * 开没开着的状态还在页面里（命令和认刷卡要看），这里只负责画和办完以后刷新。
 * 这几个框都是 role=dialog：开着的时候页面的按键与认刷卡自动让开。
 */
import { paidMealsText } from '@shared/dining-meals';
import type { BoardTag, FrontdeskBoardRules, VisitDetail } from '@shared/frontdesk';
import type { GiftMemberOption } from '@shared/gifts';
import type { useToast } from '../../components/Toast';
import { CheckoutRecordsDialog, TicketDialog } from '../frontdesk/CheckoutDialog';
import { MoveLinesDialog } from '../frontdesk/MoveLinesDialog';
import { PriceTrialDialog } from '../frontdesk/PriceTrialDialog';
import { ChecksDialog, FindGuestDialog } from '../frontdesk/ToolDialogs';
import { SwapDialog } from '../frontdesk/VisitDialogs';
import { GiftIssueDialog } from '../gifts/GiftIssueDialog';
import { CashierDeskKeys } from './CashierDeskKeysDialog';

export function CashierDeskDialogs({
  v,
  tags,
  rules,
  open,
  set,
  giftMember,
  pickGuest,
  refreshTeam,
  toast,
}: {
  v: VisitDetail | null;
  tags: BoardTag[];
  rules: FrontdeskBoardRules | undefined;
  /** recordsId：要看的结账单（0 = 列表，不定位到哪一张；null = 没开） */
  open: { recordsId: number | null; finding: boolean; giftDlg: boolean; swapDlg: boolean; ticketDlg: boolean; moveDlg: boolean; tool: null | 'trial' | 'checks' | 'keys' };
  set: {
    setRecordsId: (x: number | null) => void;
    setFinding: (x: boolean) => void;
    setGiftDlg: (x: boolean) => void;
    setSwapDlg: (x: boolean) => void;
    setTicketDlg: (x: boolean) => void;
    setMoveDlg: (x: boolean) => void;
    setTool: (x: null | 'trial' | 'checks' | 'keys') => void;
  };
  giftMember: GiftMemberOption | null;
  pickGuest: (visitId: number) => void;
  refreshTeam: (ids: number[]) => void;
  toast: ReturnType<typeof useToast>;
}) {
  return (
    <>
      <CheckoutRecordsDialog open={open.recordsId !== null} focusId={open.recordsId || null} onClose={() => set.setRecordsId(null)} />
      {open.tool === 'trial' && <PriceTrialDialog open onClose={() => set.setTool(null)} />}
      <ChecksDialog open={open.tool === 'checks'} onClose={() => set.setTool(null)} />
      <CashierDeskKeys open={open.tool === 'keys'} onClose={() => set.setTool(null)} />
      <FindGuestDialog open={open.finding} tags={tags} onClose={() => set.setFinding(false)} onPick={pickGuest} />
      {v && open.giftDlg && giftMember && (
        <GiftIssueDialog
          defaultChannel="前台"
          presetMember={giftMember}
          onClose={() => set.setGiftDlg(false)}
          onDone={() => {
            set.setGiftDlg(false);
            // 新发的签赠马上出现在「权益」里（结账核对重取）
            refreshTeam([v.id]);
          }}
        />
      )}
      {v && open.swapDlg && (
        <SwapDialog
          open
          visit={v}
          tags={tags}
          rules={rules}
          onClose={() => set.setSwapDlg(false)}
          onDone={(x) => {
            set.setSwapDlg(false);
            refreshTeam([x.id]);
            toast({ tone: 'success', title: `已换牌，现在是 ${x.tag.code}` });
          }}
        />
      )}
      {v && open.ticketDlg && (
        <TicketDialog
          open
          visit={v}
          onClose={() => set.setTicketDlg(false)}
          onDone={(x) => {
            set.setTicketDlg(false);
            refreshTeam([x.id]);
            toast({ tone: 'success', title: `${x.tag.code} 票种改为 ${x.ticket?.name ?? ''}`, ...(x.paidMeals ? { body: paidMealsText(x.paidMeals) } : {}) });
          }}
        />
      )}
      {/* 转项一次转几项（同旧版收银台的「转项」框）：它自己的「结果待确认」和页面上的转项是同一种，页头的处理区也接得住 */}
      {v && open.moveDlg && (
        <MoveLinesDialog
          open
          visit={v}
          tags={tags}
          rules={rules}
          onClose={() => set.setMoveDlg(false)}
          onDone={(x, to) => {
            set.setMoveDlg(false);
            refreshTeam([x.id, ...(to ? [to] : [])]);
            toast({ tone: 'success', title: '转好了', body: `${x.tag.code} 上转走的几项已退，目标手牌上记了同样的明细` });
          }}
        />
      )}
    </>
  );
}
