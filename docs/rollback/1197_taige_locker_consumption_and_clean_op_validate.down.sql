-- 回滚 1197_taige_locker_consumption_and_clean_op_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1196。
DELETE FROM schema_migrations WHERE version = '1197_taige_locker_consumption_and_clean_op_validate.sql';
