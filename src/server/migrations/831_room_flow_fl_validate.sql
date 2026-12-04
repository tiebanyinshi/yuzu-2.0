-- yuzu:no-transaction
-- 8.3.56 接 830：登记单、房间事件放宽的三条约束单独 VALIDATE（放宽成原来的超集，已有的行都满足，校验只拿 SHARE UPDATE EXCLUSIVE）。
-- 已做过的再跑一遍什么也不做。风险已知：只校验约束，不改数据。回滚：docs/rollback/831_room_flow_fl_validate.down.sql。
ALTER TABLE room_registrations VALIDATE CONSTRAINT room_registrations_kind_check;
ALTER TABLE room_registrations VALIDATE CONSTRAINT room_registrations_session_or_pending;
ALTER TABLE space_room_events VALIDATE CONSTRAINT space_room_events_kind_check;
