/**
 * 结清前先出一屏汇总（收银台改版 CX41 / A2）：收齐以后不再自动结清，先列出应收、各笔收款、找零，
 * 再按一次回车（或点按钮）才结清；按 Esc 回去改收款（收款明细展开着）。
 * 汇总出来后停一下（SETTLE_PAUSE_MS）才认回车：原来回车从进收款一路连到结清，连按几下就结了账。
 */
import { useEffect, useState, type RefObject } from 'react';
import type { useToast } from '../../components/Toast';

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

/** 这一笔收完正好收齐（autoSubmit）：不再直接结清，先出结清汇总（原来在 CashierDeskPage，和 demo 一样直接结清） */
export function useSettleAuto(settle: ReturnType<typeof useSettleReview>, o: { autoSubmit: RefObject<boolean>; paying: boolean; remaining: number | null; ready: boolean }) {
  useEffect(() => {
    if (!o.autoSubmit.current || !o.paying) return;
    if ((o.remaining ?? 0) > 0) {
      o.autoSubmit.current = false;
      return;
    }
    if (o.ready) {
      o.autoSubmit.current = false;
      settle.open();
    }
  });
}

type AskFor = (a: { title: string; prompt: string; options?: { label: string; sub?: string; value: string }[] }) => Promise<string | null>;

/**
 * 人工登记的电子支付（微信、支付宝收款码，POS 机）记下之前多问一句（CX48 / A10）：选错方式或根本没到账的事出过。
 * 默认（直接回车）是「还没到账」，看到了到账要按 2 或 ↓ 再回车。
 */
export async function confirmArrived(askFor: AskFor, toast: ReturnType<typeof useToast>, label: string, amountText: string, add: () => void): Promise<void> {
  const r = await askFor({
    title: `${label} 到账 ${amountText}`,
    prompt: `在${label}上看到到账 ${amountText} 了吗？没看到先别记`,
    options: [
      { label: '还没到账', sub: '这一笔先不记', value: 'no' },
      { label: `已看到到账 ${amountText}`, sub: '记下这一笔', value: 'yes' },
    ],
  });
  if (r === 'yes') add();
  else toast({ tone: 'info', title: `${label} 这一笔没记`, body: '看到到账再按回车登记' });
}
