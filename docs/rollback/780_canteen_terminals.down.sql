-- 回滚 780_canteen_terminals.sql（8.2.43 饭堂门口的扫码终端）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 已经有终端登记的打卡记录时中止：那些记录没有负责人，回滚以后放不进「登记人必填」的旧表结构（只能撤销、不能删）。
-- 会丢掉：登记过的终端与它们的设备钥匙。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM canteen_checkins WHERE terminal_id IS NOT NULL) THEN
    RAISE EXCEPTION '已有终端登记的打卡记录，不能回滚 780（打卡记录不能删）';
  END IF;
END $$;
CREATE OR REPLACE FUNCTION yuzu_canteen_checkin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '打卡记录禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.voided_at IS NOT NULL THEN
    RAISE EXCEPTION '已撤销的打卡记录不可修改' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.employee_id, NEW.emp_no, NEW.employee_name, NEW.department_name, NEW.meal_date, NEW.meal, NEW.method,
      NEW.note, NEW.scanned_at, NEW.recorded_at, NEW.recorder_id, NEW.recorder_name, NEW.client_key)
     IS DISTINCT FROM (OLD.id, OLD.employee_id, OLD.emp_no, OLD.employee_name, OLD.department_name, OLD.meal_date, OLD.meal, OLD.method,
      OLD.note, OLD.scanned_at, OLD.recorded_at, OLD.recorder_id, OLD.recorder_name, OLD.client_key) THEN
    RAISE EXCEPTION '打卡记录只能撤销，其他内容不可修改' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP INDEX IF EXISTS canteen_checkins_terminal_idx;
ALTER TABLE canteen_checkins DROP CONSTRAINT IF EXISTS canteen_checkins_recorder_or_terminal;
ALTER TABLE canteen_checkins DROP COLUMN IF EXISTS terminal_id;
ALTER TABLE canteen_checkins ALTER COLUMN recorder_id SET NOT NULL;
DROP TABLE IF EXISTS canteen_terminals;
DELETE FROM schema_migrations WHERE version = '780_canteen_terminals.sql';
COMMIT;
