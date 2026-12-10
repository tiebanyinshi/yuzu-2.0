-- 回滚 878_play_pass.sql（6 小时浴票 + 畅玩券，店主 2026-12-10）。先回滚 879；先停服务、先备份；只在回到这一版以前的版本时执行。
-- 已经有 6 小时票、随票娱乐费或「随门票结」的娱乐折扣时中止：明细与折扣只追加、不能删改，旧版不认这几样。
-- 要回滚请先把 6 小时票停用并改成 12 / 24 小时（或删掉没用过的），还在店、玩过娱乐的客人先结完账；已结过账的记录在库里，旧版不能回到这一版之前。
BEGIN;
DO $$
DECLARE expression text;
BEGIN
  IF EXISTS (SELECT 1 FROM ticket_types WHERE hours = 6) THEN
    RAISE EXCEPTION '还有 6 小时的票种，不能回滚 878：先在「门票」里改成 12 / 24 小时或删掉';
  END IF;
  IF EXISTS (SELECT 1 FROM bill_lines WHERE charge_kind = 'leisure_extra') THEN
    RAISE EXCEPTION '已经记过随票娱乐费，不能回滚 878（明细只追加、不能删改）';
  END IF;
  IF EXISTS (SELECT 1 FROM bill_line_discounts WHERE rule = 'play_pass') THEN
    RAISE EXCEPTION '已经有随门票结的娱乐折扣，不能回滚 878（单项打折记录不能删、不能改规则）';
  END IF;
  -- 时长约束改回 869 的写法（之后没有别的迁移改过它）
  ALTER TABLE ticket_types DROP CONSTRAINT IF EXISTS ticket_types_hours_check;
  ALTER TABLE ticket_types ADD CONSTRAINT ticket_types_hours_check CHECK (
    hours IS NULL
    OR (window_start IS NULL AND window_end IS NULL AND (
          (hours = 12 AND price_24h = price_12h * 2 AND meals_24h = least(9, meals_12h * 2))
       OR (hours = 24 AND price_12h = price_24h AND meals_12h = meals_24h)))
  ) NOT VALID;
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'bill_lines'::regclass AND conname = 'bill_lines_charge_kind_check';
  IF expression IS NOT NULL THEN
    expression := replace(expression, ' OR (charge_kind = ''leisure_extra''::text)', '');
    ALTER TABLE bill_lines DROP CONSTRAINT bill_lines_charge_kind_check;
    EXECUTE format('ALTER TABLE bill_lines ADD CONSTRAINT bill_lines_charge_kind_check CHECK (%s) NOT VALID', expression);
  END IF;
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'bill_line_discounts'::regclass AND conname = 'bill_line_discounts_rule_check';
  IF expression IS NOT NULL THEN
    expression := replace(expression, ' OR (rule = ''play_pass''::text)', '');
    ALTER TABLE bill_line_discounts DROP CONSTRAINT bill_line_discounts_rule_check;
    EXECUTE format('ALTER TABLE bill_line_discounts ADD CONSTRAINT bill_line_discounts_rule_check CHECK (%s) NOT VALID', expression);
  END IF;
END $$;
DELETE FROM schema_migrations WHERE version = '878_play_pass.sql';
COMMIT;
