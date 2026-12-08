-- 回滚 906_room_close.sql（餐厅第 4 批：包房结单）。先停服务、先备份；只在回到没有 906 的版本（v8.4.32 及以前）时执行，907 先回滚。
-- 还没结的结单（park_kind = 'close'）回滚后就是普通的转挂账：照旧在桌台页「挂账中」结账；包房已经是待清台的，照旧清台。
-- table_events 只追加：已经记过结单、撤销结单的，旧的种类约束加回来时不校验已有的行（NOT VALID），这几条照旧留着；没记过的照原样校验。
BEGIN;
ALTER TABLE table_events DROP CONSTRAINT table_events_room_reopen_reason_check;
ALTER TABLE table_events DROP CONSTRAINT table_events_kind_check;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM table_events WHERE kind IN ('room_close', 'room_reopen')) THEN
    ALTER TABLE table_events ADD CONSTRAINT table_events_kind_check CHECK (kind IN ('merge', 'split', 'clear', 'maintenance', 'restore')) NOT VALID;
  ELSE
    ALTER TABLE table_events ADD CONSTRAINT table_events_kind_check CHECK (kind IN ('merge', 'split', 'clear', 'maintenance', 'restore'));
  END IF;
END $$;
ALTER TABLE table_sessions DROP CONSTRAINT table_sessions_park_kind_check;
ALTER TABLE table_sessions DROP COLUMN park_kind;
DELETE FROM schema_migrations WHERE version = '906_room_close.sql';
COMMIT;
