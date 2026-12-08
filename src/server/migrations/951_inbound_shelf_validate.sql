-- yuzu:no-transaction
-- 库存入库优化接 950：收货行货架位置的长度约束单独 VALIDATE（不在事务里跑：950 先提交；校验只拿 SHARE UPDATE EXCLUSIVE）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束，不改数据（升级时所有行的 shelf 都是空字符串）。回滚：docs/rollback/951_inbound_shelf_validate.down.sql。
ALTER TABLE inv_doc_lines VALIDATE CONSTRAINT inv_doc_lines_shelf_len;
