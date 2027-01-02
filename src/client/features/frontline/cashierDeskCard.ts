// 新版收银台（CashierDeskPage）认刷卡的那一段（需求方 2026-12-01「新版里所有敲手牌号的地方都认刷卡」，共用部件 deskCard.ts）。
// 页面到了 1500 行的治理上限，这一段原样搬到这里（照 orderDeskCard.ts 的做法），行为没变。
//
// 这一页怎么读：
//   · 滴牌 = 敲这个牌号回车。没在结账时滴在店牌打开这一组；结账中滴别组的在店牌「加入本单」，滴本单里已有的提示「本次已刷」不再读；
//   · 换牌、转项、并单问牌号时滴卡等于敲了牌号；代付、没收回问哪张时滴卡选上那一项；会员、团购券那一句不认刷卡；
//   · 收款、输金额 / 原因、单项操作、补单台时不读，卡号不进框；收款中扫到的是小程序会员码的交给页面（改用会员储值收，LM12）；
//   · 收款明细（券码、POS 参考号）不收，扫码枪照常进框。
import { useEffect, useRef, type RefObject } from 'react';
import type { CheckoutDetail, CheckoutSummary } from '@shared/checkout';
import type { BoardTag, VisitDetail } from '@shared/frontdesk';
import { createDeferredPick, lookupInfoOf, swipeOption, swipePausedText, type Ask, type DeferredPick, type Mate, type MidTab, type PayStep } from './cashierDeskModel';
import type { TagPick } from './cashierDeskPick';
import { freshTag, type DeskBoard } from './cashierDeskTables';
import { useDeskCardSwipe, type DeskCardHit } from './deskCard';
import { autoFocusField } from '../../lib/keysMode';

/**
 * 就地问一句时数字键选第几项：等一下再选（读卡器打卡号时前三个字会先到页面，卡号里的数字不能当成选项；cashierDeskModel 的 PICK_DELAY_MS）。
 * 等着选的时候又来了别的键（回车除外：人按的回车是「马上选」）就作废。挂在 window 的捕获阶段：认刷卡（deskCard）在这里拦下的
 * 读卡器的字、页面和单项操作（LineOpStrip 用的也是这一个）自己的按键监听收不到，这里收得到（同一层的监听不受 stopPropagation 影响）
 */
