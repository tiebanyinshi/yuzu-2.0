-- 8.3.51 敏感操作日报改成站内通知（店主 2026-12-04 CQ8「只给总经办及以上的人发送提醒，在 WCP 里专门的通知，同时小程序的提醒要能看到」；
-- docs/CASHIER_V8326.md 第 35 节）：
--   · 站内通知 oa_notifications 的种类约束在当时的表达式上追加 daily_sensitive（照 294 的写法读出来再 OR 上，不照旧名单重建，
--     免得覆盖别的迁移加的种类）；先 NOT VALID，825（不在事务里）再 VALIDATE 并建「这一天发过没有」要用的部分索引。
--   · 开关 dailySensitiveNotice 是键值设置（默认开），不加列。
-- 风险已知：只放宽一条约束，不改旧数据。回滚：docs/rollback/824_notification_daily_sensitive.down.sql（先执行 825 的）。

DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression
    FROM pg_constraint
   WHERE conrelid = 'oa_notifications'::regclass AND conname = 'oa_notifications_kind_check';
  IF expression IS NULL THEN
    RAISE EXCEPTION '找不到 oa_notifications.oa_notifications_kind_check 约束';
  END IF;
  ALTER TABLE oa_notifications DROP CONSTRAINT oa_notifications_kind_check;
  EXECUTE format('ALTER TABLE oa_notifications ADD CONSTRAINT oa_notifications_kind_check CHECK ((%s) OR kind IN (''daily_sensitive'')) NOT VALID', expression);
END $$;
