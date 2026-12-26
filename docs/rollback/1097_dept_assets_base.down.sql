-- 回滚 1097_dept_assets_base.sql（部门资产的底座，docs/DEPT_ASSETS.md）。先停服务、先备份；先回滚 1098 与之后各分工线的迁移；只在回到这一版以前的版本时执行。
-- 会丢掉：物品分类表、物料归到哪个小类与单独改的管法、换过的旧编码、小仓里的位置与每样东西放哪。
-- 库存结存、单据、流水、资产卡片与原来的文字分类都不动。
BEGIN;
ALTER TABLE asset_cards DROP COLUMN place_id;
DROP TABLE material_places;
DROP TABLE warehouse_places;
ALTER TABLE materials DROP COLUMN former_codes;
ALTER TABLE materials DROP COLUMN manage_mode;
ALTER TABLE materials DROP COLUMN category_id;
DROP TABLE material_categories;
DELETE FROM schema_migrations WHERE version = '1097_dept_assets_base.sql';
COMMIT;
