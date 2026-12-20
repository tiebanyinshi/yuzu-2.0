-- yuzu:no-transaction
-- 接 1015：「操作编号」与「确认作废」的类型约束、visit_kids 到门店的外键单独 VALIDATE（不在事务里跑：1015 先提交；校验只拿 SHARE UPDATE EXCLUSIVE）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束，不改数据。回滚：docs/rollback/1016_visit_kids_validate.down.sql。
ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
ALTER TABLE visit_kids VALIDATE CONSTRAINT visit_kids_store_id_fkey;
