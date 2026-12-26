import { Input, Options, Select } from '../../components/ui';

/** 考勤的两张日表（打卡记录、考勤结果）上面的筛选：业务日期、考勤组（没有考勤组时只有日期） */
export function AttendanceDayFilter({
  date,
  onDate,
  groups,
  groupId,
  onGroup,
  testId,
}: {
  date: string;
  onDate: (date: string) => void;
  groups: readonly { id: number; name: string }[] | undefined;
  groupId: number | null;
  onGroup: (id: number | null) => void;
  testId: string;
}) {
  return (
    <>
      <Input type="date" value={date} onChange={(e) => e.target.value && onDate(e.target.value)} fullWidth={false} className="w-44" aria-label="业务日期" data-testid={testId} />
      {groups && groups.length > 0 && (
        <Select value={groupId ?? ''} onChange={(e) => onGroup(e.target.value ? Number(e.target.value) : null)} fullWidth={false} className="w-44" aria-label="考勤组">
          <option value="">全部考勤组</option>
          <Options of={groups} />
        </Select>
      )}
    </>
  );
}
