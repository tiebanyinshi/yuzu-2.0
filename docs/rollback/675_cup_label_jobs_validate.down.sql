-- 回滚 675_cup_label_jobs_validate.sql（杯贴由服务器直连标签机）：校验过的约束不用撤（674 的回滚整条换掉）。先回滚它，再回滚 674。
DELETE FROM schema_migrations WHERE version = '675_cup_label_jobs_validate.sql';
