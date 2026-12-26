// 部门入库的登记清单（docs/DEPT_ASSETS.md 第 6.2 节）：部门在 /erp/dept-inbound 看自己的，库管、采购在「库存 → 部门入库」看全店的。

import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import { errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { Button, Notice, Segmented, Select, Skeleton } from '../../components/ui';
import { useDeptMeta } from '../dept-stock/queries';
import { ErpPage } from '../erp/ErpHome';
import { InboundList } from './InboundList';
import { InboundSheet } from './InboundSheet';

function useOpenInbound() {
  const [params, setParams] = useSearchParams();
  const open = (next: number | null) => {
    const p = new URLSearchParams(params);
    if (next) p.set('in', String(next));
    else p.delete('in');
    setParams(p, { replace: true });
  };
  return { id: Number(params.get('in')) || null, open, params, setParams };
}

export function DeptInboundPage() {
  const session = useSession();
  const meta = useDeptMeta();
  const { id, open, params, setParams } = useOpenInbound();
  const departments = meta.data?.departments ?? [];
  const deptId = Number(params.get('dept')) || meta.data?.myDepartmentId || departments[0]?.id;
  const dept = departments.find((d) => d.id === deptId);
  const mine = !!dept && !!meta.data?.canOperate && (session.staff.role === 'owner' || dept.id === meta.data.myDepartmentId);
  return (
    <ErpPage
      title={dept ? `${dept.name} · 入库` : '部门入库'}
      description={
        dept && (
          <Link to={`/erp/dept-assets?dept=${dept.id}`} className="tap relative inline-flex items-center gap-1 font-semibold text-pine hover:underline">
            <ArrowLeft className="size-4" />
            回部门资产
          </Link>
        )
      }
      actions={
        mine ? (
          <div className="flex w-full gap-2 sm:w-auto">
            <Link to={`/erp/dept-inbound/new/direct?dept=${dept.id}`} className="flex-1 sm:flex-none" data-testid="inbound-new-direct">
              <Button variant="secondary" className="w-full">
                直接送到部门的
              </Button>
            </Link>
            <Link to={`/erp/dept-inbound/new/self?dept=${dept.id}`} className="flex-1 sm:flex-none" data-testid="inbound-new-self">
              <Button variant="primary" className="w-full">
                自己买的
              </Button>
            </Link>
          </div>
        ) : undefined
      }
    >
      {meta.isPending ? (
        <Skeleton className="h-64" />
      ) : meta.error ? (
        <Notice tone="error" title={errorMessage(meta.error)} />
      ) : !dept ? (
        <Notice tone="warning" title="你的员工档案里还没有所属部门">
          请店主在「后台 → 员工」里设置，之后才能登记入库。
        </Notice>
      ) : (
        <div className="max-w-4xl space-y-3" data-testid="dept-inbound-page">
          <ErpPendingPanel types={['dept_inbound']} />
          {departments.length > 1 && (
            <Select aria-label="部门" value={dept.id} onChange={(e) => setParams({ dept: e.target.value }, { replace: true })} fullWidth={false} className="w-40">
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          )}
          <InboundList filter={{ departmentId: dept.id }} empty={{ title: '还没有登记过', description: '没经过总仓、直接到部门的东西在这里登记，库管签字后才算进本部门库存。' }} onOpen={open} />
        </div>
      )}
      <InboundSheet id={id} onClose={() => open(null)} />
    </ErpPage>
  );
}

type Filter = 'submitted' | 'missing' | 'all';

/** 库存 → 部门入库 */
export function KeeperInboundTab() {
  const { id, open } = useOpenInbound();
  const [params] = useSearchParams();
  const [filter, setFilter] = useState<Filter>(params.get('view') === 'missing' ? 'missing' : 'submitted');
  return (
    <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 py-4 md:px-7" data-testid="keeper-inbounds">
      <div className="max-w-4xl space-y-3">
        <ErpPendingPanel types={['dept_inbound']} />
        <Segmented<Filter>
          size="sm"
          ariaLabel="部门入库筛选"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'submitted', label: '没办完的' },
            { value: 'missing', label: '等建物料' },
            { value: 'all', label: '全部' },
          ]}
        />
        <InboundList
          filter={filter === 'submitted' ? { status: 'submitted' } : filter === 'missing' ? { missing: true } : {}}
          showDept
          empty={{ title: filter === 'all' ? '还没有部门登记过' : filter === 'missing' ? '没有等建物料的' : '没有等签字的' }}
          onOpen={open}
        />
      </div>
      <InboundSheet id={id} onClose={() => open(null)} />
    </div>
  );
}
