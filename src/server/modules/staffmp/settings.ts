// 员工小程序的开关（docs/STAFF_MP.md 第 8.3 节，SP12）：存在 settings 的 staffmp 一项，默认开（docs/CONVENTIONS.md 第 1 节）。
//   · enabled：整个员工小程序。关了以后员工小程序端口上除了「info」都回「暂停使用」，已登录的也用不了；端口开不开另看 STAFFMP_PORT；
//   · canteenLogin：柚子饭堂的账号也能登录（过渡期，店主 2026-11-29，docs/ACCOUNT_UNIFY.md 第 4 节，UA1）。
//     关了以后登录只认 WCP 账号，用饭堂账号登录发出的「饭堂身份」会话下一次请求就进不来（用饭堂密码登进 WCP 账号的照旧，那就是 WCP 的会话）。
// 两个开关存在同一项里：保存时只改给了的那一个（合并），不把另一个冲掉。

import type { Db } from '../../db';

export interface StaffMpSettings {
  enabled: boolean;
  canteenLogin: boolean;
}

export async function loadStaffMpSettings(db: Db): Promise<StaffMpSettings> {
  const [row] = await db<{ value: { enabled?: unknown; canteenLogin?: unknown } | null }[]>`SELECT value FROM settings WHERE key = 'staffmp'`;
  return { enabled: row?.value?.enabled !== false, canteenLogin: row?.value?.canteenLogin !== false };
}

export async function loadStaffMpEnabled(db: Db): Promise<boolean> {
  return (await loadStaffMpSettings(db)).enabled;
}

/** 只改给了的开关；没有这一项时按默认（都开）补齐另一个 */
export async function saveStaffMpSettings(db: Db, patch: Partial<StaffMpSettings>, staffId: number): Promise<StaffMpSettings> {
  const value: Partial<StaffMpSettings> = {};
  if (patch.enabled !== undefined) value.enabled = patch.enabled;
  if (patch.canteenLogin !== undefined) value.canteenLogin = patch.canteenLogin;
  const [row] = await db<{ value: { enabled?: unknown; canteenLogin?: unknown } }[]>`
    INSERT INTO settings (key, value, updated_by) VALUES ('staffmp', ${db.json(value)}, ${staffId})
    ON CONFLICT (key) DO UPDATE SET value = coalesce(settings.value, '{}'::jsonb) || EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by
    RETURNING value`;
  return { enabled: row?.value?.enabled !== false, canteenLogin: row?.value?.canteenLogin !== false };
}
