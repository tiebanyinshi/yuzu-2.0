-- 回滚 843_kitchen_waste_prep.sql（8.4.5 损耗快记、备菜到期倒计时）。先停服务、先备份；只在回到本版以前的版本时执行。
-- 已经有损耗或备菜记录时中止：这是本版写下的营业记录（损耗还扣过库存），先导出核对再决定。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM kitchen_waste) OR EXISTS (SELECT 1 FROM prep_batches) OR EXISTS (SELECT 1 FROM stock_usage_events WHERE kind = 'waste') THEN
    RAISE EXCEPTION '已经有损耗或备菜的记录（kitchen_waste / prep_batches / 扣料事件里的 waste），先导出核对再回滚';
  END IF;
END $$;
-- 保护触发器回到 197 的样子
CREATE OR REPLACE FUNCTION yuzu_stock_usage_event_guard() RETURNS trigger AS $f$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '扣料事件不能删除' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.kind, NEW.sign, NEW.checkout_id, NEW.kitchen_item_id, NEW.bill_line_id, NEW.reverses_id, NEW.item_id, NEW.item_name, NEW.quantity,
      NEW.recipe_id, NEW.material_id, NEW.warehouse_id, NEW.qty_milli, NEW.business_date, NEW.created_at, NEW.kitchen_part_id)
     IS DISTINCT FROM
     (OLD.kind, OLD.sign, OLD.checkout_id, OLD.kitchen_item_id, OLD.bill_line_id, OLD.reverses_id, OLD.item_id, OLD.item_name, OLD.quantity,
      OLD.recipe_id, OLD.material_id, OLD.warehouse_id, OLD.qty_milli, OLD.business_date, OLD.created_at, OLD.kitchen_part_id) THEN
    RAISE EXCEPTION '扣料事件的内容不能修改' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$f$ LANGUAGE plpgsql;
ALTER TABLE stock_usage_events DROP CONSTRAINT stock_usage_events_item_check;
ALTER TABLE stock_usage_events DROP CONSTRAINT stock_usage_events_source_check;
ALTER TABLE stock_usage_events ADD CONSTRAINT stock_usage_events_check CHECK ((kind = 'sale' AND checkout_id IS NOT NULL) OR (kind = 'recipe' AND kitchen_item_id IS NOT NULL));
ALTER TABLE stock_usage_events DROP CONSTRAINT stock_usage_events_kind_check;
ALTER TABLE stock_usage_events ADD CONSTRAINT stock_usage_events_kind_check CHECK (kind IN ('sale', 'recipe'));
ALTER TABLE stock_usage_batches DROP CONSTRAINT stock_usage_batches_kind_check;
ALTER TABLE stock_usage_batches ADD CONSTRAINT stock_usage_batches_kind_check CHECK (kind IN ('sale', 'recipe'));
ALTER TABLE stock_usage_events ALTER COLUMN recipe_id SET NOT NULL;
ALTER TABLE stock_usage_events ALTER COLUMN item_id SET NOT NULL;
DROP INDEX stock_usage_events_waste_uq;
DROP INDEX stock_usage_events_waste_idx;
ALTER TABLE stock_usage_events DROP COLUMN waste_id;
DROP TABLE kitchen_waste;
DROP FUNCTION yuzu_kitchen_waste_guard();
DROP TABLE prep_batches;
DROP FUNCTION yuzu_prep_batch_guard();
DROP TABLE prep_items;
DELETE FROM schema_migrations WHERE version = '843_kitchen_waste_prep.sql';
COMMIT;
