-- 8.3.86 食堂刷脸核餐（店主 2026-12-05「食堂现在能做成扫脸打卡，但是先不要直接切换，先扫码打卡和人脸都有」，docs/FACE_V2.md 第 11 节，FV10–FV14）：
--   · 打卡记录的方式加「刷脸」face（在当时的约束表达式上追加，先 NOT VALID）；
--   · 加一列比对分数 face_score（只有刷脸的有，与方式一起约束，先 NOT VALID）；
--   · 打卡记录的保护照旧（不能删、只能撤销），新的这一列也不许改；
--   · 刷脸的「确认作废」canteen_face_fences（终端没有员工账号，不进 op_fences）：终端上结果待确认的那笔按操作编号作废，
--     与原请求写打卡在同一个编号的咨询锁里串行（作废先登记，原请求整笔回滚；原请求先写，作废只查回结果）。只追加。
-- 刷脸核餐不留画面（FV14）：这里不加任何存画面的列。只加列、加约束、加一张新表，不改已有数据。
-- 回滚：先 docs/rollback/841_canteen_face_validate.down.sql，再 docs/rollback/840_canteen_face.down.sql。

DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression
  FROM pg_constraint WHERE conrelid = 'canteen_checkins'::regclass AND conname = 'canteen_checkins_method_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原打卡方式约束不存在'; END IF;
  ALTER TABLE canteen_checkins DROP CONSTRAINT canteen_checkins_method_check;
  EXECUTE format('ALTER TABLE canteen_checkins ADD CONSTRAINT canteen_checkins_method_check CHECK ((%s) OR method = ''face'') NOT VALID', expression);
END $$;

ALTER TABLE canteen_checkins ADD COLUMN face_score real;
ALTER TABLE canteen_checkins ADD CONSTRAINT canteen_checkins_face_score CHECK ((method = 'face') = (face_score IS NOT NULL) AND (face_score IS NULL OR face_score BETWEEN -1 AND 1)) NOT VALID;
COMMENT ON COLUMN canteen_checkins.face_score IS '刷脸核餐（迁移 840）：与这位员工录入的人脸的相似度（余弦，-1 到 1）；只有方式为 face 的有';

CREATE OR REPLACE FUNCTION yuzu_canteen_checkin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '打卡记录禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.voided_at IS NOT NULL THEN
    RAISE EXCEPTION '已撤销的打卡记录不可修改' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.employee_id, NEW.emp_no, NEW.employee_name, NEW.department_name, NEW.meal_date, NEW.meal, NEW.method,
      NEW.note, NEW.scanned_at, NEW.recorded_at, NEW.recorder_id, NEW.recorder_name, NEW.client_key, NEW.terminal_id, NEW.face_score)
     IS DISTINCT FROM (OLD.id, OLD.employee_id, OLD.emp_no, OLD.employee_name, OLD.department_name, OLD.meal_date, OLD.meal, OLD.method,
      OLD.note, OLD.scanned_at, OLD.recorded_at, OLD.recorder_id, OLD.recorder_name, OLD.client_key, OLD.terminal_id, OLD.face_score) THEN
    RAISE EXCEPTION '打卡记录只能撤销，其他内容不可修改' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

CREATE TABLE canteen_face_fences (
  client_key  uuid PRIMARY KEY,
  terminal_id bigint NOT NULL REFERENCES canteen_terminals (id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX canteen_face_fences_terminal_idx ON canteen_face_fences (terminal_id);
COMMENT ON TABLE canteen_face_fences IS '刷脸核餐的确认作废（迁移 840）：门口终端结果待确认的那笔刷脸按操作编号作废，作废后原请求不再写入；只追加';
CREATE TRIGGER canteen_face_fences_append_only BEFORE UPDATE OR DELETE ON canteen_face_fences
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
