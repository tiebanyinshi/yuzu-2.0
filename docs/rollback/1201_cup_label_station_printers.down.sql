-- 回滚 1201_cup_label_station_printers.sql（水吧杯贴按档口分机）：
-- 先停服务、先备份；先回滚 1202，再执行本脚本。
-- 若已有同一单按档口拆出多张杯贴（(store_id, order_no) 重复）则中止，避免重建旧唯一索引失败或静默丢数据。
BEGIN;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM cup_label_tickets GROUP BY store_id, order_no HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'cup_label_tickets 已存在同单按档口拆分的多张杯贴记录，请先导出留底后再人工处理回滚';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION yuzu_cup_label_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'cup_label_prints' THEN
    RAISE EXCEPTION '杯贴的打印记录只追加，不能修改' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.store_id, NEW.order_no, NEW.kitchen_item_ids, NEW.business_date, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.store_id, OLD.order_no, OLD.kitchen_item_ids, OLD.business_date, OLD.created_by, OLD.created_at)
     OR (OLD.dismissed_at IS NOT NULL AND (NEW.dismissed_at, NEW.dismissed_by, NEW.dismissed_key) IS DISTINCT FROM (OLD.dismissed_at, OLD.dismissed_by, OLD.dismissed_key)) THEN
    RAISE EXCEPTION '杯贴只能记一次「不用打了」，别的不能改' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE UNIQUE INDEX cup_label_tickets_order_uq ON cup_label_tickets (store_id, order_no);
DROP INDEX cup_label_tickets_order_station_uq;
DROP INDEX IF EXISTS cup_label_tickets_station_id_fk_idx;
ALTER TABLE cup_label_tickets DROP CONSTRAINT IF EXISTS cup_label_tickets_station_id_fkey;
ALTER TABLE cup_label_tickets DROP COLUMN IF EXISTS station_id;
COMMENT ON TABLE cup_label_tickets IS '水吧下单自动出杯贴（678）：要打的杯贴，一次下单一张；下单的事务里登记、派发任务交给标签机。没有金额列';

DROP TABLE IF EXISTS cup_label_station_printers;
DELETE FROM schema_migrations WHERE version = '1201_cup_label_station_printers.sql';
COMMIT;
