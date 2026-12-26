// 技师手机端设置与通知接收人查询（docs/TECH_MOBILE.md）。
// 设置存在全公司 settings 表的 tech_mobile_settings 项（锁顺序沿用 rule-settings 的 lockSettings）。

import { DEFAULT_TECH_MOBILE_SETTINGS, normalizeTechMobileSettings, type TechMobileSettings } from '@shared/tech-mobile';
import type { Permission } from '@shared/permissions';
import type { Db, Tx } from '../../db';
import { lockSettings } from '../../lib/rule-settings';
import { currentStoreId } from '../../lib/store-context';
import { NOT_EMPLOYEE_ROLES, onDuty } from '../oa';
import { settingRow, upsertSetting } from '../../lib/store-settings';

export const TECH_MOBILE_SETTINGS_KEY = 'tech_mobile_settings';

export async function loadTechMobileSettings(db: Db): Promise<TechMobileSettings> {
  const row = await settingRow<Partial<TechMobileSettings>>(db, TECH_MOBILE_SETTINGS_KEY);
  return normalizeTechMobileSettings(row?.value ?? DEFAULT_TECH_MOBILE_SETTINGS);
}

export async function saveTechMobileSettings(tx: Tx, patch: Partial<TechMobileSettings>, staffId: number): Promise<TechMobileSettings> {
  await lockSettings(tx);
  const cur = await loadTechMobileSettings(tx);
  const next = normalizeTechMobileSettings({ ...cur, ...patch });
  await upsertSetting(tx, TECH_MOBILE_SETTINGS_KEY, next, staffId);
  return next;
}

/**
 * 找本店拥有某项权限（或总裁 / 超级管理员）的在职员工编号（发通知用：换机审批通知保健部/人事负责人，预约回执通知钟房负责人）。
 * 按岗位建议权限、旧岗位（owner / store_manager）与门店范围筛选，只读不加锁。
 */
export async function storeRecipientsFor(db: Db, storeId: number, perm: Permission): Promise<number[]> {
  const rows = await db<{ id: number }[]>`
    SELECT DISTINCT s.id
    FROM staff s
    LEFT JOIN staff_profiles p ON p.staff_id = s.id
    WHERE ${onDuty(db)}
      AND s.role <> ALL(${NOT_EMPLOYEE_ROLES})
      AND (
        s.role = 'owner'
        OR s.position IN ('president', 'tech.lead', 'tech.staff')
        OR (
          EXISTS (SELECT 1 FROM staff_stores ss WHERE ss.staff_id = s.id AND ss.store_id = ${storeId})
          AND (
            s.role = 'store_manager'
            OR EXISTS (SELECT 1 FROM position_suggestions ps WHERE ps.position_key = s.position AND ps.permission = ${perm})
          )
        )
      )
    ORDER BY s.id`;
  return rows.map((r) => Number(r.id));
}

/** 查门店名（技师手机端首页展示） */
export async function storeNameOf(db: Db, storeId = currentStoreId()): Promise<string> {
  const [row] = await db<{ name: string }[]>`SELECT name FROM stores WHERE id = ${storeId}`;
  return row?.name ?? '';
}
