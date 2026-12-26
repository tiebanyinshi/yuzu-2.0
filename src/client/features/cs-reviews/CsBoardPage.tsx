// 差评公示（全店员工查看与部门负责人回复整改页，docs/CS_REVIEWS.md）：
// 全店员工可在汤崎 WCP 员工小程序或通过门户通知铃铛打开此页；涉及部门负责人回复整改后自动更新抄送、通知与消息状态。

import { useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { CS_STATUS_LABELS, type CsRankRange } from '@shared/cs-reviews';
import { ApiError } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useBusinessToday } from '../../lib/revenue';
import { PageHeader } from '../../components/AppShell';
import { LoadFailed } from '../../components/LoadFailed';
import { Notice, Segmented } from '../../components/ui';
import { CsPendingPanel, useCsDepartments, useCsMe, useCsRefresh } from './csApi';
import { CsActivityFeed } from './csActivity';
import { CsDetailSheet, CsFilterBar, CsTable, defaultFilter, useCsList } from './csParts';
import { CsPodium } from './csPodium';

type View = 'mine' | 'all';

export function CsBoardPage() {
  const today = useBusinessToday();
  const me = useCsMe();
  const closed = me.error instanceof ApiError && me.error.code === 'CS_REVIEWS_CLOSED';
  const depts = useCsDepartments();
  const refresh = useCsRefresh();
  const [params, setParams] = useSearchParams();
  const openId = Number(params.get('review')) || null;
  const setOpen = (id: number | null) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (id) n.set('review', String(id));
        else n.delete('review');
        return n;
      },
      { replace: true },
    );

  const myDepts = useMemo(() => {
    const m = me.data;
    if (!m) return [];
    const keys = m.headOf.length ? m.headOf : m.deptKey ? [m.deptKey] : [];
    return (depts.data ?? []).filter((d) => keys.includes(d.key));
  }, [me.data, depts.data]);
  const [view, setView] = useState<View | null>(null);
  const shownView: View = view ?? (myDepts.length ? 'mine' : 'all');
  const [filter, setFilter] = useState(() => defaultFilter(today));
  const [mineDept, setMineDept] = useState('');
  const [rankRange, setRankRange] = useState<CsRankRange>('month');
  const [barKey, setBarKey] = useState(0);
  const table = useRef<HTMLDivElement>(null);
  const pickDept = (deptKey: string, dates: { from: string; to: string }) => {
    setView('all');
    setFilter({ ...defaultFilter(today), ...dates, dept: deptKey });
    setBarKey((k) => k + 1);
    table.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const dept = shownView === 'mine' ? mineDept || myDepts[0]?.key || '' : filter.dept;
  const effective = { ...filter, dept };
  const list = useCsList(effective, !!me.data && !closed && (shownView === 'all' || !!dept));
  useLivePoll(async () => void (await refresh()), [refresh], { intervalMs: 60_000 });

  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
  const waiting = shownView === 'mine' ? rows.filter((r) => r.myNeedsReply) : [];
  const late = waiting.filter((r) => r.replyOverdue);

  return (
    <div className="flex flex-col gap-5 px-4 py-5 sm:px-8 sm:py-7">
      <PageHeader title="差评公示" subtitle="各部门差评实时同步至汤崎 WCP 员工小程序；部门负责人及被抄送员工提交部门回复后自动抄送回大客户部审核" />
      <CsPendingPanel />
      {closed ? (
        <Notice tone="warning" title="差评公示应用当前已关闭" data-testid="cs-board-closed">
          管理员已在 WCP 应用工作台关闭「差评公示」，暂不支持查看与回复；需要恢复请联系管理员在「WCP → 应用工作台 → 差评公示 → 设置」中开启。
        </Notice>
      ) : me.error && !me.data ? (
        <LoadFailed title="没有取到你的部门" onRetry={() => void me.refetch()} retrying={me.isFetching} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            {myDepts.length > 0 && (
              <Segmented<View>
                ariaLabel="看哪些差评"
                value={shownView}
                onChange={setView}
                options={[
                  { value: 'mine', label: myDepts.length > 1 ? '我管的部门' : `本部门（${myDepts[0]!.name}）` },
                  { value: 'all', label: '全店' },
                ]}
              />
            )}
            {shownView === 'mine' && myDepts.length > 1 && (
              <Segmented ariaLabel="哪个部门" size="sm" value={dept} onChange={setMineDept} options={myDepts.map((d) => ({ value: d.key, label: d.name }))} />
            )}
          </div>
          {waiting.length > 0 && (
            <Notice tone={late.length ? 'error' : 'warning'} title={`有 ${waiting.length} 条差评等你提交部门回复${late.length ? `，其中 ${late.length} 条已过反馈时限` : ''}`}>
              点开差评填写部门回复并可勾选涉及部门员工，提交后自动抄送回大客户部审核。标红的是超时的。
            </Notice>
          )}
          <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <CsPodium range={rankRange} onRange={setRankRange} onPick={pickDept} />
            <CsActivityFeed onOpen={setOpen} />
          </div>
          <div ref={table} className="flex scroll-mt-4 flex-col gap-4">
            <CsFilterBar key={barKey} filter={filter} onChange={setFilter} today={today} depts={depts.data ?? []} hideDept={shownView === 'mine'} />
            <CsTable
              q={list}
              onOpen={(r) => setOpen(r.id)}
              empty={filter.status === 'all' ? '这个范围里没有差评' : `这个范围里没有「${filter.status === 'open' ? '没闭环' : CS_STATUS_LABELS[filter.status]}」的差评`}
            />
          </div>
        </>
      )}
      {!closed && <CsDetailSheet id={openId} onClose={() => setOpen(null)} />}
    </div>
  );
}
