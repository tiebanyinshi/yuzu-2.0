import type { ShiftRecord, ShiftSummary } from './checkout';
import { formatHkd } from './cashier-v8230';
import { clockTextOf } from './business-date';
import { formatYuan } from './money';

/** 交班页和交班表都按已保存的实点分币种列差额，不能互相抵销。 */
export function shiftCashDifferences(s: ShiftRecord) {
  const differences: string[] = [];
  if (s.countedCash !== null && s.expectedCash !== null && s.countedCash !== s.expectedCash) {
    const diff = s.countedCash - s.expectedCash;
    differences.push(`${diff > 0 ? '长款' : '短款'} ${formatYuan(Math.abs(diff))}`);
  }
  if (s.countedHkd !== null && s.expectedHkd !== null && s.countedHkd !== s.expectedHkd) {
    const diff = s.countedHkd - s.expectedHkd;
    differences.push(`港元${diff > 0 ? '长款' : '短款'} ${formatHkd(Math.abs(diff))}`);
  }
  return differences;
}

export function shiftCashConclusion(s: ShiftRecord) {
  if (s.status !== 'closed' || s.countedCash === null || s.expectedCash === null) return [];
  const differences = shiftCashDifferences(s);
  return differences.length ? differences : ['账实相符'];
}

/** 按人交班，代交时写清替谁。旧接口只能按姓名判断。 */
export const shiftHandBy = (s: Pick<ShiftRecord, 'staffName' | 'closedByName' | 'closedOnBehalf'>) =>
  s.closedByName && (s.closedOnBehalf ?? s.closedByName !== s.staffName) ? `${s.closedByName}（代 ${s.staffName}）` : s.staffName;

/** 钱箱成员交班照常列当班人，只有班外代交才另列一行。 */
export const drawerDelegate = (s: ShiftRecord) => (s.drawerName && s.closedOnBehalf ? s.closedByName : null);

/** 自定义交班表可按单个字段或整段表头排版，浏览器和小票机共用。 */
export function shiftPrintOwner(s: ShiftRecord) {
  const owner = s.drawerName ?? shiftHandBy(s);
  const delegate = drawerDelegate(s);
  const extra = delegate ? [`代交\t${delegate}`] : [];
  return { field: delegate ? [owner, ...extra] : owner, meta: [`${s.drawerName ? '钱箱' : '交班人'}\t${owner}`, ...extra] };
}

export const shiftBehalfPrint = (s: Pick<ShiftRecord, 'staffName' | 'drawerName'>, me: string) =>
  s.drawerName ? `打印的交班表上写「代交：${me}」` : `打印的交班表上写「交班人 ${shiftHandBy({ staffName: s.staffName, closedByName: me, closedOnBehalf: true })}」`;

/** 作废过的实点，一次一行：报了实点以后又有现金进出、重新点过的。日后查长短款时，纸上要看得到前面报过多少 */
export const shiftVoidedCounts = (s: Pick<ShiftRecord, 'blindVoided'>, tz: string) =>
  (s.blindVoided ?? []).map(
    (v) => `作废的实点 ${formatYuan(v.countedCash)}${v.countedHkd !== null ? `、港元 ${formatHkd(v.countedHkd)}` : ''}：${v.countedByName} ${clockTextOf(v.countedAt, tz)} 报的${shiftVoidedGap(v)}`,
  );

/**
 * 作废的那次当时差多少，接在「报了多少」后面：先少报、等新的现金进来再报对的，不写出来纸上看着就是一次正常交班。
 * 正在盲点的人拿到的班次上没有当时应有多少（服务端 blindView 去掉了），这里就不写。交班页的班次列表与打印的交班表共用
 */
export function shiftVoidedGap(v: Pick<NonNullable<ShiftRecord['blindVoided']>[number], 'countedCash' | 'expectedCash'>): string {
  if (v.expectedCash === undefined) return '';
  const diff = v.countedCash - v.expectedCash;
  return diff === 0 ? '，当时与应有一致' : `，当时${diff > 0 ? '长款' : '短款'} ${formatYuan(Math.abs(diff))}`;
}

/**
 * 这个班到此刻的现金进出（试营业前排查，2026-12-31）：钱箱每进一笔、出一笔现金，这一串就变；扫码、刷卡、储值、团购不动钱箱，不变。
 * 盲点交班报实点时把它一起记下，之后再比一次，对不上就是报过以后又有现金进出，那次实点不作数（src/server/modules/shift-blind.ts）。
 * 进和出分开记笔数与金额：收一笔、退一笔正好相抵的，应有现金没变，钱箱里的钱也动过了。末尾带上应有现金：以后新加的现金项目忘了写进来也认得出。
 */
export function shiftCashMark(m: ShiftSummary): string {
  const cash = (rows: readonly { method: string; count?: number; amount: number }[] | undefined) => {
    const r = rows?.find((x) => x.method === 'cash');
    return r ? [Number(r.count ?? 0), Number(r.amount)] : [0, 0];
  };
  return JSON.stringify([
    cash(m.checkoutByMethod),
    cash(m.recharges.byMethod),
    [m.voids.filter((v) => v.cashRefund).length, ...cash(m.refunds?.byMethod)],
    cash(m.deposits?.received),
    cash(m.deposits?.refunded),
    cash(m.refundSlips?.byMethod),
    cash(m.memberRefunds?.byMethod),
    cash(m.countCards?.sales.byMethod),
    cash(m.countCards?.refunds.byMethod),
    cash(m.cardDeposits?.received),
    cash(m.cardDeposits?.refunded),
    [Number(m.hkd?.count ?? 0), Number(m.hkd?.expected ?? 0)],
    [Number(m.scanRefunds?.count ?? 0), Number(m.scanRefunds?.total ?? 0)],
    m.cash.expected,
  ]);
}
