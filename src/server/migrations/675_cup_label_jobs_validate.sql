-- yuzu:no-transaction
-- 接 674：单独 VALIDATE 674 换的打印任务种类（674 那一批先提交、放掉强锁）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验，不改数据。回滚：docs/rollback/675_cup_label_jobs_validate.down.sql。
ALTER TABLE device_jobs VALIDATE CONSTRAINT device_jobs_kind_check;
