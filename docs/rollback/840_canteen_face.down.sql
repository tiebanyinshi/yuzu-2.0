-- 回滚 840_canteen_face.sql（8.3.87）：先回滚 841。已经有刷脸核餐的记录（打卡记录只能撤销、不能删）时中止，不猜着改数据。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM canteen_checkins WHERE method = 'face') THEN
    RAISE EXCEPTION '已经有刷脸核餐的记录，不能回滚 840（打卡记录不能删、不能改方式）';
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
      NEW.note, NEW.scanned_at, NEW.recorded_at, NEW.recorder_id, NEW.recorder_name, NEW.client_key, NEW.terminal_id)
     IS DISTINCT FROM (OLD.id, OLD.employee_id, OLD.emp_no, OLD.employee_name, OLD.department_name, OLD.meal_date, OLD.meal, OLD.method,
      OLD.note, OLD.scanned_at, OLD.recorded_at, OLD.recorder_id, OLD.recorder_name, OLD.client_key, OLD.terminal_id) THEN
    RAISE EXCEPTION '打卡记录只能撤销，其他内容不可修改' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

DROP TABLE canteen_face_fences;
ALTER TABLE canteen_checkins DROP CONSTRAINT canteen_checkins_face_score;
ALTER TABLE canteen_checkins DROP COLUMN face_score;
ALTER TABLE canteen_checkins DROP CONSTRAINT canteen_checkins_method_check;
ALTER TABLE canteen_checkins ADD CONSTRAINT canteen_checkins_method_check CHECK (method IN ('scan', 'manual'));
DELETE FROM schema_migrations WHERE version = '840_canteen_face.sql';
