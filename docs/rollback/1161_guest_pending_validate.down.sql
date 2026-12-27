-- 回滚 1161_guest_pending_validate.sql：去掉建的几条索引（校验过的约束留着无妨，1160 的回滚会处理），去掉迁移记录。先停服务、先备份。
DROP INDEX IF EXISTS visit_handlings_created_by_fk_idx;
DROP INDEX IF EXISTS visit_handlings_date_idx;
DROP INDEX IF EXISTS visit_handlings_visit_idx;
DELETE FROM schema_migrations WHERE version = '1161_guest_pending_validate.sql';
