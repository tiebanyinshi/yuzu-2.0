-- yuzu:no-transaction
-- 校验 1205 换掉与新加的约束（点餐单的归属与酒水合计、开台的来访、出品单的自助开台），给出品单那一列建索引。
-- 出品单行数多，索引用 CONCURRENTLY 建，不挡下单；上次建到一半失败留下的先删。
-- 风险已知：只校验、只建索引，不改数据；VALIDATE 不锁写冲突。
-- 回滚：docs/rollback/1206_emenu_buffet_drinks_validate.down.sql。

DROP INDEX CONCURRENTLY IF EXISTS kitchen_items_buffet_session_idx;
CREATE INDEX CONCURRENTLY kitchen_items_buffet_session_idx ON kitchen_items (buffet_session_id) WHERE buffet_session_id IS NOT NULL;
ALTER TABLE kitchen_items VALIDATE CONSTRAINT kitchen_items_buffet_session_id_fkey;
ALTER TABLE kitchen_items VALIDATE CONSTRAINT kitchen_items_buffet_session_check;
ALTER TABLE emenu_orders VALIDATE CONSTRAINT emenu_orders_owner_check;
ALTER TABLE emenu_orders VALIDATE CONSTRAINT emenu_orders_drinks_check;
ALTER TABLE table_sessions VALIDATE CONSTRAINT table_sessions_tag_visit_check;
