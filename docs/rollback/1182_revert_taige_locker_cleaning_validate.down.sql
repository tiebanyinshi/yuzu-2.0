-- 回滚 1182_revert_taige_locker_cleaning_validate.sql（仅删迁移记录；随后回滚 1181_revert_taige_locker_cleaning.down.sql）。
DELETE FROM schema_migrations WHERE version = '1182_revert_taige_locker_cleaning_validate.sql';
