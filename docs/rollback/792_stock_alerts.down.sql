-- 回滚 792_stock_alerts.sql（8.3.15 库存预警与保质期提前天数）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 丢掉预警记录与两项按物料的设置；库存、单据都不动。
BEGIN;
DROP TABLE IF EXISTS stock_alerts;
ALTER TABLE materials DROP CONSTRAINT IF EXISTS materials_expiry_remind_days_ck;
ALTER TABLE materials DROP COLUMN IF EXISTS expiry_remind_days;
ALTER TABLE materials DROP CONSTRAINT IF EXISTS materials_low_stock_remind_at_ck;
ALTER TABLE materials DROP COLUMN IF EXISTS low_stock_remind_at;
DELETE FROM schema_migrations WHERE version = '792_stock_alerts.sql';
COMMIT;
