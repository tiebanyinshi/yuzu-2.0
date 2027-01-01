/**
 * 收银台会员卡收款的页面部件（8.3.26，I15）：余额不足时就地续充，与结账因余额、额度、价格、班次变了被拒后马上重取；
 * 8.3.37 I13 加结账页现场办卡（建档 → 记到手牌 → 充值，充值框里按这一单应收推荐最低充值档）。
 * 扣谁、扣多少的算法在 cashierDeskPay.ts。
 */
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { MemberSummary } from '@shared/types';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { Sheet } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button } from '../../components/ui';
import { RechargeFlow } from '../flows/RechargeFlow';
import { MemberFormDialog } from '../workbench/MemberFormDialog';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { useMember } from '../../lib/queries';
import { useCan } from '../../lib/session';
import { shiftKeys } from '../shift/ShiftGate';
import type { OpState } from '../frontdesk/pending';
import type { useCashierTopUp } from './cashierDeskTopUp';

/** 余额不足时的「去充值」（I15）：在收银台上直接打开会员充值，充完刷新结账核对与余额，回到这一单；不充也能组合支付结清 */
export function CashierDeskRecharge({ memberId, due, onClose }: { memberId: number | null; due?: { cents: number; label: string }; onClose: () => void }) {
  const qc = useQueryClient();
  const member = useMember(memberId);
  const close = () => {
    void qc.invalidateQueries({ queryKey: ['frontdesk'] });
    void qc.invalidateQueries({ queryKey: shiftKeys.all });
    onClose();
  };
  return (
    <Sheet open={memberId !== null && !!member.data} onClose={close} label="会员充值">
      {member.data && <RechargeFlow key={`r-${member.data.id}`} member={member.data} due={due} onClose={close} onSwitchToConsume={close} />}
    </Sheet>
  );
}

/** 结账页现场办卡要记到哪张手牌上（8.3.37 I13）；term 是收银员敲的、没查到的手机号或姓名，带进建档框 */
export interface NewCard {
  /** 从右上角「充值」进来的（2026-12-05 收银需求 17）没有手牌：建好直接充值，充完再问绑哪张 */
  visitId: number | null;
  code: string;
  term: string;
}

/**
 * 结账页现场办卡（8.3.37 I13）：会员工作台同一个建档框（建档的规矩、手机号查重、实体卡都照旧）；
 * 建好或认出已有的会员 → 记到这张手牌上（同 F1 记会员）→ 交给 onBound 接着打开充值。
 * 三步各是柚子现成的操作，各自的操作编号与「结果待确认」照旧；没有一次做完三步的新接口（docs/CASHIER_V8326.md 第 27 节）。
 */
export function CashierDeskNewCard({
  card,
  onClose,
  onBound,
  onCreated,
}: {
  card: NewCard | null;
  onClose: () => void;
  onBound: (visitId: number, memberId: number) => void;
  /** 没有手牌的（右上角「充值」）：建好或认出已有的会员就交回去，接着充值 */
  onCreated: (m: { id: number; name: string }) => void;
}) {
  const toast = useToast();
  const bind = async (m: { id: number; name: string }) => {
    if (!card) return;
    onClose();
    if (card.visitId === null) return onCreated(m);
    const visitId = card.visitId;
    // 记到手牌在服务端是幂等的（同一位会员再记一次原样返回）：超时、断网、5xx 时结果不确定，原样再发一次就能确认；
    // 再发还不确定就照实说「不确定」，不说成「没记上」（AGENTS.md：5xx 按结果不确定处理；收银台排查 2026-12-05）
    // 收银台改版 CX60：当场办卡的新会员直接挂（via new_member：服务端核对是本人刚建、没来过的）；
    // 「手机号已经有档、打开已有」的不是新卡，挂的时候会被拒，请客人刷卡、扫码或值班经理授权按手机号挂
    const send = () => api.post(`/api/frontdesk/visits/${visitId}/member`, { via: 'new_member', memberId: m.id });
    try {
      await send().catch((e: unknown) => (e instanceof UncertainError ? send() : Promise.reject(e)));
      toast({ tone: 'success', title: `会员「${m.name}」已记到手牌 ${card.code}`, body: '接着充值；储值、会员折扣、券按会员重新算' });
      onBound(visitId, m.id);
    } catch (e) {
      // 会员已经建好了：记不上手牌时按 F1 请客人刷卡、扫会员码再挂（CX60；没带的值班经理授权按手机号挂）
      if (e instanceof UncertainError)
        toast({
          tone: 'error',
          title: `会员建好了，不确定记到手牌 ${card.code} 上没有`,
          body: `${errorMessage(e)}；看一下手牌抬头有没有会员名，没有就按 F1 请客人刷卡或扫会员码再挂（重复挂不会出错）`,
        });
      else toast({ tone: 'error', title: '会员没挂到手牌上', body: `${errorMessage(e)}；按 F1 请客人刷卡或扫会员码再挂` });
    }
  };
  return (
    <MemberFormDialog
      open={card !== null}
      prefill={card?.term}
      // 1206-09：收银台办卡默认电子卡、直接填资料（要发实体卡、匿名卡点「换卡类型」）
      quick
      onClose={onClose}
      onSaved={(m: MemberSummary) => void bind(m)}
      // 手机号已经有档：不另建，直接记这一位（与会员工作台「打开已有」同一个意思）
      onOpenExisting={(id) => void api.get<MemberSummary>(`/api/members/${id}`).then(bind, (e: unknown) => toast({ tone: 'error', title: '已有的会员没打开', body: errorMessage(e) }))}
    />
  );
}

