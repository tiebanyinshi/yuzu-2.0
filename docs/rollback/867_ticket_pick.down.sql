-- 回滚 867_ticket_pick.sql（1206 需求第四批：结账时按实际定票种）。先回滚 868；先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：票种的「参与自动判定」勾选、结账单上记的定票明细（ticket_detail，只是记录，金额都在明细与结账单上）。
-- 「随门票结」的进餐登记与「随票餐费」那几行留着不删（钱已经记在账上）：旧版把 ticket 当成别的登记方式显示、照样算「这一餐登记过」；
-- 约束改回旧的写法时它们不满足，所以约束改回 NOT VALID（不校验已有的行，新写的照旧只能是旧的几种）。
-- 还在店、已经按「随门票结」登记过餐的客人，回到旧版后那几餐不再另收（那一行已折成 0）：回滚前请先把这样的客人结完账。
BEGIN;
ALTER TABLE ticket_types DROP COLUMN IF EXISTS auto_pick;
ALTER TABLE checkout_bills DROP COLUMN IF EXISTS ticket_detail;
DO $$
DECLARE expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'meal_entries'::regclass AND conname = 'meal_entries_kind_check';
  IF expression IS NOT NULL THEN
    expression := replace(expression, ' OR (kind = ''ticket''::text)', '');
    ALTER TABLE meal_entries DROP CONSTRAINT meal_entries_kind_check;
    EXECUTE format('ALTER TABLE meal_entries ADD CONSTRAINT meal_entries_kind_check CHECK (%s) NOT VALID', expression);
  END IF;
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'bill_lines'::regclass AND conname = 'bill_lines_charge_kind_check';
  IF expression IS NOT NULL THEN
    expression := replace(expression, ' OR (charge_kind = ''meal_extra''::text)', '');
    ALTER TABLE bill_lines DROP CONSTRAINT bill_lines_charge_kind_check;
    EXECUTE format('ALTER TABLE bill_lines ADD CONSTRAINT bill_lines_charge_kind_check CHECK (%s) NOT VALID', expression);
  END IF;
END $$;
DELETE FROM schema_migrations WHERE version = '867_ticket_pick.sql';
COMMIT;
