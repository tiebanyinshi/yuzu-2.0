import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import type { PettyQuotaView } from '@shared/govflow-petty';
import { Money } from '../../components/Money';
import { Button, Card, Field, Options, Select } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';

interface Weeks {
  departments: { id: number; name: string; oversee: boolean; propose: boolean }[];
  weeks: string[];
  rows: { snapshot: PettyQuotaView; sent: number | null; seen: number | null; received: boolean; readAt: string | null }[];
}

export function useQuotaWeeks() {
  const [params, setParams] = useSearchParams();
  const { staff, store } = useSession();
  const week = params.get('week') ?? '';
  const dept = params.get('dept') ?? '';
  const change = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };
  const q = useQuery({
    queryKey: ['gf', 'petty-weeks', staff.id, store.id, week],
    queryFn: () => api.get<Weeks>('/api/gf/petty/weeks' + (week ? '?week=' + encodeURIComponent(week) : '')),
  });
  const rows = q.data?.rows.filter((r) => !dept || String(r.snapshot.departmentId) === dept);
  const panel = (
    <Card className="space-y-3 p-4 text-[14px]" data-testid="gf-petty-weeks">
      <div className="flex flex-wrap items-end gap-3">
        <div className="grow">
          <h2 className="font-semibold text-ink">备用金额度周公示</h2>
          <p className="text-[13px] text-ink-2">金额按公示日保存，后续验收和冲抵不改历史。</p>
        </div>
        <Field label="公示周" htmlFor="gf-week">
          <Select id="gf-week" value={week} onChange={(e) => change('week', e.target.value)}>
            <option value="">最新一期</option>
            <Options of={q.data?.weeks} label={(w) => `${w} 起`} />
          </Select>
        </Field>
        <Field label="部门范围" htmlFor="gf-week-dept">
          <Select id="gf-week-dept" value={dept} onChange={(e) => change('dept', e.target.value)}>
            <option value="">全部可见部门</option>
            <Options of={q.data?.departments} />
          </Select>
        </Field>
      </div>
      {q.isPending ? (
        <p role="status">正在读取公示…</p>
      ) : q.isError ? (
        <p role="alert">
          {errorMessage(q.error)} <Button onClick={() => q.refetch()}>重试</Button>{' '}
          <Button variant="ghost" onClick={() => change('week', '')}>
            回到最新一期
          </Button>
        </p>
      ) : !rows?.length ? (
        <p>
          当前范围尚无可回看的公示。
          {dept && (
            <Button variant="ghost" onClick={() => change('dept', '')}>
              查看全部可见部门
            </Button>
          )}
        </p>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {rows.map(({ snapshot: s, sent, seen, received, readAt }) => (
            <section key={s.departmentId} className="space-y-2 rounded-md bg-paper-2 p-3">
              <h3 className="font-semibold">
                {s.departmentName} · {s.day} {s.warn && <span className="text-clay">达到 {s.warn}% 预警线</span>}
              </h3>
              <p>
                当日可用 <Money cents={s.dayRemaining} className="text-[16px]" /> ／ 当月可用 <Money cents={s.monthRemaining} className="text-[16px]" />
              </p>
              <p>
                当日额度 <Money cents={s.dailyLimit} />
                ，已用 <Money cents={s.dayUsed} />
                ，冻结 <Money cents={s.dayFrozen} />
              </p>
              <p>
                当月额度 <Money cents={s.monthlyLimit} />
                ，已用 <Money cents={s.monthUsed} />
                ，冻结 <Money cents={s.monthFrozen} />
              </p>
              <p>
                当日待批 <Money cents={s.pendingDay} />
                ，缺口 <Money cents={s.pendingGapDay} />
                ，专项 <Money cents={s.specialDay} />
              </p>
              <p>
                当月专项 <Money cents={s.specialMonth} /> · 逾期 {s.overdue} 笔 · 疑似拆单 {s.splitSuspects} 笔
              </p>
              {s.nextMonth && (
                <p>
                  下月已核定日额 <Money cents={s.nextMonth.dailyLimit} />
                  ，月额 <Money cents={s.nextMonth.monthlyLimit} />
                </p>
              )}
              <p className="text-[13px] text-ink-2">{sent !== null ? `站内信已发 ${sent} 人 · 已读 ${seen} 人` : received ? (readAt ? '站内信已读' : '站内信已发给我') : '历史公示'}</p>
            </section>
          ))}
        </div>
      )}
    </Card>
  );
  return { panel, departments: q.isError ? [] : (q.data?.departments ?? []), staffId: staff.id, storeId: store.id };
}
