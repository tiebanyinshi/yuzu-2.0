-- yuzu:no-transaction
-- 1147_old_stock_out.sql 的 CHECK 校验（已有的行在原来更严的约束下都满足）。
-- 风险已知：VALIDATE 只取 SHARE UPDATE EXCLUSIVE 锁，不挡读写；只读一遍 inv_docs、idempotency_keys、op_fences。
-- 回滚：docs/rollback/1148_old_stock_out_validate.down.sql。

ALTER TABLE inv_docs VALIDATE CONSTRAINT inv_docs_old_stock_kind_check;
ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
