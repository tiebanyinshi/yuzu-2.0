-- 回滚 991_room_terminal_validate.sql：VALIDATE 不用撤，只删登记（990 的回滚会连约束一起删）。先回滚它，再回滚 990。
DELETE FROM schema_migrations WHERE version = '991_room_terminal_validate.sql';
