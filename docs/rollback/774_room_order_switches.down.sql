-- 回滚 774_room_order_switches.sql（8.2.37 房间点单能力开关）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：房型与单间的点单开关（回到升级前的样子）；点过的单不动。
BEGIN;
ALTER TABLE spaces DROP COLUMN IF EXISTS order_outlets;
ALTER TABLE room_categories DROP COLUMN IF EXISTS order_outlets;
DELETE FROM schema_migrations WHERE version = '774_room_order_switches.sql';
COMMIT;
