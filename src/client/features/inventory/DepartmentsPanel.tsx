// 信息管理 → 部门档案（docs/DEPT_ORG.md，店主 2026-12-26「每一个部门一个小仓」）：部门跟着组织架构走，新建、改名都在组织架构里；
// 这里定主管、看成员、停用不需要小仓的部门。员工食堂是单独的小仓；别的不在组织架构里的标出来，
// 名字起错的归到真正的部门、没用过的删掉（OldDepartment）；停用了的收在下面。

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { Department } from '@shared/inventory';
import { Badge, Button, Select } from '../../components/ui';
import { api } from '../../lib/api';
import { useCan } from '../../lib/session';
import { cn } from '../../lib/utils';
import { DepartmentMemberList } from '../dept-items/DepartmentMembers';
import { RowOptions } from './formParts';
import { OldDepartment } from './OldDepartment';
import { useDepartments, useInvalidateInventory } from './queries';
import { useRun } from './useRun';

export function DepartmentsPanel({ editable }: { editable: boolean }) {
  const departments = useDepartments(true);
  const invalidate = useInvalidateInventory();
  const can = useCan();
  const { run, busy } = useRun({ toastErrors: true });
  // 点开看成员（店主 2026-12-23）：一次只展开一个部门
  const [openId, setOpenId] = useState<number | null>(null);
  const [showStopped, setShowStopped] = useState(false);
  // 部门主管（8.0.17，LC1）：需求单要主管确认时由他确认。名单只有能维护档案的人取得到
  const heads = useQuery({ queryKey: ['inv', 'department-head-options'], queryFn: () => api.get<{ id: number; name: string }[]>('/api/inventory/department-head-options'), enabled: editable });
  const save = (d: Department, change: { active?: boolean; headId?: number | null }) =>
    run(async () => {
      await api.put(`/api/inventory/departments/${d.id}`, { name: d.name, active: d.active, sortOrder: d.sortOrder, ...change });
      await invalidate();
    });
  const active = departments.data?.filter((d) => d.active) ?? [];
  const stopped = departments.data?.filter((d) => !d.active) ?? [];
  const manageOrg = can('hr.org') || can('staff.manage');

  // 2026-12-09《ERP 供应链模块优化》需求 9：名称一栏占满剩下的宽度、长名称自动换行（不截断、不被右边的主管与按钮挤成一列）；
  // 窄屏上主管与操作折到名称下面一行
  const row = (d: Department) => (
    <li
      key={d.id}
      className={cn('grid grid-cols-1 items-center gap-x-3 gap-y-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_11rem_9.5rem]', !d.active && 'opacity-55')}
      data-testid={`department-row-${d.id}`}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 text-[14px] leading-snug font-semibold [overflow-wrap:anywhere] break-words" data-testid="department-name">
          {d.name}
        </span>
        {d.active && d.canteen && <Badge>员工餐用</Badge>}
        {d.active && !d.canteen && d.orgKey === null && <Badge tone="yuzu">不在组织架构里</Badge>}
        {d.head && !d.head.active && <Badge tone="clay">主管已停用</Badge>}
        {!d.active && <Badge>已停用</Badge>}
      </div>
      {editable ? (
        <Select
          value={d.head ? String(d.head.id) : ''}
          disabled={busy}
          onChange={(e) => void save(d, { headId: e.target.value ? Number(e.target.value) : null })}
          className="h-9 w-full text-[13px]"
          aria-label={`${d.name}的主管`}
          data-testid={`department-head-${d.name}`}
        >
          <option value="">没设主管</option>
          {/* 现在的主管停用了、不在名单里：照样列出来，免得一打开就像是没设 */}
          {d.head && !heads.data?.some((h) => h.id === d.head!.id) && (
            <option value={d.head.id}>
              {d.head.name}
              {d.head.active ? '' : '（已停用）'}
            </option>
          )}
          <RowOptions rows={heads.data} />
        </Select>
      ) : (
        <span className="text-[12.5px] text-ink-3">{d.head ? `主管 ${d.head.name}` : '没设主管'}</span>
      )}
      <div className="flex sm:justify-end">
        <Button size="sm" variant="ghost" aria-expanded={openId === d.id} onClick={() => setOpenId(openId === d.id ? null : d.id)} data-testid={`department-members-toggle-${d.id}`}>
          {openId === d.id ? '收起' : '成员'}
        </Button>
        {editable && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save(d, { active: !d.active })} data-testid={`department-active-${d.id}`}>
            {d.active ? '停用' : '启用'}
          </Button>
        )}
      </div>
      {d.active && d.orgHead && (
        <p className="col-span-full flex flex-wrap items-center gap-x-2 text-[12.5px] text-ink-3" data-testid={`department-org-head-${d.id}`}>
          组织架构里的主管是{d.orgHead.name}
          {editable && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save(d, { headId: d.orgHead!.id })}>
              改成{d.orgHead.name}
            </Button>
          )}
        </p>
      )}
      {editable && d.orgKey === null && !d.canteen && <OldDepartment department={d} targets={active.filter((x) => x.orgKey !== null)} />}
      {openId === d.id && (
        <div className="col-span-full">
          <DepartmentMemberList id={d.id} name={d.name} />
        </div>
      )}
    </li>
  );

  return (
    <div className="max-w-3xl" data-testid="departments">
      <p className="mb-2 text-[12.5px] leading-relaxed text-ink-3" data-testid="department-org-hint">
        每个部门一个小仓，部门跟着组织架构走：
        {manageOrg ? (
          <Link to="/admin/org" className="font-semibold text-pine underline underline-offset-2" data-testid="department-org-link">
            到「组织架构」新建、改名
          </Link>
        ) : (
          '新建、改名请在「管理后台 → 组织架构」里做'
        )}
        ，这里和小仓自动跟着变。员工餐的食材单独领到「员工食堂」，不算进出品部的成本。仓库登记领料进部门小仓，部门在「部门资产」签收、耗用、盘点。
      </p>
      <p className="mb-3 text-[12.5px] leading-relaxed text-ink-3" data-testid="department-head-hint">
        部门主管：需求单要主管先确认时（「ERP 设置 →
        采购规则」里定哪些要确认）由他确认，确认以后采购才能审核通过。没设主管的部门不拦。用不着小仓的部门可以停用，停用前要先把它的小仓清空（退回总仓或盘点到 0）。
      </p>
      <div className="overflow-hidden rounded-lg border border-line bg-card shadow-card">
        <div className="hidden grid-cols-[minmax(0,1fr)_11rem_9.5rem] gap-3 border-b border-line bg-paper-2/60 px-4 py-2 text-[12.5px] font-semibold text-ink-3 sm:grid">
          <span>部门</span>
          <span>主管</span>
          <span className="text-right">操作</span>
        </div>
        <ul className="divide-y divide-line/70">{active.map(row)}</ul>
      </div>
      {stopped.length > 0 && (
        <div className="mt-3">
          <Button size="sm" variant="ghost" aria-expanded={showStopped} onClick={() => setShowStopped(!showStopped)} data-testid="department-stopped-toggle">
            {showStopped ? '收起已停用的' : `看已停用的 ${stopped.length} 个`}
          </Button>
          {showStopped && <ul className="mt-2 divide-y divide-line/70 overflow-hidden rounded-lg border border-line bg-card shadow-card">{stopped.map(row)}</ul>}
        </div>
      )}
    </div>
  );
}
