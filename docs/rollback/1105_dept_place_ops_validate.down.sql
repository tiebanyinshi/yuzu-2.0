-- 回滚 1105_dept_place_ops_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1104。
DELETE FROM schema_migrations WHERE version = '1105_dept_place_ops_validate.sql';
