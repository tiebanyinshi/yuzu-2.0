-- 回滚 802_away_prepay.sql（8.3.28 预付当前消费、不限时外出锁牌、外出逾期提醒；先执行 803_away_prepay_validate.down.sql，单独执行这一份也一并撤掉 803）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉 / 改掉：押金的种类（预付当前消费回滚后就是普通押金，结账照旧抵扣）与付款人备注；「外出逾期」的异常记录；
-- 不限时的外出锁改成「锁牌时刻 + 4 小时」到期（还锁着的回滚后按原来的规矩到点自动解锁）；没收钱只锁牌的锁记录删掉（还锁着的回滚后就是没锁）。
BEGIN;
DROP INDEX IF EXISTS visit_tag_locks_unlimited_idx;
DROP INDEX IF EXISTS visit_incidents_away_overdue_todo_idx;
DROP INDEX IF EXISTS visit_incidents_away_overdue_uq;
DROP INDEX IF EXISTS visit_incidents_away_lock_idx;

ALTER TABLE visit_incident_events DISABLE TRIGGER visit_incident_events_append_only;
DELETE FROM visit_incident_events WHERE incident_id IN (SELECT id FROM visit_incidents WHERE kind = 'away_overdue');
ALTER TABLE visit_incident_events ENABLE TRIGGER visit_incident_events_append_only;
ALTER TABLE visit_incidents DISABLE TRIGGER visit_incidents_append_only;
DELETE FROM visit_incidents WHERE kind = 'away_overdue';
ALTER TABLE visit_incidents ENABLE TRIGGER visit_incidents_append_only;
ALTER TABLE visit_incidents DROP CONSTRAINT IF EXISTS visit_incidents_away_overdue_chk;
ALTER TABLE visit_incidents DROP CONSTRAINT IF EXISTS visit_incidents_away_hours_chk;
ALTER TABLE visit_incidents DROP CONSTRAINT IF EXISTS visit_incidents_away_lock_id_fkey;
ALTER TABLE visit_incidents DROP COLUMN IF EXISTS away_hours;
ALTER TABLE visit_incidents DROP COLUMN IF EXISTS away_lock_id;
DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'visit_incidents'::regclass AND conname = 'visit_incidents_kind_check';
  IF expression IS NOT NULL THEN
    expression := replace(expression, ' OR (kind = ''away_overdue''::text)', '');
    ALTER TABLE visit_incidents DROP CONSTRAINT visit_incidents_kind_check;
    EXECUTE format('ALTER TABLE visit_incidents ADD CONSTRAINT visit_incidents_kind_check CHECK (%s)', expression);
  END IF;
END $$;

ALTER TABLE visit_tag_locks DISABLE TRIGGER visit_tag_locks_guard;
DELETE FROM visit_tag_locks WHERE tag_deposit_id IS NULL;
UPDATE visit_tag_locks SET lock_until = locked_at + interval '4 hours' WHERE lock_until IS NULL;
ALTER TABLE visit_tag_locks ENABLE TRIGGER visit_tag_locks_guard;
ALTER TABLE visit_tag_locks DROP CONSTRAINT IF EXISTS visit_tag_locks_until_chk;
ALTER TABLE visit_tag_locks ADD CONSTRAINT visit_tag_locks_check CHECK (lock_until > locked_at AND lock_until <= locked_at + interval '4 hours');
ALTER TABLE visit_tag_locks ALTER COLUMN tag_deposit_id SET NOT NULL;
ALTER TABLE visit_tag_locks ALTER COLUMN lock_until SET NOT NULL;

CREATE OR REPLACE FUNCTION yuzu_tag_deposit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '押金记录禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'held' AND NEW.status = 'refunded'
     AND (NEW.id, NEW.store_id, NEW.deposit_no, NEW.visit_id, NEW.method, NEW.amount, NEW.member_id, NEW.consumption_id, NEW.reason, NEW.ref,
          NEW.client_key, NEW.shift_id, NEW.business_date, NEW.staff_id, NEW.created_at)
         IS NOT DISTINCT FROM
         (OLD.id, OLD.store_id, OLD.deposit_no, OLD.visit_id, OLD.method, OLD.amount, OLD.member_id, OLD.consumption_id, OLD.reason, OLD.ref,
          OLD.client_key, OLD.shift_id, OLD.business_date, OLD.staff_id, OLD.created_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '押金只能从押着改成已退，不能修改' USING ERRCODE = 'P0001';
END $$;
ALTER TABLE tag_deposits DROP CONSTRAINT IF EXISTS tag_deposits_payer_note_chk;
ALTER TABLE tag_deposits DROP CONSTRAINT IF EXISTS tag_deposits_kind_chk;
ALTER TABLE tag_deposits DROP COLUMN IF EXISTS payer_note;
ALTER TABLE tag_deposits DROP COLUMN IF EXISTS kind;

DELETE FROM schema_migrations WHERE version IN ('802_away_prepay.sql', '803_away_prepay_validate.sql');
COMMIT;
