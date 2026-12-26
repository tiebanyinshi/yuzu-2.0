-- 回滚 1121_dept_minimums_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1120。
DELETE FROM schema_migrations WHERE version = '1121_dept_minimums_validate.sql';
