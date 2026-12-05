-- 回滚 840_buffet_trays.sql（8.3.88 自助餐托盘）。先停服务、先备份；只在回到本版以前的版本时执行。
-- 已经有托盘的「低了 / 补满了」记录时中止：这是本版写下的营业记录，先导出核对再决定。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM buffet_tray_events) THEN
    RAISE EXCEPTION '已经有自助餐托盘的记录（buffet_tray_events），先导出核对再回滚';
  END IF;
END $$;
DROP TABLE buffet_tray_events;
DROP TABLE buffet_trays;
DELETE FROM schema_migrations WHERE version = '840_buffet_trays.sql';
COMMIT;
