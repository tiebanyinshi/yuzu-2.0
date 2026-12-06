// 补卡单的说明（员工小程序 1.16.0，考勤 AT5，店主 2026-12-06，主线 #253）。纯函数、不碰 wx：根目录用例要直接引它，
// 照抄 src/shared/oa-approval.ts 的 derivedText（小程序只能 import type 主线 src/shared），tests/staffmp-attendance.test.ts 核对一字不差。

/** 补上班卡、原上班卡打在下班时段（忘打上班卡）的说明；没有 lateInAt 的为 null */
export function makeupDerived(form: Record<string, unknown>): string | null {
  return typeof form.lateInAt === 'string' ? `原上班卡 ${form.lateInAt} 打在下班时段（忘打上班卡），按上班时间补一张` : null;
}
