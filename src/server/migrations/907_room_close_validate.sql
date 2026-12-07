-- yuzu:no-transaction
-- 餐厅第 4 批接 906：单独 VALIDATE 906 加的约束（906 那一批先提交、放掉强锁）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验，不改数据。回滚：docs/rollback/907_room_close_validate.down.sql。
ALTER TABLE table_sessions VALIDATE CONSTRAINT table_sessions_park_kind_check;
ALTER TABLE table_events VALIDATE CONSTRAINT table_events_kind_check;
ALTER TABLE table_events VALIDATE CONSTRAINT table_events_room_reopen_reason_check;
