-- 回滚 824_notification_daily_sensitive.sql（8.3.51 敏感操作日报的站内通知；先执行 825_notification_daily_sensitive_validate.down.sql，
-- 单独执行这一份也一并撤掉 825）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：已经发出去的「敏感操作日报」站内通知（日结里的敏感操作汇总照旧能看，不受影响）。
BEGIN;
DROP INDEX IF EXISTS oa_notifications_daily_sensitive_idx;
DELETE FROM oa_notifications WHERE kind = 'daily_sensitive';
DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'oa_notifications'::regclass AND conname = 'oa_notifications_kind_check';
  IF expression IS NOT NULL THEN
    expression := replace(expression, ' OR (kind = ''daily_sensitive''::text)', '');
    expression := replace(expression, ' OR (kind = ANY (ARRAY[''daily_sensitive''::text]))', '');
    ALTER TABLE oa_notifications DROP CONSTRAINT oa_notifications_kind_check;
    EXECUTE format('ALTER TABLE oa_notifications ADD CONSTRAINT oa_notifications_kind_check CHECK (%s)', expression);
  END IF;
END $$;
DELETE FROM schema_migrations WHERE version IN ('824_notification_daily_sensitive.sql', '825_notification_daily_sensitive_validate.sql');
COMMIT;
