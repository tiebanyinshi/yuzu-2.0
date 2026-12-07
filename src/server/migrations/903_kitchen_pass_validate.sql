-- yuzu:no-transaction
-- 餐厅第 2 批接 902：单独 VALIDATE 902 加的外键与约束（902 那一批先提交、放掉强锁）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验，不改数据。回滚：docs/rollback/903_kitchen_pass_validate.down.sql。
ALTER TABLE kitchen_stations VALIDATE CONSTRAINT kitchen_stations_parent_id_fkey;
ALTER TABLE kitchen_stations VALIDATE CONSTRAINT kitchen_stations_parent_check;
ALTER TABLE kitchen_tickets VALIDATE CONSTRAINT kitchen_tickets_item_id_fkey;
ALTER TABLE kitchen_tickets VALIDATE CONSTRAINT kitchen_tickets_kitchen_item_id_fkey;
ALTER TABLE kitchen_tickets VALIDATE CONSTRAINT kitchen_tickets_ref_ticket_id_fkey;
ALTER TABLE kitchen_tickets VALIDATE CONSTRAINT kitchen_tickets_kind_check;
