-- 回滚 848_kitchen_part_hold_validate.sql：VALIDATE 不用撤，只删登记（847 的回滚会连约束一起删）。先回滚它，再回滚 847。
DELETE FROM schema_migrations WHERE version = '848_kitchen_part_hold_validate.sql';
