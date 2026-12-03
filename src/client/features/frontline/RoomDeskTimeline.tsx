/**
 * 客房详情的时间线（8.3.23 第三批，docs/FRONTLINE_ROOMS.md 第 2.10 节 R-21）：选中一间客房输 ls，右栏列这间房的入住、换进换出、退房、房费、押金、
 * 住客住在这间期间的服务、餐饮、其他消费与房态记录，照柚子旧版客房的「房间详情」（接口、默认近 7 天、一次最多 92 天、按类别筛、合计口径都一样），
 * 都从原单据现查。换日子不另放日期框（整页一个输入框）：点「近 7 / 30 / 92 天」，或「换日子」在右下敲起止日期。
 */
import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { shiftDate } from '@shared/labels';
import { formatYuan } from '@shared/money';
import { DEFAULT_ROOM_TIMELINE_DAYS, MAX_ROOM_TIMELINE_DAYS, ROOM_TIMELINE_KINDS, ROOM_TIMELINE_LABELS, type RoomTimeline, type RoomTimelineKind } from '@shared/rooms';
import { api, errorMessage } from '../../lib/api';
import { useBusinessToday } from '../../lib/revenue';
import { cn, formatDateTime } from '../../lib/utils';
import { Kbd } from '../../components/ui';

type Range = { from: string; to: string };
const PRESETS = [DEFAULT_ROOM_TIMELINE_DAYS, 30, MAX_ROOM_TIMELINE_DAYS] as const;
/** 合计只算有效的（作废、撤销的不算），押金不算（照旧版） */
const SUMS: { label: string; kind: RoomTimelineKind }[] = [
  { label: '房费', kind: 'charge' },
  { label: '服务', kind: 'service' },
  { label: '餐饮', kind: 'dining' },
  { label: '其他', kind: 'other' },
];

const chip = (on: boolean) => cn('tap relative h-7 rounded-full border px-2.5 text-[12px] font-semibold', on ? 'border-pine bg-pine-tint text-ink' : 'border-line text-ink-3 hover:text-ink');

export function RoomTimelineBox({ roomId, name, askRange, onClose }: { roomId: number; name: string; askRange: (today: string) => Promise<Range | null>; onClose: () => void }) {
  const today = useBusinessToday();
  const [range, setRange] = useState<Range | 'preset'>('preset');
  const [days, setDays] = useState<number>(DEFAULT_ROOM_TIMELINE_DAYS);
  const [kind, setKind] = useState<RoomTimelineKind | null>(null);
  const r = range === 'preset' ? { from: shiftDate(today, -(days - 1)), to: today } : range;
  const q = useQuery({
    queryKey: ['rooms', 'timeline', roomId, r.from, r.to],
    queryFn: () => api.get<RoomTimeline>(`/api/rooms/${roomId}/timeline?from=${r.from}&to=${r.to}`),
    placeholderData: keepPreviousData,
  });
  const all = q.data?.entries ?? [];
  const entries = all.filter((e) => !kind || e.kind === kind);
  const sum = (k: RoomTimelineKind) => all.filter((e) => e.kind === k && e.amount !== null && e.status === null).reduce((n, e) => n + (e.amount ?? 0), 0);
  return (
    <div className="rounded-[14px] border border-line bg-card px-4 py-3" data-testid="room-timeline">
      <div className="flex items-baseline gap-2">
        <h2 className="min-w-0 flex-1 truncate text-[13px] font-bold">客房详情 · {name}</h2>
        <button type="button" onClick={onClose} className="tap relative text-[12.5px] font-semibold text-ink-3 hover:text-ink">
          收起 <Kbd>ls</Kbd>
        </button>
      </div>
      <p className="mt-0.5 text-[12px] text-ink-3" data-testid="room-timeline-range">
        {r.from} 至 {r.to} · 都从原单据现查，金额与账单一致
      </p>
      <div className="mt-1.5 flex flex-wrap gap-1">
        {PRESETS.map((d) => (
          <button
            key={d}
            type="button"
            aria-pressed={range === 'preset' && days === d}
            onClick={() => {
              setRange('preset');
              setDays(d);
            }}
            className={chip(range === 'preset' && days === d)}
            data-testid={`room-timeline-days-${d}`}
          >
            近 {d} 天
          </button>
        ))}
        <button
          type="button"
          aria-pressed={range !== 'preset'}
          onClick={() => void askRange(today).then((x) => x && setRange(x))}
          className={chip(range !== 'preset')}
          data-testid="room-timeline-pick"
        >
          换日子
        </button>
      </div>
      <div className="mt-1 flex flex-wrap gap-1">
        {[null, ...ROOM_TIMELINE_KINDS].map((k) => (
          <button key={k ?? 'all'} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={chip(kind === k)} data-testid={`room-timeline-kind-${k ?? 'all'}`}>
            {k ? ROOM_TIMELINE_LABELS[k] : '全部'}
          </button>
        ))}
      </div>
      {!q.data ? (
        <p className={cn('mt-1.5 text-[12.5px]', q.isError ? 'text-clay' : 'text-ink-3')}>{q.isError ? `没取到：${errorMessage(q.error)}` : '正在取……'}</p>
      ) : (
        <>
          <p className="mt-1.5 flex flex-wrap gap-x-3 text-[12.5px] text-ink-2" data-testid="room-timeline-totals">
            {SUMS.map((x) => (
              <span key={x.kind}>
                {x.label} <b className="num text-ink">{formatYuan(sum(x.kind))}</b>
              </span>
            ))}
            <span className="text-ink-3">（只算有效的；押金不算）</span>
          </p>
          <ul className="mt-1 grid max-h-[320px] gap-1 overflow-y-auto text-[12.5px] text-ink-2">
            {entries.map((e) => (
              <li key={e.key} className={cn('flex gap-2', e.status && 'opacity-60')} data-testid="room-timeline-entry">
                <span className="num shrink-0 text-ink-3">{formatDateTime(e.at)}</span>
                <span className="min-w-0 flex-1">
                  <span className="text-ink-3">{ROOM_TIMELINE_LABELS[e.kind]}</span> <span className={cn('font-semibold text-ink', e.status && 'line-through')}>{e.title}</span>
                  {e.status && <span className="ml-1 font-semibold text-clay">{e.status}</span>}
                  <span className="block truncate text-ink-3" title={e.detail}>
                    {[e.detail, e.ref, e.staffName].filter(Boolean).join(' · ')}
                  </span>
                </span>
                {e.amount !== null && <span className={cn('num shrink-0 font-bold', e.amount < 0 && 'text-clay')}>{formatYuan(e.amount)}</span>}
              </li>
            ))}
            {!entries.length && <li className="text-ink-3">这段时间没有{kind ? ROOM_TIMELINE_LABELS[kind] : '记录'}</li>}
          </ul>
        </>
      )}
    </div>
  );
}
