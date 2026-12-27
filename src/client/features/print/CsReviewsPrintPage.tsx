import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { stampTextOf } from '@shared/business-date';
import { CS_STATUS_LABELS, CS_STATUSES, type CsDepartment, type CsReviewPage, type CsStatus } from '@shared/cs-reviews';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { PrintedAt, PrintFrame } from './PrintFrame';
import { TouchillA4Head, TouchillChip } from './TouchillSlip';

// 差评公示单（A4 汤崎极简高定风）：顶部超 48h 未闭环黑卡警示、原话左竖线引文块与负责人抄送已读状态。
const KEYS = ['from', 'to', 'dept', 'status', 'q', 'ids'] as const;
const LIMIT = 200;
const EXACT = '[print-color-adjust:exact] [-webkit-print-color-adjust:exact]';

export function CsReviewsPrintPage() {
  const [params] = useSearchParams();
  const session = useSession();
  const query = new URLSearchParams();
  for (const k of KEYS) {
    const v = params.get(k);
    if (v) query.set(k, v);
  }
  query.set('limit', String(LIMIT));
  const q = useQuery({
    queryKey: ['print', 'cs-reviews', query.toString()],
    queryFn: () => api.get<CsReviewPage>(`/api/cs-reviews?${query.toString()}`),
    refetchOnWindowFocus: false,
  });
  const depts = useQuery({ queryKey: ['print', 'cs-departments'], queryFn: () => api.get<CsDepartment[]>('/api/cs-reviews/departments'), refetchOnWindowFocus: false });
  const status = params.get('status') ?? 'all';
  const statusText = status === 'open' ? '没闭环的' : (CS_STATUSES as readonly string[]).includes(status) ? CS_STATUS_LABELS[status as CsStatus] : '全部状态';
  const dept = params.get('dept');
  const deptText = dept ? (depts.data?.find((d) => d.key === dept)?.name ?? dept) : '全部部门';
  const ids = params.get('ids');
  const scope = ids
    ? `勾选的 ${ids.split(',').length} 条`
    : `差评日期 ${params.get('from') ?? '不限'} 至 ${params.get('to') ?? '不限'} · ${deptText} · ${statusText}${params.get('q') ? ` · 含「${params.get('q')}」` : ''}`;
  const rows = q.data?.items ?? [];
  const overdueCount = rows.filter((r) => r.overdue || r.replyOverdue).length;

  return (
    <PrintFrame title="差评公示单" ready={!!q.data} error={q.error ? errorMessage(q.error) : null} paper="a4">
      {q.data && (
        <div data-testid="print-cs-reviews" className="text-[12px]">
          <TouchillA4Head
            title="客服部 · 差评公示单"
            pill="差评公示"
            subtitle={
              <>
                {scope} · 共 {rows.length} 条{q.data.nextCursor ? `（只列了前 ${LIMIT} 条，请缩小范围分几次打）` : ''}
              </>
            }
            rightMeta={<span className="num font-semibold">共 {rows.length} 条</span>}
          />

          {overdueCount > 0 && (
            <div className={`mb-3 flex items-center justify-between rounded-[6px] bg-black px-3 py-2 text-[11px] font-bold text-white ${EXACT}`}>
              <span>重点预警：当前公示单内有 {overdueCount} 条超时未闭环或超时未回复，请责任部门限期整改</span>
              <span className="font-mono tracking-[0.12em]">ALERT</span>
            </div>
          )}

          <ol className="divide-y divide-black border-y-[1.5px] border-black">
            {rows.map((r, i) => (
              <li key={r.id} className="break-inside-avoid py-2.5">
                <div className="flex flex-wrap items-center gap-1.5 font-bold">
                  <span className={`inline-flex h-5 min-w-5 items-center justify-center rounded-[4px] bg-black px-1 font-mono text-[10.5px] text-white ${EXACT}`}>
                    {String(i + 1).padStart(2, '0')}
                  </span>
                  <span className="num">{r.occurredOn}</span>
                  <span>· {r.deptName} ·</span>
                  <TouchillChip variant={r.status === 'closed' ? 'outline' : 'dark'}>【{CS_STATUS_LABELS[r.status]}】</TouchillChip>
                  {r.overdue && <TouchillChip variant="dark">超过 48 小时没闭环</TouchillChip>}
                  {r.replyOverdue && <TouchillChip variant="dark">过了反馈时限没回复</TouchillChip>}
                  <span className="ml-auto font-mono text-[10.5px] font-normal text-black/70">#{r.id}</span>
                </div>

                <div className="my-1.5 border-l-[3px] border-black py-0.5 pl-2.5 text-[12px] leading-[1.55] break-words whitespace-pre-wrap">{r.content}</div>

                {r.summary && <p className="text-[11px] break-words">总结：{r.summary}</p>}
                <p className="mt-0.5 text-[11px] break-words">
                  <b>对客回复：</b>
                  {r.note || '—'} · <b>责任人：</b>
                  {r.ownerName || '—'}
                  {r.headCcs.length
                    ? ` · 负责人抄送：${r.headCcs.map((c) => (c.hasHead ? `${c.deptName} ${c.name}${c.readAt ? '（已读）' : '（未读）'}` : `${c.deptName} 没有负责人`)).join('；')}`
                    : r.headCc
                      ? ` · 负责人抄送：${r.headCc.hasHead ? `${r.headCc.name}${r.headCc.readAt ? '（已读）' : '（未读）'}` : '没有负责人'}`
                      : ''}
                </p>
                <p className="mt-0.5 text-[10.5px] text-black/70">
                  登记 {r.createdByName} {stampTextOf(r.createdAt, session.timezone)} · 编号 #{r.id}
                  {r.images.length + r.reviewImages.length ? ` · 附图 ${r.images.length + r.reviewImages.length} 张（在系统里看）` : ''}
                </p>
              </li>
            ))}
          </ol>

          {rows.length === 0 && <p className="mt-4 text-center text-black/70">这个范围里没有差评</p>}
          <PrintedAt />
        </div>
      )}
    </PrintFrame>
  );
}
