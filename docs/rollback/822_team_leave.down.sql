-- 回滚 822_team_leave.sql（8.3.39 团队接待下；先执行 823_team_leave_validate.down.sql，单独执行这一份也一并撤掉 823）。
-- 先停服务、先备份；只在回到 8.3.38 时执行。
-- 会丢掉：团队成员先离场的记录（时刻与经办人）、team_leave 操作编号与「确认作废」登记。已离场、还没结账的客人照旧在团里：
-- 门票照旧计到离场那一刻（ticket_end_at 不动）、账单照旧锁着（要改先在收银台解锁），最后一起结账照常。
BEGIN;
DROP INDEX IF EXISTS visits_team_left_by_fk_idx;
DROP INDEX IF EXISTS visits_team_left_open_idx;
-- 来访保护函数换回 017 那一版（先换函数，再删列：函数引用新列）
CREATE OR REPLACE FUNCTION yuzu_visit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '来访记录禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.visit_no, NEW.bill_id, NEW.business_date, NEW.checked_in_at, NEW.checked_in_by, NEW.checkin_key)
     IS DISTINCT FROM (OLD.id, OLD.visit_no, OLD.bill_id, OLD.business_date, OLD.checked_in_at, OLD.checked_in_by, OLD.checkin_key) THEN
    RAISE EXCEPTION '来访编号与开牌信息不可修改' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'settled' AND NEW.status = 'open' AND NEW.closed_at IS NULL AND NEW.closed_by IS NULL
     AND (NEW.tag_id, NEW.zone, NEW.member_id, NEW.group_id, NEW.ticket_type_id, NEW.ticket_price_12h, NEW.ticket_price_24h)
         IS NOT DISTINCT FROM (OLD.tag_id, OLD.zone, OLD.member_id, OLD.group_id, OLD.ticket_type_id, OLD.ticket_price_12h, OLD.ticket_price_24h)
     AND NEW.ticket_end_at IS NOT NULL AND (OLD.ticket_end_at IS NULL OR NEW.ticket_end_at = OLD.ticket_end_at)
     AND current_setting('yuzu.reopen', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION '已离店或已撤销的来访不可修改' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.ticket_end_at IS DISTINCT FROM OLD.ticket_end_at THEN
    RAISE EXCEPTION '门票计到的时间只能在反结账时写入' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_team_left_check;
ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_team_left_by_fkey;
ALTER TABLE visits DROP COLUMN IF EXISTS team_left_by;
ALTER TABLE visits DROP COLUMN IF EXISTS team_left_at;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type = 'team_leave';
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type = 'team_leave';
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ''team_leave''::text)', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
DELETE FROM schema_migrations WHERE version IN ('822_team_leave.sql', '823_team_leave_validate.sql');
COMMIT;
