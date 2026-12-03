-- yuzu:no-transaction
-- 8.3.33 接 812：企业微信推送记录的两条约束单独 VALIDATE（不在事务里跑：812 那一批先提交、放掉换约束的强锁；校验只拿 SHARE UPDATE EXCLUSIVE）。
-- 已做过的再跑一遍什么也不做。风险已知：只校验约束，不改数据。回滚：docs/rollback/813_wecom_daily_sensitive_validate.down.sql。
ALTER TABLE wecom_pushes VALIDATE CONSTRAINT wecom_pushes_kind_check;
ALTER TABLE wecom_pushes VALIDATE CONSTRAINT wecom_pushes_period_check;
