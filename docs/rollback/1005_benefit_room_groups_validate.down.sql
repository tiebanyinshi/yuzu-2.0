-- 回滚 1005_benefit_room_groups_validate.sql：VALIDATE 不用撤，只删登记（1004 的回滚会连约束一起删）。先回滚它，再回滚 1004。
DELETE FROM schema_migrations WHERE version = '1005_benefit_room_groups_validate.sql';
