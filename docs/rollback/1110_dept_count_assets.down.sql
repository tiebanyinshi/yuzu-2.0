-- 回滚 1110_dept_count_assets.sql（盘点里一起盘设备与虚拟资产，docs/DEPT_ASSETS.md 第 5.2 节）。先停服务、先备份；先回滚 1111；只在回到这一版以前的版本时执行。
-- 会丢掉：设备与虚拟资产盘过的结果、库管查的结果、哪一期提醒过。资产卡片、虚拟资产、库存单据都不动。
BEGIN;
DROP TABLE stock_count_reminders;
DROP TABLE stock_count_assets;
DELETE FROM stock_count_spots WHERE virtual_spot;
CREATE UNIQUE INDEX stock_count_spots_place_uq ON stock_count_spots (count_id, coalesce(place_id, 0));
DROP INDEX stock_count_spots_spot_uq;
ALTER TABLE stock_count_spots DROP COLUMN virtual_spot;
ALTER TABLE stock_counts DROP COLUMN with_assets;
DELETE FROM schema_migrations WHERE version = '1110_dept_count_assets.sql';
COMMIT;
