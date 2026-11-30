// 员工小程序的开关（docs/STAFF_MP.md 第 8.3 节，SP12）：存在 settings 的 staffmp 一项，默认开（docs/CONVENTIONS.md 第 1 节）。
//   · enabled：整个员工小程序。关了以后员工小程序端口上除了「info」都回「暂停使用」，已登录的也用不了；端口开不开另看 STAFFMP_PORT。
// 过渡期的「柚子饭堂的账号也能登录」（canteenLogin）第 4 批随饭堂账号停用一起去掉（员工小程序 1.8.2）：库里存着的旧值不再读。
// 保存时只改给了的那一项（合并），不把同一项里别的值冲掉。

import type { Db } from '../../db';

export interface StaffMpSettings {
  enabled: boolean;
}

export async function loadStaffMpSettings(db: Db): Promise<StaffMpSettings> {
  const [row] = await db<{ value: { enabled?: unknown } | null }[]>`SELECT value FROM settings WHERE key = 'staffmp'`;
  return { enabled: row?.value?.enabled !== false };
}

export async function loadStaffMpEnabled(db: Db): Promise<boolean> {
  return (await loadStaffMpSettings(db)).enabled;
}

/** 只改给了的开关；没有这一项时按默认（开）补齐 */
export async function saveStaffMpSettings(db: Db, patch: Partial<StaffMpSettings>, staffId: number): Promise<StaffMpSettings> {
  const value: Partial<StaffMpSettings> = {};
  if (patch.enabled !== undefined) value.enabled = patch.enabled;
  const [row] = await db<{ value: { enabled?: unknown } }[]>`
    INSERT INTO settings (key, value, updated_by) VALUES ('staffmp', ${db.json(value)}, ${staffId})
    ON CONFLICT (key) DO UPDATE SET value = coalesce(settings.value, '{}'::jsonb) || EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by
    RETURNING value`;
  return { enabled: row?.value?.enabled !== false };
}
