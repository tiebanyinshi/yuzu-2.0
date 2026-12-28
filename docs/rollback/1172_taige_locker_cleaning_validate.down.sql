-- 回滚 1172_taige_locker_cleaning_validate.sql：校验没有要还原的结构，只去掉执行记录；接着执行 1171_taige_locker_cleaning.down.sql。
DELETE FROM schema_migrations WHERE version = '1172_taige_locker_cleaning_validate.sql';
