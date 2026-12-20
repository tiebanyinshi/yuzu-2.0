-- 回滚 1020_room_block.sql（先回滚 1021）：去掉「占用」。
-- 还有占着的房间、或已经有占用 / 取消占用的房间事件时中止：先在房态里「取消占用」，在审计日志与房态记录里导出留底，再手动处理。
-- 回滚以后代码也要回到 1020 之前的版本。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM space_room_states WHERE blocked_at IS NOT NULL) THEN
    RAISE EXCEPTION '还有占用的房间，回滚前请先在房态里「取消占用」';
  END IF;
END $$;
-- 房间事件去掉 1020 加的两种（有这两种事件时中止）：从现在的表达式里拿掉 1020 追加的那一段，别的迁移后来加的种类不动
DO $$
DECLARE expression text; stripped text;
BEGIN
  IF EXISTS (SELECT 1 FROM space_room_events WHERE kind IN ('block', 'unblock')) THEN
    RAISE EXCEPTION '已经有「占用」「取消占用」的房间事件，回滚前请先导出留底';
  END IF;
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint
   WHERE conrelid = 'space_room_events'::regclass AND conname = 'space_room_events_kind_check';
  stripped := replace(expression, ' OR (kind = ANY (ARRAY[''block''::text, ''unblock''::text]))', '');
  IF stripped = expression THEN RAISE EXCEPTION '事件种类约束里找不到 1020 加的那一段，请手动处理'; END IF;
  ALTER TABLE space_room_events DROP CONSTRAINT space_room_events_kind_check;
  EXECUTE format('ALTER TABLE space_room_events ADD CONSTRAINT space_room_events_kind_check CHECK %s', stripped);
END $$;
ALTER TABLE space_room_states DROP CONSTRAINT space_room_states_blocked_check;
ALTER TABLE space_room_states DROP CONSTRAINT space_room_states_blocked_reason_check;
ALTER TABLE space_room_states DROP CONSTRAINT space_room_states_blocked_by_fkey;
ALTER TABLE space_room_states DROP COLUMN blocked_by;
ALTER TABLE space_room_states DROP COLUMN blocked_reason;
ALTER TABLE space_room_states DROP COLUMN blocked_at;
DELETE FROM schema_migrations WHERE version = '1020_room_block.sql';
