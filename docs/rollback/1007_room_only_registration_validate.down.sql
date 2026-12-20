-- 回滚 1007_room_only_registration_validate.sql：VALIDATE 不用撤，只删登记。先回滚它，再回滚 1006。
DELETE FROM schema_migrations WHERE version = '1007_room_only_registration_validate.sql';
