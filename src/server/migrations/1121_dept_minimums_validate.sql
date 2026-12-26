-- yuzu:no-transaction
-- 1120_dept_minimums.sql 的外键与 CHECK 校验（两张新表都是空的）。
-- 风险已知：VALIDATE 只取 SHARE UPDATE EXCLUSIVE 锁，不挡读写。
-- 回滚：docs/rollback/1121_dept_minimums_validate.down.sql。

ALTER TABLE dept_minimums VALIDATE CONSTRAINT dept_minimums_warehouse_id_fkey;
ALTER TABLE dept_minimums VALIDATE CONSTRAINT dept_minimums_material_id_fkey;
ALTER TABLE dept_minimums VALIDATE CONSTRAINT dept_minimums_updated_by_fkey;
ALTER TABLE dept_minimums VALIDATE CONSTRAINT dept_minimums_amount_check;
ALTER TABLE dept_minimums VALIDATE CONSTRAINT dept_minimums_mode_check;

ALTER TABLE dept_minimum_runs VALIDATE CONSTRAINT dept_minimum_runs_warehouse_id_fkey;
ALTER TABLE dept_minimum_runs VALIDATE CONSTRAINT dept_minimum_runs_request_id_fkey;
ALTER TABLE dept_minimum_runs VALIDATE CONSTRAINT dept_minimum_runs_status_check;

ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
