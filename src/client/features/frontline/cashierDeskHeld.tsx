/**
 * 收银台「登记过的收款跟着这张单」（前台体验 2026-12-15 第 01 项，P0）。
 *
 * 原来：登记了一笔（现金 ¥200、手工登记的微信……）以后退出收款——按 Esc、去补单、改勾选、滴别的牌——再按 F12 就按全额重新收，
 * 登记的那几笔没了：收银员会按全额再报一次价，把已经收下的钱再收一遍。
 * 现在：
 *   · 还有登记的收款时按 Esc 先问一句，回车 / Esc 都是接着收；要退回账单的，登记的留着；只有选了「放弃」才清掉；
 *   · 别的离开收款的路（补单、改勾选、加一张牌、换一张单）登记的也留着，跟着这一组；回到这一组按 F12 原样带回来；
 *   · 换了一组不带过去（按组记）；结清、收齐锁牌用掉以后就没有了。
 * 只留收银员这次亲手登记的钱（现金、港元、手工登记的微信 / 支付宝 / 银行卡、其他、会员储值、挂账）；押金抵扣、整单减免、
 * 团购券、券每次开始收款按此刻的账单重新带（useSeedPresets），不留旧的。扫码到账的本来就不能丢下这一单（deskLeavePay）。
 * 只记在这一页的内存里：刷新页面、换电脑不带。
 */
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { CheckoutMethod } from '@shared/checkout';
import { formatYuan, parseYuan } from '@shared/money';
import type { useToast } from '../../components/Toast';
import type { PayRow, usePayRows } from '../frontdesk/payments';
import { rowLabel, type Ask } from './cashierDeskModel';

type AskFor = (a: Omit<Ask, 'resolve'>) => Promise<string | null>;
type Toast = ReturnType<typeof useToast>;

/** 留下的一份：登记的几笔、什么时候留下的（毫秒） */
export interface HeldPay {
  rows: PayRow[];
  at: number;
}

const HELD_METHODS: ReadonlySet<CheckoutMethod> = new Set(['cash', 'wechat', 'alipay', 'bank_card', 'other', 'wallet', 'on_account']);
const centsOf = (r: Pick<PayRow, 'amount'>) => parseYuan(r.amount) ?? 0;

/** 收银员这次亲手登记的钱：不算押金 / 预付的抵扣行、扫码到账的（另有规矩）、没填金额的 */
export function heldRowsOf(rows: readonly PayRow[]): PayRow[] {
  return rows.filter((r) => HELD_METHODS.has(r.method) && !r.deposit && !r.payTx && centsOf(r) > 0);
}

/** 「现金 ¥200.00、微信 ¥100.00」 */
export const heldText = (rows: readonly PayRow[]) => rows.map((r) => `${rowLabel(r)} ${formatYuan(centsOf(r))}`).join('、');
export const heldTotal = (rows: readonly PayRow[]) => rows.reduce((n, r) => n + centsOf(r), 0);

/** 带回来时当成新的一笔加（行号换新的，别的原样） */
function patchOf(r: PayRow): Partial<PayRow> {
  const patch: Partial<PayRow> = { ...r };
  delete patch.id;
  return patch;
}

/** 按组留着的几笔（放在页面上：整单免掉要先扣掉留着的，useStagedDue 在 usePayHeld 之前就要用，Codex #811） */
export type HeldStore = [Record<string, HeldPay>, Dispatch<SetStateAction<Record<string, HeldPay>>>];
export const useHeldStore = (): HeldStore => useState<Record<string, HeldPay>>({});

/**
 * 亲手登记、要跟着这次收款的钱：还留着没带回来的，加上收款中已经在收款区里的。整单免掉免的是扣掉它们以后剩下的（Codex #811 P1：
 * 原来登记了 ¥20 再按 F4 免单，收款时带一笔全额的免单、再带回 ¥20，多出 ¥20 结不了）
 */
