-- 回滚 991_menu_replace_validate.sql：VALIDATE 不用撤，只删登记（990 的回滚会连约束一起删）。
DELETE FROM schema_migrations WHERE version = '991_menu_replace_validate.sql';
