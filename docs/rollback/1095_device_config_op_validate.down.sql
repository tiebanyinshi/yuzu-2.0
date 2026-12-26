-- 回滚 1095_device_config_op_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1094。
DELETE FROM schema_migrations WHERE version = '1095_device_config_op_validate.sql';
