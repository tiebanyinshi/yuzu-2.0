-- 回滚 871_item_rooms.sql（1206-05 项目可用房型与房间号、排队等房）。先停服务、先备份；只在回到这一版以前的版本时执行；先回滚 873、872。
-- 丢掉项目配的可用房型、可用房间（回到旧版以后项目都不限房）和排队等房的记录（排着的客人回旧版后请前台按房号安排）。
BEGIN;
DROP TABLE IF EXISTS room_waits;
ALTER TABLE service_items DROP COLUMN IF EXISTS room_space_ids;
ALTER TABLE service_items DROP COLUMN IF EXISTS room_category_ids;
DELETE FROM schema_migrations WHERE version = '871_item_rooms.sql';
COMMIT;
