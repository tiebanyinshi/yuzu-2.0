-- 回滚 1207_dish_spec.sql（饮品/菜品的基础规格与容量 dish_spec，WD12）：先停服务、先备份；先回滚 1208，再执行本脚本。
-- 会丢掉：每道菜/饮品填过的基础规格容量（如 550ml）。价格、做法、温度糖度、账单、出品单与商品库编码都不动。
BEGIN;
ALTER TABLE service_items DROP COLUMN IF EXISTS dish_spec;
DELETE FROM schema_migrations WHERE version = '1207_dish_spec.sql';
COMMIT;
