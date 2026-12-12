-- 回滚 846_room_set_meals_validate.sql：VALIDATE 不用撤，只删登记（845 的回滚会连约束一起删）。先回滚它，再回滚 845。
DELETE FROM schema_migrations WHERE version = '846_room_set_meals_validate.sql';
