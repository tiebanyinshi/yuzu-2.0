-- 回滚 788_room_category_code_prefix.sql（8.3.11 房型的房间编号开头字母）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 删这一列只丢「批量建房间默认用哪个开头字母」，已经建好的房间编码不动。
BEGIN;
ALTER TABLE room_categories DROP CONSTRAINT IF EXISTS room_categories_code_prefix_ck;
ALTER TABLE room_categories DROP COLUMN IF EXISTS code_prefix;
DELETE FROM schema_migrations WHERE version = '788_room_category_code_prefix.sql';
COMMIT;
