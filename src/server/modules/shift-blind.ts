// 交班盲点报的实点：哪一次作数、哪几次作废（试营业前排查，2026-12-31）。
//
// 盲点是先报实点、再看应有，所以报过以后不许改——不然看到应有再把实点改成一样，长短款就查不出来了。但报了实点还没交班时
// 又收了现金（客人正好来结账），钱箱里的钱已经不是报的那个数：原来只能拿那个数交班，交班表必记一笔假短款，值班经理也改不了。
// 现在报过以后这个班又有现金进出的，那次实点作废、重新点一遍再报；没有新的现金进出的照旧不许改。作废以后应有现金重新遮住。
//
// 存在哪（取舍）：shift_blind_counts 一个班次只有一行、触发器不许改也不许删，写不下第二次、标不了作废，这一版又不加迁移。
// 第一次照旧写那张表（主键挡住两端同时报），每一次（含第一次）另写一条审计 shift_blind_counted：报了多少、当时应有多少、
// 当时的现金进出（shiftCashMark）。审计只追加，原来报的数正好留得住。
// 作废不另外记：拿此刻的现金进出与报的时候比，对不上就是作废了。收款、退款、押金、次卡十几个入口都不用来标一遍，也就漏不了哪一个；
// 不按时间比——收款的时间取在等锁之前，报实点前后几秒的那一笔会比错。

import type { ShiftRecord, ShiftSummary } from '@shared/checkout';
import { formatYuan } from '@shared/money';
import { shiftCashMark } from '@shared/shift-cash';
import type { Db, Tx } from '../db';
import { writeAudit } from '../lib/audit';

export type BlindCount = NonNullable<ShiftRecord['blindCount']>;
export type VoidedCount = NonNullable<ShiftRecord['blindVoided']>[number];

interface CountDetail {
  countedCash: number;
  countedHkd: number | null;
  countedAt: string;
  expectedCash: number;
  mark: string;
}

/**
 * 这个班次报过的实点：current 是作数的那一次（没报、作废了为 null），voided 是作废的，按先后排。
 * first 是 shift_blind_counts 里的那一行。升级到这一版之前报的没有审计，认不出后来有没有现金进出，照原来的算作数。
 */
export async function blindCountsOf(
  db: Db,
  s: { id: number; status: string; businessDate: string; endedAt: Date | string | null; countedCash: number | null },
  first: BlindCount | null,
  summary: ShiftSummary,
): Promise<{ current: BlindCount | null; voided: VoidedCount[] }> {
  if (!first) return { current: null, voided: [] };
  // 审计按（营业日，动作）有索引：从开班那天找到交班（没交的到此刻）的第二天，跨了营业日的也在里面
  const rows = await db<{ id: number; detail: CountDetail; countedByName: string }[]>`
    SELECT a.id, a.detail, st.display_name AS counted_by_name FROM audit_logs a JOIN staff st ON st.id = a.staff_id
    WHERE a.business_date BETWEEN ${s.businessDate}::date - 1 AND (coalesce(${s.endedAt}::timestamptz, now()) AT TIME ZONE 'UTC')::date + 1
      AND a.action = 'shift_blind_counted' AND a.target_type = 'shift' AND a.target_id = ${String(s.id)}
    ORDER BY a.id`;
  if (!rows.length) return { current: first, voided: [] };
  // 两端同时重新报的，两条都写得进去：中间没有现金进出的几条里只认最先的那条
  const counts = rows.filter((r, i) => r.detail.mark !== rows[i - 1]?.detail.mark);
  const last = counts.at(-1)!.detail;
  // 交了班的按交班时的实点认（汇总用的是交班时的快照，不再重算）
  const valid = s.status === 'open' ? last.mark === shiftCashMark(summary) : last.countedCash === s.countedCash;
  const voided = (valid ? counts.slice(0, -1) : counts).map((r) => ({
    id: Number(r.id),
    countedCash: r.detail.countedCash,
    countedHkd: r.detail.countedHkd,
    countedAt: r.detail.countedAt,
    countedByName: r.countedByName,
    expectedCash: r.detail.expectedCash,
  }));
  return { current: valid ? { countedCash: last.countedCash, countedHkd: last.countedHkd, countedAt: last.countedAt } : null, voided };
}

/** 报一次实点记一条审计；voided 是这次顶替的、作废了的那一次 */
export async function recordBlindCount(
  tx: Tx,
  s: { id: number; shiftNo: string; drawerName: string | null },
  count: { countedCash: number; countedHkd: number | null; at: Date },
  summary: ShiftSummary,
  voided: VoidedCount | null,
  by: { staffId: number; ip?: string; businessDate: string },
): Promise<void> {
  const expected = summary.cash.expected;
  const detail: CountDetail & Record<string, unknown> = {
    docNo: s.shiftNo,
    countedCash: count.countedCash,
    countedHkd: count.countedHkd,
    countedAt: count.at.toISOString(),
    expectedCash: expected,
    ...(summary.hkd ? { expectedHkd: summary.hkd.expected } : {}),
    ...(s.drawerName ? { drawer: s.drawerName } : {}),
    ...(voided ? { recountOf: voided.id, voidedCash: voided.countedCash, voidedHkd: voided.countedHkd } : {}),
    summary: `实点 ${formatYuan(count.countedCash)}，当时应有 ${formatYuan(expected)}${voided ? `；上次报的 ${formatYuan(voided.countedCash)} 作废（报过以后又有现金进出）` : ''}`,
    mark: shiftCashMark(summary),
  };
  await writeAudit(tx, { staffId: by.staffId, action: 'shift_blind_counted', targetType: 'shift', targetId: s.id, detail, ip: by.ip, businessDate: by.businessDate });
}
