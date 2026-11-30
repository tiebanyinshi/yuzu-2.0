-- 回滚 775_room_await_tag_check.sql（8.2.37 轮钟先开房候排、技师到房核对手牌）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 前提：没有开着的候排登记单（还没补排技师的）——有的先在房态中心补排技师或退房，否则登记单的钟单列改不回不可空，回滚中止。
-- 会丢掉：到房核对的记录与异常、钟单的「要到房核对」标记、候排登记单的候排项目；钟单、账单、登记单本身不动。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM room_registrations WHERE session_id IS NULL) THEN
    RAISE EXCEPTION '还有没挂钟单的登记单（候排）：先补排技师或退房、撤房，再回滚';
  END IF;
END $$;
ALTER TABLE space_room_events DROP CONSTRAINT space_room_events_kind_check;
ALTER TABLE space_room_events DISABLE TRIGGER space_room_events_append_only;
DELETE FROM space_room_events WHERE kind IN ('assign', 'tag_check');
ALTER TABLE space_room_events ENABLE TRIGGER space_room_events_append_only;
ALTER TABLE space_room_events ADD CONSTRAINT space_room_events_kind_check
  CHECK (kind IN ('register', 'move_out', 'move_in', 'checkout', 'extend', 'merge', 'unmerge', 'dirty', 'cleaned', 'maintenance', 'restore',
                  'revoke', 'backfill', 'room_fee', 'add_item', 'goods', 'wormhole_in', 'wormhole_out'));
DROP TABLE IF EXISTS room_tag_checks;
DROP FUNCTION IF EXISTS yuzu_room_tag_check_guard();
ALTER TABLE technician_sessions DROP COLUMN IF EXISTS tag_checked_at, DROP COLUMN IF EXISTS tag_check;
ALTER TABLE room_registrations DISABLE TRIGGER room_registrations_guard;
ALTER TABLE room_registrations DROP CONSTRAINT IF EXISTS room_registrations_session_or_pending;
ALTER TABLE room_registrations DROP COLUMN IF EXISTS pending_quantity, DROP COLUMN IF EXISTS pending_tier, DROP COLUMN IF EXISTS pending_item_id;
ALTER TABLE room_registrations ALTER COLUMN session_id SET NOT NULL;
ALTER TABLE room_registrations ENABLE TRIGGER room_registrations_guard;
CREATE OR REPLACE FUNCTION yuzu_room_registration_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '登记单不能删除' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION '登记单已结束，不能再改' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.visit_id <> OLD.visit_id OR NEW.session_id <> OLD.session_id OR NEW.open_key <> OLD.open_key
     OR NEW.opened_at <> OLD.opened_at OR NEW.opened_by <> OLD.opened_by OR NEW.store_id <> OLD.store_id
     OR NEW.seller_no <> OLD.seller_no OR NEW.seller_name <> OLD.seller_name THEN
    RAISE EXCEPTION '登记单的客人、钟单、出单员与登记时刻不能改' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $fn$;
DELETE FROM schema_migrations WHERE version = '775_room_await_tag_check.sql';
COMMIT;
