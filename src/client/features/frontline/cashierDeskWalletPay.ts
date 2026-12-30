/**
 * 收银台用会员储值收一笔（原来在 CashierDeskPage.tsx 的 payGo 里；I15、SY6 的规矩照旧）。
 * 亮会员码结账第二批（店主 2026-12-30 LM12，docs/CASHIER_REVAMP.md 第 22.6 节）——后台「储值付款要当场凭证」开着时：
 *   · 选「会员卡」按回车，记这一笔之前就请客人亮码（同一个问答框，walletProof.tsx）；不亮的不记这一笔，结清是最后一步。
 *     换到的凭证留在手里，结清时不用客人再亮一次（过了 5 分钟的、用过的，结清时照第一批再问）；
 *   · 手牌上还没会员的：扫码（刷卡）先挂上，同一次扫码顺手换好凭证；账按会员重新算好以后再按回车收；
 *   · 结账区直接扫到会员码（没先选会员卡，或正等着扫付款码）：换到会员卡这一种，拿这个码核对、记这一笔。
 * 开关关着时和原来一样：不问、不认结账区扫到的会员码。扣不扣由服务端核销说了算，页面这里只决定什么时候问。
 */
import { useRef, type RefObject } from 'react';
import type { VisitDetail } from '@shared/frontdesk';
import type { WalletProof } from '@shared/wallet-proof';
import type { useToast } from '../../components/Toast';
import { memberCodeOf } from '../../lib/queries';
import type { PayMember, usePayRows } from '../frontdesk/payments';
import type { PayMethods, PayNote, PayStep } from './cashierDeskModel';
import { walletPick } from './cashierDeskPay';
import { walletShortNote } from './cashierDeskPayNote';

export function useWalletPay(o: {
  /** 后台「储值付款要当场凭证」开没开 */
  proofOn: boolean;
  /** 补录的结账（不能用储值） */
  backfill: boolean;
  /** 外出收预付、团员离场（会员从别处取，不在这里挂会员） */
  away: boolean;
  leave: boolean;
  members: readonly PayMember[] | null;
  canConsume: boolean;
  /** 焦点手牌：在这次结账里、还没会员的，扫码先挂上 */
  visit: VisitDetail | null;
  /** 应收正在重取（刚挂上会员、账还没按会员算好的那一会儿） */
  fetching: boolean;
  pay: ReturnType<typeof usePayRows>;
  remaining: number;
  methods: PayMethods;
  autoSubmit: RefObject<boolean>;
  setPayText: (t: string) => void;
  setPayM: (i: number) => void;
  setPayStep: (s: PayStep | null) => void;
  note: (n: PayNote | null) => void;
  toast: ReturnType<typeof useToast>;
  askProof: (memberId: number, scanned?: string) => Promise<WalletProof | null | undefined>;
  attachToPay: (x: VisitDetail, scanned?: string) => Promise<unknown>;
  /** 能充值的给「去充值」 */
  recharge: ((memberId: number) => void) | null;
}) {
  const attaching = useRef(false);
  /** 记这一笔。typed：手输的金额；scanned：结账区直接扫到的会员码；proved：这一位刚核对过，接着记 */
  const payWallet = (typed: number | null, scanned?: string, proved?: number): void => {
    const { members, pay, methods, toast } = o;
    if (o.backfill) return toast({ tone: 'error', title: '补录的结账不能用会员储值', body: '按纸质单上的实际收款方式登记' });
    if (o.away && !members) return o.note({ tone: 'info', title: '会员余额还没取到', body: '稍等一下再按回车' });
    if (!(members?.length && o.canConsume)) {
      if (o.proofOn && o.canConsume && members && !o.away && !o.leave) {
        // 正在挂、刚挂上账还在按会员重新算：这时手里的账是旧的，不再问一遍挂会员、也不说「没有会员」
        if (attaching.current || o.fetching) return o.note({ tone: 'info', title: '账还在重新算', body: '稍等一下再按回车' });
        if (o.visit) {
          attaching.current = true;
          return void o.attachToPay(o.visit, scanned).finally(() => (attaching.current = false));
        }
      }
      return toast({ tone: 'info', title: '这几张手牌上没有能用储值的会员', body: '先按 F1 把会员记到手牌上' });
    }
    // I15：扣谁、扣多少（手输的金额、余额、当天额度取小）先算好；扣不了直接说原因，不插 ¥0 行、没会员的行
    const w = walletPick({ members, rows: pay.rows, rowCents: pay.rowCents, remaining: o.remaining, typed });
    if (w.kind === 'error') return toast({ tone: 'error', title: w.title, body: w.body });
    if (o.proofOn && proved !== w.member.id) {
      // 问完照最新的账再记这一笔（亮码那一会儿应收、别的收款可能变了）
      return void o
        .askProof(w.member.id, scanned)
        .then((x) =>
          x === null ? o.note({ tone: 'info', title: '储值没核对好，这一笔没记', body: '换别的收款方式，或请客人亮会员码、刷会员卡以后再按回车' }) : latest.current(typed, undefined, w.member.id),
        );
    }
    pay.addPreset('wallet', w.amount, { member: w.member, via: methods.list.find((x) => x.id === 'wallet')?.label ?? '会员卡', orig: w.amount });
    o.autoSubmit.current = w.short <= 0;
    o.setPayText('');
    if (w.short > 0) {
      // SY6：会员卡不够写在结账区按钮正上方，旁边给「去充值」；不再展开中栏、不弹到屏幕顶上。剩下的默认换成扫码 / 现金，回车收剩下的
      const nextM = methods.list.findIndex((x) => (x.id === 'scan' || x.id === 'cash') && !methods.offOf(x));
      if (nextM >= 0) o.setPayM(nextM);
      o.note(walletShortNote(w, methods.list[nextM]?.label, o.recharge ? () => o.recharge!(w.member.id) : null));
    }
  };
  const latest = useRef(payWallet);
  latest.current = payWallet;

  /** 结账区扫到的是不是会员码：是就改用会员储值收（返回 true，这次回车到此为止）；开关关着、不是会员码的不管 */
  const payByMemberCode = (text: string): boolean => {
    const code = o.proofOn ? memberCodeOf(text) : null;
    const i = o.methods.list.findIndex((x) => x.id === 'wallet');
    if (!code || i < 0) return false;
    const off = o.methods.offOf(o.methods.list[i]!);
    o.setPayText('');
    if (off) {
      o.toast({ tone: 'error', title: `「${o.methods.list[i]!.label}」现在不能用`, body: off });
      return true;
    }
    o.setPayStep(null);
    o.setPayM(i);
    payWallet(null, code);
    return true;
  };

  return { payWallet, payByMemberCode };
}
