import { useQuery } from '@tanstack/react-query';
import { useParams, useSearchParams } from 'react-router';
import { stampTextOf } from '@shared/business-date';
import { COMPLAINT_STATUS_LABELS, COMPLAINT_STATUSES, complaintsPath, type ComplaintLedger, type ComplaintStatus } from '@shared/frontdesk-v8223';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { filterRows, narrowText } from '../frontline/complaintDeskModel';
import { PrintedAt, PrintFrame } from './PrintFrame';
import { TouchillA4Head, TouchillChip } from './TouchillSlip';

// 客诉台账（A4 汤崎极简高定风）：双线页眉、筛选摘要、左竖线客诉原话块与闭环微标。
const EXACT = '[print-color-adjust:exact] [-webkit-print-color-adjust:exact]';

export function ComplaintsPrintPage() {
  const { from = '', to = '', status: raw = 'all' } = useParams();
  const status: ComplaintStatus = (COMPLAINT_STATUSES as readonly string[]).includes(raw) ? (raw as ComplaintStatus) : 'all';
  const session = useSession();
  const [sp] = useSearchParams();
  const tag = sp.get('tag') ?? '';
  const find = sp.get('q') ?? '';
  const q = useQuery({
    queryKey: ['print', 'complaints', from, to, status, tag],
    queryFn: () => api.get<ComplaintLedger>(`${complaintsPath(from, to, status)}${tag ? `&tag=${encodeURIComponent(tag)}` : ''}`),
    enabled: !!from && !!to,
    refetchOnWindowFocus: false,
  });
  const rows = filterRows(q.data?.rows ?? [], find);
  const narrow = narrowText(tag, find);
  return (
    <PrintFrame title={`客诉台账 ${from} 至 ${to}`} ready={!!q.data} error={q.error ? errorMessage(q.error) : null} paper="a4">
      {q.data && (
        <div data-testid="print-complaints" className="text-[12px]">
          <TouchillA4Head
            title="客诉台账"
            pill="客诉台账"
            subtitle={
              <>
                营业日 {from} 至 {to} · {COMPLAINT_STATUS_LABELS[status]}
                {narrow ? ` · ${narrow}` : ''} · 共 {rows.length} 条{q.data.truncated ? '（只列了最近 500 条）' : ''}
              </>
            }
            rightMeta={<span className="num font-semibold">共 {rows.length} 条</span>}
          />

          <ol className="divide-y divide-black border-y-[1.5px] border-black">
            {rows.map((r, i) => (
              <li key={r.remarkId} className="break-inside-avoid py-2.5">
                <div className="flex flex-wrap items-center gap-1.5 font-bold">
                  <span className={`inline-flex h-5 min-w-5 items-center justify-center rounded-[4px] bg-black px-1 font-mono text-[10.5px] text-white ${EXACT}`}>
                    {String(i + 1).padStart(2, '0')}
                  </span>
                  <span className="num">{r.businessDate}</span>
                  <span>
                    · {r.storeName} · 手牌 {r.tagCode} · {r.guest} ·
                  </span>
                  <TouchillChip variant="outline">【{r.tag}】</TouchillChip>
                  {r.removed && <TouchillChip variant="outline">已撤下</TouchillChip>}
                  <span className="ml-auto">
                    <TouchillChip variant={r.resolved ? 'outline' : 'dark'} className="mr-0">
                      {r.resolved ? '已处理' : '没处理'}
                    </TouchillChip>
                  </span>
                </div>
                <div className="my-1.5 border-l-[3px] border-black py-0.5 pl-2.5 break-words">{r.note}</div>
                <p className="text-[11px] text-black/75">
                  记录 {r.createdByName} {stampTextOf(r.createdAt, session.timezone)}
                  {r.resolved ? ` · 已处理：${r.resolved.byName} ${stampTextOf(r.resolved.at, session.timezone)}，${r.resolved.note}` : ' · 没处理'}
                </p>
              </li>
            ))}
          </ol>

          {rows.length === 0 && <p className="mt-4 text-center text-black/70">{narrow ? `这段时间没有对上${narrow}的记录` : '这段时间没有客诉类备注'}</p>}
          <PrintedAt />
        </div>
      )}
    </PrintFrame>
  );
}
