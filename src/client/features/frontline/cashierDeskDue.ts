/**
 * 收款中账单在别处变了（防并发 BK18）：
 *   · 应收每变一次都提示，并停下「收齐就结清」；和开始收款时一样了，常驻的「应收变了」就收起（原来第二次变化被吞掉，标签一直停在第一次的数上）；
 *   · 开始收款时自动带的几笔（登记的团购券、整单调整、押金抵扣）跟着账单换，不用退出收款再进来。
 */
import { useEffect, useRef, useState } from 'react';
import type { CheckoutMethod, CheckoutPreview } from '@shared/checkout';
import { formatYuan, parseYuan } from '@shared/money';
import type { useToast } from '../../components/Toast';
import type { PayRow, PresetSync, usePayRows } from '../frontdesk/payments';
import { seedPresetsFor } from './cashierDeskPay';

/** 开始时与上一次看到的应收（分） */
interface DueSeen {
  first: number;
  last: number;
}
export interface DueMove {
  was: number;
  now: number;
}

/** 又取到一次应收：moved 是这一次变了多少（没变为 null），changed 是和开始时比（一样为 null） */
export function watchDue(seen: DueSeen | null, now: number): { seen: DueSeen; moved: DueMove | null; changed: DueMove | null } {
  if (!seen) return { seen: { first: now, last: now }, moved: null, changed: null };
  return {
    seen: { first: seen.first, last: now },
    moved: now === seen.last ? null : { was: seen.last, now },
    changed: now === seen.first ? null : { was: seen.first, now },
  };
}

