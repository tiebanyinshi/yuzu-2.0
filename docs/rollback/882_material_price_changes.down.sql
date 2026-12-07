-- 回滚 882_material_price_changes.sql（成本卡系统第二批：原料价格浮动流水）。先停服务、先备份；只在回到本版以前的版本时执行。
-- 会丢掉：价格浮动流水（价格曲线、变更日期）；物料本身的参考价、平均成本不动。
BEGIN;
DROP TRIGGER materials_price_log_update ON materials;
DROP TRIGGER materials_price_log_insert ON materials;
DROP FUNCTION yuzu_material_price_log();
DROP TABLE material_price_changes;
DROP FUNCTION yuzu_material_cost_e4(bigint, boolean, bigint, bigint);
DELETE FROM schema_migrations WHERE version = '882_material_price_changes.sql';
COMMIT;
