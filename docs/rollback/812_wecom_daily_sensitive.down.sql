-- 回滚 812_wecom_daily_sensitive.sql（8.3.33 每日敏感操作汇总推企业微信；先执行 813_wecom_daily_sensitive_validate.down.sql，单独执行这一份也一并撤掉 813）。
-- 先停服务、先备份；只在回到 8.3.32 时执行。会丢掉：每日敏感操作汇总的推送记录（推出去的消息还在群里）。后台的开关是键值设置，留着不影响 8.3.32。
BEGIN;
DELETE FROM wecom_pushes WHERE kind = 'daily_sensitive';
DROP INDEX IF EXISTS wecom_pushes_daily_sensitive_once;
ALTER TABLE wecom_pushes DROP CONSTRAINT IF EXISTS wecom_pushes_period_check;
ALTER TABLE wecom_pushes ADD CONSTRAINT wecom_pushes_check CHECK ((kind = 'weekly') = (period_key IS NOT NULL));
ALTER TABLE wecom_pushes DROP CONSTRAINT wecom_pushes_kind_check;
ALTER TABLE wecom_pushes ADD CONSTRAINT wecom_pushes_kind_check CHECK (kind IN ('weekly', 'test'));
COMMENT ON COLUMN wecom_pushes.kind IS NULL;
COMMENT ON COLUMN wecom_pushes.period_key IS 'weekly：那一周的周一（门店时区）；test 为空';
DELETE FROM schema_migrations WHERE version IN ('812_wecom_daily_sensitive.sql', '813_wecom_daily_sensitive_validate.sql');
COMMIT;
