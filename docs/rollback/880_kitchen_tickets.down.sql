-- 回滚 880_kitchen_tickets.sql（餐厅第 1 批：厨房打印与防漏单）。先停服务、先备份；只在回到本版以前的版本时执行。
-- 已经有厨房单打印任务时中止：旧版本认不得 kitchen_ticket 这种打印任务，先导出核对再决定。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM device_jobs WHERE kind = 'kitchen_ticket') THEN
    RAISE EXCEPTION '已经有厨房单的打印任务（device_jobs.kind = kitchen_ticket），先导出核对再回滚';
  END IF;
END $$;
DROP TABLE kitchen_ticket_prints;
DROP TABLE kitchen_tickets;
DROP FUNCTION yuzu_kitchen_ticket_guard();
ALTER TABLE device_jobs DROP CONSTRAINT device_jobs_kind_check;
ALTER TABLE device_jobs ADD CONSTRAINT device_jobs_kind_check
  CHECK (kind IN ('test_page', 'label_test', 'checkout_slip', 'refund_slip', 'shift_slip', 'settlement_slip'));
DROP INDEX kitchen_stations_printer_device_idx;
ALTER TABLE kitchen_stations DROP CONSTRAINT kitchen_stations_printer_device_fk;
ALTER TABLE kitchen_stations DROP COLUMN printer_device_id;
DELETE FROM schema_migrations WHERE version = '880_kitchen_tickets.sql';
COMMIT;
