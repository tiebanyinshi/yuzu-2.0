-- yuzu:no-transaction
-- 8.3.60 接 832：导入记录的种类约束单独 VALIDATE。不在事务里跑：832 那一批先提交、放掉换约束的强锁；校验只拿 SHARE UPDATE EXCLUSIVE。
-- 已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束，不改数据。回滚：docs/rollback/833_material_import_replace_validate.down.sql。
ALTER TABLE erp_imports VALIDATE CONSTRAINT erp_imports_kind_check;
