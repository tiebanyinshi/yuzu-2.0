/**
 * 收银台的会员与代付（收银台改版 ⑦，店主 2026-12-07 CX60–CX66、CX49；docs/CASHIER_REVAMP.md 第 13 节）。
 *   · F1 会员：没有会员的挂会员（刷卡、扫码；敲手机号的值班经理授权），有会员的「撤下会员 / 设（改）消费密码」；
 *     两个台共用的在 deskMember.tsx，这里只接收银台的问一句、刷新与现场办卡；
 *   · 代付（F7，A11）存到服务端（CX49）：原来只在这一页的 payBy 里，现在设 / 撤都发到服务端（带操作编号 visit_pay_by），
 *     页面按手牌详情里的「由哪张代付」画（useServerPayBy），刷新、换电脑都还在；结账时服务端核对被代付的跟着付钱的那张一起结；
 *     代付离场（店主 2026-12-16）在 cashierDeskPayByLeave.tsx，这里只给「去办」里的撤销代付（revoke）；
 *   · 抬头的会员那一行加「设消费密码 / 改消费密码」「撤下会员」两个按钮（CashierMemberActs）。
 */
import { useMemo } from 'react';
import { KeyRound, UserMinus } from 'lucide-react';
import type { VisitDetail } from '@shared/frontdesk';
import { useToast } from '../../components/Toast';
import { Button } from '../../components/ui';
import { useSession } from '../../lib/session';
import { useVisitsBatch } from '../frontdesk/queries';
import type { Ask, Mate } from './cashierDeskModel';
import { useDeskMember, type MemberVisit } from './deskMember';
import type { NewCard } from './cashierDeskWallet';
import { useVisitOp } from './visitOps';

/**
 * 代付关系从服务端读（CX49）：焦点手牌看它自己的详情（定时取、最新），同组的看组里的名单，加进来的别组手牌看批量详情；
 * 两张都在这次的组里才算（与原来页面上的一样）
 */
export function useServerPayBy(v: VisitDetail | null, open: boolean, mates: readonly Mate[]): Record<number, number> {
  const pinnedIds = useMemo(() => new Set(mates.filter((m) => m.merged).map((m) => m.visitId)), [mates]);
  const batch = useVisitsBatch(
    mates.map((m) => m.visitId),
    !!v && open,
    { focusId: v?.id ?? null, lazy: true, pinnedIds },
  );
  return useMemo(() => {
    const ids = new Set(mates.map((m) => m.visitId));
    const out: Record<number, number> = {};
    const put = (id: number, by: number | null | undefined) => {
      if (by && ids.has(id) && ids.has(by)) out[id] = by;
      else delete out[id];
    };
    for (const d of batch.data ?? []) put(d.id, d.payBy?.visitId);
    for (const m of v?.group?.mates ?? []) if (m.payByVisitId !== undefined) put(m.visitId, m.payByVisitId);
    if (v && v.payBy !== undefined) put(v.id, v.payBy?.visitId);
    return out;
  }, [batch.data, v, mates]);
}

