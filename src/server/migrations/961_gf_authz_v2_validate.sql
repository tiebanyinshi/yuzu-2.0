-- yuzu:no-transaction
-- 业财法 V2.0 第 1 批接 960：角色授权的部门外键、岗位与有效期的 CHECK、额度台账池的 CHECK 单独 VALIDATE
-- （不在事务里跑：960 先提交；校验只拿 SHARE UPDATE EXCLUSIVE，不挡读写）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束，不改数据（升级时新列都是空值或默认值）。回滚：docs/rollback/961_gf_authz_v2_validate.down.sql。
ALTER TABLE gf_role_members VALIDATE CONSTRAINT gf_role_members_department_id_fkey;
ALTER TABLE gf_role_members VALIDATE CONSTRAINT gf_role_members_position_check;
ALTER TABLE gf_role_members VALIDATE CONSTRAINT gf_role_members_valid_range;
ALTER TABLE gf_quota_ledger VALIDATE CONSTRAINT gf_quota_ledger_pool_check;
