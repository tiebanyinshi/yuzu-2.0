-- yuzu:no-transaction
-- 1104_dept_place_ops.sql 放宽的两条约束的校验（现有数据照旧满足）。
-- 风险已知：VALIDATE 只取 SHARE UPDATE EXCLUSIVE 锁，不挡读写；只读一遍 idempotency_keys、op_fences。
-- 回滚：docs/rollback/1105_dept_place_ops_validate.down.sql。

ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