export function useCashierMember(o: {
  v: VisitDetail | null;
  mates: Mate[];
  payByMap: Record<number, number>;
  codeOf: (id: number) => string;
  askFor: (a: Omit<Ask, 'resolve'>) => Promise<string | null>;
  refreshTeam: (ids: number[]) => void;
  setNewCard: (c: NewCard | null) => void;
  canCreate: boolean;
}) {
  const toast = useToast();
  const session = useSession();
  const { v, mates, payByMap, codeOf, askFor, refreshTeam } = o;
  const desk = useDeskMember({
    visitId: v?.id ?? null,
    ask: askFor,
    toast,
    actorId: session.staff.id,
    staffName: session.staff.displayName,
    canCreate: o.canCreate,
    onChanged: refreshTeam,
    newCard: (x, term) => o.setNewCard({ visitId: x.id, code: x.tag.code, term }),
  });
  const payByOp = useVisitOp('visit_pay_by', v?.id ?? null, session.staff.displayName);

  /** F1 会员（CX60、CX63、CX66）：没有会员挂会员；有会员问撤下还是设（改）消费密码 */
  const cmdMember = async (x: VisitDetail) => {
    if (!x.member) return desk.attach(x);
    const has = !!x.member.payPin?.set;
    const r = await askFor({
      title: '会员',
      prompt: `手牌 ${x.tag.code} 上是会员「${x.member.name}」`,
      options: [
        { label: has ? '改消费密码' : '设消费密码', sub: has ? '先输旧密码；忘了请客人在小程序里重置' : '客人自己输两次，储值付款、储值押金都要输', value: 'pin' },
        { label: '撤下会员', sub: '挂错了：写原因；不是你挂的或挂上超过 15 分钟要值班经理授权', value: 'detach' },
      ],
    });
    if (r === 'pin') return desk.setPin(x.member);
    if (r === 'detach') return desk.detach(x);
  };

  /** 设、撤一张的代付（发到服务端，CX49） */
  const submitPayBy = async (payee: number, payer: number | null) => {
    const done = await payByOp.submit((key) => ({
      url: `/api/frontdesk/visits/${payee}/pay-by`,
      body: { clientKey: key, payerVisitId: payer },
      tagCodes: [codeOf(payee), ...(payer ? [codeOf(payer)] : [])],
      summary: payer ? `${codeOf(payee)} 由 ${codeOf(payer)} 代付` : `撤销 ${codeOf(payee)} 的代付`,
      amount: null,
    }));
    if (done) {
      refreshTeam([payee, ...(payer ? [payer] : [])]);
      toast(
        payer
          ? { tone: 'success', title: `手牌 ${codeOf(payee)} 由 ${codeOf(payer)} 代付`, body: '结那张牌时这张自动一起结；别的电脑上也看得到' }
          : { tone: 'success', title: `${codeOf(payee)} 改回自己结` },
      );
    } else if (payByOp.state.phase === 'error') toast({ tone: 'error', title: '代付没改成', body: payByOp.state.message });
    return !!done;
  };

  /** 代付（F7，照 demo）：手牌 A 由手牌 B 买单——A 的账跟着 B 走，结 B 时 A 自动一起结，可以撤销 */
  const cmdProxy = async (x: VisitDetail) => {
    if (Object.values(payByMap).includes(x.id)) return toast({ tone: 'info', title: `有别的手牌由 ${x.tag.code} 代付`, body: `${x.tag.code} 自己不能再让别人代付` });
    const others = mates.filter((m) => m.visitId !== x.id && !payByMap[m.visitId]);
    const cur = payByMap[x.id];
    if (!others.length && !cur) return toast({ tone: 'info', title: '这次结账里只有这一张手牌', body: '同行或加入本单的手牌才能代付' });
    const r = await askFor({
      title: '代付',
      prompt: `手牌 ${x.tag.code} 由哪张手牌买单？按数字选，或滴那张牌`,
      swipe: 'option',
      options: [...others.map((m) => ({ label: m.tagCode, sub: m.label, value: String(m.visitId) })), ...(cur ? [{ label: '撤销代付', sub: `${x.tag.code} 自己结`, value: 'none' }] : [])],
    });
    if (!r) return;
    if (r === 'none') return void submitPayBy(x.id, null);
    const payer = others.find((m) => String(m.visitId) === r);
    if (!payer) return toast({ tone: 'error', title: '没有这张手牌', body: '按数字键选上面列出来的' });
    await submitPayBy(x.id, payer.visitId);
  };

  /**
   * 付钱的那张离场、被代付的还要留下（结账区「去办」，店主 2026-12-16 代付离场）：撤销这张的代付，它改回自己结；
   * 要付钱的那张替它先付一笔的，到它上面按 F8（金额照填、不设上限，付款人写付钱的那张；结账时多出的扫码原路退回）
   */
  const revoke = async (payee: number) => {
    const payer = payByMap[payee];
    if (!(await submitPayBy(payee, null)) || !payer) return;
    toast({ tone: 'info', title: `要 ${codeOf(payer)} 替 ${codeOf(payee)} 先付一笔`, body: `Tab 到 ${codeOf(payee)} 按 F8 预付当前消费：金额照填（不设上限），付款人写 ${codeOf(payer)}` });
  };

  /** 中栏代付那几行的「撤销」（原来改页面上的 payBy）：少了的那几张撤销、多了或变了的设上 */
  const applyPayBy = (x: { key: string; map: Record<number, number> }) => {
    for (const k of Object.keys(payByMap)) if (!(Number(k) in x.map)) void submitPayBy(Number(k), null);
    for (const [k, by] of Object.entries(x.map)) if (payByMap[Number(k)] !== by) void submitPayBy(Number(k), by);
  };

  return {
    cmdMember,
    cmdProxy,
    applyPayBy,
    revoke: (payee: number) => void revoke(payee),
    askPin: desk.askPin,
    askPins: desk.askPins,
    /** 第二批 LM12：选会员卡回车就请客人亮码；手牌上还没会员的扫码（刷卡）先挂上，同一次扫码顺手换好凭证 */
    askProof: desk.askProof,
    attachToPay: (x: VisitDetail, scanned?: string) => desk.attach(x, scanned ? { scanned } : {}),
    /** 抬头会员那一行的两个按钮 */
    acts: { setPin: (m: { id: number; name: string }) => void desk.setPin(m), detach: (x: MemberVisit) => void desk.detach(x) } satisfies MemberActs,
    pending: [...desk.pending, { name: '代付', op: payByOp }],
    node: desk.node,
  };
}

/** 抬头会员那一行（CX63、CX66）：「设消费密码 / 改消费密码」「撤下会员」；密码锁着的写一句 */
export type MemberActs = { setPin: (m: { id: number; name: string }) => void; detach: (x: MemberVisit) => void };
export function CashierMemberActs({ v, acts }: { v: VisitDetail; acts: MemberActs }) {
  const m = v.member;
  if (!m) return null;
  const pin = m.payPin;
  return (
    <span className="flex flex-wrap items-center gap-1.5" data-testid="bill-member-acts">
      {pin?.locked && <span className="rounded-sm bg-clay-soft px-1.5 text-[12px] font-bold text-clay">消费密码今天错满 5 次，不能用储值</span>}
      <Button size="sm" variant="secondary" icon={<KeyRound className="size-3.5" />} onClick={() => acts.setPin(m)} data-testid="bill-member-pin">
        {pin?.set ? '改消费密码' : '设消费密码'}
      </Button>
      <Button size="sm" variant="ghost" icon={<UserMinus className="size-3.5" />} onClick={() => acts.detach(v)} data-testid="bill-member-detach">
        撤下会员
      </Button>
    </span>
  );
}
