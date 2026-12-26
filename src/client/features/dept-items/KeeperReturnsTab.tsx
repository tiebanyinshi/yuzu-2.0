// 库存 → 部门退库（docs/DEPT_ITEMS.md 第 3 节）：库管在这里收部门退回来的东西。

import { useState } from 'react';
import { Segmented } from '../../components/ui';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { ReturnList, ReturnSheet } from './DeptReturns';
import { useUrlPatch } from '../inventory/listParts';

export function KeeperReturnsTab() {
  const [params, patch] = useUrlPatch();
  const [filter, setFilter] = useState<'submitted' | 'all'>('submitted');
  const id = Number(params.get('ret')) || null;
  const open = (next: number | null) => patch({ ret: next ? String(next) : null });
  return (
    <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 py-4 md:px-7" data-testid="keeper-returns">
      <div className="max-w-4xl space-y-3">
        <ErpPendingPanel types={['dept_return']} />
        <Segmented
          size="sm"
          ariaLabel="退库筛选"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'submitted', label: '等收货' },
            { value: 'all', label: '全部' },
          ]}
        />
        <ReturnList filter={filter === 'submitted' ? { status: 'submitted' } : {}} showDept empty={{ title: filter === 'submitted' ? '没有等收货的退库' : '还没有部门退过库' }} onOpen={open} />
      </div>
      <ReturnSheet id={id} onClose={() => open(null)} />
    </div>
  );
}
