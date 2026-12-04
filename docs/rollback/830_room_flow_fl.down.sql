-- 回滚 830_room_flow_fl.sql（8.3.57：休息大厅床位上休息的登记、排队的钟、改已做完的安排；先执行 831_room_flow_fl_validate.down.sql，
-- 单独执行这一份也一并撤掉 831）。先停服务、先备份；只在回到本版以前的版本时执行。
-- 还有「休息」登记单、排队的钟、修改记录或这两种房间事件时中止：这些是本版写下的业务记录，回到旧版本读不懂，先导出核对再决定。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM room_registrations WHERE kind = 'rest') THEN
    RAISE EXCEPTION '还有「休息」登记单（kind = rest），回到旧版本读不懂，先导出核对再回滚';
  END IF;
  IF EXISTS (SELECT 1 FROM queued_clocks) OR EXISTS (SELECT 1 FROM session_amendments) THEN
    RAISE EXCEPTION '还有排队的钟或改已做完的安排的记录，先导出核对再回滚';
  END IF;
  IF EXISTS (SELECT 1 FROM space_room_events WHERE kind IN ('queue', 'amend')) THEN
    RAISE EXCEPTION '房间历史里还有排队的钟、改安排的事件（queue / amend），先导出核对再回滚';
  END IF;
END $$;
DROP TABLE session_amendments;
DROP TABLE queued_clocks;
ALTER TABLE room_registrations DROP CONSTRAINT IF EXISTS room_registrations_session_or_pending;
ALTER TABLE room_registrations ADD CONSTRAINT room_registrations_session_or_pending CHECK (session_id IS NOT NULL OR pending_item_id IS NOT NULL);
ALTER TABLE room_registrations DROP CONSTRAINT IF EXISTS room_registrations_kind_check;
ALTER TABLE room_registrations ADD CONSTRAINT room_registrations_kind_check CHECK (kind IN ('normal', 'bracket', 'backfill'));
COMMENT ON COLUMN room_registrations.kind IS NULL;
ALTER TABLE space_room_events DROP CONSTRAINT IF EXISTS space_room_events_kind_check;
ALTER TABLE space_room_events ADD CONSTRAINT space_room_events_kind_check
  CHECK (kind IN ('register', 'move_out', 'move_in', 'checkout', 'extend', 'merge', 'unmerge', 'dirty', 'cleaned', 'maintenance', 'restore',
                  'revoke', 'backfill', 'room_fee', 'add_item', 'goods', 'wormhole_in', 'wormhole_out', 'assign', 'tag_check'));
DELETE FROM schema_migrations WHERE version IN ('830_room_flow_fl.sql', '831_room_flow_fl_validate.sql');
COMMIT;
