/**
 * 结清之前问完（店主 2026-12-17，SY 第二批，docs/CASHIER_REVAMP.md 第 21.6 节）：按了结清就是最后一步。
 *   · 多出的押金、预付怎么退（DL3 原路退回填参考号、CX13 别人付的现金写退给了谁）：收齐了、出核对清单之前就在结账区问，
 *     答案写进核对清单；原来核对完按结清才问。收款改了（抵掉的押金变了）就作废重问。
 *   · 核对时还要确认的（没上钟的钟单按做完收、桌上还有餐费没结、找零特别大 CM-4）：写在核对清单里，回车一项项确认，原来是结清时弹到屏幕顶上或中栏。
 * 设了消费密码的会员照旧结清时输（SY4：店主 2026-12-17「暂时不设置密码，后面会接入小程序扫会员码付款」）。
 */
import { useState } from 'react';
import { bigChange } from '@shared/cashier-v8230';
import { formatYuan } from '@shared/money';
import type { OpenTableBill } from '@shared/table-main-tag';
import type { TagDeposit } from '@shared/tag-deposit';
import type { PayRow } from '../frontdesk/payments';
import { askDepositReturns, cashReturnsOf, originReturnsOf } from './cashierDeskStay';
import type { Ask } from './cashierDeskModel';

type AskFor = (a: Omit<Ask, 'resolve'>) => Promise<string | null>;
type DepositReturns = NonNullable<Awaited<ReturnType<typeof askDepositReturns>>>;
type Say = Parameters<typeof askDepositReturns>[3];

/** 不带押金编号的几种（同 payments.tsx 的 payments()：现金、银行卡这类普通的一笔，和团员挂的账、离场时刷的会员卡转过来的带 depositNo） */
const NO_DEPOSIT_NO = new Set(['coupon', 'discount', 'company', 'store_coupon']);

/** 这次收款里每笔押金、预付抵掉多少（押金编号 → 分），与结账请求里带 depositNo 的那几笔一致 */
export function depositOffsetsOf(rows: readonly Pick<PayRow, 'method' | 'deposit' | 'payTx' | 'hkd'>[], cents: readonly (number | null)[]): Map<string, number> {
  return new Map(rows.flatMap((r, i) => (r.deposit && !NO_DEPOSIT_NO.has(r.method) && !r.payTx && !r.hkd ? [[r.deposit, cents[i] ?? 0] as [string, number]] : [])));
}

/** 核对清单里写的退法：原路退回的一笔一行，当面退现金的合一行 */
export function depositReturnLines(deposits: readonly TagDeposit[] | undefined, offsets: ReadonlyMap<string, number>, ans: DepositReturns): { label: string; value: string }[] {
  const origin = originReturnsOf(deposits, offsets);
  const cash = cashReturnsOf(deposits, offsets).reduce((n, r) => n + r.surplus, 0);
  return [
    ...(ans.depositRefundRefs ?? []).map((x) => ({
      label: `预付 ${x.depositNo} 多的 ${formatYuan(origin.find((o) => o.depositNo === x.depositNo)?.surplus ?? 0)}`,
      value: `原路退回 · 参考号 ${x.ref}`,
    })),
    ...(ans.depositReturnNote ? [{ label: `多出的预付 ${formatYuan(cash)}`, value: `当面退现金 · ${ans.depositReturnNote}` }] : []),
  ];
}

type Held = Pick<TagDeposit, 'depositNo' | 'amount' | 'method' | 'status' | 'payerNote'>;
const cashOver = (d: Held, offsets: ReadonlyMap<string, number>) => (d.status === 'held' && d.method === 'cash' ? Math.max(0, d.amount - (offsets.get(d.depositNo) ?? 0)) : 0);

/**
 * 这次结清要从钱箱里当面退给客人多少现金：现金收的押金、预付比应收多出来的（客人自己付的、别人付的都算）。原路退的、退回原卡的不算。
 * 账上照记退（交班应有现金少这一笔），屏幕上原来不写，收银员不知道要递钱出去（试营业前排查，2026-12-31）
 */
export const cashBackOf = (deposits: readonly Held[] | undefined, offsets: ReadonlyMap<string, number>): number => (deposits ?? []).reduce((n, d) => n + cashOver(d, offsets), 0);

/** 核对清单里写的：客人自己付的现金多出来的（别人付的那几笔另有一行，写着退给了谁） */
export function ownCashBackLine(deposits: readonly Held[] | undefined, offsets: ReadonlyMap<string, number>): { label: string; value: string }[] {
  const own = cashBackOf(
    deposits?.filter((d) => !d.payerNote),
    offsets,
  );
  return own > 0 ? [{ label: `多出的预付 ${formatYuan(own)}`, value: '当面退现金给客人' }] : [];
}

