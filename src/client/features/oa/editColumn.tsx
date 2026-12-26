import type { DataColumn } from '../../components/DataTable';
import { Button } from '../../components/ui';

/** 设置类表格最右边的「编辑」（班次、地点、考勤组、假种、审批模板） */
export const editColumn = <T,>(onEdit: (row: T) => void, testId: (row: T) => string): DataColumn<T> => ({
  key: 'edit',
  header: '',
  align: 'right',
  cell: (row) => (
    <Button size="sm" variant="ghost" onClick={() => onEdit(row)} data-testid={testId(row)}>
      编辑
    </Button>
  ),
});