export function useAskPick() {
  const askPick = useRef<DeferredPick | null>(null);
  askPick.current ??= createDeferredPick();
  useEffect(() => () => askPick.current?.cancel(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter') askPick.current?.cancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return askPick;
}

/**
 * 问一句弹出后稍等一下再聚焦输入框（等问答那一块画出来）。问答先一步关掉（刚弹出就按 Esc）就取消：
 * 不然焦点落回输入框，接着按的 Del、⇧空格都被它吞掉（同 deskKit 的 focusTimer）。
 */
export function useLaterFocus(target: RefObject<HTMLInputElement | null>) {
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return {
    later: () => {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => autoFocusField(target.current), 30);
    },
    /** 问答关掉：取消等着的聚焦，输入框失焦 */
    drop: () => {
      window.clearTimeout(timer.current);
      target.current?.blur();
    },
  };
}

type Toast = (t: { tone: 'success' | 'error' | 'info'; title: string; body?: string }) => void;

/** 读卡器打的字恢复成滴卡前的：输入框、命令栏的几样状态 */
type SwipeSnap = { q: string; cmd: string; itemQ: string; askText: string; payText: string; picked: string | null; itemCur: number };

interface CashierCardOptions {
  /** 页面现在的样子 */
  desk: {
    ask: Ask | null;
    board: DeskBoard;
    v: VisitDetail | null;
    open: boolean;
    result: CheckoutDetail | null;
    histRows: CheckoutSummary[];
    mates: Mate[];
    payIds: number[];
    payByMap: Record<number, number>;
    codeOf: (id: number) => string;
    /** 这一单有结果待确认 */
    locked: boolean;
    teamKey: string;
  };
  /** 收不收、读不读（要扫别的码、收款、单项操作、补单台……） */
  gate: { payStep: PayStep | null; swapDlg: boolean; ticketDlg: boolean; toolDlg: boolean; recordsId: number | null; paying: boolean; lineOp: boolean; supplement: boolean };
  /** 当场重取手牌板再打开的，只认最后一次（cashierDeskPick.ts） */
  opening: TagPick['opening'];
  snap: SwipeSnap;
  set: { [K in keyof SwipeSnap as `set${Capitalize<K>}`]: (x: SwipeSnap[K]) => void };
  /** 刷到牌以后页面做什么 */
  act: {
    askDone: (value: string | null) => void;
    askPick: RefObject<DeferredPick | null>;
    toast: Toast;
    refresh: (visitIds?: number[]) => void;
    nextGuest: () => void;
    setLookup: (code: string | null) => void;
    setRiskOnly: (on: boolean) => void;
    goTab: (k: MidTab) => void;
    inputRef: RefObject<HTMLInputElement | null>;
    setLineId: (id: number | null) => void;
    select: (id: number | null) => void;
    addScanned: (t: BoardTag) => void;
    openTag: (t: BoardTag) => void;
    /** 收款中不读卡的时候，扫码盒扫到的这一串是不是小程序会员码（是就改用会员储值收，cashierDeskWalletPay.ts）；收下返回 true */
    payScanned: (raw: string) => boolean;
  };
}

export function useCashierDeskCard({ desk, gate, opening, snap, set, act }: CashierCardOptions) {
  const { ask, board, v, open, result, histRows, mates, payIds, payByMap, codeOf } = desk;
  const tags = board.data?.tags ?? [];
  const { askDone, askPick, toast } = act;

  /**
   * 认刷卡（deskCard.ts）：滴牌 = 敲这个牌号回车。读卡器打进来的字恢复成滴卡前的（输入框、命令栏的几样状态都恢复），
   * 它的回车不跑页面原来的回车动作（打开、加入本单、「没有牌号」、收这一笔……）。
   */
  const swipeTag = (hit: DeskCardHit): boolean => {
    const code = hit.code;
    // 就地问牌号的那一句（换牌、转项、并单）：滴到的牌号当敲的回车；问的是几张手牌（代付、没收回）：选上那一项
    if (ask) {
      if (ask.swipe === 'tag') {
        askDone(code);
        return true;
      }
      const o = swipeOption(ask, code);
      if (o) {
        askDone(o.value);
        return true;
      }
      toast({ tone: 'error', title: `${code} 不在这几张里`, body: '按数字键选上面列出来的，或按 Esc 取消' });
      return false;
    }
    const t = tags.find((x) => x.code === code);
    if (!t) {
      toast({ tone: 'error', title: `没有牌号「${code}」`, body: '手牌池里没有这张牌' });
      return false;
    }
    const inCheckout = !!v && open && !result;
    if (!t.visit) {
      // 芯片号查到的说在店、看板还没跟上：刷新一下再刷
      if (hit.found?.state === 'in_use') {
        act.refresh([]);
        toast({ tone: 'info', title: `手牌 ${code} 刚刚登记进店`, body: '页面正在刷新，稍等再刷一次' });
        return false;
      }
      if (inCheckout) {
        toast({ tone: 'error', title: `手牌 ${code} 不在店（${lookupInfoOf(code, tags, histRows).status}）`, body: '没登记或已经结账，没有加进来；这一组照旧在结账' });
        return false;
      }
      // 没在结账：同敲了牌号回车，先当场取一次手牌板（别的电脑刚发的、刚反结账的还没到这台），真的没有客人才看这张牌的速查
      if (result) act.nextGuest();
      act.setRiskOnly(false);
      set.setQ('');
      act.goTab('lines');
      act.inputRef.current?.blur();
      const mine = opening.take();
      void freshTag(board, code).then((f) => {
        if (!mine()) return;
        if (f) return act.openTag(f);
        act.setLookup(code);
        toast({ tone: 'info', title: `手牌 ${code} 没有在店的客人`, body: '中间是这张牌的速查' });
      });
      return true;
    }
    if (inCheckout) {
      // 本单里有、但这次不结的（左栏没勾上，或由没勾上的那张代付）：也算重复、不再读，只说清为什么看着不在单里。
      // 同组的切到这张（同敲牌号回车「切到这张」），切过去按空格就勾上；加入本单的不切（切过去就离开了这次结账），在左栏点勾
      const mate = mates.find((m) => m.visitId === t.visit!.id);
      if (mate && !payIds.includes(mate.visitId)) {
        const by = payByMap[mate.visitId];
        if (!mate.merged) {
          act.setLineId(null);
          act.select(mate.visitId);
        }
        toast({
          tone: 'info',
          title: `${code} 本次已刷`,
          body: by
            ? `由 ${codeOf(by)} 代付，${codeOf(by)} 在左栏没勾上；在左栏把 ${codeOf(by)} 勾上`
            : mate.merged
              ? '左栏没勾上这张，这次不结；在左栏点它前面的勾'
              : '左栏没勾上这张，这次不结；已切到这张，按空格勾上',
        });
        return false;
      }
      if (desk.locked) {
        toast({ tone: 'info', title: '这一单有结果待确认', body: '先处理完再加手牌' });
        return false;
      }
      act.goTab('lines');
      act.addScanned(t);
      return true;
    }
    act.goTab('lines');
    act.openTag(t);
    return true;
  };
  useDeskCardSwipe<SwipeSnap>({
    // 要扫别的码的时候不认（扫付款码、输 POS 参考号、会员卡号、团购券码），柚子原来的对话框开着时交给对话框自己的读卡
    active: ask?.swipe !== 'off' && !gate.payStep && !gate.swapDlg && !gate.ticketDlg && !gate.toolDlg && gate.recordsId === null,
    paused: swipePausedText({ ask, paying: gate.paying, lineOp: gate.lineOp, supplement: gate.supplement }),
    onPaused: (raw) => !ask && gate.paying && !gate.lineOp && !gate.supplement && act.payScanned(raw),
    // 一次结账（一组）是一次操作；问一句时另算
    opKey: ask ?? desk.teamKey,
    isTagCode: (c) => tags.some((t) => t.code === c),
    // 本单里已经有的（同组的、加入本单的）就是重复：提示「本次已刷」，不再读。问牌号的那一句里不算（转项要滴同组的牌）。
    // 左栏没勾上的那几张交给 swipeTag：也不再读，但提示里写清没勾上
    isDuplicate: (c) => !ask && !!v && !!open && !result && mates.some((m) => m.tagCode === c && payIds.includes(m.visitId)),
    // 收款明细（扫券码、敲 POS 参考号）在 CashierDeskBill 里标了 data-no-swipe，默认的 accept 就不收那一块
    snapshot: () => ({ ...snap }),
    restore: (x) => {
      askPick.current?.cancel();
      set.setQ(x.q);
      set.setCmd(x.cmd);
      set.setItemQ(x.itemQ);
      set.setAskText(x.askText);
      set.setPayText(x.payText);
      set.setPicked(x.picked);
      set.setItemCur(x.itemCur);
    },
    // 慢的读卡器用 deskCard 默认的认法（至少 8 位、字间隔 120 毫秒以内）。不放宽：放宽到 200 时人手 150–180 毫秒一个字敲 8 位以上
    // （金额、手机号、单号）会被当成刷卡吞掉（审稿 Q2、Q3）。走查时 Playwright 量到的字间隔比读卡器大，是测试工具等页面画完才发下一个键
    onTag: swipeTag,
    onMessage: (m) => toast({ tone: m.tone === 'ok' ? 'success' : m.tone === 'warn' ? 'info' : 'error', title: m.text }),
  });
}
