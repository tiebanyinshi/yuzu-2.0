-- yuzu:no-transaction
-- 8.3.51 接 824：站内通知的种类约束单独 VALIDATE；建「这个营业日的敏感操作日报发过没有」要用的部分索引（每分钟的任务看一眼，
-- 只含 daily_sensitive 这一类，行很少）。不在事务里跑：824 那一批先提交、放掉换约束的强锁；校验只拿 SHARE UPDATE EXCLUSIVE。
-- 索引不用 CONCURRENTLY：升级用例整份执行迁移文件，一份里有多句的 CONCURRENTLY 会失败；部分索引、行很少，建的时候写入只等一瞬间。
-- 已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束、建索引，不改数据。回滚：docs/rollback/825_notification_daily_sensitive_validate.down.sql。
ALTER TABLE oa_notifications VALIDATE CONSTRAINT oa_notifications_kind_check;
CREATE INDEX IF NOT EXISTS oa_notifications_daily_sensitive_idx ON oa_notifications (ref_id) WHERE kind = 'daily_sensitive';
