// 收银台改版 ⑤b（店主 2026-12-07 CX31，docs/CASHIER_REVAMP.md 第 11 节）：右上角「外出清单」按钮与中栏的清单。
// 清单在中栏打开（不另做页面）：牌号、客人、开始时间、时长、限时 / 不限时、预付、保管位置；每行能打开手牌，或点「回来」解锁。
// 限时的到点变橙（CX34），到了新的一张浴票、提醒没取消的标红（CX37）；按钮上有超时的变红。

import { Users } from 'lucide-react';
import { awayDueMinutes, type AwayListItem } from '@shared/away-lock';
import { overstayOf } from '@shared/frontdesk-risk';
import { TAG_DEPOSIT_METHOD_LABELS } from '@shared/tag-deposit';
import { Button } from '../../components/ui';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Money } from '../../components/Money';
import { cn, formatTime } from '../../lib/utils';
import { stayMinutes, stayText } from '../frontdesk/queries';
import type { CashierDeskAway } from './cashierDeskAway';

/** 右上角「充值」旁的「外出清单」：几位外出，有超时的变红 */
export function AwayListButton({ away }: { away: CashierDeskAway }) {
  const { count, overdue } = away.summary;
  return (
    <Button
      size="sm"
      variant={overdue > 0 ? 'dangerOutline' : 'secondary'}
      aria-pressed={away.listOpen}
      onClick={() => away.setListOpen(!away.listOpen)}
      data-testid="desk-away-list"
      data-overdue={overdue > 0 ? 'true' : undefined}
      title={overdue > 0 ? `${count} 位外出，${overdue} 位超时（限时的到点了，或到了新的一张浴票）` : `${count} 位外出`}
    >
      外出清单 <span className="num">{count}</span>
      {overdue > 0 && <span className="font-bold">· 超时 {overdue}</span>}
    </Button>
  );
}

/** 一行的「时长」：外出了多久；限时的写锁到几点，到点了写过了几分钟（变橙） */
function lengthCell(r: AwayListItem, now: number) {
  const due = awayDueMinutes(r.lockUntil, now);
  return (
    <span className="flex flex-col">
      <span className="num">{stayText(r.lockedAt, now)}</span>
      {r.lockUntil && (
        <span className={cn('text-[12px]', due === null ? 'text-ink-3' : 'font-bold text-ember-deep')}>
          {due === null ? `锁到 ${formatTime(r.lockUntil)}` : `到点 ${due} 分钟${r.dueNotifiedAt ? '，已通知值班经理' : ''}`}
        </span>
      )}
    </span>
  );
}

/** 中栏的外出清单（盖住消费明细；关掉回到明细） */
export function CashierDeskAwayList({ away, now }: { away: CashierDeskAway; now: number }) {
  const q = away.list;
  const columns: DataColumn<AwayListItem>[] = [
    { key: 'tag', header: '牌号', cell: (r) => <span className="num text-[14px] font-bold">{r.tagCode}</span>, sticky: 'left' },
    {
      key: 'guest',
      header: '客人',
      cell: (r) => {
        // CX37：在店与外出一样按浴票提醒
        const over = overstayOf(stayMinutes(r.checkedInAt, now), r.overtimeDismissedHours);
        return (
          <span className="flex min-w-0 flex-col">
            <span className="truncate">{r.guest}</span>
            {over && <span className={cn('text-[12px]', over.dismissed ? 'text-ink-3' : 'font-bold text-clay')}>{over.label}</span>}
          </span>
        );
      },
    },
    { key: 'at', header: '开始', cell: (r) => <span className="num">{formatTime(r.lockedAt)}</span> },
    { key: 'len', header: '时长', cell: (r) => lengthCell(r, now) },
    { key: 'kind', header: '限时', cell: (r) => (r.lockUntil ? '限时' : '不限时') },
    {
      key: 'prepay',
      header: '预付',
      numeric: true,
      cell: (r) =>
        r.deposit ? (
          <span className="flex flex-col items-end">
            <Money cents={r.deposit.amount} />
            <span className="text-[12px] text-ink-3">{TAG_DEPOSIT_METHOD_LABELS[r.deposit.method]}</span>
          </span>
        ) : (
          <span className="text-ink-3">没收</span>
        ),
    },
    { key: 'keep', header: '保管位置', cell: (r) => r.keepAt || <span className="text-ink-3">没写</span> },
    {
      key: 'act',
      header: '',
      sticky: 'right',
      cell: (r) => (
        <span className="flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => away.open(r.visitId)} data-testid={`away-open-${r.tagCode}`}>
            打开
          </Button>
          <Button size="sm" variant="primary" onClick={() => void away.back(r)} data-testid={`away-back-${r.tagCode}`}>
            回来
          </Button>
        </span>
      ),
    },
  ];
  return (
    <section className="flex min-h-0 min-w-0 flex-1 basis-[420px] flex-col rounded-[14px] border border-line bg-card" data-testid="away-list">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
        <h2 className="text-[14px] font-bold">外出清单</h2>
        <span className="text-[12.5px] text-ink-3">此刻锁着的外出，先锁的在上面；限时的到点不自动解锁</span>
        <span className="ml-auto flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" icon={<Users className="size-4" aria-hidden />} onClick={() => void away.group(null)} data-testid="away-group">
            几人一起外出
          </Button>
          <Button size="sm" variant="ghost" onClick={() => away.setListOpen(false)} data-testid="away-list-close">
            回到明细
          </Button>
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
        <DataTable
          columns={columns}
          rows={q.data?.items}
          rowKey={(r) => r.lockId}
          rowTestId={(r) => `away-row-${r.tagCode}`}
          rowClassName={(r) => (awayDueMinutes(r.lockUntil, now) !== null ? 'bg-ember-soft/40' : undefined)}
          loading={q.isPending}
          failed={q.isError && !q.data}
          onRetry={() => void q.refetch()}
          failedTitle="外出清单没有取回来"
          empty="现在没有外出的客人"
          emptyDescription="锁牌外出（命令「锁牌外出」或「几人一起外出」）的客人会列在这里"
        />
      </div>
    </section>
  );
}
