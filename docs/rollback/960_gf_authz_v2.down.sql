-- 回滚 960_gf_authz_v2.sql（业财法 V2.0 第 1 批：角色授权的部门 / 岗位 / 有效期，备用金台账的普通 / 专项两池）。
-- 先停服务、先备份；只在回到这一版以前的版本时执行。先回滚 961。
-- 已经按部门、岗位、有效期限定的授权会变回「不限」：回滚前先在「业财法 → 角色映射」里撤销这些限定的授权，否则中止。
-- 专项特批池的台账行回滚后会算进普通额度（回到升级前的口径）。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM gf_role_members WHERE revoked_at IS NULL AND (department_id IS NOT NULL OR position IS NOT NULL OR valid_from IS NOT NULL OR valid_until IS NOT NULL)) THEN
    RAISE EXCEPTION '还有在用的按部门 / 岗位 / 有效期限定的角色授权：先撤销再回滚';
  END IF;
  IF EXISTS (SELECT 1 FROM gf_role_members WHERE revoked_at IS NULL GROUP BY role, staff_id, coalesce(entity_id, 0) HAVING count(*) > 1) THEN
    RAISE EXCEPTION '同一角色同一人有多条在用授权（按部门分授）：先撤销到一条再回滚';
  END IF;
END $$;
DROP INDEX IF EXISTS gf_role_members_active_uq;
CREATE UNIQUE INDEX gf_role_members_active_uq ON gf_role_members (role, staff_id, coalesce(entity_id, 0)) WHERE revoked_at IS NULL;
DROP INDEX IF EXISTS gf_role_members_department_id_fk_idx;
ALTER TABLE gf_role_members DROP CONSTRAINT IF EXISTS gf_role_members_department_id_fkey;
ALTER TABLE gf_role_members DROP CONSTRAINT IF EXISTS gf_role_members_position_check;
ALTER TABLE gf_role_members DROP CONSTRAINT IF EXISTS gf_role_members_valid_range;
ALTER TABLE gf_role_members DROP COLUMN IF EXISTS department_id, DROP COLUMN IF EXISTS position, DROP COLUMN IF EXISTS valid_from, DROP COLUMN IF EXISTS valid_until;
ALTER TABLE gf_quota_ledger DROP CONSTRAINT IF EXISTS gf_quota_ledger_pool_check;
ALTER TABLE gf_quota_ledger DROP COLUMN IF EXISTS pool;
DELETE FROM schema_migrations WHERE version = '960_gf_authz_v2.sql';
COMMIT;
