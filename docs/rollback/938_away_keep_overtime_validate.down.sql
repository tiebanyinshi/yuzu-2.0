-- 回滚 938_away_keep_overtime_validate.sql：去掉建的几条索引（校验过的约束留着无妨，937 的回滚会处理），去掉迁移记录。先停服务、先备份。
DROP INDEX IF EXISTS visit_tag_locks_due_unnotified_idx;
DROP INDEX IF EXISTS visit_overtime_dismissals_date_idx;
DROP INDEX IF EXISTS visit_overtime_dismissals_created_by_fk_idx;
DROP INDEX IF EXISTS visit_overtime_dismissals_incident_id_fk_idx;
DROP INDEX IF EXISTS visit_overtime_dismissals_store_id_fk_idx;
DELETE FROM schema_migrations WHERE version = '938_away_keep_overtime_validate.sql';
