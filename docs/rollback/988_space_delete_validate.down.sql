-- 回滚 988_space_delete_validate.sql：VALIDATE 不用撤（987 的回滚连约束一起删），只删登记。先回滚它，再回滚 987。
DELETE FROM schema_migrations WHERE version = '988_space_delete_validate.sql';
