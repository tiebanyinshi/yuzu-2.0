-- 回滚 925_menu_category_rules.sql（先回滚 926）：删掉点单分类规则表与菜品的「按餐段卖」。
-- 删掉以后点单回到第 3a 批以前：收费分区什么都能点，自助桌只点餐厅的菜（全部免费），售卖时间只看 sale_windows。
-- 按餐段卖设过的菜回到没设（全天卖）；要保留的先在菜品管理里改成「自定钟点」再回滚。
BEGIN;
ALTER TABLE service_items DROP CONSTRAINT IF EXISTS service_items_sale_periods_check;
ALTER TABLE service_items DROP COLUMN IF EXISTS sale_periods;
DROP TABLE IF EXISTS dining_category_rules;
DELETE FROM schema_migrations WHERE version = '925_menu_category_rules.sql';
COMMIT;
