/**
 * 结清前先出一屏汇总（收银台改版 CX41 / A2）：收齐以后不再自动结清，先列出应收、各笔收款、找零，
 * 再按一次回车（或点按钮）才结清；按 Esc 回去改收款（收款明细展开着）。
 * 汇总出来后停一下（SETTLE_PAUSE_MS）才认回车：原来回车从进收款一路连到结清，连按几下就结了账。
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { CheckoutDetail } from '@shared/checkout';
import { formatYuan } from '@shared/money';
import { payKeys } from '../pay/ScanPay';

export const SETTLE_PAUSE_MS = 600;

export function useSettleReview(collected: boolean) {
  const [at, setAt] = useState<number | null>(null);
  const [ripe, setRipe] = useState(false);
  useEffect(() => {
    if (!collected) setAt(null);
  }, [collected]);
  useEffect(() => {
    setRipe(false);
    if (at === null) return;
    const t = setTimeout(() => setRipe(true), SETTLE_PAUSE_MS);
    return () => clearTimeout(t);
  }, [at]);
  return {
    /** 正在看结清汇总 */
    reviewing: collected && at !== null,
    open: () => setAt(Date.now()),
    close: () => setAt(null),
    /** 汇总出来已经停够了：这时的回车才结清（汇总上写 data-ripe，用例等它而不是固定等） */
    ripe: collected && at !== null && ripe,
  };
}

/** 这一笔收完正好收齐（autoSubmit）：不再直接结清，先出结清汇总（原来在 CashierDeskPage，和 demo 一样直接结清）；open 先问完多出的押金怎么退再出（SY 第二批） */
export function useSettleAuto(open: () => void, o: { autoSubmit: RefObject<boolean>; paying: boolean; remaining: number | null; ready: boolean }) {
  useEffect(() => {
    if (!o.autoSubmit.current || !o.paying) return;
    if ((o.remaining ?? 0) > 0) {
      o.autoSubmit.current = false;
      return;
    }
    if (o.ready) {
      o.autoSubmit.current = false;
      open();
    }
  });
}

type AskFor = (a: { title: string; prompt: string; options?: { label: string; sub?: string; value: string }[] }) => Promise<string | null>;

/**
 * 人工登记的电子支付（微信、支付宝收款码，POS 机）记下之前多问一句（CX48 / A10）：选错方式或根本没到账的事出过。
 * 默认（直接回车）是「还没到账」，看到了到账要按 2 或 ↓ 再回车。问的时候写上敲好的交易号（SY 第二批：问在等待卡里，框里这时是回答）；
 * 没记的那一句由 say 写（收银台写在等待卡里，不弹到屏幕顶上）
 */
export async function confirmArrived(
  askFor: AskFor,
  say: (t: { title: string; body?: string }) => void,
  label: string,
  amountText: string,
  add: () => void,
  ref = '',
  /** 没到账：敲好的交易号选中——直接回车还是这一个，再扫一次整段换掉、不接在后面（原来接成 “旧号+新号”，试营业前排查，2026-12-31） */
  keep?: () => void,
): Promise<void> {
  const r = await askFor({
    title: `${label} 到账 ${amountText}`,
    prompt: `在${label}上看到到账 ${amountText} 了吗？没看到先别记${ref ? `（交易号 ${ref}）` : ''}`,
    options: [
      { label: '还没到账', sub: '这一笔先不记', value: 'no' },
      { label: `已看到到账 ${amountText}`, sub: '记下这一笔', value: 'yes' },
    ],
  });
  if (r === 'yes') return add();
  say({ title: `${label} 这一笔没记`, body: '看到到账再按回车登记' });
  keep?.();
}

/** 收银台用的那一问：没记的那一句写在等待卡里（note），敲好的交易号留着并选中（confirmArrived 的 keep） */
export const askArrived =
  (o: { askFor: AskFor; note: (t: { tone: 'info'; title: string; body?: string }) => void; inputRef: RefObject<HTMLInputElement | null> }) =>
  (label: string, amount: number, add: () => void, ref: string): void =>
    void confirmArrived(
      o.askFor,
      (t) => o.note({ tone: 'info', ...t }),
      label,
      formatYuan(amount),
      add,
      ref,
      () =>
        window.setTimeout(() => {
          o.inputRef.current?.focus();
          o.inputRef.current?.select();
        }, 0),
    );

/**
 * 正在收款的手牌已经结过账了：退出收款，别再收一遍。两种来路——
 *   · 结果待确认时，顶部提醒先查到并清掉了原号：马上退出旧核对清单，保留「看结账单」；
 *   · 另一台收银台先结了（试营业前排查 2026-12-31）：原来这一台一直停在「正在取账…」，按回车只说稍等，只有 Esc 退得出来。
 *     自己这一笔刚结清、还没收尾的那一刻也是「结过账、不在提交」，等一下再认：收尾时会先退出收款，这里就不算数
 */
export function useSettledElsewhere(o: { paying: boolean; closed: boolean; locked: boolean; phase: string; leave: () => void }) {
  const leave = useRef(o.leave);
  leave.current = o.leave;
  const on = o.paying && o.closed && !o.locked;
  const now = o.phase === 'not_found' || o.phase === 'uncertain';
  useLayoutEffect(() => {
    if (!on) return;
    if (now) return void leave.current();
    const t = setTimeout(() => leave.current(), 300);
    return () => clearTimeout(t);
  }, [on, now]);
}

/** 结清以后再刷新手牌（等小票那次核对停下来再刷，不去核对已经离店的手牌）；从 CashierDeskPage 搬来（那个文件不超过 1500 行） */
export function useSettledRefresh(result: CheckoutDetail | null, refresh: (ids: number[]) => void) {
  const qc = useQueryClient();
  useEffect(() => {
    if (result) {
      refresh(result.bills.flatMap((b) => (b.visitId === null ? [] : [b.visitId])));
      // 扫码收的钱这时已经入账，顶上「收了钱没入账」的提醒马上重取
      void qc.invalidateQueries({ queryKey: payKeys.open });
      // 「历史账单」与速查里的「今天结过几单」马上重取（不等 15 秒一次的定时刷新）
      void qc.invalidateQueries({ queryKey: ['frontdesk', 'checkouts'] });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);
}
