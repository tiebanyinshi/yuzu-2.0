-- yuzu:no-transaction
-- 接 1012：使用单计费按段的外键单独 VALIDATE（不在事务里跑：1012 先提交；校验只拿 SHARE UPDATE EXCLUSIVE）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束，不改数据。回滚：docs/rollback/1013_usage_guest_charges_validate.down.sql。
ALTER TABLE space_usage_charges VALIDATE CONSTRAINT space_usage_charges_guest_id_fkey;
