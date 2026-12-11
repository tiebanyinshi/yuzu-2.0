-- 回滚 986_room_desk_1211_validate.sql：VALIDATE 不用撤，只删登记（985 的回滚会连约束一起删）。先回滚它，再回滚 985。
DELETE FROM schema_migrations WHERE version = '986_room_desk_1211_validate.sql';
