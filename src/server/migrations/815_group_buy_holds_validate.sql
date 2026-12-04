-- yuzu:no-transaction
-- 8.3.34 接 814：团购券记录抵的明细、操作编号与「确认作废」的类型三条约束单独 VALIDATE（不在事务里跑：814 那一批先提交、放掉换约束的强锁；
-- 校验只拿 SHARE UPDATE EXCLUSIVE）。已做过的再跑一遍什么也不做。风险已知：只校验约束，不改数据。回滚：docs/rollback/815_group_buy_holds_validate.down.sql。
ALTER TABLE group_buy_coupons VALIDATE CONSTRAINT group_buy_coupons_bound_line_ids_check;
ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
