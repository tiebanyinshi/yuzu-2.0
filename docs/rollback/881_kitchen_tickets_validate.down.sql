-- 回滚 881_kitchen_tickets_validate.sql（餐厅第 1 批）：校验过的约束不用撤（880 的回滚整条删掉）；去掉出品单号的索引。先回滚它，再回滚 880。
DROP INDEX IF EXISTS kitchen_items_order_no_idx;
DELETE FROM schema_migrations WHERE version = '881_kitchen_tickets_validate.sql';
