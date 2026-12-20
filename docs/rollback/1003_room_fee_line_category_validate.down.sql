-- 回滚 1003_room_fee_line_category_validate.sql：VALIDATE 不用撤，只删登记（1002 的回滚会连约束一起删）。先回滚它，再回滚 1002。
DELETE FROM schema_migrations WHERE version = '1003_room_fee_line_category_validate.sql';