export function keptCents(store: HeldStore, teamKey: string, paying: boolean, rows: readonly PayRow[]): number {
  return heldTotal(store[0][teamKey]?.rows ?? []) + (paying ? heldTotal(heldRowsOf(rows)) : 0);
}

/**
 * 登记过的收款按组留着。ready：这次收款自动带的几笔（押金抵扣……）已经带上、或这次不带（团员结账、外出收预付），
 * 留着的排在它们后面加回来；调用要放在 useSeedPresets 后面（同一轮里它先加）。
 */
export function usePayHeld(o: { teamKey: string; paying: boolean; ready: boolean; pay: Pick<ReturnType<typeof usePayRows>, 'addPreset'>; toast: Toast; store: HeldStore }) {
  const [drafts, setDrafts] = o.store;
  const restored = useRef(false);
  const without = (key: string) => setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([k]) => k !== key)));
  useEffect(() => {
    if (!o.paying) {
      restored.current = false;
      return;
    }
    if (restored.current || !o.ready || !o.teamKey) return;
    restored.current = true;
    const d = drafts[o.teamKey];
    if (!d) return;
    for (const r of d.rows) o.pay.addPreset(r.method, centsOf(r), patchOf(r));
    without(o.teamKey);
    o.toast({ tone: 'info', title: `带回了登记过的 ${heldText(d.rows)}`, body: '核对一下再接着收；不对的点「改这几笔」改掉' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o.paying, o.ready, o.teamKey]);
  return {
    /** 这一组留着的（收款中已经带回收款区，为 null） */
    held: !o.paying && o.teamKey ? (drafts[o.teamKey] ?? null) : null,
    /** 离开收款时留下亲手登记的几笔（没有就不留） */
    keep: (rows: readonly PayRow[]) => {
      const mine = heldRowsOf(rows);
      if (!mine.length || !o.teamKey) return;
      setDrafts((d) => ({ ...d, [o.teamKey]: { rows: mine, at: Date.now() } }));
      o.toast({ tone: 'info', title: `登记的 ${heldText(mine)} 留着`, body: '跟着这张单：回来按 F12 接着收，不用再收一遍' });
    },
    /** 结账区「放弃登记」：问一句，确认了才清掉 */
    askDrop: async (askFor: AskFor) => {
      const d = o.teamKey ? drafts[o.teamKey] : undefined;
      if (!d) return;
      const a = await askFor({
        title: `放弃登记的 ${heldText(d.rows)}？`,
        prompt: '放弃以后按全额重新收；已经收下的钱当面退给客人',
        options: [
          { label: '留着', sub: '按 F12 接着收', value: 'keep' },
          { label: '放弃登记', sub: `清掉这 ${d.rows.length} 笔`, value: 'drop' },
        ],
      });
      if (a !== 'drop') return;
      without(o.teamKey);
      o.toast({ tone: 'info', title: `放弃了登记的 ${heldText(d.rows)}`, body: '这几笔没有入账；已经收下的钱当面退给客人' });
    },
  };
}

/**
 * 收款中按 Esc（从 CashierDeskPage 搬来，加了「登记过的先问一句」）：结清汇总 → 回去改收款；等扫码 / 等 POS → 退回选方式；
 * 都不是 → 离开收款。离开时还有亲手登记的钱：问一句，回车 / Esc 接着收，「退回账单」登记的留着，「放弃」才清掉。
 */
export function payEscOf(o: {
  op: { locked: boolean };
  settle: { reviewing: boolean; close: () => void };
  setShowRows: (x: boolean) => void;
  payStep: { kind: 'scan' | 'pos' } | null;
  setPayStep: (x: null) => void;
  scanWaiting: boolean;
  scan: { uncertain?: unknown };
  autoSubmit: { current: boolean };
  setPayText: (x: string) => void;
  pay: Pick<ReturnType<typeof usePayRows>, 'rows'>;
  payRemain: number;
  leavePay: () => boolean;
  setPaying: (x: boolean) => void;
  inputRef: { current: { blur: () => void } | null };
  askFor: AskFor;
  toast: Toast;
}) {
  return () => {
    if (o.op.locked) return;
    const uncertain = !!o.scan.uncertain;
    const blur = () => o.inputRef.current?.blur();
    if (o.settle.reviewing) return void (o.settle.close(), o.setShowRows(true)); // 结清汇总按 Esc：回去改收款，收款明细展开着（CX41）
    if (o.payStep?.kind === 'scan' && o.scanWaiting)
      return o.toast({
        tone: 'info',
        title: uncertain ? '这一笔结果还不确定' : '正在等支付结果',
        body: uncertain ? '先点「查回」，查不到点「撤销这次扫码」，再换方式' : '出结果以后再退；客人不付了点「撤销这次扫码」',
      });
    // 推单到 POS 还没结果（cashierDeskPos.tsx）：scanWaiting 里含着推单的
    if (o.payStep?.kind === 'pos' && o.scanWaiting)
      return o.toast({ tone: 'info', title: 'POS 推单还没结果', body: '等 POS 回结果；没结果的先「查回」，查不到在 POS 上核实以后「确认没收」，再换方式' });
    o.autoSubmit.current = false;
    o.setPayText('');
    if (o.payStep) return o.setPayStep(null);
    const mine = heldRowsOf(o.pay.rows);
    // 没有亲手登记的、或有扫码到账的（deskLeavePay 会拦下并说明）：照原来的
    if (!mine.length || o.pay.rows.some((r) => !!r.payTx)) return void (o.leavePay() && blur());
    void o
      .askFor({
        title: `已登记 ${heldText(mine)}`,
        prompt: o.payRemain > 0 ? `还差 ${formatYuan(o.payRemain)}。登记的不会丢，放弃要选第 3 项` : '已收齐。登记的不会丢，放弃要选第 3 项',
        options: [
          { label: '接着收', sub: o.payRemain > 0 ? `还差 ${formatYuan(o.payRemain)}` : '回车结清', value: 'go' },
          { label: '退回账单', sub: '登记的留着，改完按 F12 接着收', value: 'keep' },
          { label: `放弃登记的 ${formatYuan(heldTotal(mine))}`, sub: '清掉这几笔，钱当面退给客人', value: 'drop' },
        ],
      })
      .then((a) => {
        if (a === 'keep') return void (o.leavePay() && blur());
        if (a !== 'drop') return;
        o.setPaying(false);
        blur();
        o.toast({ tone: 'info', title: `放弃了登记的 ${heldText(mine)}`, body: '这几笔没有入账；已经收下的钱当面退给客人' });
      });
  };
}

/** 结账区（没在收款时）：这一组留着的登记——已登记多少、还差多少，F12 接着收；「放弃登记」要再确认 */
export function HeldPayNote({ held, due, onDrop }: { held: HeldPay; due: number | null; onDrop: () => void }) {
  const left = due === null ? null : Math.max(0, due - heldTotal(held.rows));
  return (
    <div role="status" className="mb-2 rounded-[10px] border border-lake/40 bg-lake-soft px-3 py-2 text-[13px]" data-testid="pay-held" data-held={heldTotal(held.rows)}>
      <p className="flex items-baseline justify-between gap-3">
        <span className="font-bold text-lake">已登记 {heldText(held.rows)}</span>
        <button type="button" onClick={onDrop} className="shrink-0 text-[12.5px] font-semibold text-ink-3 underline-offset-2 hover:underline" data-testid="pay-held-drop">
          放弃登记
        </button>
      </p>
      <p className="text-ink-2" data-testid="pay-held-left">
        {left === null ? '按 F12 接着收' : left > 0 ? `还差 ${formatYuan(left)}，按 F12 接着收` : '已收齐，按 F12 结清'}
      </p>
    </div>
  );
}
