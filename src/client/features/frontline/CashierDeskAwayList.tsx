// 收银台的外出清单与外出记录。
//   · 外出改版第二版 AW8（店主 2026-12-13，待确认的默认做法）：外出清单常驻左栏——「风险」旁的「外出 N」，有要处理的标红；
//     开着时左栏列外出的客人，要处理的（限时到点、满一张浴票）排前面、写清原因；每行能打开手牌、点「回来」解锁。
//     原来右上角的「外出清单」按钮与盖住中栏明细的清单（CX31）去掉。
//   · AW9：到点和满一张浴票一样标红（原来到点变橙，CX34）。
//   · AW11 外出记录：按营业日查锁、解锁的时刻、外出多久、经办人、预付、怎么结束的，能导出；在中栏打开（只看记录时盖住明细，打开手牌就收起）。
//   · 外出改版第三版 AW12–AW16：满一张浴票没回来的那一行写「外出满 24 小时 · 待处理」，下面三个按钮——锁单、结单（有结账权限的）、
//     取消提醒（值班经理）；锁单、取消提醒都只管这一张浴票，下一张开始时照旧提醒。
//   · 前台体验 11（店主 2026-12-15）：每行分开写外出从哪一刻起、已外出多久，入场时刻、在店多久（外出也算），再写提醒什么时候来；
//     满一张浴票的那条改写「在店满 24 小时 · 外出未归 · 待处理」（从入场算，原来写「外出满 24 小时」，和上一行的外出时长对不上）。办理照旧。

import { awayDepositMethodsText, awayLengthMinutes, awayLengthText, AWAY_HISTORY_END_LABELS, type AwayHistoryItem } from '@shared/away-lock';
import { HANDLE_PERMISSION } from '@shared/guest-pending';
import { TAG_DEPOSIT_METHOD_LABELS } from '@shared/tag-deposit';
import { Button, Skeleton } from '../../components/ui';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { DateNav } from '../../components/DateNav';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { useBusinessToday } from '../../lib/revenue';
import { useCan } from '../../lib/session';
import { cn, downloadUrl, formatTime } from '../../lib/utils';
import { awayRecordsTotals, awaySideRows, awayTicketDue, awayTimesOf, type CashierDeskAway } from './cashierDeskAway';

/** 左栏「风险」旁的「外出 N」：有要处理的（到点、满一张浴票）标红 */
export function AwaySideToggle({ away }: { away: CashierDeskAway }) {
  const { count, overdue } = away.summary;
  const on = away.sideOpen;
  return (
    <button
      type="button"
      onClick={away.toggleSide}
      aria-pressed={on}
      className={cn(
        'h-7 rounded-full border px-2.5 text-[12px] font-semibold whitespace-nowrap',
        on ? 'border-clay bg-clay-soft text-clay' : overdue > 0 ? 'border-clay/60 text-clay' : 'border-line text-ink-3',
      )}
      title={overdue > 0 ? `${count} 位外出，${overdue} 位要处理（限时的到点了，或到了新的一张浴票）` : `${count} 位外出`}
      data-testid="away-toggle"
      data-overdue={overdue > 0 ? 'true' : undefined}
    >
      外出 <span className="num">{count}</span>
      {overdue > 0 && <span className="num"> · {overdue} 待处理</span>}
    </button>
  );
}

/** 手牌详情抬头里的外出时长与提醒条件（前台体验 11）：与左栏外出清单每行同一套说法，自己占一行 */
export function AwayTimesNote({ t }: { t: ReturnType<typeof awayTimesOf> }) {
  return (
    <span className="num basis-full text-[12px] text-ink-3" data-testid="bill-away-times">
      {t.away} · {t.rule}
    </span>
  );
}

