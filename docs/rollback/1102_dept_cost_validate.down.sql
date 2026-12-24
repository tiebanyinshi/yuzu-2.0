-- 回滚 1102_dept_cost_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1101。
DELETE FROM schema_migrations WHERE version = '1102_dept_cost_validate.sql';
