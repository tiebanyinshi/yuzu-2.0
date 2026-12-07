-- 回滚 902_kitchen_pass.sql（餐厅第 2 批：总档口与分档口、传菜单）。先停服务、先备份；只在回到第 1 批（900、901）的版本时执行。
-- 已经有第 2 批才有的厨房单（总单、分单、传菜口、区域、退菜加急起菜小单）时中止：第 1 批的代码认不得它们，唯一约束也放不回去，先导出核对再决定。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM kitchen_tickets WHERE kind <> 'station' OR route <> 'station') THEN
    RAISE EXCEPTION '已经有第 2 批的厨房单（kitchen_tickets.kind / route 不是 station），先导出核对再回滚';
  END IF;
END $$;
CREATE OR REPLACE FUNCTION yuzu_kitchen_ticket_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'kitchen_ticket_prints' THEN
    RAISE EXCEPTION '厨房单的打印记录只追加，不能修改' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.store_id, NEW.order_no, NEW.station_id, NEW.business_date, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.store_id, OLD.order_no, OLD.station_id, OLD.business_date, OLD.created_by, OLD.created_at)
     OR (OLD.dismissed_at IS NOT NULL AND (NEW.dismissed_at, NEW.dismissed_by, NEW.dismissed_key) IS DISTINCT FROM (OLD.dismissed_at, OLD.dismissed_by, OLD.dismissed_key)) THEN
    RAISE EXCEPTION '厨房单只能记一次「不用打了」，别的不能改' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP INDEX kitchen_tickets_order_idx;
DROP INDEX kitchen_tickets_ref_idx;
DROP INDEX kitchen_tickets_kitchen_item_idx;
DROP INDEX kitchen_tickets_item_idx;
DROP INDEX kitchen_tickets_target_uq;
CREATE UNIQUE INDEX kitchen_tickets_order_station_uq ON kitchen_tickets (order_no, station_id);
ALTER TABLE kitchen_tickets DROP CONSTRAINT kitchen_tickets_kind_check;
ALTER TABLE kitchen_tickets ALTER COLUMN station_id SET NOT NULL;
ALTER TABLE kitchen_tickets
  DROP COLUMN change_note, DROP COLUMN change_lines, DROP COLUMN change_kind, DROP COLUMN ref_ticket_id, DROP COLUMN area,
  DROP COLUMN kitchen_item_id, DROP COLUMN item_id, DROP COLUMN station_ids, DROP COLUMN route, DROP COLUMN kind;
COMMENT ON TABLE kitchen_tickets IS '餐厅第 1 批：要打的厨房单（一次下单一个档口一张），下单的事务里登记、派发任务交给打印机；不存金额';
DROP TABLE kitchen_area_printers;
DROP TABLE kitchen_pass_printers;
DROP TABLE kitchen_pass_settings;
DROP INDEX kitchen_stations_parent_idx;
ALTER TABLE kitchen_stations DROP CONSTRAINT kitchen_stations_parent_check;
ALTER TABLE kitchen_stations DROP CONSTRAINT kitchen_stations_parent_id_fkey;
ALTER TABLE kitchen_stations DROP COLUMN parent_id;
DELETE FROM schema_migrations WHERE version = '902_kitchen_pass.sql';
COMMIT;
