// 看得到所有小仓的岗位用（docs/DEPT_ASSETS.md 第 5.2 节）：各部门盘到哪、差在哪一类；管资产的人查找不到的设备。

import { useState } from 'react';
import { Link } from 'react-router';
import type { CountOverviewRow, MissingAsset } from '@shared/dept-count';
import { errorMessage } from '../../lib/api';
import { useErpPending } from '../../lib/erpPending';
import { useCan } from '../../lib/session';
import { formatDateTime } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { ReasonDialog } from '../../components/ReasonDialog';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Notice, Skeleton } from '../../components/ui';
import { ErpPage } from '../erp/ErpHome';
import { BackTo } from './DeptCountPage';
import { useCountOverview, useCountSend, useMissingAssets } from './queries';

export function CountOverviewPage() {
  const q = useCountOverview(true);
  const can = useCan();
  return (
    <ErpPage title="各部门盘点" description={<BackTo to="/erp/dept-count">回到盘点</BackTo>}>
      <div className="space-y-4" data-testid="count-overview">
        {can('asset.manage') && (
          <Link to="/erp/dept-count/missing" className="text-[13px] font-semibold text-lake underline-offset-2 hover:underline">
            找不到的设备
          </Link>
        )}
        {q.error ? (
          <Notice tone="error" title={errorMessage(q.error)} />
        ) : !q.data ? (
          <Skeleton className="h-64" />
        ) : (
          <Card className="overflow-hidden">
            <ul className="divide-y divide-line/70">
              {q.data.map((r) => (
                <DeptRow key={r.department.id} r={r} />
              ))}
            </ul>
          </Card>
        )}
      </div>
    </ErpPage>
  );
}

function DeptRow({ r }: { r: CountOverviewRow }) {
  const off = r.last?.groups.filter((g) => g.diff > 0) ?? [];
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3" data-testid={`count-overview-${r.department.id}`}>
      <div className="min-w-0 flex-1 basis-56">
        <p className="text-[14.5px] font-bold">{r.department.name}</p>
        <p className="text-[12.5px] text-ink-3">
          {r.stock.required === 0 ? '本月没有要盘的' : `本月盘了 ${r.stock.counted} 样，共 ${r.stock.required} 样`}
          {r.assets.total > 0 && ` · 设备和账号${r.assets.lastOn ? `上次 ${r.assets.lastOn} 盘` : '还没盘过'}`}
        </p>
        {r.last && (
          <p className="text-[12.5px] text-ink-2">
            {r.last.on} 那次：{off.length > 0 ? `差在 ${off.map((g) => `${g.name} ${g.diff} 样`).join('、')}` : '都对得上'}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {r.assets.due && <Badge tone="yuzu">设备该盘了</Badge>}
        {r.open ? (
          <Link to={`/erp/dept-count/${r.open.id}`}>
            <Badge tone="yuzu">
              正在盘 {r.open.done}/{r.open.spots} 处
            </Badge>
          </Link>
        ) : r.stock.required === 0 ? null : r.stock.done ? (
          <Badge tone="pine">本月盘完了</Badge>
        ) : (
          <Badge>没盘完</Badge>
        )}
        <Link to={r.last ? `/erp/dept-count/${r.last.id}` : `/erp/dept-count?dept=${r.department.id}`} className="text-[12.5px] font-semibold text-lake underline-offset-2 hover:underline">
          {r.last ? '看上次结果' : '去看看'}
        </Link>
      </div>
    </li>
  );
}

export function MissingAssetsPage() {
  const q = useMissingAssets(true);
  const { send, busy, error, clearError } = useCountSend();
  const pending = useErpPending(['stock_count']);
  const toast = useToast();
  const [act, setAct] = useState<{ row: MissingAsset; result: 'found' | 'lost' } | null>(null);
  const open = (row: MissingAsset, result: 'found' | 'lost') => {
    clearError();
    setAct({ row, result });
  };
  return (
    <ErpPage title="找不到的设备" description="部门盘点时说找不到的。查到了写在哪里，确认丢了的开报损申请，批准后报废。">
      <div className="space-y-4" data-testid="count-missing">
        <ErpPendingPanel types={['stock_count']} />
        {error && <Notice tone="error" title={error} />}
        {q.error ? (
          <Notice tone="error" title={errorMessage(q.error)} />
        ) : !q.data ? (
          <Skeleton className="h-48" />
        ) : q.data.length === 0 ? (
          <EmptyState art="calm" title="没有要查的设备" />
        ) : (
          <Card className="overflow-hidden">
            <ul className="divide-y divide-line/70">
              {q.data.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3" data-testid={`count-missing-${m.assetNo}`}>
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="text-[14px] font-bold [overflow-wrap:anywhere]">{m.name}</p>
                    <p className="text-[12.5px] text-ink-3 [overflow-wrap:anywhere]">
                      <span className="num">{m.assetNo}</span> · {[m.departmentName, m.keeper && `保管人 ${m.keeper}`, m.placeName ?? m.location].filter(Boolean).join(' · ')}
                    </p>
                    <p className="text-[12.5px] text-ink-3">
                      {m.checkedByName} {formatDateTime(m.checkedAt)} 盘的{m.note && `：${m.note}`}
                    </p>
                    {m.resolution === 'lost' && <p className="text-[12.5px] font-semibold text-clay">确认丢了：{m.resolveNote}</p>}
                    {m.scrap && m.scrap.status !== 'confirmed' && (
                      <p className="text-[12.5px] text-ink-2">
                        报损 <span className="num">{m.scrap.requestNo}</span>
                        {m.scrap.status === 'submitted' ? ' 等审批' : m.scrap.status === 'returned' ? ` 没批准：${m.scrap.handleNote}` : ' 撤回了'}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {m.resolution === 'lost' && (
                      <Link to={`/erp/assets?asset=${m.assetId}`} className="text-[13px] font-semibold text-lake underline-offset-2 hover:underline">
                        看卡片
                      </Link>
                    )}
                    <Button size="sm" variant="secondary" disabled={pending.length > 0} onClick={() => open(m, 'found')}>
                      找到了
                    </Button>
                    {m.scrap?.status !== 'submitted' && (
                      <Button size="sm" variant="ghost" disabled={pending.length > 0} onClick={() => open(m, 'lost')}>
                        {m.resolution === 'lost' ? '重新报损' : '确认丢了'}
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
      <ReasonDialog
        open={!!act}
        title={act?.result === 'found' ? `在哪里找到「${act.row.name}」` : `「${act?.row.name}」确认丢了`}
        description={act?.result === 'found' ? '设备卡片的存放位置会改成这里写的。' : '写一下怎么查的。会开一张报损申请，批准以后卡片才变报废；店主确认的直接报废。'}
        label={act?.result === 'found' ? '在哪里（最多 60 个字）' : '怎么查的'}
        confirmLabel={act?.result === 'found' ? '找到了' : '确认丢了'}
        danger={act?.result === 'lost'}
        busy={busy}
        testId="count-resolve"
        onClose={() => setAct(null)}
        onConfirm={async (note) => {
          const { row, result } = act!;
          const r = await send({ url: `/missing/${row.id}/resolve`, body: { result, note }, summary: `${result === 'found' ? '找到' : '确认丢了'} ${row.assetNo}` });
          setAct(null);
          if (r.ok) toast({ tone: 'success', title: result === 'found' ? '记下了，卡片位置已改' : '记下了，已报损' });
        }}
      />
    </ErpPage>
  );
}
