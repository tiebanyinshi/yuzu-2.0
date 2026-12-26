// 费用报销、备用金平账、采购台账顶上同一条筛选：起止日期、部门、经办人。

import { useSession } from '../../lib/session';
import { Input, Select } from '../../components/ui';
import { RowOptions } from '../inventory/formParts';
import { useDepartments } from '../inventory/queries';
import { useHandlers } from './queries';

/** 直接当查询、导出的参数用：没选的是 undefined */
export type ExpenseFilters = { from: string; to: string; departmentId?: string; handlerId?: string };

/** 起止两个日期，最晚到今天；label 是第一格上面写的字 */
export function DateRangeFields<R extends { from: string; to: string }>({ value, onChange, label = '从', testId }: { value: R; onChange: (v: R) => void; label?: string; testId?: string }) {
  const today = useSession().calendarToday;
  return (
    <>
      <label className="flex flex-col gap-1 text-[12.5px] font-semibold text-ink-3">
        {label}
        <Input type="date" fullWidth={false} value={value.from} max={value.to} onChange={(e) => onChange({ ...value, from: e.target.value })} className="h-9 w-40" data-testid={testId} />
      </label>
      <label className="flex flex-col gap-1 text-[12.5px] font-semibold text-ink-3">
        到
        <Input type="date" fullWidth={false} value={value.to} max={today} onChange={(e) => onChange({ ...value, to: e.target.value })} className="h-9 w-40" />
      </label>
    </>
  );
}

export function ExpenseFilterFields({ value, onChange, label }: { value: ExpenseFilters; onChange: (v: ExpenseFilters) => void; label?: string }) {
  const departments = useDepartments();
  const handlers = useHandlers();
  return (
    <>
      <DateRangeFields value={value} onChange={onChange} label={label} />
      <Select fullWidth={false} aria-label="部门" value={value.departmentId ?? ''} onChange={(e) => onChange({ ...value, departmentId: e.target.value || undefined })} className="h-9 w-36">
        <option value="">全部部门</option>
        <RowOptions rows={departments.data} />
      </Select>
      <Select fullWidth={false} aria-label="经办人" value={value.handlerId ?? ''} onChange={(e) => onChange({ ...value, handlerId: e.target.value || undefined })} className="h-9 w-36">
        <option value="">全部经办人</option>
        <RowOptions rows={handlers.data} />
      </Select>
    </>
  );
}
