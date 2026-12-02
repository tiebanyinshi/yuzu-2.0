-- 回滚 789_erp_barcode_arrival.sql（8.3.12 物料条形码、收货单到货日期）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 删这两列会丢掉已填的条形码与到货日期，库存数量、单据金额都不动。
BEGIN;
DROP INDEX IF EXISTS materials_barcode_uq;
ALTER TABLE materials DROP CONSTRAINT IF EXISTS materials_barcode_ck;
ALTER TABLE materials DROP COLUMN IF EXISTS barcode;
ALTER TABLE inv_docs DROP COLUMN IF EXISTS arrived_on;
DELETE FROM schema_migrations WHERE version = '789_erp_barcode_arrival.sql';
COMMIT;
