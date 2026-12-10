-- 菜单配置第 3a 批：校验 925 给 service_items 加的 sale_periods CHECK（925 里先 NOT VALID）。
-- 风险已知：只校验约束，不改数据；925 加的列全是空，校验必过。
-- 回滚：docs/rollback/926_menu_category_rules_validate.down.sql。

ALTER TABLE service_items VALIDATE CONSTRAINT service_items_sale_periods_check;