/** 左栏的外出清单：要处理的排前面，每行能打开手牌、点「回来」 */
export function AwaySideList({ away, now }: { away: CashierDeskAway; now: number }) {
  const q = away.list;
  const can = useCan();
  const canSettle = can('frontdesk.checkout');
  const canDismiss = can(HANDLE_PERMISSION);
  if (q.isPending) return <Skeleton className="h-40" />;
  if (q.isError && !q.data) return <LoadFailed title="外出清单没有取回来" onRetry={() => void q.refetch()} />;
  const rows = awaySideRows(q.data?.items ?? [], now);
  return (
    <div data-testid="away-side">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[12px] text-ink-3">
        <span>要处理的排前面</span>
        <Button size="sm" variant="ghost" onClick={() => away.setRecordsOpen(true)} data-testid="away-records-open">
          外出记录
        </Button>
      </div>
      {rows.length === 0 ? (
        <p className="px-2 py-6 text-center text-[12.5px] text-ink-3" data-testid="away-side-empty">
          现在没有外出的客人。打开手牌按 F2 外出
        </p>
      ) : (
        <ul className="space-y-1">
          {rows
            .map(({ item: r, alerts }) => ({ r, alerts, t: awayTimesOf(r, now) }))
            .map(({ r, alerts, t }) => (
              <li
                key={r.lockId}
                className={cn('rounded-[10px] border px-3 py-2', alerts.length ? 'border-clay/40 bg-clay-soft/40' : 'border-line bg-paper-2')}
                data-testid={`away-row-${r.tagCode}`}
                data-alert={alerts.length ? 'true' : undefined}
              >
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => away.open(r.visitId)} className="flex min-w-0 flex-1 items-baseline gap-2 text-left" data-testid={`away-open-${r.tagCode}`}>
                    <span className="num text-[16px] font-bold">{r.tagCode}</span>
                    <span className="truncate text-[12.5px] text-ink-2">{r.guest}</span>
                  </button>
                  <Button size="sm" variant="secondary" onClick={() => void away.back(r)} data-testid={`away-back-${r.tagCode}`}>
                    回来
                  </Button>
                </div>
                <p className="num mt-0.5 text-[12px] text-ink-2" data-testid={`away-times-${r.tagCode}`}>
                  {t.away}
                </p>
                <p className="num text-[12px] text-ink-3" data-testid={`away-stay-${r.tagCode}`}>
                  {t.stay}
                </p>
                <p className="text-[12px] text-ink-3">
                  {r.lockUntil ? `锁到 ${formatTime(r.lockUntil)}` : '不限时'} · {r.keepAt ? `放${r.keepAt}` : '没写放哪'}
                </p>
                <p className="text-[12px] text-ink-3">
                  {r.deposit ? (
                    <>
                      预付 <Money cents={r.deposit.amount} className="font-semibold text-ink-2" /> {awayDepositMethodsText(r.deposit, TAG_DEPOSIT_METHOD_LABELS)}
                    </>
                  ) : (
                    '没收预付'
                  )}
                </p>
                {alerts.length > 0 && (
                  <span className="mt-1 flex flex-wrap gap-1" data-testid={`away-alert-${r.tagCode}`}>
                    {alerts.map((a) => (
                      <span key={a} className="rounded-sm bg-clay-soft px-1 text-[12px] font-bold text-clay">
                        {a}
                      </span>
                    ))}
                  </span>
                )}
                <p className="num mt-0.5 text-[12px] text-ink-3" data-testid={`away-rule-${r.tagCode}`}>
                  {t.rule}
                </p>
                {/* AW13–AW16：外出满一张浴票没回来，人手三选一（没权限的那几个不出，写明找谁） */}
                {awayTicketDue(r, now) && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1" data-testid={`away-ticket-${r.tagCode}`}>
                    {canSettle && (
                      <>
                        <Button size="sm" variant="secondary" onClick={() => void away.lockBill(r)} title="锁着不能再挂账，门票照常计时；这一张浴票算处理了" data-testid={`away-lockbill-${r.tagCode}`}>
                          {r.billLockedAt ? '已锁单 · 确认' : '锁单'}
                        </Button>
                        <Button size="sm" variant="secondary" onClick={() => away.settle(r)} title="打开手牌直接进收款，预付抵扣、结完自动解锁" data-testid={`away-settle-${r.tagCode}`}>
                          结单
                        </Button>
                      </>
                    )}
                    {canDismiss && (
                      <Button size="sm" variant="ghost" onClick={() => away.dismissItem(r)} title="写原因、进日报；下一张浴票开始时照旧提醒" data-testid={`away-dismiss-${r.tagCode}`}>
                        取消提醒
                      </Button>
                    )}
                    {!canSettle && !canDismiss && <span className="text-[12px] text-ink-3">锁单、结单要结账权限，取消提醒找值班经理</span>}
                  </div>
                )}
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}

/** 中栏的外出记录（AW11）：按营业日查，能导出 */
export function CashierDeskAwayRecords({ away }: { away: CashierDeskAway }) {
  const q = away.records;
  const today = useBusinessToday();
  const can = useCan();
  const date = away.recordsDate || q.data?.date || today;
  const now = q.data ? Date.parse(q.data.serverTime) : Date.now();
  const t = awayRecordsTotals(q.data?.items ?? []);
  const columns: DataColumn<AwayHistoryItem>[] = [
    { key: 'tag', header: '牌号', cell: (r) => <span className="num text-[14px] font-bold">{r.tagCode}</span>, sticky: 'left' },
    { key: 'guest', header: '客人', cell: (r) => <span className="truncate">{r.guest}</span> },
    {
      key: 'at',
      header: '锁牌',
      cell: (r) => (
        <span className="flex flex-col">
          <span className="num">{formatTime(r.lockedAt)}</span>
          <span className="text-[12px] text-ink-3">{r.lockUntil ? `锁到 ${formatTime(r.lockUntil)}` : '不限时'}</span>
        </span>
      ),
    },
    { key: 'back', header: '解锁', cell: (r) => (r.releasedAt ? <span className="num">{formatTime(r.releasedAt)}</span> : <span className="text-ink-3">—</span>) },
    { key: 'len', header: '外出多久', cell: (r) => <span className="num">{awayLengthText(awayLengthMinutes(r.lockedAt, r.releasedAt, now))}</span> },
    {
      key: 'who',
      header: '经办人',
      cell: (r) => (
        <span className="flex flex-col">
          <span>锁 {r.lockedByName}</span>
          {r.releasedByName && <span className="text-[12px] text-ink-3">解 {r.releasedByName}</span>}
        </span>
      ),
    },
    {
      key: 'prepay',
      header: '预付',
      numeric: true,
      cell: (r) =>
        r.deposit ? (
          <span className="flex flex-col items-end">
            <Money cents={r.deposit.amount} />
            <span className="text-[12px] text-ink-3">{awayDepositMethodsText(r.deposit, TAG_DEPOSIT_METHOD_LABELS)}</span>
          </span>
        ) : (
          <span className="text-ink-3">没收</span>
        ),
    },
    { key: 'end', header: '怎么结束的', cell: (r) => <span className={cn(r.end === 'open' && 'font-semibold text-ink')}>{AWAY_HISTORY_END_LABELS[r.end]}</span> },
    { key: 'keep', header: '手牌放在', cell: (r) => r.keepAt || <span className="text-ink-3">没写</span> },
  ];
  return (
    <section className="flex min-h-0 min-w-0 flex-1 basis-[420px] flex-col rounded-[14px] border border-line bg-card" data-testid="away-records">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
        <h2 className="text-[14px] font-bold">外出记录</h2>
        <DateNav value={date} today={today} onChange={(d) => away.setRecordsDate(d === today ? '' : d)} locked={!can('ledger.readHistory')} />
        <span className="ml-auto flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={!q.data} onClick={() => downloadUrl(`/api/frontdesk/away-locks/history.csv?date=${date}`)} data-testid="away-records-export">
            导出
          </Button>
          <Button size="sm" variant="ghost" onClick={() => away.setRecordsOpen(false)} data-testid="away-records-close">
            回到明细
          </Button>
        </span>
      </div>
      {q.data && (
        <p className="shrink-0 px-4 pt-2 text-[12.5px] text-ink-3" data-testid="away-records-totals">
          {q.data.date} 营业日：外出 <b className="num text-ink">{t.count}</b> 次 · 收预付 <b className="num text-ink">{t.paidCount}</b> 次合计{' '}
          <Money cents={t.paidCents} className="font-semibold text-ink" /> · 没收 <b className="num text-ink">{t.unpaidCount}</b> 次{t.openCount ? ` · 还锁着 ${t.openCount} 次` : ''}
          ；按锁牌的时刻算营业日
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
        <DataTable
          columns={columns}
          rows={q.data?.items}
          rowKey={(r) => r.lockId}
          rowTestId={(r) => `away-record-${r.lockId}`}
          loading={q.isPending}
          failed={q.isError && !q.data}
          onRetry={() => void q.refetch()}
          failedTitle="外出记录没有取回来"
          empty="这个营业日没有锁牌外出"
          emptyDescription="打开手牌按 F2 外出，锁过的都记在这里（含已经回来、结了账的）"
        />
      </div>
    </section>
  );
}
