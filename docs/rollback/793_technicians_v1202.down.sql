-- 回滚 793_technicians_v1202.sql（技师 12.02：整班上下班、绑员工账号、看技师电话）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 丢掉「下钟后下牌」「加班」两个当天标记与技师绑的员工账号；已经同步出来的休假单、钟房日志照旧留着。
-- 钟房日志只追加：已经记了 roll（整班点到）、call（重叫）两类的改不了也删不掉，所以类型约束去掉这两类以后只放回 NOT VALID——
-- 旧的那几行留着，新写的照旧受约束。
BEGIN;
DROP INDEX IF EXISTS technicians_staff_id_uq;
ALTER TABLE technicians DROP CONSTRAINT IF EXISTS technicians_staff_id_fkey;
ALTER TABLE technicians DROP COLUMN IF EXISTS staff_id;
ALTER TABLE technician_status DROP COLUMN IF EXISTS overtime;
ALTER TABLE technician_status DROP COLUMN IF EXISTS off_after_session;
DROP INDEX IF EXISTS technician_events_roll_idx;
DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint
   WHERE conrelid = 'technician_events'::regclass AND conname = 'technician_events_kind_check';
  IF expression IS NOT NULL AND position('''roll''::text' IN expression) > 0 THEN
    ALTER TABLE technician_events DROP CONSTRAINT technician_events_kind_check;
    -- 793 追加的是「OR kind IN ('roll', 'call')」，库里存成下面这一段（OR 会被摊平到同一层）
    expression := replace(expression, ' OR (kind = ANY (ARRAY[''roll''::text, ''call''::text]))', '');
    EXECUTE format('ALTER TABLE technician_events ADD CONSTRAINT technician_events_kind_check CHECK (%s) NOT VALID', expression);
  END IF;
END $$;
DELETE FROM position_suggestions WHERE permission = 'technician.phone';
DELETE FROM schema_migrations WHERE version = '793_technicians_v1202.sql';
COMMIT;
