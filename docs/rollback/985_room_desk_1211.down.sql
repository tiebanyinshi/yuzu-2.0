-- 回滚 985_room_desk_1211.sql：删掉客人提醒、待清指排、提成人与扩钟人三张表，登记单去掉 VIP 两列，去掉房间事件按时间的索引。
-- 已经有提醒、指排、提成人 / 扩钟人记录，或有登记单记了 VIP 时中止：先导出留底（房态记录页可以导出），再手动处理。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM room_reminders) OR EXISTS (SELECT 1 FROM room_clean_tasks) OR EXISTS (SELECT 1 FROM room_credit_marks) THEN
    RAISE EXCEPTION '已经有客人提醒、待清指排或提成人 / 扩钟人记录，回滚前请先导出留底';
  END IF;
  IF EXISTS (SELECT 1 FROM room_registrations WHERE vip) THEN
    RAISE EXCEPTION '已经有登记单记了 VIP 队列，回滚前请先导出留底';
  END IF;
END $$;
-- 房间事件去掉 985 加的四种（有这四种事件时中止）：从现在的表达式里拿掉 985 追加的那一段，别的迁移后来加的种类不动
DO $$
DECLARE expression text; stripped text;
BEGIN
  IF EXISTS (SELECT 1 FROM space_room_events WHERE kind IN ('remind', 'remind_end', 'credit', 'clean_assign')) THEN
    RAISE EXCEPTION '已经有提醒、提成人 / 扩钟人或指派清扫的房间事件，回滚前请先导出留底';
  END IF;
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint
   WHERE conrelid = 'space_room_events'::regclass AND conname = 'space_room_events_kind_check';
  stripped := replace(expression, ' OR (kind = ANY (ARRAY[''remind''::text, ''remind_end''::text, ''credit''::text, ''clean_assign''::text]))', '');
  IF stripped = expression THEN RAISE EXCEPTION '事件种类约束里找不到 985 加的那一段，请手动处理'; END IF;
  ALTER TABLE space_room_events DROP CONSTRAINT space_room_events_kind_check;
  EXECUTE format('ALTER TABLE space_room_events ADD CONSTRAINT space_room_events_kind_check CHECK %s', stripped);
END $$;
DROP INDEX IF EXISTS space_room_events_store_created_idx;
ALTER TABLE room_registrations DROP CONSTRAINT room_registrations_vip_level_check;
ALTER TABLE room_registrations DROP COLUMN vip_level, DROP COLUMN vip;
DROP TABLE room_credit_marks;
DROP TABLE room_clean_tasks;
DROP TABLE room_reminders;
DELETE FROM schema_migrations WHERE version = '985_room_desk_1211.sql';
