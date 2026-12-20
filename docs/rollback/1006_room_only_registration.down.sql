-- 回滚 1006_room_only_registration.sql：登记单种类放回 normal / bracket / backfill / rest，「要么有钟单、要么候排」放回 830 的样子。
-- 已经有「只开房」的登记单时中止：回滚会让这些行违反约束；先在房态退房、结账，确认没有 kind = 'room' 的行再回滚（历史行要保留的不要回滚）。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM room_registrations WHERE kind = 'room') THEN
    RAISE EXCEPTION '已经有「只开房」的登记单，不能回滚';
  END IF;
END $$;
ALTER TABLE room_registrations DROP CONSTRAINT room_registrations_kind_check;
ALTER TABLE room_registrations ADD CONSTRAINT room_registrations_kind_check CHECK (kind IN ('normal', 'bracket', 'backfill', 'rest')) NOT VALID;
ALTER TABLE room_registrations VALIDATE CONSTRAINT room_registrations_kind_check;
ALTER TABLE room_registrations DROP CONSTRAINT room_registrations_session_or_pending;
ALTER TABLE room_registrations ADD CONSTRAINT room_registrations_session_or_pending
  CHECK (session_id IS NOT NULL OR pending_item_id IS NOT NULL OR kind = 'rest') NOT VALID;
ALTER TABLE room_registrations VALIDATE CONSTRAINT room_registrations_session_or_pending;
COMMENT ON COLUMN room_registrations.kind IS '登记单的种类：normal 普通 / bracket 括单 / backfill 补单 / rest 休息（8.3.57 FL5：休息大厅床位上休息的客人，不带项目也占床位）';
DELETE FROM schema_migrations WHERE version = '1006_room_only_registration.sql';
