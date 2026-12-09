-- 回滚 923_menu_replace_validate.sql：VALIDATE 不用撤，只删登记（922 的回滚会连约束一起删）。
DELETE FROM schema_migrations WHERE version = '923_menu_replace_validate.sql';