/** 盯着应收：scope 换了（换了一起结的几桌；没在收款为 null）从头记；hold（还在取数、正在提交、等扫码结果）时先不看，完了再比 */
export function useDueWatch(o: { scope: string | null; due: number | null; hold: boolean; onMove: (m: DueMove, back: boolean) => void }): DueMove | null {
  const seen = useRef<{ scope: string; due: DueSeen } | null>(null);
  const [changed, setChanged] = useState<DueMove | null>(null);
  useEffect(() => {
    if (seen.current && seen.current.scope !== o.scope) {
      seen.current = null;
      setChanged(null);
    }
    if (o.scope === null || o.due === null || o.hold) return;
    const r = watchDue(seen.current?.due ?? null, o.due);
    seen.current = { scope: o.scope, due: r.seen };
    if (!r.moved) return;
    setChanged(r.changed);
    o.onMove(r.moved, !r.changed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o.scope, o.due, o.hold]);
  return changed;
}

type Preset = [CheckoutMethod, number, Partial<PayRow>];
type Bound = Pick<PayRow, 'adjustmentId' | 'holdId' | 'deposit'>;

/** 自动带的几笔里跟着账单走的：整单调整、登记的团购券、押金抵扣；亲手登记的、扫码到账的都不算 */
const keyOf = (r: Partial<Bound>): string | null => (r.adjustmentId ? `a${r.adjustmentId}` : r.holdId ? `h${r.holdId}` : r.deposit ? `d${r.deposit}` : null);
const boundOf = (list: readonly Preset[]) => new Map(list.flatMap((x) => (keyOf(x[2]) ? [[keyOf(x[2])!, x] as const] : [])));

/**
 * 账单变了以后，自动带的几笔要怎么换（不用换为 null）：
 *   · 整单调整、团购券要和账单上的一模一样（服务端照这个核对）：没有了的去掉、金额变了的改、新登记的补上；员工亲手删掉的不再加回来；
 *   · 押金：别处退掉了的去掉；应收变少、抵不了那么多的改小（员工改过数的不动）。不加、不改大：没用上的结账时照旧退给客人，
 *     已经收齐了再带一笔押金反而成了多收。团员挂的账、离场时刷的会员卡（CX100）例外：应收又够抵了就补上，服务端也不许漏带。
 */
export function presetSync(rows: readonly (Bound & Pick<PayRow, 'id' | 'amount'>)[], last: readonly Preset[], want: readonly Preset[], heldDeposits: ReadonlySet<string>): PresetSync | null {
  const was = boundOf(last);
  const now = boundOf(want);
  const drop: number[] = [];
  const set = new Map<number, number>();
  const have = new Set<string>();
  let depositGone = false;
  for (const r of rows) {
    const key = keyOf(r);
    if (!key) continue;
    have.add(key);
    const cents = parseYuan(r.amount) ?? 0;
    const next = now.get(key)?.[1] ?? 0;
    if (r.deposit) {
      if (!heldDeposits.has(r.deposit)) {
        drop.push(r.id);
        depositGone = true;
      } else if (next < cents && cents === was.get(key)?.[1]) {
        if (next > 0) set.set(r.id, next);
        else drop.push(r.id);
      }
    } else if (next <= 0) drop.push(r.id);
    else if (next !== cents) set.set(r.id, next);
  }
  const add = [...now].flatMap(([key, x]) => ((!x[2].deposit || x[0] === 'on_account' || x[0] === 'wallet') && !have.has(key) && !was.has(key) ? [x] : []));
  return drop.length || set.size || add.length ? { drop, set, add, depositGone } : null;
}

/**
 * 收款跟着账单走。
 *   · 开始收款时自动带上几笔：整单减免（优惠 / 免单，要授权）、记下的团购券、预付的渠道订单、现金类押金抵扣（后两样和柚子结账弹窗里的做法一样）；
 *   · 收款中账单在别处变了：带着的几笔跟着换（presetSync），应收变了写在结账区；
 *   · 2026-12-04 收银需求 09：应收变了不再「收齐就结清」（原来还记着，改完把整笔收了、自动结了账）：停在收款里，已登记的几笔留着
 *     （扫码已经扣了的钱、收下的现金都在，Codex 审查：不能清掉重收），展开明细让收银员核对，多收的照找零 / 改金额，少的接着收。
 * 返回「应收变了 ¥a → ¥b」（CX59 G2）；退出收款、又和开始时一样了为 null。
 */
export function usePayFollow(o: {
  paying: boolean;
  /** 这次勾选的几张的结账核对（seedPreviewOf）；团员结账、外出收预付不带这几笔，为 undefined */
  p: (Parameters<typeof seedPresetsFor>[0] & Pick<CheckoutPreview, 'visits'>) | undefined;
  due: number | null;
  staged: Parameters<typeof seedPresetsFor>[2];
  pay: Pick<ReturnType<typeof usePayRows>, 'rows' | 'addPreset' | 'syncPresets'>;
  /** 结账区写着的应收（含服务费、抹零、买单不离场的几张） */
  shown: number | null;
  fetching: boolean;
  /** 扫码那一笔还在等结果、正在提交、结账结果待确认：先不动 */
  hold: boolean;
  /** 权益里扫的券码还在核对（SY5）：等核对完再带，不然这一单收款里没有那张券 */
  checking: boolean;
  toast: ReturnType<typeof useToast>;
  setPayStep: (x: null) => void;
  setPayText: (x: string) => void;
  /** 停下「收齐就结清」、关掉核对清单、展开已登记的几笔 */
  stop: () => void;
}): DueMove | null {
  const { paying, p, due, staged: s, pay } = o;
  const last = useRef<Preset[] | null>(null);
  const stop = () => {
    o.setPayStep(null);
    o.setPayText('');
    o.stop();
  };
  useEffect(() => {
    if (!paying) {
      last.current = null;
      return;
    }
    const was = last.current;
    if (!p || due === null || o.checking || (was ? o.hold : pay.rows.length > 0)) return;
    const want = seedPresetsFor(p, due, s);
    last.current = want;
    if (!was) {
      for (const [method, amount, patch] of want) pay.addPreset(method, amount, patch);
      return;
    }
    const r = presetSync(pay.rows, was, want, new Set((p.deposits ?? []).map((d) => d.depositNo)));
    if (!r) return;
    pay.syncPresets(r);
    if (!r.depositGone) return;
    stop();
    o.toast({ tone: 'info', title: '押金在别处退掉了', body: '抵扣的那一笔去掉了，按还差的接着收' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paying, p, due, s.reduce, s.waive, s.coupons, s.perkCoupon, pay.rows.length, o.hold, o.checking]);
  return useDueWatch({
    scope: paying ? 'pay' : null,
    due: o.shown,
    hold: o.fetching || o.hold || o.checking,
    onMove: (m, back) => {
      stop();
      const next = pay.rows.length ? '已登记的几笔留着，核对一下再收：多了改金额，少了接着收' : '照新的应收收';
      o.toast({ tone: 'info', title: `应收变了：${formatYuan(m.was)} → ${formatYuan(m.now)}`, body: back ? `又和开始收款时一样了；${next}` : next });
    },
  });
}