const MEMBER_CREATE_OPS = ['member_create'] as const;

/**
 * 现场办卡没收到结果的（relay3-3，试营业前排查 2026-12-31）：就在收银台页面顶上查回，和会员工作台同一个面板——出来就自动查一次，
 * 查到了写清接着怎么充值，查不到的按原内容重新提交或确认作废。原来只提示「在会员列表上方查回」，收银台上没有会员列表，也没有入口
 */
export function NewCardPending() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  if (!can('member.write')) return null;
  return (
    <ErpPendingPanel
      types={MEMBER_CREATE_OPS}
      onFound={() => {
        void qc.invalidateQueries({ queryKey: ['members'] });
        toast({ tone: 'info', title: '会员建好了，接着充值点右上角「充值」', body: '敲刚才那位的手机号、姓名或卡号，回车查到他' });
      }}
    />
  );
}

/**
 * 结账被拒是因为余额、额度、扣款构成、价格或班次变了（I15 Bug 6）：马上重取结账核对、手牌与班次，不等定时刷新。
 * 防并发 BK18：整单调整、团购券、押金、留下的几张在别处变了的也重取，取回来以后收款区跟着换（usePayFollow）；
 * 免过的房费按摩又不够了（收款时别处作废、转走了按摩）也是，取回来明细上就标出是哪一行
 */
const STALE_PAY_CODES = new Set([
  'INSUFFICIENT_BALANCE',
  'RECHARGE_SPEND_CAP',
  'SPLIT_CHANGED',
  'PRICE_CHANGED',
  'SHIFT_CLOSED',
  'DEPOSIT_CHANGED',
  'DEPOSIT_CARRY_REQUIRED',
  'STAY_AMOUNT_CHANGED',
  'OVERNIGHT_WAIVE_STALE',
]);
const STALE_PAY_PREFIX = /^(ADJUSTMENT|GROUP_BUY)_/;
export function useStalePayRefresh(state: OpState) {
  const qc = useQueryClient();
  useEffect(() => {
    if (state.phase !== 'error' || !state.code || !(STALE_PAY_CODES.has(state.code) || STALE_PAY_PREFIX.test(state.code))) return;
    void qc.invalidateQueries({ queryKey: ['frontdesk'] });
    void qc.invalidateQueries({ queryKey: shiftKeys.all });
  }, [state, qc]);
}

type TopUp = ReturnType<typeof useCashierTopUp>;

/** 收银台右上角「充值」（2026-12-05 收银需求 17）：有充值权限才有；流程在 cashierDeskTopUp.ts */
export function TopUpButton({ topUp }: { topUp: TopUp }) {
  if (!topUp.allowed) return null;
  return (
    <Button size="sm" variant="secondary" data-testid="desk-topup" onClick={() => void topUp.start()}>
      充值
    </Button>
  );
}

/**
 * 结账页现场办卡与充值两个框：从手牌上进来的建好记到手牌、接着充值；从右上角进来的充完问绑哪张手牌。
 * 8.3.37 I13：充值框推荐最低充值档，按「还要这位会员用储值付的」算，和会员条口径一样（rechargeNeedOf，收银台排查 2026-12-05）；
 * 右上角进来的会员不一定是这一单的，不推荐（2026-12-05 收银需求 17）
 */
export function CashierDeskWalletDialogs({
  newCard,
  setNewCard,
  rechargeId,
  setRechargeId,
  due,
  refreshTeam,
  topUp,
}: {
  newCard: NewCard | null;
  setNewCard: (c: NewCard | null) => void;
  rechargeId: number | null;
  setRechargeId: (id: number | null) => void;
  due?: { cents: number; label: string };
  refreshTeam: (ids: number[]) => void;
  topUp: TopUp;
}) {
  return (
    <>
      <CashierDeskNewCard
        card={newCard}
        onClose={() => setNewCard(null)}
        onBound={(id, memberId) => {
          refreshTeam([id]);
          setRechargeId(memberId);
        }}
        onCreated={(m) => topUp.recharge(m, true)}
      />
      <CashierDeskRecharge
        memberId={rechargeId}
        due={topUp.memberId === rechargeId ? undefined : due}
        onClose={() => {
          setRechargeId(null);
          void topUp.afterRecharge();
        }}
      />
    </>
  );
}
