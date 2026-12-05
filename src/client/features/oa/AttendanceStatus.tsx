// 一条考勤结果的徽标与异常（后台「考勤结果」与员工「我的考勤」共用）：结果、OA-13 的请假 / 出差覆盖、迟到早退缺卡。
// 8.3.66（店主 2026-12-05）：异常分颜色——迟到黄、早退橙、缺卡与旷工红、正常绿（attendanceIssueTags / punchTag）。

import { attendanceIssueTags, attendanceTone, ATTENDANCE_COVER_LABELS, ATTENDANCE_STATUS_LABELS, punchTag, type AttendanceDailyRow, type OaPunch } from '@shared/oa';
import { Badge } from '../../components/ui';

export function AttendanceStatus({ row }: { row: AttendanceDailyRow }) {
  // 整天请假、出差的徽标就是覆盖本身；半天请假另外标一个
  const half = row.cover === 'leave_am' || row.cover === 'leave_pm';
  return (
    <>
      <Badge tone={attendanceTone(row.status)}>{ATTENDANCE_STATUS_LABELS[row.status]}</Badge>
      {half && <Badge tone="lake">{ATTENDANCE_COVER_LABELS[row.cover!]}</Badge>}
      {attendanceIssueTags(row)
        .filter((t) => t.text !== '旷工')
        .map((t) => (
          <Badge key={t.text} tone={t.tone}>
            {t.text}
          </Badge>
        ))}
    </>
  );
}

/** 一次打卡：正常上班 / 迟到 / 正常下班 / 早退 / 休息日打卡，分颜色 */
export function PunchTag({ punch }: { punch: Pick<OaPunch, 'kind' | 'lateMinutes' | 'earlyMinutes'> }) {
  const t = punchTag(punch);
  return <Badge tone={t.tone}>{t.text}</Badge>;
}
