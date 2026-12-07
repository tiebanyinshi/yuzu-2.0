-- yuzu:no-transaction
-- 餐厅第 3 批接 904：单独 VALIDATE 904 加的外键与约束（904 那一批先提交、放掉强锁）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验，不改数据。回滚：docs/rollback/905_buffet_tables_validate.down.sql。
ALTER TABLE table_sessions VALIDATE CONSTRAINT table_sessions_kind_check;
ALTER TABLE emenu_orders VALIDATE CONSTRAINT emenu_orders_table_session_id_fkey;
ALTER TABLE emenu_orders VALIDATE CONSTRAINT emenu_orders_owner_check;
