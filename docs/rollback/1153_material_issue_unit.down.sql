-- 回滚 1153_material_issue_unit.sql（物料加品牌、领用单位、领用换算，docs/ERP_V11.md 第 4.4 节）。先停服务、先备份；先回滚 1154 与之后本线的迁移；只在回到这一版以前的版本时执行。
-- 会丢掉：填过的品牌、领用单位和领用换算。不动的：物料的编码、小类、库存单位、采购换算、参考价，库存与单据。
BEGIN;
ALTER TABLE materials DROP CONSTRAINT IF EXISTS materials_brand_check, DROP CONSTRAINT IF EXISTS materials_issue_unit_check;
ALTER TABLE materials DROP COLUMN brand, DROP COLUMN issue_unit, DROP COLUMN issue_factor_milli;
DELETE FROM schema_migrations WHERE version = '1153_material_issue_unit.sql';
COMMIT;