/**
 * 多出的押金、预付怎么退：on = 普通结账（外出收预付、团员结账不抵押金）。ask 在出核对清单之前调：要问的问完返回并进结账请求的几项，
 * 问了没答（Esc、没写）返回 null、不出核对清单；答过、收款没改的不再问。lines 写进核对清单
 */
export function useDepositAnswer(o: { on: boolean; deposits: readonly TagDeposit[] | undefined; rows: readonly PayRow[]; cents: readonly (number | null)[]; askFor: AskFor; say: Say }) {
  const offsets = depositOffsetsOf(o.rows, o.cents);
  const need = o.on && (originReturnsOf(o.deposits, offsets).length > 0 || cashReturnsOf(o.deposits, offsets).length > 0);
  const key = need ? JSON.stringify([[...offsets], (o.deposits ?? []).map((d) => [d.depositNo, d.amount, d.status])]) : '';
  const [ans, setAns] = useState<{ key: string; body: DepositReturns } | null>(null);
  const cur = need && ans?.key === key ? ans.body : null;
  return {
    lines: o.on ? [...ownCashBackLine(o.deposits, offsets), ...(cur ? depositReturnLines(o.deposits, offsets, cur) : [])] : [],
    ask: async (): Promise<DepositReturns | null> => {
      if (!need) return {};
      if (cur) return cur;
      const r = await askDepositReturns(o.deposits, offsets, o.askFor, o.say);
      if (r) setAns({ key, body: r });
      return r;
    },
  };
}

/** 核对清单里还要回车确认的一项：ok = 已经确认过；mark 是确认时记下的（收款、钟单、桌上的餐费变了就不算确认过） */
export type ReviewCheck = { key: 'unstarted' | 'table' | 'big'; text: string; go: string; ok: boolean; mark: string };

/** 结清前确认过的（没上钟的钟单另有一处勾选，不在这里） */
export type OkMarks = { table?: string; big?: string };

/** 桌上还没结的餐费写成一句：「桌台 A01 的餐费 ¥164.00」；并进别桌的写在哪桌结 */
export const tableBillText = (t: Pick<OpenTableBill, 'tableName' | 'mergedInto' | 'amount' | 'parked'>) =>
  `桌台 ${t.tableName}${t.mergedInto ? `（并在 ${t.mergedInto}）` : t.parked ? '（挂账中）' : ''} 的餐费 ${formatYuan(t.amount)}`;

/** 核对时还要确认的：没上钟的钟单按做完收（普通结账才有）、桌上还有餐费没结（主牌的桌，试营业前排查 dining-2）、找零特别大（CM-4：多半是把客人给的钱敲错了一位） */
export function reviewChecksOf(o: {
  waitingNos: readonly string[];
  unstartedOk: string;
  plain: boolean;
  /** 这几张牌当主牌的桌上还没结的餐费；外出收预付不问 */
  tables?: readonly OpenTableBill[];
  change: number;
  due: number;
  bigLimit: number;
  okMarks: OkMarks;
}): ReviewCheck[] {
  const waiting = o.waitingNos.join(',');
  const tables = o.tables ?? [];
  const seats = tables.map((t) => `${t.sessionId}:${t.amount}`).join(',');
  const big = `${o.change}:${o.due}`;
  return [
    ...(o.plain && o.waitingNos.length
      ? [
          {
            key: 'unstarted' as const,
            text: `还有 ${o.waitingNos.length} 张钟单没上钟：按分钟计提时未起钟直接结账技师提成将为 ¥0.00（事后须由保健部在后台补录时长），请先核实是否已服务`,
            go: '确认按未起钟结账',
            ok: o.unstartedOk === waiting,
            mark: waiting,
          },
        ]
      : []),
    ...(tables.length
      ? [
          {
            key: 'table' as const,
            text: `${tables.map(tableBillText).join('、')} 还没结，不在这张手牌的账里：先到「桌台」收，或问清另外有人付`,
            go: '餐费另外收，只结手牌',
            ok: o.okMarks.table === seats,
            mark: seats,
          },
        ]
      : []),
    ...(bigChange(o.change, o.due, o.bigLimit)
      ? [{ key: 'big' as const, text: `找零 ${formatYuan(o.change)}，比平时大很多：确认没把客人给的钱敲错`, go: `找零 ${formatYuan(o.change)} 没敲错`, ok: o.okMarks.big === big, mark: big }]
      : []),
  ];
}
