-- 回滚 1021_room_block_validate.sql：VALIDATE 不用撤，只删登记（1020 的回滚会连约束一起删）。先回滚它，再回滚 1020。
DELETE FROM schema_migrations WHERE version = '1021_room_block_validate.sql';
