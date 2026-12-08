-- 业财法 V2.0 第 1 批（店主 2026-12-08 交《Yuzu ERP 与 OA 开发需求》第三章第 1 批 A、B，设计见 docs/GF_V2_BATCH1.md）：
--   · 角色授权按 主体、部门、岗位、期限 解析（问题 1）：gf_role_members 加
--       department_id（空 = 所有部门；有值的只管这个费用承担部门的单）、
--       position（空 = 不看岗位；有值的只在这个人现在的岗位 staff.position 等于它时有效，换了岗位自动失效）、
--       valid_from / valid_until（空 = 立即 / 不到期；按门店日期算，两头都含）。
--     同一角色同一人可以按不同部门各授一条：在用的唯一索引加上部门（索引名不变，代码按名字认重复）。
--   · 备用金额度台账分「普通额度」与「专项特批」两池（问题 3，必测反例 33「待批挤占普通额度」）：
--     超额那一笔的超出部分记在专项特批池（一次性专项额度只给本事项），不再挤占部门的普通日 / 月额度；
--     旧行一律算普通额度（与升级前的口径一样）。
-- 外键、CHECK 先 NOT VALID，963 再 VALIDATE。不加操作编号类型。
-- 风险已知：只加列、换一个部分唯一索引（列更宽，原来不重复的照样不重复），不改现有数据；新列空值 = 升级前的行为。
-- 回滚：先 docs/rollback/963_gf_authz_v2_validate.down.sql，再 docs/rollback/962_gf_authz_v2.down.sql。

ALTER TABLE gf_role_members
  ADD COLUMN department_id bigint,
  ADD COLUMN position      text,
  ADD COLUMN valid_from    date,
  ADD COLUMN valid_until   date;
ALTER TABLE gf_role_members ADD CONSTRAINT gf_role_members_department_id_fkey FOREIGN KEY (department_id) REFERENCES departments (id) NOT VALID;
ALTER TABLE gf_role_members ADD CONSTRAINT gf_role_members_position_check
  CHECK (position IS NULL OR position ~ '^(president|gmo|[a-z]+\.(lead|staff))$') NOT VALID;
ALTER TABLE gf_role_members ADD CONSTRAINT gf_role_members_valid_range CHECK (valid_from IS NULL OR valid_until IS NULL OR valid_until >= valid_from) NOT VALID;
CREATE INDEX gf_role_members_department_id_fk_idx ON gf_role_members (department_id) WHERE department_id IS NOT NULL;
DROP INDEX gf_role_members_active_uq;
CREATE UNIQUE INDEX gf_role_members_active_uq ON gf_role_members (role, staff_id, coalesce(entity_id, 0), coalesce(department_id, 0)) WHERE revoked_at IS NULL;
COMMENT ON COLUMN gf_role_members.department_id IS '授权只管哪个费用承担部门的单（业财法 V2.0 第 1 批）；空 = 所有部门';
COMMENT ON COLUMN gf_role_members.position IS '授权要求的岗位（staff.position，业财法 V2.0 第 1 批）：这个人现在不在这个岗位时授权无效；空 = 不看岗位';
COMMENT ON COLUMN gf_role_members.valid_from IS '授权从哪天起有效（门店日期，含当天）；空 = 立即';
COMMENT ON COLUMN gf_role_members.valid_until IS '授权到哪天止（门店日期，含当天）；空 = 不到期。到期以后在途单里这一席也不能再审';

ALTER TABLE gf_quota_ledger ADD COLUMN pool text NOT NULL DEFAULT 'normal';
ALTER TABLE gf_quota_ledger ADD CONSTRAINT gf_quota_ledger_pool_check CHECK (pool IN ('normal', 'special')) NOT VALID;
COMMENT ON COLUMN gf_quota_ledger.pool IS '记在哪个池（业财法 V2.0 第 1 批）：normal 部门普通日 / 月额度；special 超额合并特批的一次性专项额度（只给本事项，不挤占普通额度）。金额列 amount_cents 单位：分';
