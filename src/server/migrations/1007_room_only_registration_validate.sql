-- yuzu:no-transaction
-- 1006_room_only_registration.sql 的两条 CHECK 校验（只放宽，旧行都合）。
-- 风险已知：已有登记单的种类都在原来的名单里，VALIDATE 不会失败。
-- 回滚：docs/rollback/1007_room_only_registration_validate.down.sql。

ALTER TABLE room_registrations VALIDATE CONSTRAINT room_registrations_kind_check;
ALTER TABLE room_registrations VALIDATE CONSTRAINT room_registrations_session_or_pending;
