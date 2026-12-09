-- 回滚 937_away_keep_overtime.sql（收银台改版 ⑤b 外出在收银台、超时提醒按浴票；先执行 938_away_keep_overtime_validate.down.sql）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：手牌放在哪（keep_at）、限时外出到点通知过的时刻、「取消超时提醒」的记录（审计里 overtime_reminder_dismissed 那几条照旧在）。
-- 回到上一版以后：还锁着、已经过了点的限时外出会被每分钟的任务按旧规矩自动解锁并再通知一次。
-- 超时提醒的约束改回 12 / 24 / 72 三档但不校验已有的行（NOT VALID）：这一版记的满 48、96……小时的提醒留着，旧代码不再新记。
-- 操作编号与「确认作废」的类型约束不收紧：多认一种 overtime_dismiss 无害，用过的编号也留着。
BEGIN;
DROP TABLE IF EXISTS visit_overtime_dismissals;
DROP FUNCTION IF EXISTS yuzu_visit_overtime_dismissal_guard();
ALTER TABLE visit_incidents DROP CONSTRAINT IF EXISTS visit_incidents_overtime_hours_chk;
ALTER TABLE visit_incidents ADD CONSTRAINT visit_incidents_overtime_hours_check CHECK (overtime_hours IN (12, 24, 72)) NOT VALID;
CREATE OR REPLACE FUNCTION yuzu_visit_tag_lock_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION '锁牌记录只追加，不能删除'; END IF;
  IF OLD.released_at IS NOT NULL OR NEW.released_at IS NULL
     OR (NEW.id, NEW.store_id, NEW.visit_id, NEW.tag_id, NEW.locked_at, NEW.lock_until, NEW.reason, NEW.tag_deposit_id, NEW.client_key, NEW.locked_by)
        IS DISTINCT FROM (OLD.id, OLD.store_id, OLD.visit_id, OLD.tag_id, OLD.locked_at, OLD.lock_until, OLD.reason, OLD.tag_deposit_id, OLD.client_key, OLD.locked_by) THEN
    RAISE EXCEPTION '锁牌记录只能解锁一次，别的不能改';
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE visit_tag_locks DROP CONSTRAINT IF EXISTS visit_tag_locks_due_notified_chk;
ALTER TABLE visit_tag_locks DROP CONSTRAINT IF EXISTS visit_tag_locks_keep_at_chk;
ALTER TABLE visit_tag_locks DROP COLUMN IF EXISTS due_notified_at;
ALTER TABLE visit_tag_locks DROP COLUMN IF EXISTS keep_at;
DELETE FROM schema_migrations WHERE version IN ('938_away_keep_overtime_validate.sql', '937_away_keep_overtime.sql');
COMMIT;
