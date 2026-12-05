-- yuzu:no-transaction
-- 8.3.60 接 834：导入记录的种类、操作编号与「确认作废」的业务类型三条约束单独 VALIDATE。不在事务里跑：834 那一批先提交、放掉换约束的强锁；
-- 校验只拿 SHARE UPDATE EXCLUSIVE，不挡读写（idempotency_keys、op_fences 行多时要扫一遍全表）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束，不改数据。回滚：docs/rollback/835_mall_sku_import_validate.down.sql。
ALTER TABLE erp_imports VALIDATE CONSTRAINT erp_imports_kind_check;
ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
