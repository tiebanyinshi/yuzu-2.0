// 差评公示（店主 2026-12-09，KF3）：全店员工都能看；部门负责人收到抄送后从通知点进来，看本部门的差评、回复整改（KF5），
// 过了反馈时限还没回复、没闭环超过 48 小时的整行标红（KF9）。打开一条差评就算负责人看过（KF10）。

import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { CS_STATUS_LABELS } from '@shared/cs-reviews';
import { useLivePoll } from '../../lib/livePoll';
import { useBusinessToday } from '../../lib/revenue';
import { PageHeader } from '../../components/AppShell';
import { LoadFailed } from '../../components/LoadFailed';
import { Notice, Segmented } from '../../components/ui';
import { CsPendingPanel, useCsDepartments, useCsMe, useCsRefresh } from './csApi';
import { CsDetailSheet, CsFilterBar, CsTable, defaultFilter, useCsList } from './csParts';

type View = 'mine' | 'all';

export function CsBoardPage() {
  const today = useBusinessToday();
  const me = useCsMe();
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

  // 本部门：负责人看自己管的部门（管几个的看第一个，可在筛选里换），员工看自己所在的部门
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
  const dept = shownView === 'mine' ? mineDept || myDepts[0]?.key || '' : filter.dept;
  const effective = { ...filter, dept };
  const list = useCsList(effective, !!me.data && (shownView === 'all' || !!dept));
  // 每分钟刷一次：客服部的评查、别的负责人的回复
  useLivePoll(async () => void (await refresh()), [refresh], { intervalMs: 60_000 });

  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
  const headOfShown = !!me.data?.headOf.includes(dept);
  const waiting = shownView === 'mine' && headOfShown ? rows.filter((r) => r.needsReply) : [];
  const late = waiting.filter((r) => r.replyOverdue);

  return (
    <div className="flex flex-col gap-5 px-4 py-5 sm:px-8 sm:py-7">
      <PageHeader title="差评公示" subtitle="各部门的差评与评查结果，全店员工都能看；部门负责人在这里回复整改" />
      <CsPendingPanel />
      {me.error && !me.data ? (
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
            <Notice tone={late.length ? 'error' : 'warning'} title={`有 ${waiting.length} 条差评等你回复整改${late.length ? `，其中 ${late.length} 条已过反馈时限` : ''}`}>
              点开差评填写整改措施，回复会回到客服部复核。标红的是超时的。
            </Notice>
          )}
          <CsFilterBar filter={filter} onChange={setFilter} depts={depts.data ?? []} hideDept={shownView === 'mine'} />
          <CsTable
            q={list}
            onOpen={(r) => setOpen(r.id)}
            empty={filter.status === 'all' ? '这个范围里没有差评' : `这个范围里没有「${filter.status === 'open' ? '没闭环' : CS_STATUS_LABELS[filter.status]}」的差评`}
          />
        </>
      )}
      <CsDetailSheet id={openId} onClose={() => setOpen(null)} />
    </div>
  );
}
