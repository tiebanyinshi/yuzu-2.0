-- yuzu:no-transaction
-- 1099_dept_assets_category_perms.sql 放宽的两条业务类型约束校验。
-- 风险已知：VALIDATE 只取 SHARE UPDATE EXCLUSIVE 锁，不挡读写；约束只比原来宽，已有的行都成立。
-- 回滚：docs/rollback/1100_dept_assets_category_perms_validate.down.sql。

ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
