/**
 * 技师 12.02：新钟房的「叫号记录」页签（docs/TECH_V1202.md 第 4 节）。
 * 今天每一次叫号（派钟）：几点叫的、哪位、去哪间、用了几分钟到房（到房核对通过或上钟为止），
 * 超过后台「钟房规则」的叫号超时分钟数（默认 5）标红；上面一排按技师数超时几次，点一下回到技师牌选中他。
 * 数据（GET /api/clockroom/call-log）每 30 秒取一次，「技师牌」页签的「叫号超时」一列也用它（useCallLog）。
 */
import { useState } from 'react';
import { CALL_TYPE_LABELS } from '@shared/technicians';
import type { CallLog, CallLogRow, CallLogTech } from '@shared/technician-timeouts';
import { api } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { cn, formatTime } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Notice } from '../../components/ui';

const STATUS_TEXT: Record<CallLogRow['status'], string> = { waiting: '还没到', serving: '在钟上', done: '已下钟', cancelled: '取消了', rejected: '退钟了' };

/** 今天的叫号记录：每 30 秒取一次；tick 变了马上再取（叫号、派钟以后） */
export function useCallLog(enabled: boolean, tick: number) {
  const [log, setLog] = useState<CallLog | null>(null);
  const [failed, setFailed] = useState(false);
  useLivePoll(
    async (isLive) => {
      if (!enabled) return;
      try {
        const next = await api.get<CallLog>('/api/clockroom/call-log');
        if (!isLive()) return;
        setLog(next);
        setFailed(false);
      } catch {
        if (isLive()) setFailed(true);
      }
    },
    [enabled, tick],
    { intervalMs: 30_000 },
  );
  return { log, failed };
}

/** 右栏「技师详情」里今天叫号那一句：没到、没取到、没叫过都写一句，这一行的位置不变 */
export function callsText({ log, failed }: { log: CallLog | null; failed: boolean }, mine: CallLogTech | undefined): string {
  if (!log) return failed ? '今天叫号：没取到，过一会儿自动再取' : '今天叫号：正在取…';
  if (!mine) return '今天还没叫过号';
  return `今天叫号 ${mine.calls} 次，超时 ${mine.late} 次${mine.avgMinutes !== null ? `，平均 ${mine.avgMinutes} 分钟到房` : ''}`;
}

export function ClockCallsTable({ log, failed, onPickTech }: { log: CallLog | null; failed: boolean; onPickTech: (technicianId: number) => void }) {
  if (!log) {
    return failed ? (
      <Notice tone="error" title="叫号记录没取到" className="m-4">
        过一会儿会自动再取
      </Notice>
    ) : (
      <p className="p-4 text-[13px] text-ink-3">正在取今天的叫号记录…</p>
    );
  }
  const lateTechs = log.byTech.filter((t) => t.late > 0);
  const columns: DataColumn<CallLogRow>[] = [
    { key: 'at', header: '叫号', className: 'pl-4', cellClassName: 'num', cell: (r) => formatTime(r.calledAt) },
    {
      key: 'tech',
      header: '技师',
      cell: (r) => (
        <>
          <span className="num font-bold">{r.techNo}</span> <span className="font-semibold">{r.techName}</span>
        </>
      ),
    },
    { key: 'what', header: '手牌 · 项目', cellClassName: 'max-w-[200px] truncate', cell: (r) => `${r.tagCode} · ${r.itemName}` },
    { key: 'room', header: '房间', cell: (r) => r.room ?? '—' },
    { key: 'call', header: '方式', cellClassName: 'text-ink-2', cell: (r) => `${CALL_TYPE_LABELS[r.callType]}${r.recalls ? ` · 重叫 ${r.recalls} 次` : ''}` },
    { key: 'arrive', header: '到房', cellClassName: 'num', cell: (r) => (r.arrivedAt ? formatTime(r.arrivedAt) : STATUS_TEXT[r.status]) },
    {
      key: 'minutes',
      header: '用时',
      numeric: true,
      cellClassName: (r) => cn('num font-bold', r.late ? 'text-clay' : r.arrivedAt ? 'text-ink' : 'text-ink-3'),
      cell: (r) => `${r.minutes} 分钟${r.late ? ' · 超时' : ''}`,
    },
    { key: 'staff', header: '派钟', cellClassName: 'text-ink-3', cell: (r) => r.staffName },
  ];
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-4 py-2" data-testid="clock-calls-sum">
        <span className="text-[13px] text-ink-2">
          今天叫号 <b className="num text-ink">{log.rows.length}</b> 次，超时 <b className={cn('num', log.late ? 'text-clay' : 'text-ink')}>{log.late}</b> 次
          <span className="text-ink-3">（叫号后 {log.callLateMinutes} 分钟还没到房算超时，店里后台「钟房规则」可改）</span>
        </span>
        {lateTechs.map((t) => (
          <button
            key={t.technicianId}
            type="button"
            onClick={() => onPickTech(t.technicianId)}
            className="flex h-8 items-center gap-1 rounded-full border border-clay/40 bg-paper-2 px-2.5 text-[12.5px] font-semibold text-clay"
            data-testid={`calls-late-${t.techNo}`}
          >
            {t.techNo} 号 {t.techName} · 超时 <span className="num">{t.late}</span>/{t.calls}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-auto" data-testid="clock-calls">
        <DataTable
          columns={columns}
          rows={log.rows}
          rowKey={(r) => r.sessionId}
          variant="plain"
          stickyHeader
          rowClassName={(r) => (r.late ? 'bg-clay/5' : undefined)}
          rowTestId={(r) => `call-${r.sessionNo}`}
          empty="今天还没有叫号（派钟在房态新版做）"
          caption="今天的叫号记录"
          tableClassName="w-full min-w-[760px]"
        />
      </div>
    </>
  );
}
