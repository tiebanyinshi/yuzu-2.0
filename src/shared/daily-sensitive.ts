// 敏感操作日报谁能看（8.3.52，店主 2026-12-04「日报也你注意下权限，目前只有总经办及以上还有技术支持部能看」；
// docs/CASHIER_V8326.md 第 35 节、PENDING_DECISIONS CQ8）。前后端、员工小程序共用一份口径：
//   · 收日报通知、看日报通知、查日报接口（GET /api/oa/daily-sensitive）都按它；
//   · 总裁、总经办成员、技术支持部（负责人与成员）与店主账号；店总、各部门负责人、店员都不行；
//   · 服务端另外要求在职、不是系统账号（SQL 里看 staff 表）。

/** 能看日报的岗位：总裁、总经办、技术支持部 */
export const DAILY_SENSITIVE_POSITIONS = ['president', 'gmo', 'tech.lead', 'tech.staff'] as const;

/** 能不能看敏感操作日报（只看账号类型与岗位；在职、非系统账号另看） */
export function canSeeDailySensitive(role: string, position: string | null | undefined): boolean {
  return role === 'owner' || (!!position && (DAILY_SENSITIVE_POSITIONS as readonly string[]).includes(position));
}

/** 没权限时的提示 */
export const DAILY_SENSITIVE_FORBIDDEN = '敏感操作日报只有总经办及以上、技术支持部能看';

/** 日报接口最多往前查几天 */
export const DAILY_SENSITIVE_MAX_DAYS = 92;
/** 按天列笔数一次最多几天 */
export const DAILY_SENSITIVE_DAYS_LIMIT = 14;

/** 按天列的一行：那天几笔、净额（分） */
export interface DailySensitiveDay {
  date: string;
  count: number;
  amount: number;
}

/** 说明里手写的原因可能带手机号：11 位手机号打码成 138****8000（小程序在手机上看） */
export const maskPhonesInText = (text: string): string => text.replace(/(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g, '$1****$2');
