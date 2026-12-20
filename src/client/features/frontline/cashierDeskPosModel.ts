// 收银台 · 推单到 POS 刷卡的几个算法（不碰页面，单元用例直接测；页面在 cashierDeskPos.tsx）
//   · 买单不离场：推单刷的卡不能替留下的手牌先付（服务端 peelStays，tag_deposits_pay_tx_chk），推单金额先留出他们还没收到的那份；
//   · 刷新页面以后：已经在 POS 上刷成、还没入账的那一笔能接回这次结账（不用退了重刷）。
import type { PayTxView } from '@shared/integrations';

/** 能替留下的手牌先付的收款方式（与服务端 checkout-payments.ts 的 STAY_METHODS 一样） */
const STAY_COVER_METHODS: readonly string[] = ['cash', 'bank_card', 'wechat', 'alipay'];

export interface StayCoverRow {
  method: string;
  payTx?: { id: number } | null;
  deposit?: string | null;
  hkd?: boolean | null;
}

/**
 * 买单不离场的手牌还差多少没有能替他们先付的钱（分）：与服务端 peelStays 同一个口径——
 * 现金、银行卡、微信、支付宝算；押金 / 预付抵扣、港元、POS 推单刷的卡（带交易的银行卡）不算
 */
export function stayShortCents(stayTotal: number, rows: readonly StayCoverRow[], cents: readonly (number | null | undefined)[]): number {
  if (!(stayTotal > 0)) return 0;
  let covered = 0;
  rows.forEach((r, i) => {
    const c = cents[i] ?? 0;
    if (c <= 0 || !STAY_COVER_METHODS.includes(r.method)) return;
    if (r.deposit || r.hkd || (r.method === 'bank_card' && r.payTx)) return;
    covered += c;
  });
  return Math.max(0, stayTotal - covered);
}

/** 这一次最多推多少到 POS：还差的里头先留出买单不离场还没收到的那份；0 是不能推 */
export function posPushCap(payRemain: number, stayShort: number): number {
  return Math.max(0, payRemain - Math.max(0, stayShort));
}

/** 有没有这次结的手牌（同扫码收款 CX54：钱只回推单时记下的那几张） */
const ownPos = (t: PayTxView, visitIds: readonly number[]) => !!t.scope && t.scope.visitIds.some((x) => visitIds.includes(x));

/**
 * 能接回这次结账的 POS 刷卡：这几张手牌推的、刷成了、没入账、没退过、不超过还差的、还没记在收款里的。
 * 别的手牌推的不在这里接（挪钱要授权，走顶上的「没入账的钱」处理）
 */
export function reusablePosTxs(txs: readonly PayTxView[], o: { visitIds: readonly number[]; payRemain: number; attached: readonly number[] }): PayTxView[] {
  return txs.filter(
    (t) =>
      t.provider === 'bank_card' &&
      t.purpose === 'checkout' &&
      t.status === 'paid' &&
      !t.consumed &&
      t.refundCents === 0 &&
      t.amountCents > 0 &&
      t.amountCents <= o.payRemain &&
      !o.attached.includes(t.id) &&
      ownPos(t, o.visitIds),
  );
}
