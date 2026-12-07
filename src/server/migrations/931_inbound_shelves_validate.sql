-- yuzu:no-transaction
-- 库存入库优化接 930：收货行到货架的外键单独 VALIDATE（不在事务里跑：930 先提交；校验只拿 SHARE UPDATE EXCLUSIVE）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束，不改数据（升级时所有行的 shelf_id 都为空）。回滚：docs/rollback/931_inbound_shelves_validate.down.sql。
ALTER TABLE inv_doc_lines VALIDATE CONSTRAINT inv_doc_lines_shelf_id_fkey;
