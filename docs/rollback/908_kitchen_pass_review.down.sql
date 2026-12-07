-- 回滚 908_kitchen_pass_review.sql（餐厅第 2 批的审查修正：传菜方案的版本号与操作编号、小单打到哪台）。先停服务、先备份；只在回到 902、903 的版本时执行。
-- 去掉 device_id 以后，还没打出来的小单按路线现查本店配的打印机（902 的做法）；已经打出来的不受影响。
BEGIN;
CREATE OR REPLACE FUNCTION yuzu_kitchen_ticket_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'kitchen_ticket_prints' THEN
    RAISE EXCEPTION '厨房单的打印记录只追加，不能修改' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.store_id, NEW.order_no, NEW.station_id, NEW.business_date, NEW.created_by, NEW.created_at,
      NEW.kind, NEW.route, NEW.station_ids, NEW.item_id, NEW.kitchen_item_id, NEW.area, NEW.ref_ticket_id, NEW.change_kind, NEW.change_lines, NEW.change_note)
     IS DISTINCT FROM (OLD.id, OLD.store_id, OLD.order_no, OLD.station_id, OLD.business_date, OLD.created_by, OLD.created_at,
      OLD.kind, OLD.route, OLD.station_ids, OLD.item_id, OLD.kitchen_item_id, OLD.area, OLD.ref_ticket_id, OLD.change_kind, OLD.change_lines, OLD.change_note)
     OR (OLD.dismissed_at IS NOT NULL AND (NEW.dismissed_at, NEW.dismissed_by, NEW.dismissed_key) IS DISTINCT FROM (OLD.dismissed_at, OLD.dismissed_by, OLD.dismissed_key)) THEN
    RAISE EXCEPTION '厨房单只能记一次「不用打了」，别的不能改' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP INDEX kitchen_tickets_device_idx;
ALTER TABLE kitchen_tickets DROP CONSTRAINT kitchen_tickets_device_check;
ALTER TABLE kitchen_tickets DROP CONSTRAINT kitchen_tickets_device_id_fkey;
ALTER TABLE kitchen_tickets DROP COLUMN device_id;
ALTER TABLE kitchen_pass_settings DROP COLUMN op_key, DROP COLUMN version;
DELETE FROM schema_migrations WHERE version = '908_kitchen_pass_review.sql';
COMMIT;
